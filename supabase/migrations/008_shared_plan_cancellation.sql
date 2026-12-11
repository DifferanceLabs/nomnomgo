-- Preserve existing plans and distinguish a group cancellation from any member's RSVP.
begin;
alter table public.nng_shared_plans drop constraint nng_shared_plans_status_check;
alter table public.nng_shared_plans add constraint nng_shared_plans_status_check
  check (status in ('planning', 'locked', 'canceled'));
alter table public.nng_shared_plans add column cancellation_reason text
  check (cancellation_reason is null or (status = 'canceled' and length(cancellation_reason) between 1 and 300));

create or replace function public.nng_shared_view(p_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select p.details || jsonb_build_object(
    'id', p.id, 'ownerId', p.owner_id, 'status', p.status, 'revision', p.revision,
    'cancellationReason', p.cancellation_reason,
    'outingCompleted', exists(select 1 from public.nng_outings o where o.shared_id = p.id and o.completed_at is not null),
    'createdAt', p.created_at, 'updatedAt', p.updated_at,
    'stops', coalesce((select jsonb_agg(value || jsonb_build_object('planId', p.id) order by ordinality)
      from jsonb_array_elements(p.details->'stops') with ordinality s(value, ordinality)), '[]'::jsonb),
    'participants', coalesce((select jsonb_agg(jsonb_build_object(
      'userId', coalesce(m.account_id::text, 'pending:' || m.email), 'displayName', m.email,
      'role', case when m.account_id = p.owner_id then 'owner' else 'participant' end,
      'rsvp', m.rsvp, 'joined', m.joined_at is not null
    ) order by m.created_at, m.email) from public.nng_shared_members m where m.plan_id = p.id), '[]'::jsonb),
    'suggestions', coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id, 'planId', s.plan_id, 'slot', s.slot, 'place', s.place,
      'createdBy', s.author_id, 'createdAt', s.created_at,
      'votes', coalesce((select jsonb_agg(jsonb_build_object('suggestionId', v.suggestion_id, 'userId', m.account_id, 'createdAt', v.created_at))
        from public.nng_shared_votes v join public.nng_shared_members m on m.plan_id = v.plan_id and m.email = v.email
        where v.suggestion_id = s.id), '[]'::jsonb)
    ) order by s.created_at, s.id) from public.nng_shared_suggestions s where s.plan_id = p.id), '[]'::jsonb)
  ) from public.nng_shared_plans p where p.id = p_id;
$$;

