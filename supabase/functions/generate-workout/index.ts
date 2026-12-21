// Generates a creative bike or run workout with Claude.
// Secrets: ANTHROPIC_API_KEY (required), ANTHROPIC_MODEL (optional), DAILY_LIMIT (optional).
// Deployed automatically from main by the Supabase GitHub integration.

import { corsHeaders, json, requireUser, serviceClient } from '../_shared/common.ts';
import { COACHING_GUIDE } from './coaching-guide.ts';
import { ApiError, generateWorkout, type CallClaude } from './generate.ts';
import type { ValidationContext } from './validate.ts';

const MODEL = Deno.env.get('ANTHROPIC_MODEL') || 'claude-sonnet-5-5';
const DAILY_LIMIT = Number(Deno.env.get('DAILY_LIMIT') || 30);

const BIKE_FOCUS: Record<string, string> = {
  endurance: 'Endurance (zone 2)',
  sweet_spot: 'Sweet spot',
  ftp: 'FTP / threshold',
  vo2: 'VO2 max',
  sprint: 'Sprint / neuromuscular',
};
const RUN_FOCUS: Record<string, string> = {
  easy: 'Easy',
  marathon: 'Marathon pace',
  threshold: 'Threshold',
  interval: 'VO2 max (interval pace)',
  repetition: 'Repetition (about mile race pace)',
  fast_rep: 'Fast repetition (about 800m race pace)',
  sprint: 'Sprint',
};

const BIKE_SPARKS = [
  'a ladder or pyramid', 'over-unders that cross threshold', 'a cadence-play set (high and low rpm at the same power)',
  'descending interval lengths with rising power', 'a broken interval (long effort split by tiny recoveries)',
  'surges on top of a steady effort', 'a progressive build that finishes hardest', 'mixed-zone blocks that tell a story (like a breakaway)',
  'micro-intervals (e.g. 30/15s or 40/20s)', 'a hard start that settles into the target zone', 'a finisher set that is different from the main set',
];
const RUN_SPARKS = [
  'a ladder down', 'a pyramid', 'cut-downs where each rep gets faster', 'mixed-pace sets that move between two or three paces',
  'a broken tempo (long reps with short jogs)', 'a fartlek on time instead of distance', 'sets with walk recoveries between sets and jog recoveries between reps',
  'a progression that finishes at a faster pace than the focus', 'a pre-fatigue block at a slower pace followed by faster reps',
  'a race-simulation that mimics a tactical finish', 'a speed finisher (strides or short fast reps) after the main set',
];

const runLeaf = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['warmup', 'cooldown', 'run', 'jog', 'walk', 'rest'] },
    distance_m: { type: 'number', description: 'Distance in meters. Use this OR seconds. Never for rest.' },
    seconds: { type: 'number', description: 'Duration in seconds. Use this OR distance_m.' },
    pace: { type: 'string', enum: ['easy', 'marathon', 'threshold', 'interval', 'repetition', 'fast_rep', 'sprint', 'jog', 'walk', 'rest'] },
    label: { type: 'string', description: 'Optional short cue, max 40 characters.' },
  },
  required: ['kind', 'pace'],
  additionalProperties: false,
};
const bikeLeaf = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['warmup', 'cooldown', 'steady', 'ramp', 'recovery', 'sprint', 'freeride'] },
    seconds: { type: 'number' },
    power_start: { type: 'number', description: 'Fraction of FTP, e.g. 0.9' },
    power_end: { type: 'number', description: 'For warmup, cooldown and ramp: ending fraction of FTP' },
    cadence: { type: 'number', description: 'Optional target rpm' },
    label: { type: 'string', description: 'Optional short cue shown on screen, max 40 characters.' },
  },
  required: ['kind', 'seconds', 'power_start'],
  additionalProperties: false,
};

function schemaFor(leaf: Record<string, unknown>) {
  const innerRepeat = {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['repeat'] },
      reps: { type: 'integer', description: '1 to 40' },
      label: { type: 'string' },
      steps: { type: 'array', items: leaf },
    },
    required: ['kind', 'reps', 'steps'],
    additionalProperties: false,
  };
  const outerRepeat = {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['repeat'] },
      reps: { type: 'integer', description: '1 to 20' },
      label: { type: 'string', description: 'Set name, e.g. "Ladder"' },
      steps: { type: 'array', items: { anyOf: [leaf, innerRepeat] } },
    },
    required: ['kind', 'reps', 'steps'],
    additionalProperties: false,
  };
  return {
    type: 'object',
    properties: {
      plan: { type: 'string', description: 'Think first: purpose, recovery logic, and the arithmetic for the total. 3-8 sentences.' },
      title: { type: 'string', description: 'Catchy, specific name, max 40 characters' },
      summary: { type: 'string', description: 'One or two sentences describing the session' },
      chosen_focus: { type: 'string', description: 'The focus key used (matters when the user said surprise me)' },
      chosen_total: { type: 'number', description: 'Total minutes (bike) or miles (run) you designed for' },
      steps: { type: 'array', items: { anyOf: [leaf, outerRepeat] } },
    },
    required: ['plan', 'title', 'summary', 'chosen_focus', 'chosen_total', 'steps'],
    additionalProperties: false,
  };
}

