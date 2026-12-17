// Exports: Zwift .zwo files and Intervals.icu workout text.

import { flatten, isRepeat } from './workout.js';
import { METERS_PER_MILE, formatClock } from './vdot.js';

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
}[c]));

const p2 = (x) => Number(x).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');

function zwoLeaf(s) {
  const d = Math.round(s.seconds);
  const cad = s.cadence ? ` Cadence="${Math.round(s.cadence)}"` : '';
  const text = s.label ? `\n      <textevent timeoffset="0" message="${esc(s.label)}"/>\n    ` : '';
  const start = s.power_start ?? 0.6;
  const end = s.power_end ?? start;
  const wrap = (tag, attrs) => text
    ? `    <${tag} ${attrs}${cad}>${text}</${tag}>`
    : `    <${tag} ${attrs}${cad}/>`;
  switch (s.kind) {
    case 'sprint':
      // All-out efforts are ridden with ERG off.
      return `    <FreeRide Duration="${d}" FlatRoad="1"${cad}>\n      <textevent timeoffset="0" message="${esc(s.label || 'SPRINT! All out')}"/>\n    </FreeRide>`;
    case 'warmup':
      return wrap('Warmup', `Duration="${d}" PowerLow="${p2(start)}" PowerHigh="${p2(end)}"`);
    case 'cooldown':
      return wrap('Cooldown', `Duration="${d}" PowerLow="${p2(start)}" PowerHigh="${p2(end)}"`);
    case 'ramp':
      return wrap('Ramp', `Duration="${d}" PowerLow="${p2(start)}" PowerHigh="${p2(end)}"`);
    case 'freeride':
      return wrap('FreeRide', `Duration="${d}" FlatRoad="1"`);
    default:
      return wrap('SteadyState', `Duration="${d}" Power="${p2(start)}"`);
  }
}

// A repeat of exactly two steady steps maps onto Zwift's native IntervalsT block.
function asIntervalsT(rep) {
  if (!isRepeat(rep) || rep.steps?.length !== 2) return null;
  const [on, off] = rep.steps;
  const steady = (s) => s && !isRepeat(s) && ['steady', 'recovery'].includes(s.kind || 'steady');
  if (!steady(on) || !steady(off)) return null;
  const attrs = [
    `Repeat="${Math.round(rep.reps)}"`,
    `OnDuration="${Math.round(on.seconds)}"`, `OffDuration="${Math.round(off.seconds)}"`,
    `OnPower="${p2(on.power_start)}"`, `OffPower="${p2(off.power_start)}"`,
  ];
  if (on.cadence) attrs.push(`Cadence="${Math.round(on.cadence)}"`);
  if (off.cadence) attrs.push(`CadenceResting="${Math.round(off.cadence)}"`);
  const text = on.label ? `\n      <textevent timeoffset="0" message="${esc(on.label)}"/>\n    ` : '';
  return text ? `    <IntervalsT ${attrs.join(' ')}>${text}</IntervalsT>` : `    <IntervalsT ${attrs.join(' ')}/>`;
}

export function toZwo(workout, { author = 'Painsmith' } = {}) {
  const lines = [];
  for (const s of workout.steps || []) {
    const native = asIntervalsT(s);
    if (native) lines.push(native);
    else if (isRepeat(s)) lines.push(...flatten([s]).map(zwoLeaf));
    else lines.push(zwoLeaf(s));
  }
  return `<workout_file>
  <author>${esc(author)}</author>
  <name>${esc(workout.title)}</name>
  <description>${esc(workout.summary)}</description>
  <sportType>bike</sportType>
  <tags>
    <tag name="${esc(workout.focus_label || 'Custom')}"/>
  </tags>
  <workout>
${lines.join('\n')}
  </workout>
</workout_file>
`;
}

export function zwoFilename(workout) {
  const base = (workout.title || 'workout').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_');
  return `${base || 'workout'}.zwo`;
}

// ---------- Intervals.icu workout text ----------
// Notes on the syntax: "m" is minutes and "mtr" is meters. Nested repeats
// aren't supported, so an outer repeat that contains a repeat is unrolled.

function icuTime(seconds) {
  const s = Math.round(seconds);
  const m = Math.floor(s / 60), r = s % 60;
  if (!m) return `${r}s`;
  if (!r) return `${m}m`;
  return `${m}m${r}s`;
}

