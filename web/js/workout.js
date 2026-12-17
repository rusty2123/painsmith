// Workout structure helpers shared by display and exports.
//
// Bike step:  { kind: warmup|cooldown|steady|ramp|recovery|freeride, seconds, power_start, power_end?, cadence?, label? }
// Run step:   { kind: warmup|cooldown|run|jog|walk, distance_m? | seconds?, pace, label? }
// Repeat:     { kind: 'repeat', reps, steps: [...] }   (one level of nesting allowed)

import { METERS_PER_MILE } from './vdot.js';

export const isRepeat = (s) => s && s.kind === 'repeat';

// Expand repeats into a flat list of leaf steps (each tagged with its rep path).
export function flatten(steps, path = []) {
  const out = [];
  for (const s of steps || []) {
    if (isRepeat(s)) {
      const reps = Math.max(1, Math.round(s.reps || 1));
      for (let r = 0; r < reps; r++) out.push(...flatten(s.steps, [...path, r + 1]));
    } else out.push({ ...s, _path: path });
  }
  return out;
}

const WALK_METERS_PER_SEC = 1.35;

// Run step distance in meters. Time-based steps use the pace for that step.
export function runStepMeters(step, paces) {
  if (step.pace === 'rest' || step.kind === 'rest') return 0;
  if (step.distance_m) return step.distance_m;
  if (step.seconds) {
    if (step.pace === 'walk') return step.seconds * WALK_METERS_PER_SEC;
    const p = paces?.[step.pace]?.target || paces?.easy?.target || 540;
    return (step.seconds / p) * METERS_PER_MILE;
  }
  return 0;
}

// Run step duration in seconds. Distance-based steps use the pace for that step.
export function runStepSeconds(step, paces) {
  if (step.seconds) return step.seconds;
  if (step.pace === 'rest' || step.kind === 'rest') return 0;
  if (step.distance_m) {
    if (step.pace === 'walk') return step.distance_m / WALK_METERS_PER_SEC;
    const p = paces?.[step.pace]?.target || paces?.easy?.target || 540;
    return (step.distance_m / METERS_PER_MILE) * p;
  }
  return 0;
}

export function bikeTotalSeconds(steps) {
  return flatten(steps).reduce((a, s) => a + (s.seconds || 0), 0);
}

export function runTotals(steps, paces) {
  const flat = flatten(steps);
  return {
    meters: flat.reduce((a, s) => a + runStepMeters(s, paces), 0),
    seconds: flat.reduce((a, s) => a + runStepSeconds(s, paces), 0),
  };
}

const clone = (x) => JSON.parse(JSON.stringify(x));

const roundTo = (x, step) => Math.round(x / step) * step;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Change the rep count of the biggest top-level repeat so the session gets
// closer to the target. More time or distance means more work at the focus,
// not more easy filler. Returns the remaining difference.
function fitByReps(top, delta, sizeOfSteps, maxReps = 60) {
  const reps = top.filter(isRepeat).map((r) => ({ r, pass: sizeOfSteps(r.steps) }))
    .filter((x) => x.pass > 0)
    .sort((a, b) => b.pass * b.r.reps - a.pass * a.r.reps);
  if (!reps.length) return delta;
  const { r, pass } = reps[0];
  const current = Math.max(1, Math.round(r.reps));
  // Only fine-tune: Claude designs the session to the total, so the app never
  // more than halves or roughly 1.5x's the main set (which would wreck recoveries).
  const lo = Math.max(1, Math.ceil(current * 0.5));
  const hi = Math.min(maxReps, Math.max(current + 2, Math.floor(current * 1.5)));
  const wanted = clamp(current + Math.round(delta / pass), lo, hi);
  r.reps = wanted;
  return delta - (wanted - current) * pass;
}

// Scale every main-set step (not warmup or cooldown) by the same factor.
function scaleMain(top, factor, get, set) {
  const walk = (steps) => steps.forEach((s) => {
    if (isRepeat(s)) walk(s.steps);
    else if (!['warmup', 'cooldown', 'sprint'].includes(s.kind)) set(s, get(s) * factor);
  });
  walk(top);
}

// Fit a bike workout to the requested length: add or remove sets first,
// then tune warmup and cooldown within normal limits, then scale the main set.
export function normalizeBike(workout, targetSeconds) {
  const w = clone(workout);
  w.steps = (w.steps || []).filter(Boolean);
  for (const s of flatten(w.steps)) s.seconds = Math.max(5, Math.round(s.seconds || 0));
  if (!targetSeconds) return w;
  const top = w.steps;
  const total = () => bikeTotalSeconds(top);

  let delta = targetSeconds - total();
  if (Math.abs(delta) > 120) delta = fitByReps(top, delta, bikeTotalSeconds, 40);

  const tune = (step, lo, hi) => {
    if (!step || !delta) return;
    const next = clamp(step.seconds + delta, Math.min(lo, step.seconds), Math.max(hi, step.seconds));
    delta -= next - step.seconds;
    step.seconds = next;
  };
  tune([...top].reverse().find((s) => s.kind === 'cooldown'), 180, 900);
  tune(top.find((s) => s.kind === 'warmup'), 300, 1200);

  if (Math.abs(delta) > 30) {
    let main = 0;
    const walk = (steps, mult) => steps.forEach((s) => {
      if (isRepeat(s)) walk(s.steps, mult * Math.max(1, Math.round(s.reps)));
      else if (!['warmup', 'cooldown', 'sprint'].includes(s.kind)) main += s.seconds * mult;
    });
    walk(top, 1);
    if (main > 0) {
      const factor = clamp((main + delta) / main, 0.3, 3);
      scaleMain(top, factor, (s) => s.seconds, (s, v) => { s.seconds = Math.max(5, roundTo(v, 5)); });
    }
  }
  // Absorb the last few seconds of rounding in the cooldown (or the final step).
  const last = [...top].reverse().find((s) => s.kind === 'cooldown') || [...top].reverse().find((s) => !isRepeat(s));
  if (last) last.seconds = Math.max(30, last.seconds + (targetSeconds - total()));
  return w;
}

