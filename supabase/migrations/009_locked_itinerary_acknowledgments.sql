begin;

alter table public.nng_shared_plans add column locked_version integer not null default 0 check (locked_version >= 0);
alter table public.nng_shared_members add column seen_version integer check (seen_version > 0);
-- Existing locked itineraries start at version 1. Membership and RSVP are not evidence of having seen it.
update public.nng_shared_plans set locked_version = 1 where status = 'locked';

create function public.nng_advance_locked_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.locked_version := old.locked_version + 1;
  return new;
end;
$$;
revoke all on function public.nng_advance_locked_version() from public, anon, authenticated;
grant execute on function public.nng_advance_locked_version() to service_role;
create trigger nng_advance_locked_version before update of status on public.nng_shared_plans
  for each row when (new.status = 'locked' and old.status is distinct from new.status)
  execute function public.nng_advance_locked_version();

create or replace function public.nng_shared_view(p_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select p.details || jsonb_build_object(
    'id', p.id, 'ownerId', p.owner_id, 'status', p.status, 'revision', p.revision,
    'cancellationReason', p.cancellation_reason, 'lockedVersion', p.locked_version,
    'outingCompleted', exists(select 1 from public.nng_outings o where o.shared_id = p.id and o.completed_at is not null),
    'createdAt', p.created_at, 'updatedAt', p.updated_at,
    'stops', coalesce((select jsonb_agg(value || jsonb_build_object('planId', p.id) order by ordinality)
      from jsonb_array_elements(p.details->'stops') with ordinality s(value, ordinality)), '[]'::jsonb),
    'participants', coalesce((select jsonb_agg(jsonb_build_object(
      'userId', coalesce(m.account_id::text, 'pending:' || m.email), 'displayName', m.email,
      'role', case when m.account_id = p.owner_id then 'owner' else 'participant' end,
      'rsvp', m.rsvp, 'joined', m.joined_at is not null, 'seenVersion', m.seen_version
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

-- The internal shared view feeds old and new RPC paths. Filter the entire plan response
-- at their common boundary, including an RSVP or any other mutation made by an invitee.
create function public.nng_visible_shared_receipts(result jsonb, viewer_email text) returns jsonb
language sql immutable security invoker set search_path = '' as $$
  select case when not (result ? 'plan') or exists(
    select 1 from jsonb_array_elements(result #> '{plan,participants}') person
    where person->>'displayName' = viewer_email and person->>'userId' = result #>> '{plan,ownerId}'
  ) then result else jsonb_set(result, '{plan,participants}', (
    select coalesce(jsonb_agg(case when person->>'displayName' = viewer_email
      then person else person - 'seenVersion' end order by position), '[]'::jsonb)
    from jsonb_array_elements(result #> '{plan,participants}') with ordinality members(person, position)
  )) end;
$$;
revoke all on function public.nng_visible_shared_receipts(jsonb, text) from public, anon, authenticated;
grant execute on function public.nng_visible_shared_receipts(jsonb, text) to service_role;

alter function public.nng_shared(text, boolean, text, jsonb) rename to nng_shared_core;
create function public.nng_shared(p_email text, p_admin boolean, p_action text, p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  result jsonb;
  plan_id_arg uuid;
  owner_id_arg uuid;
  version_arg integer;
begin
  p_email := lower(trim(p_email));
  if p_action <> 'plan.acknowledge' then
    return public.nng_visible_shared_receipts(public.nng_shared_core(p_email, p_admin, p_action, p_data), p_email);
  end if;

  -- plan.get verifies admission, joins only the verified member, and holds the plan row lock
  -- until this transaction completes. Reopen, relock and member removal take the same lock.
  result := public.nng_shared_core(p_email, p_admin, 'plan.get', p_data);
  if result ? 'error' then return result; end if;
  if result #>> '{plan,status}' <> 'locked'
    or result #>> '{plan,lockedVersion}' is distinct from (p_data->>'lockedVersion') then
    return jsonb_build_object('error', 'The itinerary changed. Review the latest locked version before acknowledging it.', 'status', 409);
  end if;
  plan_id_arg := (result #>> '{plan,id}')::uuid;
  owner_id_arg := (result #>> '{plan,ownerId}')::uuid;
  version_arg := (result #>> '{plan,lockedVersion}')::integer;
  if exists(select 1 from public.nng_shared_members where plan_id = plan_id_arg and email = p_email and account_id = owner_id_arg) then
    return jsonb_build_object('error', 'Only invitees acknowledge the organizer''s itinerary.', 'status', 403);
  end if;
  update public.nng_shared_members set seen_version = version_arg
    where plan_id = plan_id_arg and email = p_email and joined_at is not null and account_id <> owner_id_arg
      and seen_version is distinct from version_arg;
  if found then
    update public.nng_shared_plans set revision = revision + 1 where id = plan_id_arg;
    result := jsonb_build_object('plan', public.nng_shared_view(plan_id_arg));
  end if;
  return public.nng_visible_shared_receipts(result, p_email);
end;
$$;
revoke all on function public.nng_shared(text, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.nng_shared(text, boolean, text, jsonb) to service_role;
commit;
