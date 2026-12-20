import assert from 'node:assert/strict';
import { computeVdot, trainingPaces, formatPace, parseClock, METERS_PER_MILE } from '../web/js/vdot.js';
import { normalizeBike, normalizeRun, bikeTotalSeconds, runTotals, flatten } from '../web/js/workout.js';
import { toZwo, toIntervalsText } from '../web/js/export.js';

// VDOT matches Daniels' tables (5K 19:57 -> VDOT 50, M 7:17, T 6:51).
const vdot = computeVdot(5000, parseClock('19:57'));
assert.ok(Math.abs(vdot - 50) < 0.2, `vdot ${vdot}`);
const paces = trainingPaces(vdot);
assert.equal(formatPace(paces.marathon.target), '7:17/mi');
assert.equal(formatPace(paces.threshold.target), '6:51/mi');
assert.equal(parseClock('1:02:03'), 3723);

// Coach Chase's mile workout, 2 sets.
const mile = {
  title: 'Ladder Down', summary: 'test',
  steps: [
    { kind: 'warmup', distance_m: 2 * METERS_PER_MILE, pace: 'easy' },
    { kind: 'repeat', reps: 2, steps: [
      { kind: 'run', distance_m: 700, pace: 'repetition' },
      { kind: 'jog', distance_m: 400, pace: 'jog' },
      { kind: 'run', distance_m: 500, pace: 'repetition' },
      { kind: 'jog', distance_m: 400, pace: 'jog' },
      { kind: 'run', distance_m: 300, pace: 'fast_rep' },
      { kind: 'jog', distance_m: 400, pace: 'jog' },
      { kind: 'run', distance_m: 100, pace: 'fast_rep' },
      { kind: 'walk', distance_m: 400, pace: 'walk' },
    ] },
    { kind: 'cooldown', distance_m: METERS_PER_MILE, pace: 'easy' },
  ],
};
const nm = normalizeRun(mile, 7, paces);
const miles = runTotals(nm.steps, paces).meters / METERS_PER_MILE;
assert.ok(Math.abs(miles - 7) < 0.05, `run total ${miles}`);
console.log('Run normalized to', miles.toFixed(2), 'mi');
console.log(toIntervalsText(nm, 'run', paces));

// Nested repeat gets unrolled for Intervals.icu.
const nested = { title: 'n', steps: [
  { kind: 'warmup', distance_m: 1609.344, pace: 'easy' },
  { kind: 'repeat', reps: 2, steps: [
    { kind: 'repeat', reps: 3, steps: [{ kind: 'run', distance_m: 200, pace: 'repetition' }, { kind: 'jog', seconds: 60, pace: 'jog' }] },
    { kind: 'walk', seconds: 180, pace: 'walk' },
  ] },
] };
const nestedText = toIntervalsText(nested, 'run', paces);
console.log('\n' + nestedText);
assert.ok(nestedText.includes('Set 1 3x') && nestedText.includes('Set 2 3x'));
assert.ok(!/\d+m\b(?!tr)/.test(nestedText.replace(/\d+m\d+s|\d+m\s/g, '')), 'no bare meters as minutes');
assert.ok(nestedText.includes('200mtr'));
assert.equal(flatten(nested.steps).length, 1 + 2 * (6 + 1));

// Bike normalization and exports.
const bike = { title: 'Over-Unders', summary: 'Sweet & <spicy>', steps: [
  { kind: 'warmup', seconds: 600, power_start: 0.5, power_end: 0.75 },
  { kind: 'repeat', reps: 4, steps: [
    { kind: 'steady', seconds: 120, power_start: 0.95, label: 'Over' },
    { kind: 'steady', seconds: 60, power_start: 1.05, cadence: 100 },
  ] },
  { kind: 'repeat', reps: 3, steps: [
    { kind: 'steady', seconds: 480, power_start: 0.9 },
    { kind: 'recovery', seconds: 240, power_start: 0.5 },
  ] },
  { kind: 'cooldown', seconds: 300, power_start: 0.65, power_end: 0.45 },
] };
const nb = normalizeBike(bike, 75 * 60);
assert.equal(bikeTotalSeconds(nb.steps), 75 * 60);
const short = normalizeBike(bike, 40 * 60);
console.log('\nBike asked 40 min ->', bikeTotalSeconds(short.steps) / 60, 'min (floor of real work)');
const zwo = toZwo(nb);
assert.ok(zwo.includes('<IntervalsT Repeat="4" OnDuration="480" OffDuration="240" OnPower="0.9" OffPower="0.5"/>'));
assert.ok(zwo.includes('&lt;spicy&gt;'));
console.log('\n' + zwo);
console.log(toIntervalsText(nb, 'bike'));
// A 14-mile sprint day should become many more sprint sets, not easy miles.
const sprint = { title: 'Sprint day', steps: [
  { kind: 'warmup', distance_m: 2 * METERS_PER_MILE, pace: 'easy' },
  { kind: 'repeat', reps: 3, steps: [
    { kind: 'repeat', reps: 4, steps: [{ kind: 'run', distance_m: 60, pace: 'sprint' }, { kind: 'walk', distance_m: 60, pace: 'walk' }] },
    { kind: 'jog', distance_m: 400, pace: 'jog' },
  ] },
  { kind: 'cooldown', distance_m: METERS_PER_MILE, pace: 'easy' },
] };
const ns = normalizeRun(sprint, 14, paces);
const sprintMiles = runTotals(ns.steps, paces).meters / METERS_PER_MILE;
const wu = ns.steps[0].distance_m / METERS_PER_MILE, cd = ns.steps.at(-1).distance_m / METERS_PER_MILE;
const sprintReps = flatten(ns.steps).filter((s) => s.pace === 'sprint').length;
console.log(`\nSprint 14 mi -> ${sprintMiles.toFixed(2)} mi, ${ns.steps[1].reps} sets, ${sprintReps} sprints, warmup ${wu} mi, cooldown ${cd} mi`);
assert.ok(wu <= 3 && cd <= 2.5, 'warmup/cooldown stay normal');
assert.ok(ns.steps[1].reps <= 5, 'app only fine-tunes; Claude must design the volume');
assert.ok(!ns.steps.some((s) => s.label === 'Extra easy miles'), 'no easy padding');

