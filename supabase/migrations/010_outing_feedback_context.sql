begin;

-- Keep admission, row locking, feedback and completion in the existing transaction.
alter function public.nng_learning(text, boolean, text, jsonb) rename to nng_learning_core;

create function public.nng_learning(p_email text, p_admin boolean, p_action text, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  result jsonb;
  shared_context jsonb;
begin
  result := public.nng_learning_core(p_email, p_admin, p_action, p_data);
  if result ? 'error' or p_action not in ('learn.outing', 'learn.complete', 'learn.feedback') then
    return result;
  end if;

  -- A personal source key can point to an outing that has since been published.
  -- Only its owner may resolve that key. Shared-ID reads require joined membership.
  select jsonb_strip_nulls(jsonb_build_object(
    'title', p.details->>'title', 'dateStart', p.details->>'dateStart', 'dateEnd', p.details->>'dateEnd',
    'timeWindow', p.details->>'timeWindow', 'firstArrival', p.details #>> '{stops,0,arrivalTime}',
    'people', (select jsonb_agg(m.email order by (m.account_id is not distinct from p.owner_id) desc, m.created_at, m.email)
               from public.nng_shared_members m where m.plan_id = p.id)
  )) into shared_context
  from public.nng_outings o
  join public.nng_shared_plans p on p.id = o.shared_id
  join public.nng_shared_members viewer on viewer.plan_id = p.id
  where viewer.email = lower(trim(p_email)) and viewer.account_id is not null
    and case when p_data ? 'sharedId' then o.shared_id::text = p_data->>'sharedId'
             else o.owner_id = viewer.account_id and o.source_key = p_data->>'sourceKey' end;

  return result || jsonb_build_object('sharedContext', shared_context);
end;
$$;

revoke all on function public.nng_learning(text, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.nng_learning(text, boolean, text, jsonb) to service_role;

commit;
