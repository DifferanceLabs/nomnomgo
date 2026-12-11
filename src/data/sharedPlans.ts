import { accountRequest, type SharedOutingContext } from './accountStorage';
import type { Plan, PlanParticipant, PlanStop } from '../domain/plan';
import { inferItineraryStopKind, itineraryTimeEstimate, scheduleFromFirstArrival, type StopTiming } from '../domain/itinerary';

export type SharedPlan = Omit<Plan, 'participants'> & {
  revision: number;
  lockedVersion?: number;
  outingCompleted?: boolean;
  participants: (PlanParticipant & { joined: boolean; seenVersion?: number | null })[];
};
export type SharedPlanDraft = Pick<Plan, 'title' | 'intent' | 'locationLabel' | 'dateStart' | 'dateEnd' | 'timeWindow' | 'stops'>;
export type SharedPlanSummary = Pick<SharedPlan, 'id' | 'title' | 'status' | 'cancellationReason' | 'dateStart' | 'locationLabel' | 'ownerId'> & { dateEnd?: string; timeWindow?: string; itineraryTiming?: StopTiming[]; rsvp?: string; revision?: number; homeUpdateKey?: string; participants?: SharedPlan['participants'] };

export function sharedPlanStopKind(plan: Pick<Plan, 'intent' | 'suggestions'>, stop: PlanStop) {
  if (stop.kind && stop.kind !== 'activity') return stop.kind;
  const suggestion = plan.suggestions.find((item) => item.id === stop.id);
  // Early shared plans omitted stop categories; reopening could then save the
  // generic activity fallback. Recover food from its original slot or a clear
  // dining title, without turning food-related activities into restaurant stops.
  const title = stop.place.title;
  const diningTitle = /\b(food|restaurant|diner|pizzeria|taqueria|bistro|grill|cafe|coffee|bakery|dessert)\b/i.test(title) &&
    !/\b(museum|tour|class|workshop|festival|escape|arcade|bowling)\b/i.test(title);
  const slot = suggestion?.slot || (/^(food|activity)-/.exec(stop.id)?.[1] as 'food' | 'activity' | undefined) ||
    (stop.place.provider !== 'ticketmaster' && diningTitle ? 'food' : stop.kind === 'activity' ? 'activity' : plan.intent === 'food' ? 'food' : 'activity');
  return inferItineraryStopKind({ slot, title });
}

export function sharedPlanSchedule(plan: {
  dateStart: string; dateEnd?: string; timeWindow?: string;
  stops?: readonly StopTiming[]; itineraryTiming?: readonly StopTiming[];
}) {
  const stops = plan.stops ?? plan.itineraryTiming ?? [];
  const { dateStart, dateEnd } = scheduleFromFirstArrival({
    ...plan, dateEnd: plan.dateEnd || plan.dateStart, firstArrival: stops[0]?.arrivalTime,
  });
  const { startTime, finishTime } = itineraryTimeEstimate(stops);
  const timeLabel = [startTime && `Starts ${startTime}`, finishTime && `Est. finish ${finishTime}`].filter(Boolean).join(' · ') || undefined;
  const window = plan.timeWindow?.trim();
  return { dateStart, dateEnd, startTime, finishTime, timeLabel, planningWindowLabel: window ? `Planning window ${window}` : undefined };
}

export function planDateRangeLabel(start: string, end = start) {
  const label = (key: string) => {
    const [year, month, day] = key.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : key;
  };
  return start === end ? label(start) : `${label(start)} – ${label(end)}`;
}

export function formatSharedOutingContext(context: SharedOutingContext, viewerEmail?: string) {
  const dates = scheduleFromFirstArrival({ ...context, dateEnd: context.dateEnd || context.dateStart });
  const people = context.people.map(name => name === viewerEmail ? 'You' : name);
  return {
    title: context.title,
    dateLabel: planDateRangeLabel(dates.dateStart, dates.dateEnd),
    groupLabel: people.length === 1 && people[0] === 'You' ? 'Just you' : people.join(', ') || 'Group unavailable',
  };
}

export function sharedOutingActionContext(plan: SharedPlan, viewerEmail?: string) {
  return formatSharedOutingContext({
    title: plan.title, dateStart: plan.dateStart, dateEnd: plan.dateEnd, timeWindow: plan.timeWindow,
    firstArrival: plan.stops[0]?.arrivalTime, people: plan.participants.map(person => person.displayName),
  }, viewerEmail);
}

export function sharedPlanningWindowForSave(
  saved: Pick<SharedPlan, 'stops' | 'dateStart' | 'dateEnd' | 'timeWindow'>,
  edited: Pick<SharedPlan, 'dateStart' | 'dateEnd' | 'timeWindow'>,
) {
  const original = scheduleFromFirstArrival({ ...saved, firstArrival: saved.stops[0]?.arrivalTime });
  if (edited.timeWindow !== original.timeWindow) return edited;
  // The picker uses the first arrival's date. A legacy window can start the night before.
  const offset = Date.parse(saved.dateStart) - Date.parse(original.dateStart);
  const windowDate = (key: string) => offset ? new Date(Date.parse(key) + offset).toISOString().slice(0, 10) : key;
  return { dateStart: windowDate(edited.dateStart), dateEnd: windowDate(edited.dateEnd), timeWindow: saved.timeWindow };
}

