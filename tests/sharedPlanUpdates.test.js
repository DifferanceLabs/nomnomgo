const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const ts = require('typescript');
function load(path, dependencies = {}) {
  const compiled = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const context = { exports: {}, require: (name) => dependencies[name] || {}, setTimeout, clearTimeout };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const updates = load('src/data/sharedPlans.ts', { '../domain/itinerary': load('src/domain/itinerary.ts') });
const { planLocationLabel } = load('src/domain/planLocation.ts');

test('saving a shared itinerary preserves its planning window when only duration or date changes', () => {
  const saved = {
    dateStart: '2026-12-31', dateEnd: '2027-01-01', timeWindow: '11:00 PM - 2:00 AM',
    stops: [{ arrivalTime: '12:30 AM', durationMinutes: 45 }],
  };
  const editor = { dateStart: '2027-01-01', dateEnd: '2027-01-02', timeWindow: '12:30 AM - 3:30 AM' };
  const window = updates.sharedPlanningWindowForSave(saved, editor);
  assert.equal(window.timeWindow, saved.timeWindow);
  assert.equal(window.dateStart, saved.dateStart);
  assert.equal(window.dateEnd, saved.dateEnd);
  const moved = updates.sharedPlanningWindowForSave(saved, { ...editor, dateStart: '2027-01-12', dateEnd: '2027-01-13' });
  assert.equal(moved.dateStart, '2027-01-11');
  assert.equal(moved.dateEnd, '2027-01-12');
  const rescheduled = { ...editor, timeWindow: '8:00 AM - 11:00 AM' };
  assert.deepEqual(updates.sharedPlanningWindowForSave(saved, rescheduled), rescheduled);
  const legacy = { ...saved, timeWindow: 'After dinner' };
  assert.equal(updates.sharedPlanningWindowForSave(legacy, { ...editor, dateStart: saved.dateStart, dateEnd: saved.dateEnd }).timeWindow, 'After dinner');
});

test('plan location uses the common destination area, or the first stop when areas differ or span more than 25 km', () => {
  const food = { title: 'Dali food', address: '123 Main St, Murfreesboro, TN 37130, USA', latitude: 35.846, longitude: -86.39 };
  const activity = { title: 'Radical Escape Rooms', address: '456 Main St, Murfreesboro, TN 37130', latitude: 35.86, longitude: -86.4 };
  const before = JSON.stringify([food, activity]);
  assert.equal(planLocationLabel([food, activity]), 'Murfreesboro, TN');
  assert.equal(planLocationLabel([food]), 'Murfreesboro, TN');
  assert.equal(JSON.stringify([food, activity]), before);
  const far = { ...activity, address: '123 Main St, Nashville, TN 37201', latitude: 36.16, longitude: -86.78 };
  assert.equal(planLocationLabel([food, far]), 'Dali food · Murfreesboro, TN');
  assert.equal(planLocationLabel([far, food]), 'Radical Escape Rooms · Nashville, TN');
  assert.equal(planLocationLabel([food, { ...far, address: food.address }]), 'Dali food · Murfreesboro, TN');
  assert.equal(planLocationLabel([food, { ...activity, address: 'Murfreesboro, AR 71958', latitude: undefined }]), 'Dali food · Murfreesboro, TN');
});

test('location handles missing coordinates and addresses without exposing an origin or inventing a city from a venue name', () => {
  const first = { title: 'Dali food', subtitle: 'Murfreesboro, TN - Local search' };
  assert.equal(planLocationLabel([first, { title: 'Escape room', address: '123 Main St, Murfreesboro, TN' }]), 'Murfreesboro, TN');
  assert.equal(planLocationLabel([{ ...first, latitude: NaN, longitude: Infinity }]), 'Murfreesboro, TN');
  assert.equal(planLocationLabel([{ title: 'Dali food' }, { title: 'Radical Escape Rooms' }]), 'Dali food');
  assert.equal(planLocationLabel([{ title: 'Dali food', address: '123 Main St' }]), 'Dali food');
  assert.equal(planLocationLabel([]), 'Location to be decided');
});

test('older shared plans recover food icons without changing stops, explicit categories, or activity suggestions', () => {
  const plan = { intent: 'both', suggestions: [] };
  const stop = { id: 'initial-1', kind: 'activity', place: { title: 'Dali food', provider: 'google_places' }, durationMinutes: 60, arrivalTime: '2:31 PM' };
  const before = JSON.stringify(stop);
  assert.equal(updates.sharedPlanStopKind(plan, stop), 'food');
  assert.equal(updates.sharedPlanStopKind(plan, { ...stop, kind: undefined }), 'food');
  assert.equal(JSON.stringify(stop), before);
  const titled = (title) => ({ ...stop, place: { ...stop.place, title } });
  for (const title of ['Radical Escape Rooms', 'Food Museum', 'Food Tour', 'Cooking Class']) {
    assert.equal(updates.sharedPlanStopKind(plan, titled(title)), 'activity');
  }
  assert.equal(updates.sharedPlanStopKind(plan, { ...stop, kind: 'idea' }), 'idea');
  assert.equal(updates.sharedPlanStopKind(plan, { ...stop, kind: 'dessert' }), 'dessert');
  assert.equal(updates.sharedPlanStopKind(plan, { ...stop, place: { ...stop.place, provider: 'ticketmaster' } }), 'activity');
  assert.equal(updates.sharedPlanStopKind({ ...plan, suggestions: [{ id: stop.id, slot: 'activity' }] }, stop), 'activity');
  assert.equal(updates.sharedPlanStopKind({ ...plan, suggestions: [{ id: stop.id, slot: 'food' }] }, titled('Gyros King')), 'food');
  assert.equal(updates.sharedPlanStopKind(plan, { ...titled('Gyros King'), id: 'food-place-123' }), 'food');
});

test('shared summary and detail use the same stop times and keep the original planning window', () => {
  const plan = { status: 'locked', dateStart: '2026-09-09', dateEnd: '2026-09-09', timeWindow: '1:00 PM - 4:00 PM', stops: [
    { arrivalTime: '1:41 PM', durationMinutes: 75 }, { arrivalTime: '3:12 PM', durationMinutes: 90 },
  ] };
  const before = JSON.stringify(plan);
  const { stops, ...summary } = plan;
  const schedule = updates.sharedPlanSchedule(plan);
  assert.deepEqual(updates.sharedPlanSchedule({ ...summary, itineraryTiming: stops }), schedule);
  assert.equal(schedule.timeLabel, 'Starts 1:41 PM · Est. finish 4:42 PM');
  assert.equal(schedule.planningWindowLabel, 'Planning window 1:00 PM - 4:00 PM');
  assert.equal(updates.sharedPlanSchedule({ ...summary, itineraryTiming: [{ arrivalTime: '1:41 PM', durationMinutes: 30 }] }).finishTime, '2:11 PM');
  assert.equal(JSON.stringify(plan), before);
});

test('an older list or free-form window never substitutes availability for estimated finish', () => {
  const plan = { dateStart: '2026-09-09', timeWindow: 'After school' };
  const schedule = updates.sharedPlanSchedule(plan);
  assert.equal(schedule.dateEnd, plan.dateStart);
  assert.equal(schedule.timeLabel, undefined);
  assert.equal(schedule.planningWindowLabel, 'Planning window After school');
  assert.equal(updates.sharedPlanSchedule({ ...plan, stops: [{ arrivalTime: '3:15 pm' }] }).timeLabel, 'Starts 3:15 PM');
  assert.equal(updates.sharedPlanSchedule({ ...plan, timeWindow: undefined }).planningWindowLabel, undefined);
});

test('Future includes today and ongoing trips; Past is newest first, with local midnight boundaries', () => {
  const plans = [
    {id:'later',dateStart:'2026-09-12'}, {id:'yesterday',dateStart:'2026-09-07'},
    {id:'ongoing',dateStart:'2026-09-06',dateEnd:'2026-09-09'},
    {id:'today',dateStart:'2026-09-08'}, {id:'old',dateStart:'2025-12-31'},
  ];
  const grouped = updates.groupPlansByDate(plans, new Date(2026,8,8,0,1));
  assert.equal(grouped.future.map(p=>p.id).join(','),'ongoing,today,later');
  assert.equal(grouped.past.map(p=>p.id).join(','),'yesterday,old');
  assert.equal(plans[0].id,'later');
  assert.equal(updates.groupPlansByDate(plans, new Date(2026,8,9)).past[0].id,'today');
});

test('saving after an RSVP refreshes the revision, but never overwrites changed itinerary details', async () => {
  const base = {id:'plan',revision:1,status:'planning',title:'Lunch',stops:[]};
  let latest = {...base,revision:2,participants:[{rsvp:'going'}]}, writes=0;
  const client=load('src/data/sharedPlans.ts', {'./accountStorage':{accountRequest:async(body)=>{
    if(body.action==='plan.get') return {plan:latest};
    writes++; assert.equal(body.revision,latest.revision); return {plan:{...latest,revision:3}};
  }}});
  await client.changeSharedItinerary(base,'plan.update',{details:{title:'Dinner'}});
  assert.equal(writes,1);
  latest={...latest,title:'Someone else edited'};
  await assert.rejects(client.changeSharedItinerary(base,'plan.update',{}),error=>error.status===409);
  await assert.rejects(client.changeSharedItinerary(base,'plan.lock'),error=>error.status===409);
  assert.equal(writes,1);
});

test('reopening uses current state, is idempotent, and retries a racing RSVP only once', async () => {
  const base={id:'plan',revision:1,status:'locked',title:'Lunch',stops:[]};
  let latest={...base,revision:2}, writes=0;
  const client=load('src/data/sharedPlans.ts', {'./accountStorage':{accountRequest:async(body)=>{
    if(body.action==='plan.get') return {plan:latest};
    writes++;
    if(writes===1) {latest={...latest,revision:3};throw Object.assign(new Error('Changed'),{status:409});}
    assert.equal(body.revision,3);latest={...latest,status:'planning',revision:4};return {plan:latest};
  }}});
  assert.equal((await client.changeSharedItinerary(base,'plan.reopen')).status,'planning');
  assert.equal(writes,2);
  await client.changeSharedItinerary(base,'plan.reopen');
  assert.equal(writes,2);
});

test('a stale itinerary cannot be saved, locked, or reopened after cancellation', async () => {
  const original = { id: 'plan', revision: 4, title: 'Park afternoon', status: 'locked', stops: [] };
  const canceled = { ...original, revision: 5, status: 'canceled', cancellationReason: 'Park closed' };
  const actions = [];
  const client = load('src/data/sharedPlans.ts', { './accountStorage': { accountRequest: async (body) => {
    actions.push(body.action);
    return { plan: canceled };
  } } });
  for (const action of ['plan.update', 'plan.lock', 'plan.reopen']) {
    await assert.rejects(client.changeSharedItinerary(original, action), (error) =>
      error.status === 409 && error.latestPlan === canceled);
  }
  assert.deepEqual(actions, ['plan.get', 'plan.get', 'plan.get']);
});

test('completion on the same revision refreshes eligibility for cancellation', () => {
  const current = { id: 'plan', status: 'planning', revision: 3, outingCompleted: false };
  const completed = { ...current, outingCompleted: true };
  assert.equal(updates.newerSharedPlan(current, completed), completed);
  const canceled = { id: 'other-plan', revision: 8, status: 'canceled' };
  assert.equal(updates.newerSharedPlan(canceled, { ...canceled, revision: 7, status: 'locked' }), canceled);
});

function sharedPlanScreenFixture() {
  const React = require('react');
  const native = require('react-native-web');
  const { renderToStaticMarkup } = require('react-dom/server');
  const theme = load('src/ui/theme.ts', { 'react-native': native });
  const shared = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'react-native': native,
    'react-native-safe-area-context': { SafeAreaView: native.View }, '@expo/vector-icons/Ionicons': { default: () => null },
    './ThemeProvider': { useTheme: () => ({ theme: theme.themes.light }), useThemedStyles: () => ({}) },
    './theme': theme,
    '../data/sharedPlans': updates, '../domain/plan': load('src/domain/plan.ts'),
    '../domain/planLocation': { planLocationLabel },
  };
  shared['./primitives'] = load('src/ui/primitives.tsx', shared);
  shared['./RsvpSummary'] = load('src/ui/RsvpSummary.tsx', shared);
  shared['./PlanWorkspaceHeader'] = load('src/ui/PlanWorkspaceHeader.tsx', shared);
  shared['./OutingActionSummary'] = load('src/ui/OutingActionSummary.tsx', shared);
  shared['./PlanCancellationControl'] = load('src/ui/PlanCancellationControl.tsx', shared);
  shared['./LockedItineraryAcknowledgment'] = load('src/ui/LockedItineraryAcknowledgment.tsx', shared);
  let viewer = 'owner';
  shared['../data/accountStorage'] = { getAlphaAccount: () => ({ id: viewer }) };
  const { SharedPlansScreen } = load('src/ui/SharedPlansScreen.tsx', shared);
  const plan = { id: 'shared', ownerId: 'owner', title: 'Museum visit', intent: 'activity', dateStart: '2026-12-12', dateEnd: '2026-12-12', timeWindow: 'Lunch',
    revision: 2, stops: [], participants: [{ userId: 'owner', displayName: 'Organizer', role: 'owner', rsvp: 'going', joined: true },
      { userId: 'member', displayName: 'Guest', role: 'participant', rsvp: 'maybe', joined: true }],
    suggestions: [{ id: 'art', place: { title: 'Gallery' }, votes: [{ userId: 'member' }] }] };
  const render = (fields, viewerId = 'owner', initialSection = 'people') => {
    viewer = viewerId;
    return renderToStaticMarkup(React.createElement(SharedPlansScreen, {
      initialPlan: { ...plan, ...fields }, initialSection, onClose() {},
    }));
  };
  const renderCancellationReview = (outing, reviewedRevision, revision) => {
    const { PlanCancellationControl } = load('src/ui/PlanCancellationControl.tsx', {
      ...shared, react: { ...React, useState: initial => [initial === null ? { revision: reviewedRevision } : initial, () => {}] },
    });
    return renderToStaticMarkup(React.createElement(PlanCancellationControl, { outing, revision, onConfirm: async () => true }));
  };
  return { render, plan, renderCancellationReview };
}

