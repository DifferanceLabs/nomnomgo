export type ItineraryStopKind = 'food' | 'activity' | 'dessert' | 'idea';

type SavedSnapshot = {
  id: string;
  outingKey?: string;
  source: 'saved' | 'shared';
  status?: 'draft' | 'locked';
};

export function savedOutingKey(snapshot: Pick<SavedSnapshot, 'outingKey' | 'id'>): string {
  return snapshot.outingKey || snapshot.id;
}

export function isPersonalPlanSaved<T extends SavedSnapshot>(
  snapshots: readonly T[],
  active: { savedPlanId?: string; status?: 'draft' | 'locked' },
  contentMatches: (snapshot: T) => boolean,
): boolean {
  return snapshots.some((snapshot) =>
    snapshot.source === 'saved' &&
    (snapshot.status ?? 'draft') === (active.status ?? 'draft') &&
    (snapshot.id === active.savedPlanId || contentMatches(snapshot)),
  );
}

export const DURATION_STEP_MINUTES = 15;
export const MIN_STOP_DURATION_MINUTES = 15;

export function driveMinutesForMiles(miles: number) {
  if (miles <= 1) return Math.max(5, Math.round(miles * 8 + 3));
  if (miles <= 5) return Math.round(miles * 3 + 5);
  if (miles <= 15) return Math.round(miles * 2 + 6);
  return Math.round(miles * 1.35 + 7);
}

export function pairingDistancePenalty(miles: number) {
  if (!Number.isFinite(miles)) return 8;
  if (miles <= 3) return -8;
  if (miles <= 8) return 0;
  return miles <= 15 ? 18 : 40;
}

export const DEFAULT_STOP_DURATION_MINUTES = {
  coffee: 30,
  dessert: 30,
  food: 75,
  activity: 75,
  activityShort: 60,
  activityLong: 90,
  idea: 60,
} as const;

type StopKindInput = {
  explicitKind?: ItineraryStopKind;
  slot: 'food' | 'activity';
  title?: string;
  types?: string[];
  manual?: boolean;
};

type StopDurationInput = StopKindInput & {
  providerDurationMinutes?: number;
  eventStartMs?: number;
  eventEndMs?: number;
};

export type ItineraryTimelineInput = {
  durationMinutes: number;
  travelMinutes: number;
  overlapsPreviousArrival?: boolean;
};

export type ItineraryTimelineStop = {
  arrivalMinutes: number;
  durationMinutes: number;
  finishMinutes: number;
  travelMinutes: number;
};

const DESSERT_TERMS = [
  'bakery',
  'coffee',
  'cafe',
  'dessert',
  'donut',
  'ice cream',
  'ice_cream',
  'pastry',
  'sweet',
];

const LONG_ACTIVITY_TERMS = [
  'amusement',
  'arcade',
  'bowling',
  'escape room',
  'escape_room',
  'live music',
];

const SHORT_ACTIVITY_TERMS = [
  'gallery',
  'museum',
  'park',
  'shopping',
  'tourist attraction',
  'tourist_attraction',
];

function searchableStopText(title = '', types: string[] = []) {
  return `${title} ${types.join(' ')}`.trim().toLowerCase();
}

function includesAny(value: string, terms: string[]) {
  return terms.some((term) => value.includes(term));
}

export function inferItineraryStopKind({
  explicitKind,
  slot,
  title,
  types,
  manual,
}: StopKindInput): ItineraryStopKind {
  if (explicitKind) return explicitKind;
  if (manual) return 'idea';
  if (slot === 'activity') return 'activity';
  return includesAny(searchableStopText(title, types), DESSERT_TERMS) ? 'dessert' : 'food';
}