// Fit a run to the requested miles: add or remove reps/sets first, then tune
// warmup (0.75–3 mi) and cooldown (0.5–2.5 mi), then stretch the main run step.
export function normalizeRun(workout, targetMiles, paces) {
  const w = clone(workout);
  w.steps = (w.steps || []).filter(Boolean);
  if (!targetMiles) return w;
  const top = w.steps;
  const target = targetMiles * METERS_PER_MILE;
  const grid = 0.05 * METERS_PER_MILE;
  const metersOf = (steps) => runTotals(steps, paces).meters;

  let delta = target - metersOf(top);

  const tune = (step, loMi, hiMi, share = 1) => {
    if (!step || Math.abs(delta) < grid / 2) return;
    const current = runStepMeters(step, paces);
    const lo = Math.min(loMi * METERS_PER_MILE, current), hi = Math.max(hiMi * METERS_PER_MILE, current);
    const wanted = clamp(roundTo(current + delta * share, grid), lo, hi);
    delta -= wanted - current;
    delete step.seconds;
    step.distance_m = wanted;
  };
  const cooldown = [...top].reverse().find((s) => s.kind === 'cooldown');
  const warmup = top.find((s) => s.kind === 'warmup');
  const tuneEnds = () => {
    tune(warmup, 0.75, 3, cooldown ? 0.5 : 1);
    tune(cooldown, 0.5, 2.5);
    tune(warmup, 0.75, 3);
  };
  // Warmup and cooldown (within normal limits) absorb small gaps first, so
  // rest-heavy speed sets aren't multiplied just to add a few hundred meters.
  tuneEnds();
  if (Math.abs(delta) > 0.25 * METERS_PER_MILE) {
    delta = fitByReps(top, delta, metersOf);
    tuneEnds();
  }

  // No repeats to add (e.g. a steady marathon-pace run): lengthen the longest main step.
  if (Math.abs(delta) >= grid) {
    const main = top.filter((s) => !isRepeat(s) && s.kind === 'run' && ['easy', 'marathon', 'threshold'].includes(s.pace))
      .sort((a, b) => runStepMeters(b, paces) - runStepMeters(a, paces))[0];
    if (main) {
      const current = runStepMeters(main, paces);
      const wanted = Math.max(grid, roundTo(current + delta, grid));
      delete main.seconds;
      main.distance_m = wanted;
    }
  }
  return w;
}

export function formatDuration(seconds) {
  seconds = Math.round(seconds);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m && s) return `${m}m ${s}s`;
  if (m) return `${m} min`;
  return `${s} sec`;
}

export function formatDistance(meters) {
  // Long steady running reads best in miles; reps read best in meters.
  if (meters >= 1500 && Math.abs(meters - 1600) > 1 && Math.abs(meters - 3200) > 1) {
    return `${+(meters / METERS_PER_MILE).toFixed(2)} mi`;
  }
  return `${Math.round(meters)}m`;
}

export const ZONE_COLORS = [
  { max: 0.55, color: '#8a94a6', name: 'Recovery' },
  { max: 0.75, color: '#3b82f6', name: 'Endurance' },
  { max: 0.87, color: '#22c55e', name: 'Tempo' },
  { max: 0.94, color: '#eab308', name: 'Sweet spot' },
  { max: 1.05, color: '#f97316', name: 'Threshold' },
  { max: 1.2, color: '#ef4444', name: 'VO2 max' },
  { max: 99, color: '#a855f7', name: 'Anaerobic / sprint' },
];
export const zoneFor = (p) => ZONE_COLORS.find((z) => p <= z.max) || ZONE_COLORS.at(-1);

export const RUN_COLORS = {
  rest: '#4b5563', walk: '#8a94a6', jog: '#93c5fd', easy: '#3b82f6', marathon: '#22c55e', threshold: '#eab308',
  interval: '#f97316', repetition: '#ef4444', fast_rep: '#dc2626', sprint: '#a855f7',
};
export const RUN_HEIGHT = {
  rest: 0.06, walk: 0.15, jog: 0.3, easy: 0.4, marathon: 0.55, threshold: 0.65,
  interval: 0.78, repetition: 0.86, fast_rep: 0.93, sprint: 1,
};
