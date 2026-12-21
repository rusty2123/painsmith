// Checks the workout Claude returns before it reaches the app.
//
// Structured outputs guarantee the JSON shape, but not values that make sense:
// power as a percent (90) instead of a fraction (0.9), a pace the athlete doesn't have,
// a rest given in meters, or a session far from the requested length. Anything here that
// the app can't safely use is reported as an error, so Claude can be asked to fix it.
// Small slips (long labels, both distance and time on one step) are tidied up instead.
//
// Plain TypeScript with no Deno or Node APIs, so the Node tests can import it directly.

export type ValidationContext = {
  sport: 'bike' | 'run';
  // What the athlete asked for. Null or missing means "surprise me".
  duration_minutes?: number | null;
  total_miles?: number | null;
  // Run only: the athlete's paces, seconds per mile, keyed by pace name.
  paces?: Record<string, { target: number }>;
  // Run only: how the athlete wants hard reps and jog recoveries measured. Null means either is fine.
  rep_units?: 'time' | 'distance' | null;
  rest_units?: 'time' | 'distance' | null;
};

export type ValidationResult =
  | { ok: true; workout: Record<string, any> }
  | { ok: false; errors: string[] };

export const BIKE_KINDS = ['warmup', 'cooldown', 'steady', 'ramp', 'recovery', 'sprint', 'freeride'];
export const RUN_KINDS = ['warmup', 'cooldown', 'run', 'jog', 'walk', 'rest'];
export const RUN_PACES = ['easy', 'marathon', 'threshold', 'interval', 'repetition', 'fast_rep', 'sprint', 'jog', 'walk', 'rest'];
const RECOVERY_PACES = ['jog', 'walk', 'rest'];

export const METERS_PER_MILE = 1609.344;
const WALK_METERS_PER_SEC = 1.35;

// Limits. Generous on purpose: they catch broken output, not unusual coaching.
const LABEL_MAX = 40;
const OUTER_REPS_MAX = 20;
const INNER_REPS_MAX = 40;
const BIKE_POWER_MIN = 0.2;
const BIKE_POWER_MAX = 1.6; // anaerobic tops out around 1.5
const SPRINT_POWER_MAX = 2.5; // sprints ride with ERG off, so power is only a guide
const CADENCE_MIN = 40;
const CADENCE_MAX = 150;
const BIKE_STEP_MAX_SECONDS = 4 * 3600;
const RUN_STEP_MAX_SECONDS = 4 * 3600;
const RUN_STEP_MAX_METERS = 42195;
// The app fits the session to the exact total by changing reps by up to about 0.5x-1.5x
// and adjusting warmup and cooldown, so Claude's total has to land roughly in that window.
const TOTAL_LOW = 0.6;
const TOTAL_HIGH = 1.5;
// Bounds for "surprise me" sessions, matching the prompt (45-105 min, 3-10 mi) with slack.
const SURPRISE_MINUTES = [30, 150];
const SURPRISE_MILES = [2, 14];

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isRepeat = (s: any) => s && typeof s === 'object' && s.kind === 'repeat';

export function validateWorkout(input: unknown, ctx: ValidationContext): ValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['The workout must be an object.'] };
  }
  const w: Record<string, any> = structuredClone(input);

  if (typeof w.title !== 'string' || !w.title.trim()) errors.push('title is missing.');
  else w.title = w.title.trim().slice(0, 60);
  if (w.summary != null && typeof w.summary !== 'string') errors.push('summary must be a string.');
  if (!Array.isArray(w.steps) || !w.steps.length) {
    errors.push('steps is empty.');
    return { ok: false, errors };
  }

  const checkLeaf = ctx.sport === 'bike' ? checkBikeLeaf : (s: any, where: string) => checkRunLeaf(s, where, ctx);

  // depth 0: top level, 1: inside a repeat, 2: inside a nested repeat (no repeats allowed).
  const walk = (steps: any[], depth: number, prefix: string) => {
    steps.forEach((s, i) => {
      const where = `${prefix}${i + 1}`;
      if (!s || typeof s !== 'object' || Array.isArray(s)) {
        errors.push(`Step ${where} is not an object.`);
        return;
      }
      tidyLabel(s);
      if (isRepeat(s)) {
        if (depth >= 2) {
          errors.push(`Step ${where} nests repeats more than one level deep.`);
          return;
        }
        const max = depth === 0 ? OUTER_REPS_MAX : INNER_REPS_MAX;
        if (!isNum(s.reps) || s.reps < 1 || s.reps > max) {
          errors.push(`Step ${where}: reps must be 1-${max} (got ${JSON.stringify(s.reps)}).`);
        } else s.reps = Math.round(s.reps);
        if (!Array.isArray(s.steps) || !s.steps.length) {
          errors.push(`Step ${where}: a repeat needs at least one step.`);
          return;
        }
        walk(s.steps, depth + 1, `${where}.`);
      } else {
        checkLeaf(s, where).forEach((e) => errors.push(e));
      }
    });
  };
  walk(w.steps, 0, '');
  if (errors.length) return { ok: false, errors };

  const totalError = ctx.sport === 'bike' ? checkBikeTotal(w, ctx) : checkRunTotal(w, ctx);
  if (totalError) errors.push(totalError);
  if (errors.length) return { ok: false, errors };
  return { ok: true, workout: w };
}