create or replace function public.nng_shared(p_email text, p_admin boolean, p_action text, p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  identity jsonb;
  actor_id uuid;
  plan public.nng_shared_plans;
  suggestion public.nng_shared_suggestions;
  target text;
  response jsonb;
  stops jsonb;
  pos integer;
  other_pos integer;
  current_stop jsonb;
  other_stop jsonb;
  reason text;
  finished_at timestamptz;
begin
  p_email := lower(trim(p_email));
  -- Keep the same lock order as alpha admission: global admission, account, plan.
  if p_action = 'plan.invite' then perform pg_advisory_xact_lock(773091, 1); end if;
  identity := public.nng_alpha(p_email, p_admin, 'touch', '{}'::jsonb);
  if identity ? 'error' then return identity; end if;
  actor_id := (identity->>'id')::uuid;

  if p_action = 'plan.metrics' then
    if not p_admin then return jsonb_build_object('error', 'Admin access required.', 'status', 403); end if;
    return jsonb_build_object(
      'sharedPlans', (select count(*) from public.nng_shared_plans),
      'lockedPlans', (select count(*) from public.nng_shared_plans where status = 'locked'),
      'memberships', (select count(*) from public.nng_shared_members),
      'rsvps', (select count(*) from public.nng_shared_members where rsvp is not null),
      'suggestions', (select count(*) from public.nng_shared_suggestions),
      'votes', (select count(*) from public.nng_shared_votes),
      'rsvpChanges', (select count(*) from public.nng_shared_events where kind = 'plan.rsvp'),
      'planInvitations', (select count(*) from public.nng_shared_events where kind = 'plan.invite')
    );
  end if;
  if p_action = 'plan.list' then
    return jsonb_build_object('plans', coalesce((select jsonb_agg(row_data order by updated_at desc) from (
      select jsonb_build_object('id', p.id, 'title', p.details->>'title', 'status', p.status,
        'dateStart', p.details->>'dateStart', 'locationLabel', p.details->>'locationLabel',
        'cancellationReason', p.cancellation_reason,
        'ownerId', p.owner_id, 'rsvp', m.rsvp) row_data, p.updated_at
      from public.nng_shared_plans p join public.nng_shared_members m on m.plan_id = p.id
      where m.email = p_email order by p.updated_at desc limit 200
    ) summaries), '[]'::jsonb));
  end if;
  if p_action = 'plan.create' then
    select * into plan from public.nng_shared_plans where owner_id = actor_id and source_key = p_data->>'sourceKey';
    if plan.id is not null then return jsonb_build_object('plan', public.nng_shared_view(plan.id)); end if;
    if (select count(*) from public.nng_shared_plans where owner_id = actor_id) >= 100 then
      return jsonb_build_object('error', 'Alpha currently supports 100 shared plans per organizer.', 'status', 429);
    end if;
    insert into public.nng_shared_plans(owner_id, source_key, details) values(actor_id, p_data->>'sourceKey', p_data->'details') returning * into plan;
    insert into public.nng_shared_members(plan_id, email, account_id, invited_by, rsvp, joined_at)
      values(plan.id, p_email, actor_id, actor_id, 'going', now());
    insert into public.nng_shared_events(plan_id, actor_id, kind) values(plan.id, actor_id, p_action);
    return jsonb_build_object('plan', public.nng_shared_view(plan.id));
  end if;

  -- A plan ID never grants access; every read and write requires membership.
  select p.* into plan from public.nng_shared_plans p
    join public.nng_shared_members m on m.plan_id = p.id
    where p.id = (p_data->>'planId')::uuid and m.email = p_email for update of p;
  if plan.id is null then return jsonb_build_object('error', 'This plan is unavailable. Ask the organizer to invite your Google account.', 'status', 404); end if;
  if p_action = 'plan.cancel' then
    if plan.owner_id <> actor_id then
      return jsonb_build_object('error', 'Only the organizer can cancel the plan.', 'status', 403);
    end if;
    reason := nullif(trim(p_data->>'cancellationReason'), '');
    if length(reason) > 300 then
      return jsonb_build_object('error', 'Keep the cancellation reason to 300 characters.', 'status', 400);
    end if;
    if plan.status = 'canceled' then
      -- A lost reply can be retried with the pre-cancellation revision.
      if plan.cancellation_reason is not distinct from reason
        and (p_data->>'revision')::integer in (plan.revision, plan.revision - 1) then
        return jsonb_build_object('plan', public.nng_shared_view(plan.id));
      end if;
      return jsonb_build_object('error', 'This plan has already been canceled.', 'status', 409);
    end if;
    if plan.revision is distinct from (p_data->>'revision')::integer then
      return jsonb_build_object('error', 'The plan changed. Review the latest version and try again.', 'status', 409);
    end if;
    -- Completion and feedback lock this same outing, including access by private source key.
    select o.completed_at into finished_at from public.nng_outings o where o.shared_id = plan.id for update;
    if not found then
      return jsonb_build_object('error', 'The linked outing is unavailable. Please reload the plan.', 'status', 409);
    end if;
    if finished_at is not null then
      return jsonb_build_object('error', 'A completed outing cannot be canceled.', 'status', 409);
    end if;
    update public.nng_shared_plans set status = 'canceled', cancellation_reason = reason,
      revision = revision + 1, updated_at = now() where id = plan.id;
    insert into public.nng_shared_events(plan_id, actor_id, kind) values(plan.id, actor_id, p_action);
    return jsonb_build_object('plan', public.nng_shared_view(plan.id));
  end if;
  if plan.status = 'canceled' then
    if p_action = 'plan.get' then return jsonb_build_object('plan', public.nng_shared_view(plan.id)); end if;
    return jsonb_build_object('error', 'This plan was canceled and is read-only.', 'status', 409);
  end if;
  if exists(select 1 from public.nng_shared_members where plan_id = plan.id and email = p_email and (joined_at is null or account_id is distinct from actor_id)) then
    update public.nng_shared_members set account_id = actor_id, joined_at = coalesce(joined_at, now()) where plan_id = plan.id and email = p_email;
    update public.nng_shared_plans set revision = revision + 1 where id = plan.id returning * into plan;
  end if;
  if p_action = 'plan.get' then return jsonb_build_object('plan', public.nng_shared_view(plan.id)); end if;

  if p_action in ('plan.update', 'plan.lock', 'plan.reopen', 'plan.pick', 'plan.removeStop', 'plan.moveStop', 'plan.removeMember') and plan.owner_id <> actor_id then
    return jsonb_build_object('error', 'Only the organizer can change this part of the plan.', 'status', 403);
  end if;
  if p_action in ('plan.update', 'plan.lock', 'plan.reopen', 'plan.pick', 'plan.removeStop', 'plan.moveStop', 'plan.removeMember')
    and plan.revision <> (p_data->>'revision')::integer then
    return jsonb_build_object('error', 'The plan changed. Review the latest version and try again.', 'status', 409);
  end if;
  if plan.status = 'locked' and p_action in ('plan.update', 'plan.suggest', 'plan.vote', 'plan.pick', 'plan.removeStop', 'plan.moveStop') then
    return jsonb_build_object('error', 'The plan is locked. The organizer can reopen it. RSVPs are still available.', 'status', 409);
  end if;

  if p_action = 'plan.rsvp' then
    if exists(select 1 from public.nng_shared_members where plan_id = plan.id and email = p_email and rsvp = p_data->>'rsvp') then
      return jsonb_build_object('plan', public.nng_shared_view(plan.id));
    end if;
    update public.nng_shared_members set rsvp = p_data->>'rsvp' where plan_id = plan.id and email = p_email;
  elsif p_action = 'plan.invite' then
    target := lower(trim(p_data->>'email'));
    if exists(select 1 from public.nng_shared_members where plan_id = plan.id and email = target) then
      return jsonb_build_object('plan', public.nng_shared_view(plan.id));
    end if;
    if (select count(*) from public.nng_shared_members where plan_id = plan.id) >= 30
      or (select count(*) from public.nng_shared_members where invited_by = actor_id and email <> p_email and created_at > now() - interval '24 hours') >= 30 then
      return jsonb_build_object('error', 'Alpha allows 30 people per plan and 30 plan invitations per day.', 'status', 429);
    end if;
    if not (exists(select 1 from public.app_grants where user_email = target and app_slug = 'nomnomgo')
      and (exists(select 1 from public.nng_accounts where email = target) or exists(select 1 from public.nng_invitations where invitee_email = target))) then
      response := public.nng_alpha(p_email, p_admin, 'invite', jsonb_build_object('email', target, 'targetAdmin', coalesce((p_data->>'targetAdmin')::boolean, false)));
      if response ? 'error' then return response; end if;
    end if;
    insert into public.nng_shared_members(plan_id, email, account_id, invited_by)
      values(plan.id, target, (select id from public.nng_accounts where email = target), actor_id);
  elsif p_action = 'plan.suggest' then
    if (select count(*) from public.nng_shared_suggestions where plan_id = plan.id) >= 100 then
      return jsonb_build_object('error', 'This plan has reached the alpha suggestion limit.', 'status', 429);
    end if;
    select * into suggestion from public.nng_shared_suggestions where id = (p_data->>'suggestionId')::uuid;
    if suggestion.id is not null then
      if suggestion.plan_id = plan.id and suggestion.author_id = actor_id then return jsonb_build_object('plan', public.nng_shared_view(plan.id)); end if;
      return jsonb_build_object('error', 'Please retry with a new suggestion.', 'status', 409);
    end if;
    insert into public.nng_shared_suggestions(id, plan_id, author_id, slot, place)
      values((p_data->>'suggestionId')::uuid, plan.id, actor_id, p_data->>'slot', p_data->'place');
  elsif p_action in ('plan.vote', 'plan.pick') then
    select * into suggestion from public.nng_shared_suggestions where id = (p_data->>'suggestionId')::uuid and plan_id = plan.id;
    if suggestion.id is null then return jsonb_build_object('error', 'Suggestion not found.', 'status', 404); end if;
    if p_action = 'plan.vote' then
      if exists(select 1 from public.nng_shared_votes where suggestion_id = suggestion.id and email = p_email) = (p_data->>'voted')::boolean then
        return jsonb_build_object('plan', public.nng_shared_view(plan.id));
      end if;
      if (p_data->>'voted')::boolean then
        insert into public.nng_shared_votes(plan_id, suggestion_id, email) values(plan.id, suggestion.id, p_email) on conflict do nothing;
      else delete from public.nng_shared_votes where suggestion_id = suggestion.id and email = p_email;
      end if;
    else
      stops := plan.details->'stops';
      if not exists(select 1 from jsonb_array_elements(stops) stop where stop->>'id' = suggestion.id::text) then
        if jsonb_array_length(stops) >= 30 then return jsonb_build_object('error', 'A shared itinerary can have up to 30 stops.', 'status', 429); end if;
        stops := stops || jsonb_build_array(jsonb_build_object('id', suggestion.id, 'planId', plan.id, 'position', jsonb_array_length(stops), 'place', suggestion.place));
        update public.nng_shared_plans set details = jsonb_set(details, '{stops}', stops) where id = plan.id;
      end if;
    end if;
  elsif p_action = 'plan.update' then
    update public.nng_shared_plans set details = details || (p_data->'details') where id = plan.id;
  elsif p_action in ('plan.removeStop', 'plan.moveStop') then
    stops := plan.details->'stops';
    select ordinality::integer - 1 into pos from jsonb_array_elements(stops) with ordinality s(value, ordinality) where value->>'id' = p_data->>'stopId';
    if pos is null then return jsonb_build_object('error', 'Stop not found.', 'status', 404); end if;
    if p_action = 'plan.removeStop' then stops := stops - pos;
    else
      other_pos := pos + (p_data->>'direction')::integer;
      if other_pos < 0 or other_pos >= jsonb_array_length(stops) then return jsonb_build_object('error', 'That stop cannot move further.', 'status', 400); end if;
      current_stop := stops->pos; other_stop := stops->other_pos;
      stops := jsonb_set(jsonb_set(stops, array[pos::text], other_stop), array[other_pos::text], current_stop);
    end if;
    select coalesce(jsonb_agg(value || jsonb_build_object('position', ordinality - 1) order by ordinality), '[]'::jsonb) into stops
      from jsonb_array_elements(stops) with ordinality s(value, ordinality);
    update public.nng_shared_plans set details = jsonb_set(details, '{stops}', stops) where id = plan.id;
  elsif p_action = 'plan.removeMember' then
    target := p_data->>'email';
    if target = p_email then return jsonb_build_object('error', 'The organizer cannot be removed.', 'status', 400); end if;
    delete from public.nng_shared_members where plan_id = plan.id and email = target;
  elsif p_action = 'plan.lock' then
    if jsonb_array_length(plan.details->'stops') = 0 then return jsonb_build_object('error', 'Add a stop before locking the plan.', 'status', 400); end if;
    update public.nng_shared_plans set status = 'locked' where id = plan.id;
  elsif p_action = 'plan.reopen' then
    update public.nng_shared_plans set status = 'planning' where id = plan.id;
  else return jsonb_build_object('error', 'Unknown plan action.', 'status', 400);
  end if;
  update public.nng_shared_plans set revision = revision + 1, updated_at = now() where id = plan.id;
  insert into public.nng_shared_events(plan_id, actor_id, kind) values(plan.id, actor_id, p_action);
  return jsonb_build_object('plan', public.nng_shared_view(plan.id));
end;
$$;

create or replace function public.nng_learning(p_email text,p_admin boolean,p_action text,p_data jsonb)
returns jsonb language plpgsql set search_path=public as $$
declare identity jsonb; actor uuid; outing nng_outings; snap jsonb; val text; spot jsonb;
 mem jsonb; memversion bigint; fav text; prior text; people jsonb; now_at timestamptz:=clock_timestamp();
 canceled boolean := false;
begin
 identity:=nng_alpha(p_email,p_admin,'touch','{}'); if identity ? 'error' then return identity; end if;
 actor:=(identity->>'id')::uuid;
 if p_action='learn.companion' then
   val:=trim(p_data->>'label');
   if val is null or length(val) not between 1 and 60 then return jsonb_build_object('error','Choose a short companion name.','status',400); end if;
   if (select count(*) from nng_companions where owner_id=actor)>=60 then return jsonb_build_object('error','Companion limit reached.','status',409); end if;
   insert into nng_companions(owner_id,label) values(actor,val) on conflict do nothing;
 end if;
 if p_action in ('learn.profile','learn.companion') then
   return jsonb_build_object('people',coalesce((select jsonb_agg(p order by p->>'label') from (
     select jsonb_build_object('id',id,'label',label) p from nng_companions where owner_id=actor
     union all select jsonb_build_object('id',a.id,'label',a.email) from nng_friendships f join nng_accounts a
     on a.id=case when f.account_low=actor then f.account_high else f.account_low end
     where actor in(f.account_low,f.account_high) and f.removed_at is null and a.enabled) t),'[]'),
   'signals',coalesce((select jsonb_agg(signal) from (select jsonb_build_object('starter',evidence->'starter','people',evidence->'people',
     'intent',evidence->'intent','context',evidence->'context','kind',kind,'scope',scope,'at',created_at,
     'categories',(select jsonb_agg(s->>'category') from jsonb_array_elements(evidence->'stops') s),
     'places',(select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',s->>'id','types',s->'types')) order by n),'[]'::jsonb)
       from jsonb_array_elements(evidence->'stops') with ordinality st(s,n) where n<=40 and s->>'id' is not null),
     'interpretation',interpretation) signal from nng_learning_profiles where actor_id=actor order by created_at desc limit 400) t),'[]'),
   'favoriteCategories',coalesce((select jsonb_agg(c.value->>'slot') from nng_account_state st
     cross join lateral jsonb_each(case when jsonb_typeof(st.value::jsonb->'favoriteCards')='object' then st.value::jsonb->'favoriteCards' else '{}' end) c
     where st.account_id=actor and st.key='thingsNearbyGooglePlacesMemoryV1' and st.value::jsonb->'favorites' ? c.key),'[]'));
 end if;
 if p_data ? 'sharedId' then
   select o.* into outing from nng_outings o join nng_shared_members m on m.plan_id=o.shared_id
     where o.shared_id::text=p_data->>'sharedId' and m.account_id=actor and m.email=lower(trim(p_email)) for update of o;
 else
   select * into outing from nng_outings where owner_id=actor and source_key=p_data->>'sourceKey' for update;
 end if;
 if outing.id is null then return jsonb_build_object('error','This saved outing is unavailable.','status',404); end if;
 snap:=outing.snapshot;
 if outing.shared_id is not null then
   -- The outing row is already locked. Cancellation checks completion under that same lock.
   select p.status = 'canceled' into canceled from nng_shared_plans p where p.id = outing.shared_id;
   if canceled and p_action in ('learn.complete','learn.feedback') then
     return jsonb_build_object('error','This outing was canceled and is read-only.','status',409);
   end if;
   select coalesce(jsonb_agg(id order by id),'[]') into people from (
     select account_id::text as id from nng_shared_members where plan_id=outing.shared_id and account_id is not null and account_id<>actor and joined_at is not null
     union select value from jsonb_array_elements_text(snap->'people') where actor=outing.owner_id) t;
   snap:=jsonb_set(snap,'{people}',people)||jsonb_build_object('participantIds',(select jsonb_agg(account_id order by account_id) from nng_shared_members where plan_id=outing.shared_id and account_id is not null));
 end if;
 if actor<>outing.owner_id then
   snap:=snap||jsonb_build_object('people','[]'::jsonb,'starter',null,'intent',null);
 end if;
 if p_action='learn.complete' then
   if actor<>outing.owner_id then return jsonb_build_object('error','Only the organizer can complete the outing.','status',403); end if;
   if outing.completed_at is null then
     update nng_outings set completed_at=now_at where id=outing.id returning * into outing;
     perform nng_learn_emit(outing.id,actor,'plan-completed','completed',snap||jsonb_build_object('actuals',p_data->'actuals'),'organizer');
   end if;
 elsif p_action='learn.feedback' then
   if outing.completed_at is null then return jsonb_build_object('error','Complete the outing first.','status',409); end if;
   val:=p_data->>'value';
   if val in ('more','different') then
     perform nng_learn_emit(outing.id,actor,val,'feedback',snap,'self-report');
   elsif val='favorite' then
     fav:=p_data->>'placeId';
     select s into spot from jsonb_array_elements(snap->'stops') s where s->>'id'=fav;
     if spot is null then return jsonb_build_object('error','Choose a saved stop.','status',400); end if;
     select value::jsonb,version into mem,memversion from nng_account_state where account_id=actor and key='thingsNearbyGooglePlacesMemoryV1';
     mem:=coalesce(mem,'{}'); memversion:=coalesce(memversion,0);
     if not coalesce(mem->'favorites','[]') ? fav then
       mem:=mem||jsonb_build_object('favorites',jsonb_build_array(fav)||coalesce(mem->'favorites','[]'),
        'favoriteCards',coalesce(mem->'favoriteCards','{}')||jsonb_build_object(fav,jsonb_build_object('slot',case when spot->>'category' in ('food','dessert') then 'food' else 'activity' end,
         'card',jsonb_build_object('id',fav,'title',spot->>'title','subtitle','','types',spot->'types','priceLevel',spot->'budgetEstimate'))));
       insert into nng_account_state(account_id,key,value,version) values(actor,'thingsNearbyGooglePlacesMemoryV1',mem::text,memversion+1)
       on conflict(account_id,key) do update set value=excluded.value,version=excluded.version,updated_at=now() returning version into memversion;
     end if;
     perform nng_learn_emit(outing.id,actor,'favorite','favorite:'||fav,snap||jsonb_build_object('stops',jsonb_build_array(spot)),'self-report');
   else return jsonb_build_object('error','Unknown feedback.','status',400); end if;
 elsif p_action<>'learn.outing' then return jsonb_build_object('error','Unknown action.','status',400); end if;
 select kind into prior from nng_learning_events where outing_id=outing.id and actor_id=actor and slot='feedback' and active;
 return jsonb_build_object('completed',outing.completed_at is not null,'canceled',canceled,'owner',actor=outing.owner_id,'feedback',prior,
 'stops',(select coalesce(jsonb_agg(jsonb_build_object('id',s->>'id','title',s->>'title',
 'favorite',coalesce((select value::jsonb->'favorites' ? (s->>'id') from nng_account_state where account_id=actor and key='thingsNearbyGooglePlacesMemoryV1'),false))),'[]') from jsonb_array_elements(snap->'stops') s),
 'memory',case when mem is not null then jsonb_build_object('value',mem::text,'version',memversion) end);
end $$;

commit;
