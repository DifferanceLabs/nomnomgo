const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,readdirSync}=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const {processOne,interpret}=require('../server/learning/worker');
const {learningData}=require('../server/learning/validation');
let db, owner, member, sharedId, companion;
const query=async(sql,params=[]) => (await db.query(sql,params)).rows;
const call=async(fn,email,action,data={})=>(await query('select '+fn+'($1,false,$2,$3) r',[email,action,JSON.stringify(data)]))[0].r;
const a='organizer@example.invalid', b='member@example.invalid';
const sourceKey='outing-one';
const item={key:'stop',slot:'food',item:{id:'p1',title:'Example cafe',types:['cafe'],priceLevel:'$'}};
const record={id:sourceKey,learningVersion:1,owner:a,source:'later',stops:[],planType:'local_plan'};
let version=0;
async function save(stops,extra={}) {
 const result=await call('nng_alpha',a,'save',{key:'nomNomGoBetaPlansV1',version,value:JSON.stringify([{...record,...extra,stops}])});
 assert.ok(result.version,JSON.stringify(result)); version=result.version;
}
before(async()=>{
 db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create table users(email text primary key);create table apps(slug text primary key,status text);
 create table app_grants(user_email text references users,app_slug text references apps,role text,granted_by text,unique(user_email,app_slug));
 insert into apps values ('nomnomgo','active');insert into users values ('organizer@example.invalid'),('member@example.invalid');
 insert into app_grants select email,'nomnomgo','member',null from users;
 grant select,insert on users,app_grants to service_role;grant select on apps to service_role;`);
 for(const f of readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).sort()) await db.exec(readFileSync('supabase/migrations/'+f,'utf8'));
 await db.exec('set role service_role');
 owner=(await call('nng_alpha',a,'load')).user.id;member=(await call('nng_alpha',b,'load')).user.id;
});
after(async()=>db.close());
test('an empty draft is neutral; first saved selection commits once and captures a real replacement',async()=>{
 await save([]);
 assert.equal((await query('select * from nng_outings')).length,0);
 const people=await call('nng_learning',a,'learn.companion',{label:'Guest'});
 companion=people.people[0].id;
 record.starter={id:'family-outing',people:[companion,member],intent:'food'};
 await save([item]); await save([item]); await save([{...item,item:{id:'p2',title:'Cafe two'}}]);
 const rows=await query('select kind,evidence from nng_learning_events order by created_at');
 assert.deepEqual(rows.map(r=>r.kind),['plan-created','choices-updated']);
 assert.deepEqual(rows[0].evidence.people,[companion]); assert.equal(rows[0].evidence.actuals,null);
 assert.equal(rows[1].evidence.replaced[0].id,'p1');
});
test('publication retains identity; revoked and unrelated members have no learning access',async()=>{
 const details={dateStart:'2026-10-20',dateEnd:'2026-10-20',title:'Test',intent:'both',stops:[{id:'s',kind:'food',place:{provider:'manual',providerId:'p2',title:'Cafe two'}}]};
 assert.equal((await call('nng_learning',a,'learn.outing',{sourceKey})).sharedContext,null);
 const response=await call('nng_shared',a,'plan.create',{sourceKey,details});sharedId=response.plan.id;
 assert.equal((await query('select * from nng_outings')).length,1);
 assert.equal((await call('nng_learning',b,'learn.outing',{sharedId})).status,404);
 await call('nng_shared',a,'plan.invite',{planId:sharedId,email:b}); await call('nng_shared',b,'plan.get',{planId:sharedId});
 const sharedContext = { title: 'Test', dateStart: '2026-10-20', dateEnd: '2026-10-20', people: [a, b] };
 assert.deepEqual((await call('nng_learning',a,'learn.outing',{sourceKey})).sharedContext, sharedContext);
 assert.deepEqual((await call('nng_learning',b,'learn.outing',{sharedId})).sharedContext, sharedContext);
 const otherOwnersKey = await call('nng_learning',b,'learn.outing',{sourceKey});
 assert.equal(otherOwnersKey.status,404);
 assert.equal(otherOwnersKey.sharedContext,undefined);
 assert.equal((await call('nng_learning',b,'learn.complete',{sharedId})).status,403);
 assert.equal((await call('nng_learning',b,'learn.feedback',{sharedId,value:'more'})).status,409);
 await call('nng_learning',a,'learn.complete',{sharedId});await call('nng_learning',a,'learn.complete',{sharedId});
 assert.equal((await query("select id from nng_learning_events where kind='plan-completed'")).length,1);
 assert.deepEqual((await call('nng_learning',b,'learn.profile')).signals,[]);
 await call('nng_learning',b,'learn.feedback',{sharedId,value:'more'});
 await call('nng_learning',b,'learn.feedback',{sharedId,value:'more'});
 await call('nng_learning',b,'learn.feedback',{sharedId,value:'different'});
 const profile=await call('nng_learning',b,'learn.profile');
 assert.deepEqual(profile.signals.map(s=>s.kind),['different']);assert.deepEqual(profile.people,[]);assert.equal(profile.signals[0].starter,null);
 assert.ok(profile.signals[0].places.some(place=>place.id==='p2'));
 assert.ok(profile.signals[0].places.every(place=>Object.keys(place).every(key=>['id','types'].includes(key))));
 assert.ok(!(await call('nng_learning',a,'learn.profile')).signals.some(s=>s.kind==='different'));
 const fav=await call('nng_learning',b,'learn.feedback',{sharedId,value:'favorite',placeId:'p2'});
 assert.deepEqual(JSON.parse(fav.memory.value).favorites,['p2']);
 const again=await call('nng_learning',b,'learn.feedback',{sharedId,value:'favorite',placeId:'p2'});
 assert.equal(again.memory.version,fav.memory.version);
 assert.equal((await call('nng_learning',b,'learn.feedback',{sharedId,value:'favorite',placeId:'unknown'})).status,400);
 await db.query('delete from nng_shared_members where account_id=$1 and plan_id=$2',[member,sharedId]);
 assert.equal((await call('nng_learning',b,'learn.outing',{sharedId})).status,404);
});
test('worker claims reserve global and individual usage; leases fence stale responses',async()=>{
 const args=['2020-01-01',owner,1,1,3];
 const job=(await query('select nng_learning_claim($1,$2,$3,$4,$5) j',args))[0].j;
 assert.ok(job.event);assert.equal((await query('select nng_learning_claim($1,$2,$3,$4,$5) j',args))[0].j,null);
 const revision=async()=>(await query("select revision from nng_profile_revisions where actor_id=$1 order by revision",[owner])).map(r=>r.revision);
 const before=await revision();
 const finish=async lease=>(await query("select nng_learning_finish($1,$2,'success',$3,250,20,10,3) ok",[job.event,lease,'{"intent":"food"}']))[0].ok;
 assert.equal(await finish(member),false);assert.equal(await finish(job.lease),true);assert.equal(await finish(job.lease),false);
 assert.notDeepEqual(await revision(),before);
 assert.equal((await query("select has_table_privilege('authenticated','nng_learning_events','select') ok"))[0].ok,false);
 assert.equal((await query("select has_function_privilege('anon','nng_learning(text,boolean,text,jsonb)','execute') ok"))[0].ok,false);
});
test('missing keys, refusals, invalid model updates and outages leave deterministic evidence intact',async()=>{
 assert.equal((await processOne({},()=>assert.fail())).status,'disabled');
 const data={evidence:'e',stops:[{category:'food'}]};
 for(const response of [{status:'incomplete'},{status:'completed',output:[{content:[{type:'refusal'}]}]}, {status:'completed',output:[],output_text:'{"evidence":"other","intent":"food"}'}, {status:'completed',output:[],output_text:'{"evidence":"e","intent":"activity"}'}]) assert.equal(interpret(response,data),null);
 assert.deepEqual(interpret({status:'completed',output:[],output_text:'{"evidence":"e","intent":"food"}'},data),{intent:'food'});
 const dbMock=async fn=>fn.endsWith('claim') ? {event:'e',lease:'l',stops:[{category:'food',budget:'private raw text'}]} : true;
 const cfg={NNG_AI_ENABLED:'true',OPENAI_API_KEY:'test',OPENAI_MODEL:'test',NNG_AI_ACTIVE_FROM:'2026-01-01'};
 const result=await processOne(cfg,dbMock,()=>({responses:{create:async body=>{assert.equal(body.store,false);assert.ok(!body.input.includes('private raw text'));throw Object.assign(new Error('outage'),{status:503});}}}));
 assert.equal(result.status,'retry');
 assert.throws(()=>learningData('learn.complete',{sourceKey,actuals:{durationMinutes:-3}}));
});

test('publishing a configured empty draft captures starter context privately and only once',async()=>{
 const privateDraft={...record,id:'empty-then-shared',stops:[],planType:'trip_plan'};
 await save([],privateDraft);
 assert.equal((await query('select * from nng_outings where source_key=$1',[privateDraft.id])).length,0);
 const details={dateStart:'2026-12-20',dateEnd:'2026-12-21',intent:'food',title:'Weekend',stops:[]};
 const publish=async()=>call('nng_shared',a,'plan.create',{sourceKey:privateDraft.id,details});
 const published=await publish(); await publish();
 assert.equal(published.plan.starter,undefined);
 assert.ok(!JSON.stringify(published).includes(companion));
 const rows=await query('select e.evidence from nng_learning_events e join nng_outings o on o.id=e.outing_id where o.source_key=$1',[privateDraft.id]);
 assert.equal(rows.length,1);assert.equal(rows[0].evidence.context,'travel');
 assert.equal(rows[0].evidence.starter,'family-outing');assert.deepEqual(rows[0].evidence.people,[companion]);
});
test('removing all selected stops preserves the change and does not create a new outing',async()=>{
 const extra={id:'all-removed'};
 await save([item],extra);await save([],extra);
 const rows=await query('select kind,evidence from nng_learning_events e join nng_outings o on o.id=e.outing_id where o.source_key=$1 order by e.created_at',[extra.id]);
 assert.deepEqual(rows.map(r=>r.kind),['plan-created','choices-updated']);
 assert.deepEqual(rows[1].evidence.stops,[]);assert.deepEqual(rows[1].evidence.replaced.map(s=>s.id),['p1']);
});

test('venue review batches require a granted actor, deduplicate, share AI reservations and never record intent', async()=>{
 const places=JSON.stringify([{slot:'activity',id:'museum1'}]);
 const enqueue=async email=>(await query('select nng_review_enqueue($1,$2,3,30,null) j',[email,places]))[0].j;
 const count=async()=>(await query('select count(*)::int n from nng_learning_events'))[0].n;
 const initialCount=await count();
 const denied=await enqueue('absent@example.invalid');
 assert.ok(denied.error);
 const first=await enqueue(a);
 assert.equal(first.state,'ready');assert.equal((await enqueue(a)).id,first.id);
 const claim=async (id,cap)=>(await query("select nng_review_claim($1,'2020-01-01',null,$2,30) j",[id,cap]))[0].j;
 assert.equal(await claim(first.id,1),null); // A history job already spent the actor's first reservation.
 assert.equal((await claim(first.id,2)).id,first.id);
 assert.equal(await claim(first.id,3),null);
 const finish=async()=>(await query("select nng_review_finish($1,'done','[]',5,10,5) ok",[first.id]))[0].ok;
 assert.equal(await finish(),true);assert.equal(await finish(),false);assert.equal((await enqueue(a)).state,'done');
 const other=await enqueue(b);assert.notEqual(other.id,first.id);
 await query('update nng_accounts set enabled=false where id=$1',[member]);
 assert.equal(await claim(other.id,3),null);
 assert.equal((await query("select has_table_privilege('authenticated','nng_starter_reviews','select') ok"))[0].ok,false);
 assert.equal((await query("select has_function_privilege('anon','nng_review_enqueue(text,jsonb,int,int,uuid,boolean)','execute') ok"))[0].ok,false);
 const admin='operator@example.invalid';
 await query("select nng_alpha($1,true,'load','{}')",[admin]);
 assert.equal((await enqueue(admin)).status,403);
 const adminJob=(await query('select nng_review_enqueue($1,$2,3,30,null,true) j',[admin,places]))[0].j;
 assert.equal(await claim(adminJob.id,3),null);
 assert.equal((await query("select nng_review_claim($1,'2020-01-01',null,3,30,$2) j",[adminJob.id,[admin]]))[0].j.id,adminJob.id);
 assert.equal(await count(),initialCount);
});

test('cancellation and feedback on similarly named outings affect only the selected outing', async () => {
  const outings = [
    { key: 'context-lunch-1', title: 'Saturday lunch', date: '2026-12-05' },
    { key: 'context-lunch-2', title: 'Saturday lunches', date: '2026-12-12' },
  ];
  const [first, second] = await Promise.all(outings.map(async ({ key, title, date }) => {
    const result = await call('nng_shared', a, 'plan.create', {
      sourceKey: key, details: { title, dateStart: date, dateEnd: date, intent: 'food', stops: [] },
    });
    return result.plan;
  }));
  const read = (id) => call('nng_learning', a, 'learn.outing', { sharedId: id });
  const beforeSecond = await read(second.id);
  const canceled = await call('nng_shared', a, 'plan.cancel', { planId: first.id, revision: first.revision });
  assert.equal(canceled.plan.status, 'canceled');
  assert.deepEqual(await read(second.id), beforeSecond);
  const canceledState = await read(first.id);
  assert.equal(canceledState.canceled, true);
  assert.equal(canceledState.sharedContext.title, outings[0].title);

  const completed = await call('nng_learning', a, 'learn.complete', { sourceKey: outings[1].key });
  const feedback = await call('nng_learning', a, 'learn.feedback', { sourceKey: outings[1].key, value: 'different' });
  assert.equal(completed.completed, true);
  assert.deepEqual(feedback.sharedContext, { title: outings[1].title, dateStart: outings[1].date, dateEnd: outings[1].date, people: [a] });
  assert.equal((await read(second.id)).feedback, 'different');
  assert.deepEqual(await read(first.id), canceledState);
});