export function defaultItineraryStopDurationMinutes(input: StopDurationInput) {
  if (
    typeof input.providerDurationMinutes === 'number' &&
    Number.isFinite(input.providerDurationMinutes) &&
    input.providerDurationMinutes > 0
  ) {
    return snapStopDurationMinutes(input.providerDurationMinutes);
  }

  if (
    typeof input.eventStartMs === 'number' &&
    typeof input.eventEndMs === 'number' &&
    Number.isFinite(input.eventStartMs) &&
    Number.isFinite(input.eventEndMs) &&
    input.eventEndMs > input.eventStartMs
  ) {
    return snapStopDurationMinutes((input.eventEndMs - input.eventStartMs) / 60_000);
  }

  const searchable = searchableStopText(input.title, input.types);
  const kind = inferItineraryStopKind(input);
  if (kind === 'dessert') return DEFAULT_STOP_DURATION_MINUTES.dessert;
  if (kind === 'food') {
    return includesAny(searchable, DESSERT_TERMS)
      ? DEFAULT_STOP_DURATION_MINUTES.coffee
      : DEFAULT_STOP_DURATION_MINUTES.food;
  }
  if (kind === 'idea') return DEFAULT_STOP_DURATION_MINUTES.idea;

  if (includesAny(searchable, LONG_ACTIVITY_TERMS)) return DEFAULT_STOP_DURATION_MINUTES.activityLong;
  if (includesAny(searchable, SHORT_ACTIVITY_TERMS)) return DEFAULT_STOP_DURATION_MINUTES.activityShort;
  return DEFAULT_STOP_DURATION_MINUTES.activity;
}

export function snapStopDurationMinutes(value: number) {
  const safeValue = Number.isFinite(value) ? value : MIN_STOP_DURATION_MINUTES;
  return Math.max(
    MIN_STOP_DURATION_MINUTES,
    Math.round(safeValue / DURATION_STEP_MINUTES) * DURATION_STEP_MINUTES,
  );
}

export function adjustStopDurationMinutes(value: number, direction: -1 | 1) {
  if (direction === -1 && isValidStopDuration(value) && value <= MIN_STOP_DURATION_MINUTES) return value;
  const steps = (isValidStopDuration(value) ? value : MIN_STOP_DURATION_MINUTES) / DURATION_STEP_MINUTES;
  const nextStep = direction === 1 ? Math.floor(steps) + 1 : Math.ceil(steps) - 1;
  return Math.max(MIN_STOP_DURATION_MINUTES, nextStep * DURATION_STEP_MINUTES);
}

export function isValidStopDuration(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0;
}

export function travelBetweenRecordedStops(before: number, arrival: number, duration: number) {
  const clockGap = (arrival - before + 1440) % 1440;
  if (duration < 1440 || clockGap === 0) return Math.max(0, clockGap - duration);
  // A clock without a date wraps during a multi-day stay. Count only the
  // remaining leg, allowing for the recorded arrival's one-minute resolution.
  const gap = clockGap - (duration % 1440);
  return gap < -0.5 ? gap + 1440 : Math.max(0, gap);
}

export function calculateItineraryTimeline(inputs: readonly ItineraryTimelineInput[]) {
  let elapsedMinutes = 0;
  let previousArrivalMinutes: number | undefined;

  const stops: ItineraryTimelineStop[] = inputs.map((input, index) => {
    const travelMinutes = Number.isFinite(input.travelMinutes) ? Math.max(0, input.travelMinutes) : 0;
    const durationMinutes = isValidStopDuration(input.durationMinutes) ? input.durationMinutes : MIN_STOP_DURATION_MINUTES;
    const arrivalMinutes = input.overlapsPreviousArrival && previousArrivalMinutes !== undefined
      ? previousArrivalMinutes
      : index === 0 ? 0 : elapsedMinutes + travelMinutes;
    const finishMinutes = arrivalMinutes + durationMinutes;

    elapsedMinutes = input.overlapsPreviousArrival
      ? Math.max(elapsedMinutes, finishMinutes)
      : finishMinutes;
    previousArrivalMinutes = arrivalMinutes;

    return {
      arrivalMinutes,
      durationMinutes,
      finishMinutes,
      travelMinutes,
    };
  });

  return {
    stops,
    totalMinutes: stops.length ? elapsedMinutes : 0,
  };
}

// Arrival anchors the shared schedule. The journey there happens before it.
export function departureForArrival(arrivalMs: number, travelMinutes: number) {
  return arrivalMs - Math.max(0, Math.round(Number.isFinite(travelMinutes) ? travelMinutes : 0)) * 60_000;
}