const fmt = (sec: number) => {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const pick = <T>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];

type Pace = { target: number; fast: number; slow: number };

const UNITS = ['time', 'distance'];
const STYLES = ['simple', 'mixed'];
// Null means "surprise me".
const oneOf = (x: unknown, allowed: string[]) => (allowed.includes(x as string) ? (x as string) : null);

// The athlete's choice between plain repeats and a creative structure.
function styleLines(style: string | null, sport: 'bike' | 'run', spark: string): string[] {
  const examples = sport === 'bike'
    ? '5 x 5 min VO2 max, 3 x 12 min sweet spot, 2 x 20 min FTP'
    : '5 x 1000m at interval pace, 3 x 10 min threshold, 8 x 400m repetition';
  const simple = `The main set is identical reps at the focus intensity with the same recovery after each, like ${examples}. `
    + 'No ladders, pyramids, mixed paces, surges or finishers: skip the creativity checklist for the main set. '
    + 'Normal warmup and cooldown (strides or openers in the warmup are fine). If the volume needs it, split the reps into '
    + '2-3 identical sets with a longer break between them.';
  if (style === 'simple') return [`Session style: SIMPLE REPEATS. The athlete wants a classic, no-frills session. ${simple}`];
  if (style === 'mixed') {
    return ['Session style: mixed. The athlete wants variety and a creative structure.',
      `Creative spark (use it, twist it, or ignore it if something better fits): ${spark}.`];
  }
  return [`Session style: surprise me. Either give a creative structure, or a simple-repeats session (${simple}) Pick what suits the focus today.`,
    `Creative spark if you go creative (use it, twist it, or ignore it): ${spark}.`];
}

function unitLines(repUnits: string | null, restUnits: string | null): string[] {
  const lines: string[] = [];
  if (repUnits === 'time') lines.push('Reps by TIME: every hard "run" step (any pace except easy) uses seconds, not distance_m. Example: 5 x 3 min, not 5 x 800m.');
  else if (repUnits === 'distance') lines.push('Reps by DISTANCE: every hard "run" step (any pace except easy) uses distance_m, not seconds. Example: 5 x 800m, not 5 x 3 min.');
  else lines.push('Rep units: surprise me. Measure the reps by time or distance, whichever suits the session.');
  if (restUnits === 'time') lines.push('Jog recoveries by TIME: every "jog" step uses seconds, not distance_m (e.g. 2 min jog).');
  else if (restUnits === 'distance') lines.push('Jog recoveries by DISTANCE: every "jog" step uses distance_m, not seconds (e.g. 400m jog).');
  else lines.push('Jog recovery units: surprise me. Give jogs in time or distance, whichever suits the session.');
  return lines;
}

