// Jack Daniels / Jimmy Gilbert VDOT formulas.
// All velocities in meters per minute, times in minutes unless noted.

export const METERS_PER_MILE = 1609.344;

export const RACE_DISTANCES = [
  { id: '1500', label: '1500m', meters: 1500 },
  { id: '1600', label: '1600m', meters: 1600 },
  { id: 'mile', label: 'Mile', meters: METERS_PER_MILE },
  { id: '3000', label: '3000m', meters: 3000 },
  { id: '3200', label: '3200m', meters: 3200 },
  { id: '5k', label: '5K', meters: 5000 },
  { id: '8k', label: '8K', meters: 8000 },
  { id: '10k', label: '10K', meters: 10000 },
  { id: '15k', label: '15K', meters: 15000 },
  { id: 'half', label: 'Half marathon', meters: 21097.5 },
  { id: 'marathon', label: 'Marathon', meters: 42195 },
];

export const PACE_FOCUS = [
  { id: 'easy', label: 'Easy' },
  { id: 'marathon', label: 'Marathon' },
  { id: 'threshold', label: 'Threshold' },
  { id: 'interval', label: 'VO2 max (interval)' },
  { id: 'repetition', label: 'Repetition (~mile race pace)' },
  { id: 'fast_rep', label: 'Fast repetition (~800 race pace)' },
  { id: 'sprint', label: 'Sprint' },
];

function vo2FromVelocity(v) {
  return -4.6 + 0.182258 * v + 0.000104 * v * v;
}

function fractionSustained(tMin) {
  return 0.8 + 0.1894393 * Math.exp(-0.012778 * tMin) + 0.2989558 * Math.exp(-0.1932605 * tMin);
}

export function computeVdot(meters, seconds) {
  const t = seconds / 60;
  const v = meters / t;
  return vo2FromVelocity(v) / fractionSustained(t);
}

// Velocity (m/min) at which VO2 equals fraction * vdot.
export function velocityAtFraction(vdot, fraction) {
  const a = 0.000104, b = 0.182258, c = -4.6 - fraction * vdot;
  return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
}

// Predicted race time in seconds for a distance, found by bisection.
export function predictRaceSeconds(vdot, meters) {
  let lo = 0.5, hi = 600; // minutes
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (computeVdot(meters, mid * 60) > vdot) lo = mid; else hi = mid;
  }
  return ((lo + hi) / 2) * 60;
}

// Seconds per mile helpers
const secPerMileFromVelocity = (v) => (METERS_PER_MILE / v) * 60;
const secPerMileFromRace = (vdot, meters) => predictRaceSeconds(vdot, meters) / (meters / METERS_PER_MILE);

// Training paces in seconds per mile. Each has a target and a fast/slow range.
export function trainingPaces(vdot) {
  const easySlow = secPerMileFromVelocity(velocityAtFraction(vdot, 0.62));
  const easyFast = secPerMileFromVelocity(velocityAtFraction(vdot, 0.70));
  const marathon = secPerMileFromRace(vdot, 42195);
  const threshold = secPerMileFromVelocity(velocityAtFraction(vdot, 0.88));
  const interval = secPerMileFromVelocity(velocityAtFraction(vdot, 0.98));
  const repetition = secPerMileFromRace(vdot, METERS_PER_MILE);
  const fastRep = secPerMileFromRace(vdot, 800);
  const sprint = secPerMileFromRace(vdot, 400) * 0.97;
  const band = (s, pct) => ({ target: s, fast: s * (1 - pct), slow: s * (1 + pct) });
  return {
    easy: { target: (easySlow + easyFast) / 2, fast: easyFast, slow: easySlow },
    marathon: band(marathon, 0.012),
    threshold: band(threshold, 0.012),
    interval: band(interval, 0.012),
    repetition: band(repetition, 0.01),
    fast_rep: band(fastRep, 0.01),
    sprint: { target: sprint, fast: sprint * 0.95, slow: sprint * 1.02 },
    jog: { target: easySlow + 45, fast: easySlow, slow: easySlow + 120 },
    walk: { target: 1200, fast: 900, slow: 1500 },
  };
}

export const PACE_LABELS = {
  easy: 'Easy', marathon: 'Marathon', threshold: 'Threshold', interval: 'Interval',
  repetition: 'Repetition', fast_rep: 'Fast rep', sprint: 'Sprint', jog: 'Jog', walk: 'Walk', rest: 'Rest',
};

export function formatClock(totalSeconds, { tenths = false } = {}) {
  if (!isFinite(totalSeconds)) return '–';
  const neg = totalSeconds < 0;
  let s = Math.abs(totalSeconds);
  if (!tenths) s = Math.round(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  let sec = s % 60;
  let secStr = tenths ? sec.toFixed(1) : String(Math.round(sec));
  if (secStr.startsWith('60')) { sec = 0; secStr = tenths ? '0.0' : '0'; }
  const pad = (n) => String(n).padStart(2, '0');
  const secPadded = tenths ? (sec < 10 ? '0' + secStr : secStr) : pad(Number(secStr));
  const body = h > 0 ? `${h}:${pad(m)}:${secPadded}` : `${m}:${secPadded}`;
  return (neg ? '-' : '') + body;
}

export const formatPace = (secPerMile) => `${formatClock(secPerMile)}/mi`;

export function parseClock(text) {
  if (!text) return NaN;
  const parts = String(text).trim().split(':').map((p) => p.trim());
  if (parts.some((p) => p === '' || isNaN(Number(p)))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}