export function itineraryClock(value?: string) {
  if (typeof value !== 'string') return undefined;
  // Early versions saved the device's localized time string, including its
  // digits, direction marks, and sometimes a prefix instead of an AM/PM suffix.
  const clock = value.normalize('NFKC')
    .replace(/[\u061c\u200e\u200f]/g, '')
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16))
    .replace(/([ap])\s*\.\s*m\.?/gi, '$1m')
    .replace(/ص|上午|오전/g, 'am').replace(/م|下午|오후/g, 'pm')
    .trim();
  const match = clock.match(/^(?:(am|pm)\s*)?(\d{1,2})(?:(?:[:.]|\s*h\s*)(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return undefined;
  const [, prefix, hours, minutes, suffix] = match;
  if (prefix && suffix) return undefined;
  const period = (prefix || suffix)?.toLowerCase();
  let hour = Number(hours);
  const minute = Number(minutes || 0);
  if (minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return undefined;
  if (period) hour = hour % 12 + (period === 'pm' ? 12 : 0);
  return hour * 60 + minute;
}

export function formatItineraryClock(minutes: number) {
  const normalized = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(normalized / 60);
  return `${hour % 12 || 12}:${String(normalized % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

export type StopTiming = { arrivalTime?: string; durationMinutes?: number };

export function itineraryTimeEstimate(stops: readonly StopTiming[]) {
  const start = itineraryClock(stops[0]?.arrivalTime);
  const startTime = start === undefined ? undefined : formatItineraryClock(start);
  if (start === undefined) return { startTime, finishTime: undefined };
  let groupClock = start;
  let groupArrival = start;
  let finish = start;
  for (const stop of stops) {
    const arrival = itineraryClock(stop?.arrivalTime);
    const duration = stop?.durationMinutes;
    if (arrival === undefined || !isValidStopDuration(duration)) {
      return { startTime, finishTime: undefined };
    }
    // The planner gives overlapping stops the same arrival. A different
    // arrival is sequential and must fall after the whole group finishes.
    if (arrival !== groupClock) {
      const days = Math.ceil((finish - arrival) / 1440);
      groupArrival = days * 1440 + arrival;
      groupClock = arrival;
    } else if (finish - groupArrival >= 1440) {
      // Equal clocks after a stay of a day or more could be a later stop
      // or an overlapping one. Legacy timings do not record the arrival day.
      return { startTime, finishTime: undefined };
    }
    finish = Math.max(finish, groupArrival + Math.round(duration));
  }
  const daysLater = Math.floor(finish / 1440);
  const dayLabel = daysLater === 0 ? '' : daysLater === 1 ? ' (next day)' : ` (${daysLater} days later)`;
  return { startTime, finishTime: `${formatItineraryClock(finish)}${dayLabel}` };
}

// Older saved plans used departure as their window start. Anchor them to their
// recorded first arrival without shifting any agreed stop, including midnight.
export function scheduleFromFirstArrival(input: { dateStart: string; dateEnd: string; timeWindow?: string; firstArrival?: string }) {
  const parts = input.timeWindow?.split(/\s+[–—-]\s+|\s+to\s+/i) || [];
  const oldStart = itineraryClock(parts[0]);
  const oldEnd = itineraryClock(parts[1]);
  const arrival = itineraryClock(input.firstArrival);
  const start = arrival ?? oldStart;
  if (start === undefined) return { dateStart: input.dateStart, dateEnd: input.dateEnd, timeWindow: input.timeWindow };
  const duration = oldStart !== undefined && oldEnd !== undefined ? (oldEnd - oldStart + 1440) % 1440 || 1440 : 180;
  const dayShift = arrival !== undefined && oldStart !== undefined && arrival < oldStart ? 1 : 0;
  const shift = (key: string) => {
    if (!dayShift) return key;
    const date = new Date(`${key}T12:00:00Z`);
    if (!Number.isFinite(date.getTime())) return key;
    date.setUTCDate(date.getUTCDate() + dayShift);
    return date.toISOString().slice(0, 10);
  };
  return { dateStart: shift(input.dateStart), dateEnd: shift(input.dateEnd), timeWindow: `${formatItineraryClock(start)} - ${formatItineraryClock(start + duration)}` };
}

export function formatItineraryDuration(totalMinutes: number) {
  const minutes = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder} min`;
  if (!remainder) return `${hours} hr`;
  return `${hours} hr ${remainder} min`;
}

/** Saved visits may use finer increments than the duration editor and travel estimates. */
export function formatExactDuration(minutes: number) {
  return Number.isInteger(minutes) ? formatItineraryDuration(minutes) : `${minutes} min`;
}

// Subtracting a fractional visit from clock minutes can produce floating-point noise.
export function formatCalculatedDuration(minutes: number) {
  const rounded = Number(minutes.toFixed(6));
  const noise = Number.EPSILON * Math.max(1440, Math.abs(minutes));
  return formatExactDuration(rounded > 0 && Math.abs(rounded - minutes) <= noise ? rounded : minutes);
}
