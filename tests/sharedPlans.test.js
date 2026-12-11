const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { readFileSync, readdirSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const auth = require('../api/_alphaAuth');
const handler = require('../api/account');
const { sharedData } = require('../api/_sharedValidation');
let db, plan, friendId;
const secret = 'local-shared-plan-test-secret';
const originalFetch = global.fetch;
const originalEnv = { ...process.env };
const errors = [];
const details = { title: 'Saturday lunch', intent: 'both', locationLabel: 'Downtown', dateStart: '2026-09-12', dateEnd: '2026-09-12', timeWindow: '12:00 America/Chicago', stops: [] };
async function rpc(fn, email, action, data = {}, admin = false) {
  return (await db.query(`select public.${fn}($1,$2,$3,$4) as result`, [email, admin, action, JSON.stringify(data)])).rows[0].result;
}
async function request(email, action, data = {}) {
  const result = { statusCode: 200, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ method: action ? 'POST' : 'GET', headers: { host: 'nng.example.com', origin: 'https://nng.example.com', 'content-type': 'application/json', cookie: `${auth.COOKIE_NAME}=${auth.createSessionToken(secret, {email})}` }, body: action ? { action, ...data } : undefined }, result);
  return result;
}
async function ok(email, action, data) {
  const result = await request(email, action, data);
  assert.equal(result.statusCode, 200, JSON.stringify({ body: result.body, errors }));
  return result.body;
}
before(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table public.users(email text primary key);
    create table public.apps(slug text primary key, status text not null);
    create table public.app_grants(user_email text references public.users(email), app_slug text references public.apps(slug), role text, granted_by text, unique(user_email,app_slug));
    insert into public.apps values ('nomnomgo','active');
    insert into public.users values ('owner@example.com'),('outsider@example.com');
    insert into public.app_grants values ('owner@example.com','nomnomgo','member',null),('outsider@example.com','nomnomgo','member',null);
    grant select, insert on public.users, public.app_grants to service_role; grant select on public.apps to service_role;`);
  for (const file of readdirSync('supabase/migrations').filter(file => file.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }
  process.env.DL_APP_LAUNCH_SECRET = secret;
  process.env.SUPABASE_URL = 'https://local-test.example.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test-key';
  process.env.NNG_ADMIN_EMAILS = 'owner@example.com';
  global.fetch = async (url, options) => {
    if (url.includes('/nng_shared_members?')) {
      const query = new URL(url).searchParams;
      const email = query.get('email').slice(3);
      const ids = query.get('plan_id').slice(4, -1).split(',');
      const rows = (await db.query(`select m.plan_id, jsonb_build_object('revision',p.revision,'status',p.status,'cancellation_reason',p.cancellation_reason,'details',p.details,'participants',
        (select jsonb_agg(jsonb_build_object('account_id',other.account_id,'email',other.email,'rsvp',other.rsvp,'joined_at',other.joined_at)) from public.nng_shared_members other where other.plan_id=p.id)) as plan
        from public.nng_shared_members m join public.nng_shared_plans p on p.id=m.plan_id where m.email=$1 and m.plan_id=any($2::uuid[])`, [email, ids])).rows;
      return {ok:true,json:async()=>rows};
    }
    const args = JSON.parse(options.body);
    try {
      const handlerName = new URL(url).pathname.split('/').at(-1);
      assert.ok(['nng_shared', 'nng_learning', 'nng_alpha'].includes(handlerName));
      const result = await rpc(handlerName, args.p_email, args.p_action, args.p_data, args.p_admin);
      return { ok: true, json: async () => result };
    } catch (error) { errors.push(error.message); throw error; }
  };
  await ok('owner@example.com'); await ok('outsider@example.com');
});
after(async () => {
  global.fetch = originalFetch;
  for (const key of ['DL_APP_LAUNCH_SECRET','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','NNG_ADMIN_EMAILS']) {
    if (originalEnv[key] === undefined) delete process.env[key]; else process.env[key] = originalEnv[key];
  }
  await db.close();
});

test('shared creation is idempotent, server-owned and independent from personal saves', async () => {
  plan = (await ok('owner@example.com', 'plan.create', { sourceKey: 'draft-1', details, ownerId: 'forged' })).plan;
  assert.equal(plan.title, details.title);
  assert.equal(plan.participants[0].role, 'owner');
  assert.equal(plan.participants[0].rsvp, 'going');
  assert.equal((await ok('owner@example.com','plan.list')).plans[0].itineraryTiming, undefined);
  assert.equal((await ok('owner@example.com', 'plan.create', { sourceKey: 'draft-1', details })).plan.id, plan.id);
  assert.equal((await db.query('select * from public.nng_shared_plans')).rows.length, 1);
  assert.equal((await request('outsider@example.com','plan.get',{planId:plan.id})).statusCode, 404);
  assert.equal((await ok('outsider@example.com','plan.list')).plans.length, 0);
});
test('plan invitation grants alpha, survives fresh account load, and appears in the invitee plan list', async () => {
  plan = (await ok('owner@example.com','plan.invite',{planId:plan.id,email:'Friend@Example.com'})).plan;
  assert.equal(plan.participants[1].joined, false);
  friendId = (await ok('friend@example.com')).user.id;
  assert.equal((await ok('friend@example.com','plan.list')).plans[0].id, plan.id);
  plan = (await ok('friend@example.com','plan.get',{planId:plan.id})).plan;
  assert.equal(plan.participants.find((p) => p.userId === friendId).joined, true);
});
test('RSVP changes propagate between accounts and cannot write another member response', async () => {
  const staleRevision = plan.revision;
  const result = await ok('friend@example.com','plan.rsvp',{planId:plan.id,rsvp:'maybe',email:'owner@example.com',userId:plan.ownerId});
  assert.equal(result.plan.participants.find((p) => p.userId === friendId).rsvp, 'maybe');
  plan = (await ok('owner@example.com','plan.get',{planId:plan.id})).plan;
  assert.equal(plan.participants.find((p) => p.role === 'owner').rsvp, 'going');
  assert.equal(plan.participants.find((p) => p.userId === friendId).rsvp, 'maybe');
  const organizerList = (await ok('owner@example.com','plan.list')).plans;
  assert.equal(organizerList[0].participants.find((p) => p.userId === friendId).rsvp, 'maybe');
  assert.equal((await ok('outsider@example.com','plan.list')).plans.length, 0);
  assert.ok(plan.revision > staleRevision);
  assert.equal((await ok('friend@example.com','plan.rsvp',{planId:plan.id,rsvp:'maybe'})).plan.revision, plan.revision);
  await Promise.all([
    ok('friend@example.com','plan.rsvp',{planId:plan.id,rsvp:'going'}),
    ok('owner@example.com','plan.rsvp',{planId:plan.id,rsvp:'maybe'}),
  ]);
  plan = (await ok('owner@example.com','plan.get',{planId:plan.id})).plan;
  assert.equal(plan.participants.find((p) => p.userId === friendId).rsvp, 'going');
  assert.equal(plan.participants.find((p) => p.role === 'owner').rsvp, 'maybe');
});
let suggestionId;
test('participants suggest and cast only their own idempotent votes; organizer builds the shared itinerary', async () => {
  suggestionId = randomUUID();
  const body = {planId:plan.id,suggestionId,slot:'food',place:{title:'Taco spot',provider:'manual'}};
  plan = (await ok('friend@example.com','plan.suggest',body)).plan;
  await ok('friend@example.com','plan.suggest',body);
  assert.equal(plan.suggestions.length,1);
  assert.equal(plan.suggestions[0].createdBy,friendId);
  plan = (await ok('friend@example.com','plan.vote',{planId:plan.id,suggestionId,voted:true,email:'owner@example.com'})).plan;
  assert.equal(plan.suggestions[0].votes[0].userId,friendId);
  plan = (await ok('friend@example.com','plan.vote',{planId:plan.id,suggestionId,voted:true})).plan;
  assert.equal(plan.suggestions[0].votes.length,1);
  assert.equal((await request('friend@example.com','plan.pick',{planId:plan.id,suggestionId,revision:plan.revision})).statusCode,403);
  plan = (await ok('owner@example.com','plan.pick',{planId:plan.id,suggestionId,revision:plan.revision})).plan;
  assert.equal(plan.stops[0].place.title,'Taco spot');
  assert.equal(plan.stops[0].planId,plan.id);
});
test('stale owner edits fail, participants cannot lock, and locking freezes edits but still accepts RSVPs', async () => {
  assert.equal((await request('owner@example.com','plan.update',{planId:plan.id,revision:1,details:{...details,title:'Stale'}})).statusCode,409);
  assert.equal((await request('friend@example.com','plan.lock',{planId:plan.id,revision:plan.revision})).statusCode,403);
  plan = (await ok('owner@example.com','plan.lock',{planId:plan.id,revision:plan.revision})).plan;
  assert.equal(plan.status,'locked');
  assert.equal((await request('friend@example.com','plan.vote',{planId:plan.id,suggestionId,voted:false})).statusCode,409);
  assert.equal((await request('friend@example.com','plan.suggest',{planId:plan.id,suggestionId:randomUUID(),slot:'food',place:{title:'Other',provider:'manual'}})).statusCode,409);
  plan = (await ok('friend@example.com','plan.rsvp',{planId:plan.id,rsvp:'cant_make_it'})).plan;
  assert.equal(plan.participants.find((p) => p.userId === friendId).rsvp,'cant_make_it');
  assert.equal((await ok('owner@example.com','plan.get',{planId:plan.id})).plan.status,'locked');
});
test('members can invite existing alpha users without duplicate global invitations', async () => {
  plan = (await ok('friend@example.com','plan.invite',{planId:plan.id,email:'outsider@example.com'})).plan;
  assert.equal(plan.participants.length,3);
  assert.equal((await ok('outsider@example.com','plan.get',{planId:plan.id})).plan.id,plan.id);
  assert.equal((await db.query('select * from public.nng_invitations')).rows.length,1);
  plan = (await ok('owner@example.com','plan.get',{planId:plan.id})).plan;
});
test('owner can reopen, edit, reorder and remove stops without changing members or votes', async () => {
  plan = (await ok('owner@example.com','plan.reopen',{planId:plan.id,revision:plan.revision})).plan;
  plan = (await ok('owner@example.com','plan.update',{planId:plan.id,revision:plan.revision,details:{...details,title:'Lunch together',stops:[],participants:[],status:'locked'}})).plan;
  assert.equal(plan.title,'Lunch together'); assert.equal(plan.stops.length,1); assert.equal(plan.participants.length,3); assert.equal(plan.status,'planning');
  const secondId = randomUUID();
  plan = (await ok('owner@example.com','plan.suggest',{planId:plan.id,suggestionId:secondId,slot:'activity',place:{title:'Park',provider:'manual'}})).plan;
  plan = (await ok('owner@example.com','plan.pick',{planId:plan.id,suggestionId:secondId,revision:plan.revision})).plan;
  plan = (await ok('owner@example.com','plan.moveStop',{planId:plan.id,stopId:secondId,direction:-1,revision:plan.revision})).plan;
  assert.equal(plan.stops[0].place.title,'Park'); assert.equal(plan.stops[0].position,0);
  plan = (await ok('owner@example.com','plan.removeStop',{planId:plan.id,stopId:secondId,revision:plan.revision})).plan;
  assert.equal(plan.stops[0].place.title,'Taco spot');
});
test('removing a member revokes read and mutation access and removes their votes, without revoking other apps', async () => {
  plan = (await ok('owner@example.com','plan.removeMember',{planId:plan.id,email:'friend@example.com',revision:plan.revision})).plan;
  assert.equal(plan.participants.length,2); assert.equal(plan.suggestions[0].votes.length,0);
  assert.equal((await request('friend@example.com','plan.get',{planId:plan.id})).statusCode,404);
  assert.equal((await request('friend@example.com','plan.rsvp',{planId:plan.id,rsvp:'going'})).statusCode,404);
  assert.equal((await ok('friend@example.com','plan.list')).plans.length,0);
  assert.ok((await ok('friend@example.com')).user);
});
test('admin metrics count actual shared records, and API/database roles cannot bypass permissions', async () => {
  const metrics = await ok('owner@example.com','plan.metrics');
  assert.equal(metrics.sharedPlans,1); assert.equal(metrics.planInvitations,2); assert.ok(metrics.rsvpChanges >= 3);
  assert.equal((await request('outsider@example.com','plan.metrics',{isAdmin:true})).statusCode,403);
  for (const role of ['anon','authenticated']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query('select public.nng_shared_view($1)',[plan.id]), /permission denied/);
    await assert.rejects(db.query("select public.nng_shared('owner@example.com',true,'plan.metrics')"), /permission denied/);
    await assert.rejects(db.query('select * from public.nng_shared_members'), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  assert.ok((await rpc('nng_shared','owner@example.com','plan.get',{planId:plan.id},true)).plan);
  await db.exec('reset role');
});
test('shared input validation drops ownership fields and rejects invalid dates, URLs and RSVP values', () => {
  assert.throws(() => sharedData('plan.create',{sourceKey:'x',details:{...details,dateStart:'2026-02-30'}}));
  assert.throws(() => sharedData('plan.rsvp',{planId:plan.id,rsvp:'admin'}));
  assert.throws(() => sharedData('plan.suggest',{planId:plan.id,suggestionId:randomUUID(),slot:'food',place:{title:'x',provider:'manual',sourceUrl:'javascript:alert(1)'}}));
  assert.deepEqual(Object.keys(sharedData('plan.rsvp',{planId:plan.id,rsvp:'going',email:'fake@example.com',userId:'fake'})).sort(),['planId','rsvp']);
});

test('revoked alpha access cannot be restored by a member forging an admin-target flag', async () => {
  await db.exec("delete from public.app_grants where user_email = 'outsider@example.com'");
  assert.equal((await request('outsider@example.com','plan.get',{planId:plan.id})).statusCode,403);
  assert.equal((await request('owner@example.com','invite',{email:'outsider@example.com',targetAdmin:true})).statusCode,409);
});

test('a participant can invite the configured operator even when the DL operator uses its admin bypass', async () => {
  const own = (await ok('friend@example.com','plan.create',{sourceKey:'friend-plan',details})).plan;
  await db.exec("delete from public.app_grants where user_email = 'owner@example.com'");
  const invited = (await ok('friend@example.com','plan.invite',{planId:own.id,email:'owner@example.com'})).plan;
  assert.equal(invited.participants.length,2);
  assert.equal((await ok('owner@example.com','plan.get',{planId:own.id})).plan.id,own.id);
});

test('full itinerary saves preserve IDs and shared membership, reject stale edits, and enforce owner and lock rules', async () => {
  let shared = (await ok('owner@example.com', 'plan.create', { sourceKey: 'full-editor-test', details })).plan;
  shared = (await ok('owner@example.com', 'plan.invite', { planId: shared.id, email: 'friend@example.com' })).plan;
  const edit = { ...details, title: 'Full editor plan', dateStart: '2026-10-08', dateEnd: '2026-10-08', timeWindow: '4:00 PM - 7:00 PM', stops: [
    { id: 'food-stable', kind: 'food', place: { provider: 'manual', title: 'Dinner' }, durationMinutes: 75, travelMode: 'car', arrivalTime: '4:20 PM' },
    { id: 'activity-stable', kind: 'activity', place: { provider: 'manual', title: 'Escape room' }, durationMinutes: 90, travelMode: 'walk', arrivalTime: '5:50 PM' },
  ] };
  const save = { planId: shared.id, revision: shared.revision, replaceItinerary: true, details: edit };
  assert.equal((await request('friend@example.com', 'plan.update', save)).statusCode, 403);
  save.revision = (await ok('owner@example.com', 'plan.get', { planId: shared.id })).plan.revision;
  shared = (await ok('owner@example.com', 'plan.update', save)).plan;
  assert.deepEqual(shared.stops.map((stop) => stop.id), ['food-stable', 'activity-stable']);
  assert.equal(shared.stops[1].kind, 'activity');
  assert.equal(shared.stops[1].durationMinutes, 90);
  assert.equal(shared.stops[1].travelMode, 'walk');
  assert.equal(shared.participants.length, 2);
  assert.equal(shared.dateStart, '2026-10-08');
  assert.equal((await request('owner@example.com', 'plan.update', save)).statusCode, 409);
  assert.equal((await ok('friend@example.com', 'plan.get', { planId: shared.id })).plan.stops[0].arrivalTime, '4:20 PM');
  assert.equal((await request('owner@example.com', 'plan.update', { ...save, revision: shared.revision, details: { ...edit, stops: [edit.stops[0], edit.stops[0]] } })).statusCode, 400);
  const shorterFinalStop = { ...edit.stops[1], durationMinutes: 45 };
  shared = (await ok('owner@example.com', 'plan.update', {
    ...save, revision: shared.revision, details: { ...edit, stops: [edit.stops[0], shorterFinalStop] },
  })).plan;
  shared = (await ok('owner@example.com', 'plan.lock', { planId: shared.id, revision: shared.revision })).plan;
  for (const email of ['owner@example.com', 'friend@example.com']) {
    const summary = (await ok(email, 'plan.list')).plans.find(row => row.id === shared.id);
    assert.equal(summary.status, 'locked');
    assert.equal(summary.timeWindow, edit.timeWindow);
    assert.deepEqual(summary.itineraryTiming, [
      { arrivalTime: '4:20 PM', durationMinutes: 75 },
      { arrivalTime: '5:50 PM', durationMinutes: 45 },
    ]);
    assert.equal(summary.stops, undefined);
  }
  assert.equal((await request('owner@example.com', 'plan.update', { ...save, revision: shared.revision })).statusCode, 409);
});

test('only the organizer cancels a current revision; readers retain the plan, participants, votes and RSVP', async () => {
  const owner = 'cancel-owner@example.com', member = 'cancel-member@example.com';
  const unrelated = 'cancel-unrelated@example.com';
  for (const email of [owner, member, unrelated]) {
    await db.query('insert into users(email) values($1)', [email]);
    await db.query("insert into app_grants values($1,'nomnomgo','member',null)", [email]);
    await ok(email);
  }
  const sourceKey = 'outing-with-rsvp';
  const shared = (await ok(owner, 'plan.create', { sourceKey, details })).plan;
  const planId = shared.id;
  await ok(owner, 'plan.invite', { planId, email: member });
  await ok(member, 'plan.get', { planId });
  await ok(member, 'plan.rsvp', { planId, rsvp: 'going' });
  const suggestionId = randomUUID();
  await ok(member, 'plan.suggest', { planId, suggestionId, slot: 'food', place: { title: 'Lunch', provider:'manual' } });
  await ok(member, 'plan.vote', { planId, suggestionId, voted: true });
  const ranked = (await ok(owner, 'plan.get', { planId })).plan;
  const picked = (await ok(owner, 'plan.pick', { planId, suggestionId, revision: ranked.revision })).plan;
  const locked = (await ok(owner, 'plan.lock', { planId, revision: picked.revision })).plan;
  const command = { planId, revision: locked.revision, cancellationReason: '  Weather changed  ' };
  assert.equal((await request(member, 'plan.cancel', command)).statusCode, 403);
  assert.equal((await request(unrelated, 'plan.cancel', command)).statusCode, 404);
  assert.equal((await request(owner, 'plan.cancel', { ...command, revision: picked.revision })).statusCode, 409);
  assert.equal((await request(owner, 'plan.cancel', { ...command, revision: undefined })).statusCode, 400);
  assert.equal((await request(owner, 'plan.cancel', { ...command, cancellationReason: 'x'.repeat(301) })).statusCode, 400);
  const signals = async () => (await db.query(`select count(*) as total from nng_learning_events e
    join nng_outings o on o.id=e.outing_id where o.shared_id=$1`, [planId])).rows[0].total;
  const before = await signals();
  const canceled = (await ok(owner, 'plan.cancel', command)).plan;
  assert.equal(canceled.status, 'canceled');
  assert.equal(canceled.cancellationReason, 'Weather changed');
  assert.equal(canceled.revision, locked.revision + 1);
  assert.deepEqual(canceled.participants, locked.participants);
  assert.deepEqual(canceled.suggestions, locked.suggestions);
  assert.deepEqual(canceled.stops, locked.stops);
  assert.deepEqual((await ok(owner, 'plan.cancel', command)).plan, canceled);
  assert.equal((await request(owner, 'plan.cancel', { ...command, cancellationReason: 'Different reason' })).statusCode, 409);
  assert.equal((await request(member, 'plan.cancel', command)).statusCode, 403);
  assert.deepEqual((await ok(member, 'plan.get', { planId })).plan, canceled);
  const summary = (await ok(member, 'plan.list')).plans.find(row => row.id === planId);
  assert.equal(summary.status, 'canceled');
  assert.equal(summary.cancellationReason, 'Weather changed');
  assert.deepEqual(summary.participants, canceled.participants);
  const terminal = {planId, revision:canceled.revision};
  for (const [action, data] of [
    ['plan.reopen', terminal], ['plan.lock', terminal], ['plan.update', {...terminal, details}],
    ['plan.invite', {planId,email:'extra@example.com'}], ['plan.rsvp', {planId,rsvp:'maybe'}],
    ['plan.vote', {planId,suggestionId,voted:false}], ['plan.removeMember', {...terminal,email:member}],
    ['plan.suggest', {planId,suggestionId:randomUUID(),slot:'food',place:{provider:'manual',title:'Dinner'}}],
    ['plan.pick', {...terminal,suggestionId}], ['plan.removeStop', {...terminal,stopId:suggestionId}],
    ['plan.moveStop', {...terminal,stopId:suggestionId,direction:1}],
  ]) assert.equal((await request(owner, action, data)).statusCode, 409, action);
  for (const ref of [{sharedId:planId}, {sourceKey}]) {
    const outing = await ok(owner, 'learn.outing', ref);
    assert.equal(outing.completed, false);
    assert.equal(outing.canceled, true);
    assert.equal((await request(owner, 'learn.complete', ref)).statusCode, 409);
    assert.equal((await request(owner, 'learn.feedback', {...ref,value:'more'})).statusCode, 409);
  }
  assert.equal(await signals(), before);
  const audit = await db.query("select count(*)::int as count from nng_shared_events where plan_id=$1 and kind='plan.cancel'", [planId]);
  assert.equal(audit.rows[0].count, 1);
});

test('planning can be canceled without a reason; completion and cancellation cannot both succeed', async () => {
  const owner = 'owner@example.com';
  const active = (await ok(owner, 'plan.create', { sourceKey:'no-reason', details })).plan;
  const canceled = (await ok(owner, 'plan.cancel', { planId:active.id, revision:active.revision })).plan;
  assert.equal(canceled.status, 'canceled');
  assert.equal(canceled.cancellationReason, null);
  const finished = (await ok(owner, 'plan.create', { sourceKey:'completed-before-cancel', details })).plan;
  assert.equal((await ok(owner, 'learn.complete', {sourceKey:'completed-before-cancel'})).completed, true);
  const reloaded = (await ok(owner, 'plan.get', {planId:finished.id})).plan;
  assert.equal(reloaded.outingCompleted, true);
  assert.equal((await request(owner, 'plan.cancel', {planId:finished.id,revision:reloaded.revision})).statusCode, 409);
  const pending = (await ok(owner, 'plan.create', { sourceKey:'simultaneous-terminal-actions', details })).plan;
  const result = await Promise.all([
    request(owner, 'learn.complete', {sharedId:pending.id}),
    request(owner, 'plan.cancel', {planId:pending.id, revision:pending.revision}),
  ]);
  assert.deepEqual(result.map(r=>r.statusCode).sort(), [200,409]);
  const persisted = (await ok(owner, 'plan.get', {planId:pending.id})).plan;
  assert.notEqual(persisted.status==='canceled', persisted.outingCompleted);
});