// A 2-hour sweet spot ride adds sets instead of an endurance filler block.
const ss = { title: 'SS', steps: [
  { kind: 'warmup', seconds: 600, power_start: 0.5, power_end: 0.75 },
  { kind: 'repeat', reps: 3, steps: [{ kind: 'steady', seconds: 600, power_start: 0.9 }, { kind: 'recovery', seconds: 180, power_start: 0.55 }] },
  { kind: 'cooldown', seconds: 300, power_start: 0.6, power_end: 0.45 },
] };
const nss = normalizeBike(ss, 120 * 60);
console.log(`2h sweet spot -> ${bikeTotalSeconds(nss.steps) / 60} min, ${nss.steps[1].reps} sets of ${nss.steps[1].steps[0].seconds / 60} min, cooldown ${nss.steps.at(-1).seconds / 60} min`);
assert.equal(bikeTotalSeconds(nss.steps), 7200);
assert.ok(nss.steps[1].reps >= 5 && !nss.steps.some((s) => s.label === 'Endurance spin'));

// Sprint session with walk-back + full standing rest.
const fullRest = { title: 'Flys', steps: [
  { kind: 'warmup', distance_m: 2 * METERS_PER_MILE, pace: 'easy' },
  { kind: 'repeat', reps: 3, label: 'Fly set', steps: [
    { kind: 'repeat', reps: 4, steps: [
      { kind: 'run', distance_m: 60, pace: 'sprint', label: '20m build + 40m fly' },
      { kind: 'walk', distance_m: 60, pace: 'walk', label: 'walk back' },
      { kind: 'rest', seconds: 240, pace: 'rest', label: 'full rest' },
    ] },
    { kind: 'rest', seconds: 480, pace: 'rest' },
  ] },
  { kind: 'cooldown', distance_m: METERS_PER_MILE, pace: 'easy' },
] };
const fr = normalizeRun(fullRest, 5, paces);
const frT = runTotals(fr.steps, paces);
console.log(`\nFull-rest sprints, 5 mi -> ${(frT.meters / METERS_PER_MILE).toFixed(2)} mi in ${(frT.seconds / 60).toFixed(0)} min, ${fr.steps[1].reps} sets`);
const frText = toIntervalsText(fr, 'run', paces);
assert.ok(frText.includes('- full rest 4m intensity=rest'));

// Bike sprints: ERG off (FreeRide) and never stretched by scaling.
const bs = { title: 'Kick', steps: [
  { kind: 'warmup', seconds: 900, power_start: 0.5, power_end: 0.75 },
  { kind: 'repeat', reps: 3, steps: [
    { kind: 'sprint', seconds: 12, power_start: 2, label: 'Standing, from 20 mph' },
    { kind: 'recovery', seconds: 288, power_start: 0.5 },
  ] },
  { kind: 'cooldown', seconds: 600, power_start: 0.6, power_end: 0.45 },
] };
const nbs = normalizeBike(bs, 60 * 60);
assert.equal(bikeTotalSeconds(nbs.steps), 3600);
assert.ok(flatten(nbs.steps).filter((s) => s.kind === 'sprint').every((s) => s.seconds === 12));
const bsZwo = toZwo(nbs);
assert.ok(bsZwo.includes('<FreeRide Duration="12" FlatRoad="1">') && !bsZwo.includes('IntervalsT'));
console.log(`Bike sprints 60 min -> ${nbs.steps[1].reps} sprints, all 12 s, ERG off`);

// Edge function validation and retry (supabase/functions/generate-workout).
await import('./generate-workout.test.mjs');

console.log('\nAll tests passed');
