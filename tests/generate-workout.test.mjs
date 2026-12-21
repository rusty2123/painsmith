// Tests for the generate-workout edge function's validation and retry, using recorded
// Claude replies (structured JSON output) from tests/fixtures/claude-replies. Run with: node tests/test.mjs
// (Node 22.18+ loads the .ts files directly.)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeVdot, trainingPaces, parseClock } from '../web/js/vdot.js';
import { normalizeBike, normalizeRun, bikeTotalSeconds, runTotals } from '../web/js/workout.js';
import { validateWorkout, runTotalMeters, METERS_PER_MILE } from '../supabase/functions/generate-workout/validate.ts';
import { generateWorkout, ApiError } from '../supabase/functions/generate-workout/generate.ts';

const reply = (name) => JSON.parse(readFileSync(new URL(`./fixtures/claude-replies/${name}.json`, import.meta.url), 'utf8'));
const toolInput = (name) => JSON.parse(reply(name).content.find((c) => c.type === 'text').text);
const paces = trainingPaces(computeVdot(5000, parseClock('19:57')));

const bike60 = { sport: 'bike', duration_minutes: 60 };
const run7 = { sport: 'run', total_miles: 7, paces };

// Replays recorded replies in order and keeps the messages each request was sent.
function replay(...names) {
  const sent = [];
  const call = async (messages) => {
    sent.push(structuredClone(messages));
    assert.ok(names.length, 'Claude was called more often than expected');
    const next = names.shift();
    return typeof next === 'string' ? reply(next) : next;
  };
  return { call, sent };
}

// Hush the function's own warnings while these run.
const warn = console.warn;
console.warn = () => {};

// --- validateWorkout on recorded replies ---

{
  const r = validateWorkout(toolInput('bike-sweet-spot-ok'), bike60);
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(bikeTotalSeconds(r.workout.steps), 3600);
  // The 47-character label is trimmed to 40.
  assert.ok(r.workout.steps[1].steps[1].label.length <= 40);
  // The app can still fit it.
  assert.equal(bikeTotalSeconds(normalizeBike(r.workout, 3600).steps), 3600);
}

{
  const r = validateWorkout(toolInput('bike-power-as-percent'), bike60);
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => e.includes('power_start must be 0.2-1.6 (got 90)') && e.includes('fraction of FTP')), r.errors.join('\n'));
  assert.ok(r.errors.some((e) => e.includes('Step 1 (warmup)')));
  assert.ok(r.errors.some((e) => e.includes('Step 2.1 (steady)')));
}

{
  const r = validateWorkout(toolInput('run-repetition-ladder-ok'), run7);
  assert.ok(r.ok, JSON.stringify(r.errors));
  // The 100m step had both distance and seconds; distance wins.
  const hundred = r.workout.steps[1].steps[6];
  assert.equal(hundred.distance_m, 100);
  assert.equal(hundred.seconds, undefined);
  // Our total matches the app's, and the app can fit it to 7 miles.
  const ours = runTotalMeters(r.workout.steps, paces);
  assert.ok(Math.abs(ours - runTotals(r.workout.steps, paces).meters) < 1);
  const fitted = runTotals(normalizeRun(r.workout, 7, paces).steps, paces).meters / METERS_PER_MILE;
  assert.ok(Math.abs(fitted - 7) < 0.05, `fitted ${fitted}`);
}

{
  const r = validateWorkout(toolInput('run-broken'), run7);
  assert.ok(!r.ok);
  const all = r.errors.join('\n');
  assert.match(all, /Step 2\.1: pace "mile" is not one of/);
  assert.match(all, /Step 2\.2: rest is given in seconds, not distance/);
  assert.match(all, /Step 2\.4: kind "sprint" is not one of/);
}

// --- validateWorkout edge cases ---

const bikeStep = (over = {}) => ({ kind: 'steady', seconds: 3600, power_start: 0.7, ...over });
const bikeWorkout = (steps) => ({ title: 't', summary: 's', steps });