const renderedText = markup => markup.replace(/<[^>]+>/g, '');

test('cancellation confirmation names the outing, date and group and keeps stale reviews unconfirmable', () => {
  const { renderCancellationReview } = sharedPlanScreenFixture();
  const outing = { title: 'Dinner walk', dateLabel: 'Jun 5, 2027', groupLabel: 'You and Sam' };
  const markup = renderCancellationReview(outing, 2, 2);
  for (const text of ['Cancel Dinner walk for everyone?', outing.dateLabel, outing.groupLabel, 'Confirm cancellation']) {
    assert.ok(markup.includes(text), text);
  }
  const stale = renderCancellationReview(outing, 2, 3);
  assert.ok(stale.includes('Review updated outing'));
  assert.ok(!stale.includes('Confirm cancellation'));
});

test('Friends preserves history and only offers cancellation to the organizer of an eligible outing', () => {
  const { render } = sharedPlanScreenFixture();
  for (const status of ['planning', 'locked']) {
    const page = render({ status, lockedVersion: status === 'locked' ? 1 : undefined });
    const cancelIndex = page.indexOf('data-testid="outing-cancellation"');
    assert.ok(page.includes('Your RSVP') && page.indexOf('Your RSVP') < cancelIndex);
    if (status === 'locked') {
      const text = renderedText(page);
      const acknowledgmentIndex = text.indexOf('Locked itinerary · Version 1');
      assert.ok(acknowledgmentIndex >= 0 && acknowledgmentIndex < text.indexOf('Your RSVP'));
    }
    const action = page.slice(cancelIndex);
    assert.match(action, /Museum visit · Dec 12, 2026/);
    assert.match(action, /aria-label="Cancel outing, Museum visit, Dec 12, 2026"/);
    assert.doesNotMatch(action, /Group ·/);
    assert.doesNotMatch(render({ status, outingCompleted: true }), /Cancel outing/);
    assert.doesNotMatch(render({ status }, 'member'), /Cancel outing/);
  }
  for (const id of ['owner', 'member']) {
    const page = render({ status: 'canceled', cancellationReason: 'Museum closed' }, id);
    for (const saved of ['Canceled', 'Museum closed', 'Your previous RSVP', 'Maybe', 'Gallery', '1 vote']) assert.ok(page.includes(saved), saved);
    for (const action of ['Cancel outing', 'Confirm cancellation', 'Invite people', 'RSVP Going', 'Vote for Gallery', 'Add shared suggestion', 'Manage Guest']) {
      assert.ok(!page.includes(action), action);
    }
  }
});