function tidyLabel(s: any) {
  if (s.label == null) return;
  if (typeof s.label !== 'string') delete s.label;
  else if (s.label.length > LABEL_MAX) s.label = s.label.slice(0, LABEL_MAX).trimEnd();
}

function checkBikeLeaf(s: any, where: string): string[] {
  const errors: string[] = [];
  if (!BIKE_KINDS.includes(s.kind)) {
    return [`Step ${where}: kind "${s.kind}" is not one of ${BIKE_KINDS.join(', ')}.`];
  }
  if (!isNum(s.seconds) || s.seconds <= 0 || s.seconds > BIKE_STEP_MAX_SECONDS) {
    errors.push(`Step ${where}: seconds must be a positive number up to ${BIKE_STEP_MAX_SECONDS} (got ${JSON.stringify(s.seconds)}).`);
  }
  const max = s.kind === 'sprint' ? SPRINT_POWER_MAX : BIKE_POWER_MAX;
  const checkPower = (field: string, required: boolean) => {
    const p = s[field];
    if (p == null) {
      if (required) errors.push(`Step ${where}: ${field} is missing.`);
      return;
    }
    if (!isNum(p) || p < BIKE_POWER_MIN || p > max) {
      const hint = isNum(p) && p > 10 ? ' Power is a fraction of FTP, e.g. 0.9 for 90%.' : '';
      errors.push(`Step ${where} (${s.kind}): ${field} must be ${BIKE_POWER_MIN}-${max} (got ${JSON.stringify(p)}).${hint}`);
    }
  };
  checkPower('power_start', true);
  checkPower('power_end', false);
  if (s.kind === 'ramp' && s.power_end == null) errors.push(`Step ${where}: a ramp needs power_end.`);
  if (s.cadence != null && (!isNum(s.cadence) || s.cadence < CADENCE_MIN || s.cadence > CADENCE_MAX)) {
    errors.push(`Step ${where}: cadence must be ${CADENCE_MIN}-${CADENCE_MAX} rpm (got ${JSON.stringify(s.cadence)}).`);
  }
  return errors;
}

function checkRunLeaf(s: any, where: string, ctx: ValidationContext): string[] {
  const errors: string[] = [];
  if (!RUN_KINDS.includes(s.kind)) {
    return [`Step ${where}: kind "${s.kind}" is not one of ${RUN_KINDS.join(', ')}.`];
  }
  if (!RUN_PACES.includes(s.pace)) {
    return [`Step ${where}: pace "${s.pace}" is not one of ${RUN_PACES.join(', ')}.`];
  }
  if (!RECOVERY_PACES.includes(s.pace) && ctx.paces && !ctx.paces[s.pace]?.target) {
    errors.push(`Step ${where}: the athlete has no "${s.pace}" pace. Use one of ${Object.keys(ctx.paces).join(', ')}.`);
  }
  if ((s.kind === 'rest') !== (s.pace === 'rest')) {
    errors.push(`Step ${where}: kind "rest" and pace "rest" go together (got kind "${s.kind}", pace "${s.pace}").`);
  }
  if (s.kind === 'walk' && s.pace !== 'walk') {
    errors.push(`Step ${where}: a walk step needs pace "walk" (got "${s.pace}").`);
  }

  const hasMeters = s.distance_m != null;
  const hasSeconds = s.seconds != null;
  if (hasMeters && (!isNum(s.distance_m) || s.distance_m <= 0 || s.distance_m > RUN_STEP_MAX_METERS)) {
    errors.push(`Step ${where}: distance_m must be a positive number up to ${RUN_STEP_MAX_METERS} (got ${JSON.stringify(s.distance_m)}).`);
  }
  if (hasSeconds && (!isNum(s.seconds) || s.seconds <= 0 || s.seconds > RUN_STEP_MAX_SECONDS)) {
    errors.push(`Step ${where}: seconds must be a positive number up to ${RUN_STEP_MAX_SECONDS} (got ${JSON.stringify(s.seconds)}).`);
  }
  if (s.kind === 'rest') {
    if (!hasSeconds) errors.push(`Step ${where}: rest is given in seconds, not distance.`);
    else delete s.distance_m;
  } else if (!hasMeters && !hasSeconds) {
    errors.push(`Step ${where}: give distance_m or seconds.`);
  } else if (hasMeters && hasSeconds) {
    // The app reads distance for miles and seconds for time, so both would disagree.
    // Keep whichever the athlete asked for, or distance.
    if (wantedUnits(s, ctx) === 'time') delete s.distance_m;
    else delete s.seconds;
  } else {
    const wanted = wantedUnits(s, ctx);
    const what = s.kind === 'jog' ? 'jog recoveries' : 'reps';
    if (wanted === 'time' && !hasSeconds) {
      errors.push(`Step ${where} (${s.kind}): the athlete wants ${what} measured by time. Use seconds, not distance_m.`);
    } else if (wanted === 'distance' && !hasMeters) {
      errors.push(`Step ${where} (${s.kind}): the athlete wants ${what} measured by distance. Use distance_m, not seconds.`);
    }
  }
  return errors;
}

