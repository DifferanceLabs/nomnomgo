// Temporary federation adapter. Only this server module and the alpha SQL
// adapter know about Differance Labs grants. Never send service credentials to clients.
const { createHash } = require('node:crypto');

// Only changes to the outing itself should bring a dismissed Home card back.
// Ignore revisions, RSVPs, invitations, votes and refreshed provider metadata.
function homePlanUpdateKey(details = {}, status) {
  const stops = (details.stops || []).map((stop) => [stop.kind, stop.position,
    stop.place?.provider, stop.place?.providerId, stop.place?.title, stop.place?.address,
    stop.place?.latitude, stop.place?.longitude, stop.travelMode, stop.arrivalTime, stop.durationMinutes]);
  return createHash('sha256').update(JSON.stringify([
    details.title, details.intent, details.locationLabel, details.dateStart,
    details.dateEnd || details.dateStart, details.timeWindow || '', status, stops,
  ])).digest('hex');
}

function itineraryTiming(stops) {
  if (!Array.isArray(stops) || !stops.length) return undefined;
  return stops.map(stop => ({
    arrivalTime: typeof stop.arrivalTime === 'string' ? stop.arrivalTime : undefined,
    durationMinutes: Number.isFinite(stop.durationMinutes) ? stop.durationMinutes : undefined,
  }));
}

async function accountRpc(args) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw Object.assign(new Error('Account storage is not configured.'), { status: 503 });
  const rpc = args.p_action.startsWith('learn.') ? 'nng_learning' : args.p_action.startsWith('friend.') ? 'nng_friends' : args.p_action.startsWith('plan.') ? 'nng_shared' : 'nng_alpha';
  const response = await fetch(`${base.replace(/\/$/, '')}/rest/v1/rpc/${rpc}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Object.assign(new Error('Account storage is unavailable. Please try again.'), { status: 503 });
  const result = await response.json();
  if (args.p_action !== 'plan.list' || result.error || !result.plans?.length) return result;
  // The RPC above rechecks account admission and rate limits. This second read
  // scopes BOTH the outer membership and returned plan IDs to the verified actor.
  // Never fetch the member table globally with the service credential.
  const query = new URLSearchParams({
    select: 'plan_id,plan:nng_shared_plans!inner(revision,locked_version,status,cancellation_reason,details,participants:nng_shared_members(account_id,email,rsvp,joined_at,seen_version))',
    email: `eq.${args.p_email}`,
    plan_id: `in.(${result.plans.map((plan) => plan.id).join(',')})`,
  });
  const membershipResponse = await fetch(`${base.replace(/\/$/, '')}/rest/v1/nng_shared_members?${query}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(12000),
  });
  if (!membershipResponse.ok) throw new Error('Shared responses could not be refreshed.');
  const memberships = await membershipResponse.json();
  const byId = new Map(memberships.map((row) => [row.plan_id, row.plan]));
  result.plans = result.plans.filter((plan) => byId.has(plan.id)).map((plan) => {
    const latest = byId.get(plan.id);
    const isOrganizer = latest.participants.some((member) => member.email === args.p_email && member.account_id === plan.ownerId);
    const participants = latest.participants.map((member) => ({
      userId: member.account_id || `pending:${member.email}`, displayName: member.email,
      role: member.account_id === plan.ownerId ? 'owner' : 'participant',
      rsvp: member.rsvp, joined: !!member.joined_at,
      ...(isOrganizer || member.email === args.p_email ? { seenVersion: member.seen_version } : {}),
    }));
    const details = latest.details || {};
    return { ...plan, title: details.title ?? plan.title, locationLabel: details.locationLabel ?? plan.locationLabel,
      dateStart: details.dateStart ?? plan.dateStart, dateEnd: details.dateEnd || details.dateStart || plan.dateStart,
      timeWindow: details.timeWindow, itineraryTiming: itineraryTiming(details.stops), status: latest.status ?? plan.status,
      cancellationReason: latest.cancellation_reason ?? plan.cancellationReason ?? null, lockedVersion: latest.locked_version,
      homeUpdateKey: homePlanUpdateKey(details, latest.status ?? plan.status), revision: latest.revision, participants,
      rsvp: participants.find((member) => member.displayName === args.p_email)?.rsvp };
  });
  return result;
}

function accountAdminEmails(env = process.env) {
  return (env.NNG_ADMIN_EMAILS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
}
function isAccountAdmin(email) {
  return accountAdminEmails().includes(email);
}

module.exports = { accountRpc, isAccountAdmin, accountAdminEmails, homePlanUpdateKey };
