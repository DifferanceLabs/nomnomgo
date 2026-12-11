const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_STOP_DURATION_MINUTES,
  DURATION_STEP_MINUTES,
  MIN_STOP_DURATION_MINUTES,
  isPersonalPlanSaved,
  savedOutingKey,
  adjustStopDurationMinutes,
  calculateItineraryTimeline,
  departureForArrival,
  scheduleFromFirstArrival,
  itineraryClock,
  formatItineraryClock,
  itineraryTimeEstimate,
  defaultItineraryStopDurationMinutes,
  formatItineraryDuration,
  formatExactDuration,
  formatCalculatedDuration,
  travelBetweenRecordedStops,
  inferItineraryStopKind,
  snapStopDurationMinutes,
} = require('../.route-import-test-build/src/domain/itinerary.js');

test('personal save status follows the last saved draft or lock, including old copies', () => {
  const old = { id: 'legacy', source: 'saved' };
  const matches = (snapshot) => savedOutingKey(snapshot) === 'legacy';
  assert.equal(isPersonalPlanSaved([old], { savedPlanId: 'legacy' }, matches), true);
  assert.equal(isPersonalPlanSaved([old], { status: 'locked', savedPlanId: 'legacy' }, matches), false);
  assert.equal(isPersonalPlanSaved([old], { status: 'locked' }, matches), false);
  const locked = { ...old, id: 'resaved', outingKey: savedOutingKey(old), status: 'locked' };
  assert.equal(savedOutingKey(locked), savedOutingKey(old));
  assert.equal(isPersonalPlanSaved([locked], { status: 'locked' }, matches), true);
  assert.equal(isPersonalPlanSaved([locked], { status: 'draft' }, matches), false);
  assert.equal(isPersonalPlanSaved([locked], { status: 'locked' }, () => false), false);
  assert.equal(isPersonalPlanSaved([{ ...locked, source: 'shared' }], { status: 'locked' }, matches), false);
});

test('infers each visual stop kind while respecting explicit and manual choices', () => {
  assert.equal(inferItineraryStopKind({ explicitKind: 'dessert', slot: 'activity' }), 'dessert');
  assert.equal(inferItineraryStopKind({ explicitKind: 'food', slot: 'food', manual: true, title: 'Coffee idea' }), 'food');
  assert.equal(inferItineraryStopKind({ slot: 'food', manual: true, title: 'Dinner idea' }), 'idea');
  assert.equal(inferItineraryStopKind({ slot: 'activity', title: 'Museum cafe' }), 'activity');
  assert.equal(inferItineraryStopKind({ slot: 'food', title: "Jeni's Ice Creams" }), 'dessert');
  assert.equal(inferItineraryStopKind({ slot: 'food', types: ['bakery', 'store'] }), 'dessert');
  assert.equal(inferItineraryStopKind({ slot: 'food', title: 'Gyros King' }), 'food');
});

test('uses provider and event durations before centralized kind defaults', () => {
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'food', providerDurationMinutes: 68 }),
    75,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({
      slot: 'activity',
      eventStartMs: Date.UTC(2026, 7, 7, 18, 0),
      eventEndMs: Date.UTC(2026, 7, 7, 19, 8),
    }),
    75,
  );

  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'food', title: 'Coffee House' }),
    DEFAULT_STOP_DURATION_MINUTES.coffee,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'food', explicitKind: 'food', title: 'Coffee House' }),
    DEFAULT_STOP_DURATION_MINUTES.coffee,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'food', title: 'Dinner' }),
    DEFAULT_STOP_DURATION_MINUTES.food,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'activity', title: 'City Museum' }),
    DEFAULT_STOP_DURATION_MINUTES.activityShort,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'activity', title: 'Escape Room' }),
    DEFAULT_STOP_DURATION_MINUTES.activityLong,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'activity', title: 'Local Workshop' }),
    DEFAULT_STOP_DURATION_MINUTES.activity,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'food', explicitKind: 'dessert' }),
    DEFAULT_STOP_DURATION_MINUTES.dessert,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'activity', explicitKind: 'idea' }),
    DEFAULT_STOP_DURATION_MINUTES.idea,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'food', manual: true }),
    DEFAULT_STOP_DURATION_MINUTES.idea,
  );
});