// The unit the athlete asked for on this step, if any: hard run reps and jog recoveries.
function wantedUnits(s: any, ctx: ValidationContext) {
  if (s.kind === 'run' && s.pace !== 'easy') return ctx.rep_units || null;
  if (s.kind === 'jog') return ctx.rest_units || null;
  return null;
}

// Leaf steps with repeats expanded.
function flatten(steps: any[]): any[] {
  const out: any[] = [];
  for (const s of steps) {
    if (isRepeat(s)) for (let r = 0; r < s.reps; r++) out.push(...flatten(s.steps));
    else out.push(s);
  }
  return out;
}

export function bikeTotalSeconds(steps: any[]) {
  return flatten(steps).reduce((a, s) => a + s.seconds, 0);
}

// Same rules as runStepMeters in web/js/workout.js.
export function runTotalMeters(steps: any[], paces: Record<string, { target: number }> = {}) {
  return flatten(steps).reduce((a, s) => {
    if (s.kind === 'rest' || s.pace === 'rest') return a;
    if (s.distance_m) return a + s.distance_m;
    if (s.pace === 'walk') return a + s.seconds * WALK_METERS_PER_SEC;
    const perMile = paces[s.pace]?.target || paces.easy?.target || 540;
    return a + (s.seconds / perMile) * METERS_PER_MILE;
  }, 0);
}

const fmtNum = (x: number) => String(+x.toFixed(1));

function checkBikeTotal(w: Record<string, any>, ctx: ValidationContext): string | null {
  const minutes = bikeTotalSeconds(w.steps) / 60;
  const target = Number(ctx.duration_minutes) || Number(w.chosen_total) || null;
  if (target) {
    if (minutes < target * TOTAL_LOW || minutes > target * TOTAL_HIGH) {
      return `The steps add up to ${fmtNum(minutes)} minutes, but the session should be ${fmtNum(target)} minutes. Redo the arithmetic and adjust the reps.`;
    }
  } else if (minutes < SURPRISE_MINUTES[0] || minutes > SURPRISE_MINUTES[1]) {
    return `The steps add up to ${fmtNum(minutes)} minutes. Choose 45-105 minutes and set chosen_total.`;
  }
  return null;
}

function checkRunTotal(w: Record<string, any>, ctx: ValidationContext): string | null {
  const miles = runTotalMeters(w.steps, ctx.paces) / METERS_PER_MILE;
  if (miles <= 0) return 'The session has no running in it.';
  const target = Number(ctx.total_miles) || Number(w.chosen_total) || null;
  if (target) {
    if (miles < target * TOTAL_LOW || miles > target * TOTAL_HIGH) {
      return `The steps add up to ${fmtNum(miles)} miles, but the session should be ${fmtNum(target)} miles including warmup, recoveries and cooldown. Redo the arithmetic and adjust the reps.`;
    }
  } else if (miles < SURPRISE_MILES[0] || miles > SURPRISE_MILES[1]) {
    return `The steps add up to ${fmtNum(miles)} miles. Choose 3-10 miles and set chosen_total.`;
  }
  return null;
}