test('locked itinerary acknowledgment is explicit and stays distinct from RSVP on Plan and Friends', () => {
  const { render, plan } = sharedPlanScreenFixture();
  const guest = { ...plan.participants[1], rsvp: 'cant_make_it', seenVersion: null };
  const locked = { status: 'locked', lockedVersion: 2, participants: [plan.participants[0], guest] };
  const withReceipt = version => ({ ...locked, participants: [plan.participants[0], { ...guest, seenVersion: version }] });
  for (const section of ['plan', 'people']) {
    const member = render(locked, 'member', section);
    assert.match(member, /Seen this version/);
    assert.match(renderedText(member), /Locked itinerary · Version 2/);
    assert.match(member, /aria-label="1 Going · 0 Maybe · 1 Not going · 0 Awaiting reply"/);
    const earlier = render(withReceipt(1), 'member', section);
    assert.match(earlier, /You last acknowledged version 1/);
    assert.match(earlier, /Seen this version/);
    const current = render(withReceipt(2), 'member', section);
    assert.match(current, /You’ve marked version 2 as seen/);
    assert.doesNotMatch(current, /Seen this version/);
    for (const obsolete of [{ status: 'planning' }, { status: 'canceled' }, { lockedVersion: undefined }]) {
      assert.doesNotMatch(renderedText(render({ ...locked, ...obsolete }, 'member', section)), /Seen this version|Locked itinerary · Version/);
    }
  }
  const waiting = render(locked);
  assert.match(waiting, /Awaiting acknowledgment/);
  assert.match(waiting, /Not going/);
  assert.doesNotMatch(waiting, /Seen this version/);
  assert.match(render(withReceipt(1)), /Seen version 1 · Awaiting version 2/);
  const current = render(withReceipt(2));
  assert.match(current, /1 of 1 acknowledged this version/);
  assert.match(current, /Seen version 2/);
  assert.match(current, /Not going/);
});