test('ignores invalid provider and event durations while preserving precedence', () => {
  const eventStartMs = Date.UTC(2026, 7, 7, 18, 0);
  const eventEndMs = Date.UTC(2026, 7, 7, 19, 0);

  assert.equal(
    defaultItineraryStopDurationMinutes({
      slot: 'activity',
      providerDurationMinutes: 90,
      eventStartMs,
      eventEndMs,
    }),
    90,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'food', providerDurationMinutes: 0 }),
    DEFAULT_STOP_DURATION_MINUTES.food,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({ slot: 'activity', providerDurationMinutes: -30 }),
    DEFAULT_STOP_DURATION_MINUTES.activity,
  );
  assert.equal(
    defaultItineraryStopDurationMinutes({
      slot: 'activity',
      eventStartMs: eventEndMs,
      eventEndMs: eventStartMs,
    }),
    DEFAULT_STOP_DURATION_MINUTES.activity,
  );
});

test('snaps durations to 15-minute increments and enforces the minimum', () => {
  assert.equal(DURATION_STEP_MINUTES, 15);
  assert.equal(MIN_STOP_DURATION_MINUTES, 15);
  assert.equal(snapStopDurationMinutes(22), 15);
  assert.equal(snapStopDurationMinutes(23), 30);
  assert.equal(snapStopDurationMinutes(82), 75);
  assert.equal(snapStopDurationMinutes(0), 15);
  assert.equal(snapStopDurationMinutes(Number.NaN), 15);
  assert.equal(adjustStopDurationMinutes(75, 1), 90);
  assert.equal(adjustStopDurationMinutes(75, -1), 60);
  assert.equal(adjustStopDurationMinutes(15, -1), 15);
  assert.equal(adjustStopDurationMinutes(40, 1), 45);
  assert.equal(adjustStopDurationMinutes(40, -1), 30);
  assert.equal(adjustStopDurationMinutes(40.5, 1), 45);
  assert.equal(adjustStopDurationMinutes(7, 1), 15);
  assert.equal(adjustStopDurationMinutes(7, -1), 7);
  assert.equal(adjustStopDurationMinutes(10110, 1), 10125);
});

test('formats minute, hour, and mixed durations compactly', () => {
  assert.equal(formatItineraryDuration(0), '0 min');
  assert.equal(formatItineraryDuration(30), '30 min');
  assert.equal(formatItineraryDuration(60), '1 hr');
  assert.equal(formatItineraryDuration(75), '1 hr 15 min');
  assert.equal(formatItineraryDuration(135), '2 hr 15 min');
  assert.equal(formatItineraryDuration(-15), '0 min');
  assert.equal(formatItineraryDuration(74.6), '1 hr 15 min');
});

test('recalculates downstream arrivals and finish after duration or order changes', () => {
  const original = calculateItineraryTimeline([
    { travelMinutes: 10, durationMinutes: 75 },
    { travelMinutes: 15, durationMinutes: 60 },
    { travelMinutes: 5, durationMinutes: 30 },
  ]);
  assert.deepEqual(original.stops.map((stop) => stop.arrivalMinutes), [0, 90, 155]);
  assert.equal(original.totalMinutes, 185);

  const longerFirstStop = calculateItineraryTimeline([
    { travelMinutes: 10, durationMinutes: 90 },
    { travelMinutes: 15, durationMinutes: 60 },
    { travelMinutes: 5, durationMinutes: 30 },
  ]);
  assert.deepEqual(longerFirstStop.stops.map((stop) => stop.arrivalMinutes), [0, 105, 170]);
  assert.equal(longerFirstStop.totalMinutes, 200);

  const reordered = calculateItineraryTimeline([
    { travelMinutes: 8, durationMinutes: 30 },
    { travelMinutes: 12, durationMinutes: 75 },
    { travelMinutes: 20, durationMinutes: 60 },
  ]);
  assert.deepEqual(reordered.stops.map((stop) => stop.arrivalMinutes), [0, 42, 137]);
  assert.equal(reordered.totalMinutes, 197);
});