function buildPrompt(body: Record<string, any>, recentTitles: string[]) {
  const notes = String(body.notes || '').slice(0, 300).trim();
  const lines: string[] = [];

  if (body.sport === 'bike') {
    lines.push('Design an indoor smart-trainer ride for Zwift. Steady blocks run in ERG mode; sprint steps run with ERG off.');
    lines.push(BIKE_FOCUS[body.focus]
      ? `Focus: ${BIKE_FOCUS[body.focus]} (key "${body.focus}").`
      : `Focus: surprise me. Pick one of ${Object.keys(BIKE_FOCUS).join(', ')} and set chosen_focus to it.`);
    lines.push(body.duration_minutes
      ? `Total length: exactly ${body.duration_minutes} minutes including warmup and cooldown.`
      : 'Total length: surprise me. Choose 45-105 minutes that suit the focus and set chosen_total.');
    lines.push(...styleLines(oneOf(body.style, STYLES), 'bike', pick(BIKE_SPARKS)));
  } else {
    const paces: Record<string, Pace> = body.paces || {};
    const paceLines = Object.entries(paces)
      .filter(([k]) => k !== 'walk')
      .map(([k, p]) => `- ${k}: ${fmt(p.target)}/mi (400m in ${fmt((p.target * 400) / 1609.344)}, 100m in ${((p.target * 100) / 1609.344).toFixed(1)}s)`)
      .join('\n');
    lines.push('Design a running session.');
    lines.push(`Athlete VDOT ${Number(body.vdot).toFixed(1)}. Training paces:\n${paceLines}`);
    lines.push(RUN_FOCUS[body.focus]
      ? `Pace focus: ${RUN_FOCUS[body.focus]} (key "${body.focus}").`
      : `Pace focus: surprise me. Pick one of ${Object.keys(RUN_FOCUS).join(', ')} and set chosen_focus to it.`);
    lines.push(body.total_miles
      ? `Total distance: ${body.total_miles} miles including warmup, recoveries and cooldown.`
      : 'Total distance: surprise me. Choose a total that suits this athlete and focus (3-10 miles) and set chosen_total.');
    if (body.focus !== 'easy') lines.push(...unitLines(oneOf(body.rep_units, UNITS), oneOf(body.rest_units, UNITS)));
    lines.push(...styleLines(oneOf(body.style, STYLES), 'run', pick(RUN_SPARKS)));
  }
  if (recentTitles.length) lines.push(`Recent sessions this athlete already got (make this one clearly different): ${recentTitles.join('; ')}.`);
  if (notes) lines.push(`Athlete note: ${notes}`);
  lines.push('Follow the coaching guide, especially the recovery rules. Return the finished session as JSON in the required format.');
  return lines.join('\n\n');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const db = serviceClient();
  const user = await requireUser(req, db);
  if (user instanceof Response) return user;

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'Bad JSON' }, 400); }
  if (!['bike', 'run'].includes(body.sport)) return json({ error: 'sport must be bike or run' }, 400);
  if (body.sport === 'run' && !(Number(body.vdot) > 20 && body.paces)) {
    return json({ error: 'Runs need a race time first' }, 400);
  }
  if (body.duration_minutes != null) body.duration_minutes = Math.min(300, Math.max(15, Number(body.duration_minutes)));
  if (body.total_miles != null) body.total_miles = Math.min(26, Math.max(1, Number(body.total_miles)));

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) return json({ error: 'The server is missing ANTHROPIC_API_KEY' }, 500);

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await db.from('ai_usage').select('id', { count: 'exact', head: true })
    .eq('user_id', user.id).gte('created_at', since);
  if ((count ?? 0) >= DAILY_LIMIT) {
    return json({ error: `Daily limit of ${DAILY_LIMIT} workouts reached. Try again tomorrow.` }, 429);
  }

  const { data: recent } = await db.from('workouts').select('title')
    .eq('user_id', user.id).eq('sport', body.sport)
    .order('created_at', { ascending: false }).limit(8);
  const recentTitles = (recent || []).map((r) => r.title).filter(Boolean);

  const schema = schemaFor(body.sport === 'bike' ? bikeLeaf : runLeaf);

  // Structured outputs make Claude reply with JSON that matches the schema, so there is
  // no tool call to force or nudge (current models reject a forced tool_choice anyway).
  // The workout is then validated, and Claude gets one chance to fix any problems.
  const callClaude: CallClaude = async (messages) => {
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 16000,
        system: [{ type: 'text', text: COACHING_GUIDE, cache_control: { type: 'ephemeral' } }],
        output_config: { format: { type: 'json_schema', schema } },
        messages,
      }),
    });
    if (!resp.ok) {
      const detail = await resp.text();
      console.error('Anthropic error', resp.status, detail);
      let reason = '';
      try { reason = JSON.parse(detail)?.error?.message || ''; } catch { reason = detail.slice(0, 200); }
      throw new ApiError(`The AI request failed (${resp.status})${reason ? ': ' + reason : '. Try again in a moment.'}`);
    }
    return await resp.json();
  };

  const ctx: ValidationContext = {
    sport: body.sport,
    duration_minutes: body.duration_minutes ?? null,
    total_miles: body.total_miles ?? null,
    paces: body.sport === 'run' ? body.paces : undefined,
    rep_units: body.sport === 'run' && body.focus !== 'easy' ? oneOf(body.rep_units, UNITS) as 'time' | 'distance' | null : null,
    rest_units: body.sport === 'run' && body.focus !== 'easy' ? oneOf(body.rest_units, UNITS) as 'time' | 'distance' | null : null,
  };
  let outcome;
  try {
    outcome = await generateWorkout(buildPrompt(body, recentTitles), ctx, callClaude);
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message }, e.status);
    throw e;
  }
  if (!outcome.ok) {
    console.error('Workout generation failed after', outcome.attempts, 'requests', outcome.problems);
    return json({ error: outcome.error }, 502);
  }

  await db.from('ai_usage').insert({ user_id: user.id });
  return json({ workout: outcome.workout, model: MODEL });
});