assert.ok(validateWorkout(bikeWorkout([bikeStep()]), bike60).ok);
assert.ok(!validateWorkout(null, bike60).ok);
assert.ok(!validateWorkout({ title: 't', steps: [] }, bike60).ok);
assert.ok(!validateWorkout({ steps: [bikeStep()] }, bike60).ok, 'title required');
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ kind: 'tempo' })]), bike60).ok, 'unknown bike kind');
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ seconds: -5 })]), bike60).ok, 'negative seconds');
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ seconds: '600' })]), bike60).ok, 'string seconds');
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ power_start: undefined })]), bike60).ok, 'power required');
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ cadence: 300 })]), bike60).ok, 'cadence range');
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ kind: 'ramp' })]), bike60).ok, 'ramp needs power_end');
// Sprints may go to 2.5; steady steps may not.
assert.ok(validateWorkout(bikeWorkout([bikeStep({ seconds: 3588 }), bikeStep({ kind: 'sprint', seconds: 12, power_start: 2.2 })]), bike60).ok);
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ power_start: 2.2 })]), bike60).ok);
// Totals: 60 min requested, 20 min built is rejected; 80 min is fine (the app trims it).
const short = validateWorkout(bikeWorkout([bikeStep({ seconds: 1200 })]), bike60);
assert.ok(!short.ok && /20 minutes, but the session should be 60/.test(short.errors[0]), JSON.stringify(short));
assert.ok(validateWorkout(bikeWorkout([bikeStep({ seconds: 4800 })]), bike60).ok);
// Surprise length uses chosen_total, or the 45-105 min range if that's missing too.
assert.ok(!validateWorkout({ ...bikeWorkout([bikeStep({ seconds: 3600 })]), chosen_total: 120 }, { sport: 'bike' }).ok);
assert.ok(validateWorkout(bikeWorkout([bikeStep({ seconds: 3600 })]), { sport: 'bike' }).ok);
assert.ok(!validateWorkout(bikeWorkout([bikeStep({ seconds: 600 })]), { sport: 'bike' }).ok);

// Repeats: reps limits and nesting depth.
const inner = (reps, steps) => ({ kind: 'repeat', reps, steps });
assert.ok(validateWorkout(bikeWorkout([inner(2, [inner(3, [bikeStep({ seconds: 600 })])])]), bike60).ok);
assert.ok(!validateWorkout(bikeWorkout([inner(25, [bikeStep({ seconds: 144 })])]), bike60).ok, 'outer reps max 20');
assert.ok(!validateWorkout(bikeWorkout([inner(0, [bikeStep()])]), bike60).ok, 'reps min 1');
assert.ok(!validateWorkout(bikeWorkout([inner(2, [])]), bike60).ok, 'empty repeat');
assert.ok(!validateWorkout(bikeWorkout([inner(1, [inner(1, [inner(1, [bikeStep()])])])]), bike60).ok, 'too deep');

// Runs.
const runWorkout = (steps) => ({ title: 't', steps });
const easy7 = { kind: 'run', distance_m: 7 * METERS_PER_MILE, pace: 'easy' };
assert.ok(validateWorkout(runWorkout([easy7]), run7).ok);
assert.ok(!validateWorkout(runWorkout([{ ...easy7, pace: 'tempo' }]), run7).ok, 'unknown pace');
assert.ok(!validateWorkout(runWorkout([easy7, { kind: 'walk', seconds: 60, pace: 'jog' }]), run7).ok, 'walk needs walk pace');
assert.ok(!validateWorkout(runWorkout([easy7, { kind: 'jog', seconds: 60, pace: 'rest' }]), run7).ok, 'rest pace needs rest kind');
assert.ok(!validateWorkout(runWorkout([{ kind: 'run', pace: 'easy' }]), run7).ok, 'no distance or time');
assert.ok(validateWorkout(runWorkout([easy7, { kind: 'rest', seconds: 120, pace: 'rest' }]), run7).ok);
// A pace the athlete doesn't have.
const noSprint = { ...paces };
delete noSprint.sprint;
assert.ok(!validateWorkout(runWorkout([easy7, { kind: 'run', distance_m: 60, pace: 'sprint' }]), { ...run7, paces: noSprint }).ok);
// Timed steps count distance at their pace: 56 min at easy pace is about 7 miles for this athlete.
assert.ok(validateWorkout(runWorkout([{ kind: 'run', seconds: 7 * paces.easy.target, pace: 'easy' }]), run7).ok);
// Way too long for 7 miles.
assert.ok(!validateWorkout(runWorkout([{ ...easy7, distance_m: 20000 }]), run7).ok);
// Standing rest only is no run at all.
assert.ok(!validateWorkout(runWorkout([{ kind: 'rest', seconds: 600, pace: 'rest' }]), run7).ok);