test('stored visits retain their minutes and their transfer through the next recorded arrival', () => {
  for (const stay of [0.5, 7, 40, 40.5, 1480, 10080]) {
    const transfer = travelBetweenRecordedStops(720, 780, stay);
    assert.equal(transfer, 60 - stay % 1440);
    const timeline = calculateItineraryTimeline([
      { travelMinutes: 10, durationMinutes: stay },
      { travelMinutes: transfer, durationMinutes: 7 },
    ]);
    assert.equal(timeline.stops[0].durationMinutes, stay);
    assert.equal(timeline.stops[1].arrivalMinutes, stay + transfer);
    assert.equal(timeline.totalMinutes, stay + transfer + 7);
    assert.equal(formatItineraryClock(720 + timeline.totalMinutes), '1:07 PM');
  }
  assert.equal(travelBetweenRecordedStops(720, 750, 40), 0);
  assert.equal(travelBetweenRecordedStops(720, 720, 40), 0);
  assert.equal(formatExactDuration(40.125), '40.125 min');
  assert.equal(formatExactDuration(1480), '24 hr 40 min');
  assert.equal(formatCalculatedDuration(60 - 59.9), '0.1 min');
  assert.equal(formatCalculatedDuration(0.0000001), '1e-7 min');
  const invalid = calculateItineraryTimeline([{ durationMinutes: NaN, travelMinutes: Infinity }]);
  assert.equal(invalid.totalMinutes, MIN_STOP_DURATION_MINUTES);
});

test('supports overlapping charging-stop activities and many compact stops', () => {
  const overlapping = calculateItineraryTimeline([
    { travelMinutes: 20, durationMinutes: 60 },
    { travelMinutes: 3, durationMinutes: 30, overlapsPreviousArrival: true },
    { travelMinutes: 10, durationMinutes: 45 },
  ]);
  assert.deepEqual(overlapping.stops.map((stop) => stop.arrivalMinutes), [0, 0, 70]);
  assert.equal(overlapping.totalMinutes, 115);

  const manyStops = calculateItineraryTimeline(
    Array.from({ length: 20 }, () => ({ travelMinutes: 5, durationMinutes: 15 })),
  );
  assert.equal(manyStops.stops.length, 20);
  assert.equal(manyStops.stops[19].arrivalMinutes, 380);
  assert.equal(manyStops.totalMinutes, 395);
});

test('personal travel changes departure without moving the first arrival or shared itinerary', () => {
  const start = new Date(2026, 8, 9, 13, 0).getTime();
  for (const travel of [0, 15, 41, 120]) {
    const timeline = calculateItineraryTimeline([{ travelMinutes: travel, durationMinutes: 75 }, { travelMinutes: 16, durationMinutes: 90 }]);
    assert.equal(timeline.stops[0].arrivalMinutes, 0);
    assert.equal(timeline.stops[1].arrivalMinutes, 91);
    assert.equal(timeline.totalMinutes, 181);
    assert.equal(departureForArrival(start, travel), start - travel * 60_000);
  }
  const midnight = new Date(2026, 8, 9, 0, 10).getTime();
  const departure = new Date(departureForArrival(midnight, 40));
  assert.equal(departure.getDate(), 8);
  assert.equal(departure.getHours(), 23);
  assert.equal(departure.getMinutes(), 30);
  assert.equal(calculateItineraryTimeline([]).totalMinutes, 0);
});

test('older plans retain recorded first arrivals and normalize only once across midnight', () => {
  const daytime = scheduleFromFirstArrival({ dateStart: '2026-09-09', dateEnd: '2026-09-09', timeWindow: '1:00 PM - 4:00 PM', firstArrival: '1:41 PM' });
  assert.equal(daytime.timeWindow, '1:41 PM - 4:41 PM');
  assert.equal(daytime.dateStart, '2026-09-09');
  const legacy = { dateStart: '2026-12-31', dateEnd: '2027-01-02', timeWindow: '11:50 PM - 2:50 AM', firstArrival: '12:20 AM' };
  const restored = scheduleFromFirstArrival(legacy);
  assert.equal(restored.dateStart, '2027-01-01');
  assert.equal(restored.dateEnd, '2027-01-03');
  assert.equal(restored.timeWindow, '12:20 AM - 3:20 AM');
  assert.deepEqual(scheduleFromFirstArrival({ ...restored, firstArrival: legacy.firstArrival }), restored);
  assert.equal(scheduleFromFirstArrival({ dateStart: '2026-09-09', dateEnd: '2026-09-09', timeWindow: '1pm' }).timeWindow, '1:00 PM - 4:00 PM');
});