test('plan form rejects missing fields, impossible dates and reversed ranges before saving', () => {
  const draft = { title: 'Dinner', locationLabel: 'Franklin', dateStart: '2028-02-29', dateEnd: '2028-02-29' };
  assert.equal(updates.sharedPlanDraftError(draft), '');
  assert.match(updates.sharedPlanDraftError({...draft, title:'  '}), /plan name/);
  assert.match(updates.sharedPlanDraftError({...draft, locationLabel:'  '}), /meeting place/);
  for (const dateStart of ['2027-02-29', '2028-02-30', '2028-13-01', '02/29/2028', '']) {
    assert.match(updates.sharedPlanDraftError({...draft, dateStart}), /valid dates/);
  }
  assert.match(updates.sharedPlanDraftError({...draft, dateEnd:'2028-02-28'}), /end on or after/);
});

test('RSVP summaries distinguish unanswered invitations from explicit declines', () => {
  assert.equal(updates.sharedRsvpSummary([{rsvp:'going'}, {rsvp:'maybe'}, {rsvp:'cant_make_it'}, {rsvp:null}]), '1 Going · 1 Maybe · 1 Not going · 1 Awaiting reply');
  assert.equal(updates.sharedRsvpLabel('cant_make_it'), 'Not going');
  assert.equal(updates.sharedRsvpLabel(), 'Awaiting reply');
});
test('organizer summaries include invitee responses and announce a change even when total going is unchanged', () => {
  const owner = {userId:'owner',displayName:'owner@example.com',rsvp:'going'};
  const before = {id:'plan',participants:[owner,{userId:'friend',displayName:'friend@example.com',rsvp:null}]};
  const after = {id:'plan',participants:[owner,{userId:'friend',displayName:'friend@example.com',rsvp:'going'}]};
  assert.match(updates.sharedRsvpSummary(after.participants), /^2 Going/);
  assert.equal(updates.changedSharedRsvps(before, after, 'owner')[0], 'friend@example.com: Going');
  assert.equal(updates.changedSharedRsvps(after, after, 'owner').length, 0);
  assert.equal(updates.changedSharedRsvps(null, after, 'owner').length, 0);
  assert.equal(updates.changedSharedRsvps(before, after, 'friend').length, 0);
  const swapped = {id:'plan', participants:[{...owner,rsvp:'maybe'}, {...after.participants[1],rsvp:'going'}]};
  assert.equal(updates.changedSharedRsvps(before, swapped, 'owner')[0], 'friend@example.com: Going');
});
function fixture() {
  const { startForegroundRefresh } = load('src/data/foregroundRefresh.ts');
  const page = new EventTarget(); page.hidden = false;
  const window = new EventTarget();
  const tasks = new Map(); let next = 0, ready = true, calls = 0, finish;
  let hold = false;
  const poller = startForegroundRefresh(async () => { calls++; if(hold) await new Promise(resolve=>{finish=resolve;}); }, {
    page, window, ready:()=>ready,
    schedule:fn=>{const id=++next;tasks.set(id,fn);return id;}, cancel:id=>tasks.delete(id),
  });
  return {page,window,poller,get calls(){return calls;},get pending(){return tasks.size;},setReady:v=>{ready=v;},hold:()=>{hold=true;},finish:()=>{hold=false;finish();},
    async tick(){const entries=[...tasks.entries()];tasks.clear();for(const [,fn] of entries) fn();await settle();}};
}
const settle = async () => { for(let i=0;i<5;i++) await Promise.resolve(); };
test('polling survives ticks skipped during writes and while a phone is hidden', async () => {
  const f=fixture(); await settle(); assert.equal(f.calls,1);
  f.setReady(false); await f.tick(); assert.equal(f.calls,1); assert.equal(f.pending,1);
  f.setReady(true); await f.tick(); assert.equal(f.calls,2);
  f.page.hidden=true; await f.tick(); assert.equal(f.calls,2); assert.equal(f.pending,1);
  f.page.hidden=false; f.page.dispatchEvent(new Event('visibilitychange')); await settle(); assert.equal(f.calls,3);
  f.poller.stop(); assert.equal(f.pending,0);
});
test('page restoration and reconnect refresh promptly without concurrent requests or leaking after unmount', async () => {
  const f=fixture(); await settle();
  f.hold(); f.window.dispatchEvent(new Event('pageshow')); await settle(); assert.equal(f.calls,2);
  f.window.dispatchEvent(new Event('focus')); f.window.dispatchEvent(new Event('online')); await settle(); assert.equal(f.calls,2);
  f.finish(); await settle(); assert.equal(f.pending,1);
  f.window.dispatchEvent(new Event('online')); await settle(); assert.equal(f.calls,3);
  f.poller.stop(); f.window.dispatchEvent(new Event('pageshow')); f.poller.refresh(); await settle();
  assert.equal(f.calls,3); assert.equal(f.pending,0);
});
test('participant enrichment scopes the query to verified membership and drops concurrently removed plans', async () => {
  const {accountRpc}=require('../api/_accountStore');
  const originalFetch=global.fetch, originalEnv={...process.env};
  process.env.SUPABASE_URL='https://db.example.invalid'; process.env.SUPABASE_SERVICE_ROLE_KEY='local-test';
  let reads=0;
  global.fetch=async(url)=>{
    if(url.endsWith('/rpc/nng_shared')) return {ok:true,json:async()=>({plans:[{id:'kept',ownerId:'owner'},{id:'removed',ownerId:'owner'}]})};
    const query=new URL(url).searchParams;
    assert.equal(query.get('email'),'eq.owner@example.com'); assert.equal(query.get('plan_id'),'in.(kept,removed)');
    reads++;
    return {ok:true,json:async()=>[{plan_id:'kept',plan:{revision:4,status:'locked',details:{title:'Current title',locationLabel:'Current place',dateStart:'2026-09-09',dateEnd:'2026-09-10',timeWindow:'1pm'},participants:[{account_id:'friend',email:'friend@example.com',rsvp:'going',joined_at:'today'}]}}]};
  };
  try {
    const result=await accountRpc({p_email:'owner@example.com',p_admin:false,p_action:'plan.list',p_data:{}});
    assert.equal(reads,1); assert.equal(result.plans.length,1); assert.equal(result.plans[0].participants[0].rsvp,'going');
    assert.equal(result.plans[0].dateEnd,'2026-09-10'); assert.equal(result.plans[0].timeWindow,'1pm');
    assert.equal(result.plans[0].title,'Current title'); assert.equal(result.plans[0].locationLabel,'Current place');
    assert.equal(result.plans[0].dateStart,'2026-09-09'); assert.equal(result.plans[0].status,'locked');
    assert.match(result.plans[0].homeUpdateKey,/^[a-f0-9]{64}$/);
    global.fetch=async()=>({ok:true,json:async()=>({error:'Denied',status:403})});
    assert.equal((await accountRpc({p_email:'owner@example.com',p_admin:false,p_action:'plan.list',p_data:{}})).status,403);
  } finally {
    global.fetch=originalFetch;
    for(const key of ['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
      if(originalEnv[key]===undefined) delete process.env[key]; else process.env[key]=originalEnv[key];
    }
  }
});