// Rep and jog units the athlete asked for.
{
  const ladder = toolInput('run-repetition-ladder-ok');
  assert.ok(validateWorkout(ladder, { ...run7, rep_units: 'distance', rest_units: 'distance' }).ok);
  const byTime = validateWorkout(ladder, { ...run7, rep_units: 'time', rest_units: 'time' });
  assert.ok(!byTime.ok);
  assert.ok(byTime.errors.some((e) => /Step 2\.1 \(run\): the athlete wants reps measured by time/.test(e)), byTime.errors.join('\n'));
  assert.ok(byTime.errors.some((e) => /Step 2\.2 \(jog\): the athlete wants jog recoveries measured by time/.test(e)));
  // Warmup, cooldown, walks and easy running can use either unit.
  assert.ok(!byTime.errors.some((e) => /Step (1|3|2\.8)\b/.test(e)), byTime.errors.join('\n'));
  // Reps by time, jogs by distance.
  const timed = runWorkout([
    { ...easy7, distance_m: 3 * METERS_PER_MILE },
    { kind: 'repeat', reps: 5, steps: [{ kind: 'run', seconds: 180, pace: 'interval' }, { kind: 'jog', distance_m: 400, pace: 'jog' }] },
    { ...easy7, distance_m: 2 * METERS_PER_MILE },
  ]);
  assert.ok(validateWorkout(timed, { ...run7, rep_units: 'time', rest_units: 'distance' }).ok);
  assert.ok(!validateWorkout(timed, { ...run7, rep_units: 'distance' }).ok);
  assert.ok(!validateWorkout(timed, { ...run7, rest_units: 'time' }).ok);
  // A step with both keeps the unit asked for.
  const both = validateWorkout(runWorkout([easy7, { kind: 'run', seconds: 16, distance_m: 100, pace: 'fast_rep' }]), { ...run7, rep_units: 'time' });
  assert.ok(both.ok);
  assert.equal(both.workout.steps[1].seconds, 16);
  assert.equal(both.workout.steps[1].distance_m, undefined);
}

// --- generateWorkout retry flow ---

{
  // Valid on the first try: one request.
  const { call, sent } = replay('bike-sweet-spot-ok');
  const r = await generateWorkout('prompt', bike60, call);
  assert.ok(r.ok);
  assert.equal(r.attempts, 1);
  assert.equal(sent.length, 1);
  assert.equal(r.workout.title, 'Three Bridges');
}

{
  // Invalid, then fixed: Claude gets the problems back in a user message.
  const { call, sent } = replay('bike-power-as-percent', 'bike-sweet-spot-ok');
  const r = await generateWorkout('prompt', bike60, call);
  assert.ok(r.ok);
  assert.equal(r.attempts, 2);
  const second = sent[1];
  assert.equal(second.length, 3);
  assert.equal(second[1].role, 'assistant');
  assert.equal(second[2].role, 'user');
  assert.match(second[2].content, /The workout was rejected/);
  assert.match(second[2].content, /fraction of FTP/);
}

{
  // Invalid twice: give up after one retry and report the problems.
  const { call, sent } = replay('run-broken', 'run-broken');
  const r = await generateWorkout('prompt', run7, call);
  assert.ok(!r.ok);
  assert.equal(sent.length, 2);
  assert.equal(r.attempts, 2);
  assert.ok(r.problems.some((e) => e.includes('pace "mile"')));
  assert.match(r.error, /did not make sense/);
}

{
  // A reply that isn't JSON (shouldn't happen with structured outputs): fail without retrying.
  const { call, sent } = replay('text-only');
  const r = await generateWorkout('prompt', bike60, call);
  assert.ok(!r.ok);
  assert.equal(sent.length, 1);
  assert.match(r.error, /did not return a workout/);
}

{
  // Cut off at max_tokens or refused: fail without retrying.
  for (const stop_reason of ['max_tokens', 'refusal']) {
    const { call, sent } = replay({ ...reply('bike-sweet-spot-ok'), stop_reason });
    const r = await generateWorkout('prompt', bike60, call);
    assert.ok(!r.ok);
    assert.equal(sent.length, 1);
  }
}

{
  // API errors pass straight through.
  const call = async () => { throw new ApiError('The AI request failed (529)'); };
  await assert.rejects(generateWorkout('prompt', bike60, call), ApiError);
}

console.warn = warn;
console.log('generate-workout validation tests passed');