test('estimated finish includes all stop durations and labels midnight rollovers', () => {
  const stop = (arrivalTime, durationMinutes) => ({ arrivalTime, durationMinutes });
  assert.deepEqual(itineraryTimeEstimate([stop('1:41 PM', 45), stop('3:12 PM', 90)]),
    { startTime: '1:41 PM', finishTime: '4:42 PM' });
  assert.deepEqual(itineraryTimeEstimate([stop('3:00 PM', 120), stop('3:00 PM', 15)]),
    { startTime: '3:00 PM', finishTime: '5:00 PM' });
  assert.equal(itineraryTimeEstimate([stop('23:30', 20), stop('12:30 AM', 75)]).finishTime, '1:45 AM (next day)');
  assert.equal(itineraryTimeEstimate([stop('11 PM', 90)]).finishTime, '12:30 AM (next day)');
  assert.equal(itineraryTimeEstimate([stop('23:30', 30), stop('00:15', 30), stop('22:30', 15), stop('00:15', 30)]).finishTime, '12:45 AM (2 days later)');
});

test('incomplete timing evidence preserves a known start without inventing a finish', () => {
  for (const stop of [{}, { arrivalTime: 'TBD', durationMinutes: 30 }, { arrivalTime: '4 PM' },
    { arrivalTime: '4 PM', durationMinutes: -15 }, { arrivalTime: '4 PM', durationMinutes: 0 }]) {
    assert.deepEqual(itineraryTimeEstimate([{ arrivalTime: '2 PM', durationMinutes: 30 }, stop, { arrivalTime: '5 PM', durationMinutes: 30 }]),
      { startTime: '2:00 PM', finishTime: undefined });
  }
  assert.deepEqual(itineraryTimeEstimate([]), { startTime: undefined, finishTime: undefined });
});

test('sequential arrivals respect long stops and the latest finish in an overlapping group', () => {
  const longStop = { arrivalTime: '10:00', durationMinutes: 25 * 60 };
  assert.equal(itineraryTimeEstimate([longStop, { arrivalTime: '11:15', durationMinutes: 60 }]).finishTime, '12:15 PM (next day)');
  assert.equal(itineraryTimeEstimate([
    { arrivalTime: '22:00', durationMinutes: 27 * 60 },
    { arrivalTime: '01:15', durationMinutes: 30 },
  ]).finishTime, '1:45 AM (2 days later)');
  assert.equal(itineraryTimeEstimate([
    { arrivalTime: '23:30', durationMinutes: 90 }, { arrivalTime: '23:30', durationMinutes: 15 },
    { arrivalTime: '01:15', durationMinutes: 30 },
  ]).finishTime, '1:45 AM (next day)');
  assert.equal(itineraryTimeEstimate([longStop, { arrivalTime: '10:00', durationMinutes: 30 }]).finishTime, undefined);
});

test('localized legacy arrivals normalize to the same minute as the current clock format', () => {
  for (const value of ['13:15', '13 h 15', '1:15 p.m.', '1:15 p. m.', '13.15',
    '\u200f١:١٥ م', '۱۳:۱۵', '下午1:15', '오후 1:15', 'PM 1:15']) {
    assert.equal(formatItineraryClock(itineraryClock(value)), '1:15 PM', value);
  }
  assert.equal(itineraryClock('١٢:٠٥ ص'), 5);
  assert.equal(itineraryClock('AM 3:00 PM'), undefined);
  assert.equal(itineraryClock('13 h 75'), undefined);
  assert.equal(itineraryTimeEstimate([{ arrivalTime: '٢٣:٤٥', durationMinutes: 15 },
    { arrivalTime: '00 h 15', durationMinutes: 30 }]).finishTime, '12:45 AM (next day)');
});