const cleanLabel = (t) => String(t || '').replace(/[\r\n]+/g, ' ').replace(/^-+/, '').trim();

function icuBikeLeaf(s) {
  const pct = (x) => Math.round((x ?? 0.6) * 100);
  const label = cleanLabel(s.label);
  const cad = s.cadence ? ` ${Math.round(s.cadence)}rpm` : '';
  let target;
  if (s.kind === 'freeride' || s.kind === 'sprint') target = 'freeride';
  else if (['warmup', 'cooldown', 'ramp'].includes(s.kind) && s.power_end != null && s.power_end !== s.power_start) {
    target = `ramp ${pct(s.power_start)}-${pct(s.power_end)}%`;
  } else target = `${pct(s.power_start)}%`;
  const name = label || (s.kind === 'sprint' ? 'Sprint all out' : '');
  return `- ${name ? name + ' ' : ''}${icuTime(s.seconds)} ${target}${cad}`;
}

const paceStr = (secPerMile) => formatClock(secPerMile);

function icuRunLeaf(s, paces) {
  const label = cleanLabel(s.label);
  let dist;
  if (s.distance_m) {
    const miles = s.distance_m / METERS_PER_MILE;
    const isRoundMeters = Math.abs(s.distance_m - Math.round(s.distance_m / 50) * 50) < 1;
    dist = s.distance_m >= 1500 && !isRoundMeters ? `${+miles.toFixed(2)}mi` : `${Math.round(s.distance_m)}mtr`;
  } else dist = icuTime(s.seconds || 60);
  if (s.pace === 'rest' || s.kind === 'rest') return `- ${label || 'Rest'} ${icuTime(s.seconds || 60)} intensity=rest`;
  if (s.pace === 'walk') return `- ${label || 'Walk'} ${dist} intensity=rest`;
  const p = paces?.[s.pace];
  const target = p ? ` ${paceStr(p.slow)}-${paceStr(p.fast)}/mi Pace` : '';
  const intensity = s.kind === 'warmup' ? ' intensity=warmup'
    : s.kind === 'cooldown' ? ' intensity=cooldown'
    : s.pace === 'jog' ? ' intensity=recovery' : '';
  return `- ${label ? label + ' ' : ''}${dist}${target}${intensity}`;
}

export function toIntervalsText(workout, sport, paces) {
  const leaf = sport === 'bike' ? icuBikeLeaf : (s) => icuRunLeaf(s, paces);
  const blocks = [];
  const sectionName = (s) => (s.kind === 'warmup' ? 'Warmup' : s.kind === 'cooldown' ? 'Cooldown' : null);

  const emitRepeat = (rep, name) => {
    const inner = rep.steps || [];
    if (inner.some(isRepeat)) {
      // Unroll the outer repeat: each pass becomes its own section(s).
      for (let r = 1; r <= Math.round(rep.reps || 1); r++) {
        let loose = [];
        const flushLoose = () => {
          if (loose.length) blocks.push([`${name} ${r}`, ...loose.map(leaf)]);
          loose = [];
        };
        for (const s of inner) {
          if (isRepeat(s)) {
            flushLoose();
            const reps = Math.round(s.reps || 1);
            blocks.push([reps > 1 ? `${name} ${r} ${reps}x` : `${name} ${r}`, ...flatten(s.steps).map(leaf)]);
          } else loose.push(s);
        }
        flushLoose();
      }
    } else if (Math.round(rep.reps) <= 1) {
      blocks.push([name, ...inner.map(leaf)]);
    } else {
      blocks.push([`${name} ${Math.round(rep.reps)}x`, ...inner.map(leaf)]);
    }
  };

  let setCount = 0;
  let loose = [];
  const flush = () => {
    if (loose.length) blocks.push([null, ...loose.map(leaf)]);
    loose = [];
  };
  for (const s of workout.steps || []) {
    if (isRepeat(s)) {
      flush();
      setCount++;
      emitRepeat(s, cleanLabel(s.label) || `Set${setCount > 1 ? ' ' + setCount : ''}`);
    } else if (sectionName(s)) {
      flush();
      blocks.push([sectionName(s), leaf(s)]);
    } else loose.push(s);
  }
  flush();
  return blocks.map((b) => b.filter((l) => l !== null).join('\n')).join('\n\n');
}