// Keep today's and ongoing multi-day plans in Future until their final date ends.
export function groupPlansByDate<T extends { dateStart: string; dateEnd?: string }>(plans: readonly T[], now = new Date()) {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const past = (plan: T) => (plan.dateEnd || plan.dateStart) < today;
  return {
    future: plans.filter((plan) => !past(plan)).sort((a, b) => a.dateStart.localeCompare(b.dateStart)),
    past: plans.filter(past).sort((a, b) => (b.dateEnd || b.dateStart).localeCompare(a.dateEnd || a.dateStart)),
  };
}

export function sharedItinerarySignature(plan: SharedPlan) {
  return JSON.stringify([plan.title, plan.intent, plan.locationLabel, plan.dateStart, plan.dateEnd, plan.timeWindow, plan.stops]);
}

export function sharedPlanDraftError(draft: SharedPlanDraft): string {
  if (!draft.title.trim() || !draft.locationLabel.trim()) return 'Add a plan name and meeting place.';
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!validDate(draft.dateStart) || !validDate(draft.dateEnd) || draft.dateEnd < draft.dateStart) return 'Choose valid dates, with the end on or after the start.';
  return '';
}

export const sharedRsvpLabel = (value?: string) => ({ going: 'Going', maybe: 'Maybe', cant_make_it: 'Not going' }[value || ''] || 'Awaiting reply');
export function itineraryAcknowledgmentLabel(lockedVersion: number, seenVersion?: number | null) {
  if (seenVersion === lockedVersion) return `Seen version ${lockedVersion}`;
  if (seenVersion) return `Seen version ${seenVersion} · Awaiting version ${lockedVersion}`;
  return 'Awaiting acknowledgment';
}
export function sharedRsvpSummary(participants?: { rsvp?: string | null }[]) {
  if (!participants) return 'Open plan to see participant responses';
  const count = (value: string) => participants.filter((member) => member.rsvp === value).length;
  return `${count('going')} Going · ${count('maybe')} Maybe · ${count('cant_make_it')} Not going · ${participants.filter((member) => !member.rsvp).length} Awaiting reply`;
}
export function changedSharedRsvps(previous: Pick<SharedPlanSummary, 'id' | 'participants'> | null, next: Pick<SharedPlanSummary, 'id' | 'participants'>, viewerId: string) {
  if (previous?.id !== next.id || !previous.participants || !next.participants) return [];
  return next.participants.filter((person) => person.userId !== viewerId && person.rsvp &&
    previous.participants!.some((before) => before.displayName === person.displayName && before.rsvp !== person.rsvp))
    .map((person) => `${person.displayName}: ${sharedRsvpLabel(person.rsvp)}`);
}

export async function createSharedPlan(sourceKey: string, details: SharedPlanDraft) {
  return (await accountRequest<{ plan: SharedPlan }>({ action: 'plan.create', sourceKey, details })).plan;
}
export async function getSharedPlan(planId: string) {
  return (await accountRequest<{ plan: SharedPlan }>({ action: 'plan.get', planId })).plan;
}
export async function listSharedPlans() {
  return (await accountRequest<{ plans: SharedPlanSummary[] }>({ action: 'plan.list' })).plans;
}
export async function changeSharedPlan(plan: SharedPlan, action: string, data: Record<string, unknown> = {}) {
  return (await accountRequest<{ plan: SharedPlan }>({ ...data, action, planId: plan.id, revision: plan.revision })).plan;
}

// RSVP/invitation changes advance the revision too. Refresh those safely without
// replacing another organizer's itinerary edits. Reopen is an idempotent action.
export async function changeSharedItinerary(plan: SharedPlan, action: 'plan.update' | 'plan.lock' | 'plan.reopen', data: Record<string, unknown> = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const latest = await getSharedPlan(plan.id);
    if (latest.status === 'canceled') {
      throw Object.assign(new Error('The organizer canceled this outing.'), { status: 409, latestPlan: latest });
    }
    if (action === 'plan.reopen' && latest.status === 'planning') return latest;
    if (action !== 'plan.reopen' && (sharedItinerarySignature(latest) !== sharedItinerarySignature(plan) || latest.status !== plan.status)) {
      throw Object.assign(new Error('The itinerary changed on another device. Review the latest plan before saving.'), { status: 409, latestPlan: latest });
    }
    try { return await changeSharedPlan(latest, action, data); }
    catch (error) { if ((error as { status?: number }).status !== 409 || attempt) throw error; }
  }
  throw new Error('The plan is busy. Please try again.');
}

export function planIdFromUrl() {
  if (typeof window === 'undefined') return null;
  const id = new URLSearchParams(window.location.search).get('plan');
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}
export function sharedPlanUrl(id: string) {
  return typeof window !== 'undefined' ? `${window.location.origin}/?plan=${encodeURIComponent(id)}` : '';
}

// A late poll must never replace a more recent mutation response.
export function newerSharedPlan(current: SharedPlan | null, incoming: SharedPlan) {
  return current?.id === incoming.id && current.revision > incoming.revision ? current : incoming;
}
