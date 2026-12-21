import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY, USERNAME_DOMAIN } from '../config.js';
import {
  RACE_DISTANCES, PACE_FOCUS, PACE_LABELS, METERS_PER_MILE,
  computeVdot, trainingPaces, formatPace, formatClock, parseClock,
} from './vdot.js';
import {
  isRepeat, flatten, normalizeBike, normalizeRun, bikeTotalSeconds, runTotals,
  runStepMeters, runStepSeconds, formatDuration, formatDistance,
  zoneFor, RUN_COLORS, RUN_HEIGHT,
} from './workout.js';
import { toZwo, zwoFilename, toIntervalsText } from './export.js';
import { burst, celebrate } from './fx.js';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const app = document.getElementById('app');

const BIKE_FOCUS = [
  { id: 'endurance', label: 'Endurance', emoji: '🌄', sub: 'Steady zone 2 with a twist' },
  { id: 'sweet_spot', label: 'Sweet spot', emoji: '🍯', sub: '88–94% FTP' },
  { id: 'ftp', label: 'FTP', emoji: '📈', sub: 'Threshold work' },
  { id: 'vo2', label: 'VO2 max', emoji: '🫁', sub: 'Hard 2–6 min efforts' },
  { id: 'sprint', label: 'Sprint', emoji: '⚡', sub: 'Short, maximal power' },
];
const RUN_EMOJI = { easy: '🌿', marathon: '🛣️', threshold: '🎯', interval: '🫁', repetition: '🏁', fast_rep: '🔥', sprint: '⚡' };
const focusLabel = (sport, id) => (sport === 'bike'
  ? BIKE_FOCUS.find((f) => f.id === id)?.label
  : PACE_FOCUS.find((f) => f.id === id)?.label) || 'Surprise';

const state = {
  session: null,
  profile: null,
  isAdmin: false,
  wizard: null,
  current: null,  // { id, sport, focus, workout, context, request, created_at }
  busy: false,
};

// ---------- utilities ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

let toastTimer;
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast' + (isError ? ' error' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 3000);
}

async function callFunction(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch { /* keep default */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

function download(filename, text, type = 'application/xml') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const toEmail = (name) => {
  const n = name.trim().toLowerCase();
  return n.includes('@') ? n : `${n.replace(/[^a-z0-9._-]/g, '')}@${USERNAME_DOMAIN}`;
};
const displayLogin = (email) => (email || '').endsWith('@' + USERNAME_DOMAIN) ? email.split('@')[0] : email;

// ---------- auth & routing ----------
async function loadProfile() {
  const uid = state.session.user.id;
  const [{ data: profile }, { data: admin }] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', uid).maybeSingle(),
    supabase.from('admins').select('user_id').eq('user_id', uid).maybeSingle(),
  ]);
  state.profile = profile || { id: uid };
  state.isAdmin = !!admin;
  document.getElementById('admin-link').hidden = !state.isAdmin;
}

function setNav(active) {
  document.getElementById('topbar').hidden = !state.session;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === active));
}

async function route() {
  if (!state.session) { setNav(null); return renderLogin(); }
  const [, page, arg] = (location.hash || '#/new').split('/');
  setNav(page === 'w' ? 'history' : page);
  switch (page) {
    case 'history': return renderHistory();
    case 'settings': return renderSettings();
    case 'admin': return state.isAdmin ? renderAdmin() : (location.hash = '#/new');
    case 'w': return renderSaved(arg);
    case 'result': return state.current ? renderResult() : (location.hash = '#/new');
    default: return renderWizard();
  }
}

window.addEventListener('hashchange', route);

supabase.auth.onAuthStateChange((event, session) => {
  const wasSignedIn = !!state.session;
  state.session = session;
  // Defer: calling Supabase from inside this callback can deadlock.
  if (event === 'SIGNED_IN' && !wasSignedIn) {
    setTimeout(async () => { await loadProfile(); route(); }, 0);
  } else if (event === 'SIGNED_OUT') {
    state.profile = null; state.current = null; state.wizard = null;
    setTimeout(route, 0);
  }
});

(async () => {
  if (SUPABASE_URL.includes('YOUR-PROJECT')) {
    app.innerHTML = `<div class="card"><h1>Almost there</h1><p>Open <code>config.js</code> and fill in your Supabase URL and anon key.</p></div>`;
    return;
  }
  const { data } = await supabase.auth.getSession();
  state.session = data.session;
  if (state.session) await loadProfile();
  route();
})();

// ---------- login ----------
function renderLogin() {
  app.innerHTML = `
    <div class="login">
      <div class="logo">Pain<span class="smith">smith</span></div>
      <p class="muted">Workouts forged to hurt. Invite only, so ask Coach Chase for a login.</p>
      <form id="login-form" class="card">
        <label for="login-user">Username or email</label>
        <input id="login-user" autocomplete="username" autocapitalize="none" required>
        <label for="login-pass">Password</label>
        <input id="login-pass" type="password" autocomplete="current-password" required>
        <p id="login-error" class="error-text small" hidden></p>
        <button class="btn-block" style="margin-top:1rem">Sign in</button>
      </form>
    </div>`;
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    const { error } = await supabase.auth.signInWithPassword({
      email: toEmail(document.getElementById('login-user').value),
      password: document.getElementById('login-pass').value,
    });
    btn.disabled = false;
    if (error) {
      const el = document.getElementById('login-error');
      el.textContent = error.message === 'Invalid login credentials' ? 'That username and password didn’t match.' : error.message;
      el.hidden = false;
    } else {
      location.hash = '#/new';
    }
  });
}

// ---------- wizard ----------
function newWizard() {
  const p = state.profile || {};
  return {
    step: 0,
    sport: null,
    focus: null,
    hours: 1, minutes: 0, durationSurprise: false,
    raceDistance: p.race_distance || '5k',
    raceTime: p.race_time_seconds ? formatClock(p.race_time_seconds) : '',
    miles: '', milesSurprise: false,
    repUnits: null, restUnits: null, style: null,
    notes: '',
  };
}

// Easy runs have no hard reps, so they skip the rep and recovery questions.
const wizardSteps = (w) => (w.sport === 'bike'
  ? ['sport', 'bike_focus', 'style', 'bike_length', 'notes']
  : w.sport === 'run'
    ? ['sport', 'race', 'run_focus', ...(w.focus === 'easy' ? [] : ['rep_units', 'rest_units']), 'style', 'run_miles', 'notes']
    : ['sport']);

function wizardVdot(w) {
  const dist = RACE_DISTANCES.find((d) => d.id === w.raceDistance);
  const secs = parseClock(w.raceTime);
  if (!dist || !(secs > 0)) return null;
  const v = computeVdot(dist.meters, secs);
  return v > 20 && v < 90 ? v : null;
}

function renderWizard() {
  if (!state.wizard) state.wizard = newWizard();
  const w = state.wizard;
  const steps = wizardSteps(w);
  const key = steps[Math.min(w.step, steps.length - 1)];
  const total = w.sport ? steps.length : 4;
  const progress = Array.from({ length: total }, (_, i) => `<span class="${i <= w.step ? 'on' : ''}"></span>`).join('');
  const back = w.step > 0 ? '<button class="btn-ghost" data-act="back">← Back</button>' : '<span></span>';
  const body = {
    sport: stepSport, bike_focus: stepBikeFocus, bike_length: stepBikeLength,
    race: stepRace, run_focus: stepRunFocus, run_miles: stepRunMiles, notes: stepNotes,
    rep_units: stepRepUnits, rest_units: stepRestUnits, style: stepStyle,
  }[key](w);
  app.innerHTML = `<div class="progress">${progress}</div>${body}<div class="nav-row">${back}<span id="next-slot"></span></div>`;
  wireWizard(key);
}

const choice = (id, label, emoji, sub, selected, extra = '') => `
  <button class="choice ${selected ? 'selected' : ''} ${extra}" data-choice="${esc(id)}">
    <span class="emoji">${emoji}</span><span>${esc(label)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</span>
  </button>`;
const surpriseChoice = (selected) => choice('surprise', 'Surprise me', '🎲', 'Let the coach pick', selected, 'surprise');

function stepSport(w) {
  const name = state.profile?.display_name ? `, ${esc(state.profile.display_name)}` : '';
  return `<h1>What are we doing today${name}?</h1>
    <div class="choices">
      ${choice('bike', 'Bike', '🚴', 'Indoor trainer workout for Zwift', w.sport === 'bike')}
      ${choice('run', 'Run', '🏃', 'Paces from your VDOT', w.sport === 'run')}
      ${surpriseChoice(false)}
    </div>`;
}

function stepBikeFocus(w) {
  return `<h1>What kind of ride?</h1>
    <div class="choices two">
      ${BIKE_FOCUS.map((f) => choice(f.id, f.label, f.emoji, f.sub, w.focus === f.id)).join('')}
      ${surpriseChoice(w.focus === 'surprise')}
    </div>`;
}

function stepBikeLength(w) {
  const quick = [[0, 45], [1, 0], [1, 15], [1, 30], [2, 0]];
  return `<h1>How long?</h1>
    <p class="muted">Total time including warmup and cooldown.</p>
    <div class="inline-inputs">
      <div><label for="hours">Hours</label><input id="hours" class="big-input" type="number" inputmode="numeric" min="0" max="5" value="${w.durationSurprise ? '' : w.hours}"></div>
      <div><label for="minutes">Minutes</label><input id="minutes" class="big-input" type="number" inputmode="numeric" min="0" max="59" step="5" value="${w.durationSurprise ? '' : w.minutes}"></div>
    </div>
    <div class="chips">
      ${quick.map(([h, m]) => `<button class="chip ${!w.durationSurprise && w.hours === h && w.minutes === m ? 'selected' : ''}" data-dur="${h}:${m}">${h ? `${h}h` : ''}${m ? ` ${m}m` : ''}</button>`).join('')}
      <button class="chip ${w.durationSurprise ? 'selected' : ''}" data-dur="surprise">🎲 Surprise me</button>
    </div>`;
}

function paceTableHtml(vdot) {
  const p = trainingPaces(vdot);
  const rows = ['easy', 'marathon', 'threshold', 'interval', 'repetition', 'fast_rep', 'sprint'].map((k) => {
    const split = k === 'easy' || k === 'marathon' || k === 'threshold' ? formatPace(p[k].target)
      : `${formatClock((p[k].target * 400) / METERS_PER_MILE)} / 400m`;
    const main = k === 'easy' ? `${formatClock(p.easy.fast)}–${formatClock(p.easy.slow)}/mi` : formatPace(p[k].target);
    return `<tr><td><span class="pace-dot" style="background:${RUN_COLORS[k]}"></span>${PACE_LABELS[k]}</td><td>${main}</td><td>${k === 'easy' || k === 'marathon' || k === 'threshold' ? '' : split}</td></tr>`;
  }).join('');
  return `<table class="pace-table">${rows}</table>`;
}

function stepRace(w) {
  const v = wizardVdot(w);
  return `<h1>Best guess at a current race time</h1>
    <p class="muted">Something you could run now, not a lifetime PR. This sets your VDOT and paces.</p>
    <div class="inline-inputs">
      <div><label for="race-distance">Distance</label>
        <select id="race-distance">${RACE_DISTANCES.map((d) => `<option value="${d.id}" ${d.id === w.raceDistance ? 'selected' : ''}>${d.label}</option>`).join('')}</select></div>
      <div><label for="race-time">Time (h:mm:ss or mm:ss)</label>
        <input id="race-time" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="19:57" value="${esc(w.raceTime)}"></div>
    </div>
    <div class="card" id="vdot-card">${v ? `<div class="row spread"><span class="muted">Your VDOT</span><span class="vdot-badge">${v.toFixed(1)}</span></div>${paceTableHtml(v)}` : '<p class="muted small" style="margin:0">Enter a time to see your VDOT and training paces.</p>'}</div>`;
}

function stepRunFocus(w) {
  return `<h1>Which pace do you want to practice?</h1>
    <p class="muted">That pace is the theme, not the only speed. Expect some mixing.</p>
    <div class="choices two">
      ${PACE_FOCUS.map((f) => choice(f.id, f.label, RUN_EMOJI[f.id], '', w.focus === f.id)).join('')}
      ${surpriseChoice(w.focus === 'surprise')}
    </div>`;
}

function stepRepUnits(w) {
  return `<h1>Measure your reps by distance or time?</h1>
    <p class="muted">How the hard parts of the run are counted.</p>
    <div class="choices">
      ${choice('distance', 'Distance', '📏', 'Like 6 × 800m', w.repUnits === 'distance')}
      ${choice('time', 'Time', '⏱️', 'Like 6 × 3 min', w.repUnits === 'time')}
      ${surpriseChoice(w.repUnits === 'surprise')}
    </div>`;
}

function stepRestUnits(w) {
  return `<h1>And the jog recoveries?</h1>
    <p class="muted">The easy jogging between reps. Standing rest is always timed.</p>
    <div class="choices">
      ${choice('distance', 'Distance', '📏', 'Like a 400m jog', w.restUnits === 'distance')}
      ${choice('time', 'Time', '⏱️', 'Like a 2 min jog', w.restUnits === 'time')}
      ${surpriseChoice(w.restUnits === 'surprise')}
    </div>`;
}

// An example of a simple, same-every-rep session for the chosen focus.
const SIMPLE_EXAMPLES = {
  bike: { endurance: '2 × 20 min steady', sweet_spot: '3 × 12 min', ftp: '2 × 20 min', vo2: '5 × 5 min', sprint: '8 × 15 s sprints' },
  run_distance: { easy: 'one steady easy run', marathon: '3 × 2 mi', threshold: '4 × 1 mi', interval: '5 × 1000m', repetition: '8 × 400m', fast_rep: '6 × 200m', sprint: '8 × 60m' },
  run_time: { easy: 'one steady easy run', marathon: '3 × 15 min', threshold: '3 × 10 min', interval: '5 × 3 min', repetition: '8 × 75 s', fast_rep: '6 × 35 s', sprint: '8 × 10 s' },
};

function stepStyle(w) {
  const table = w.sport === 'bike' ? SIMPLE_EXAMPLES.bike : w.repUnits === 'time' ? SIMPLE_EXAMPLES.run_time : SIMPLE_EXAMPLES.run_distance;
  const example = table[w.focus] || (w.sport === 'bike' ? '5 × 5 min or 3 × 12 min' : '5 × 1000m or 3 × 10 min');
  const mixed = w.sport === 'bike' ? 'Ladders, over-unders, surges and changing efforts' : 'Ladders, pyramids, cut-downs and changing paces';
  return `<h1>Keep it simple or mix it up?</h1>
    <p class="muted">How the main set is built.</p>
    <div class="choices">
      ${choice('simple', 'Simple repeats', '🔁', `Same rep, same effort. Like ${example}`, w.style === 'simple')}
      ${choice('mixed', 'Mix it up', '🧩', mixed, w.style === 'mixed')}
      ${surpriseChoice(w.style === 'surprise')}
    </div>`;
}

function stepRunMiles(w) {
  const quick = [3, 4, 5, 6, 7, 8, 10];
  return `<h1>How far in total?</h1>
    <p class="muted">Miles, including warmup, recoveries and cooldown.</p>
    <input id="miles" class="big-input" type="number" inputmode="decimal" min="1" max="26" step="0.5" placeholder="6" value="${w.milesSurprise ? '' : esc(w.miles)}">
    <div class="chips">
      ${quick.map((m) => `<button class="chip ${!w.milesSurprise && Number(w.miles) === m ? 'selected' : ''}" data-miles="${m}">${m} mi</button>`).join('')}
      <button class="chip ${w.milesSurprise ? 'selected' : ''}" data-miles="surprise">🎲 Surprise me</button>
    </div>`;
}

function stepNotes(w) {
  const ideas = w.sport === 'bike'
    ? ['Low cadence work', 'Big finish', 'Keep it fun', 'Legs are tired']
    : ['On a track', 'On a treadmill', 'Grass or XC loop', 'Hilly route', 'Legs are tired'];
  const summary = w.sport === 'bike'
    ? `${focusLabel('bike', w.focus)} ride · ${w.durationSurprise ? 'surprise length' : formatDuration((w.hours * 60 + w.minutes) * 60)}`
    : `${focusLabel('run', w.focus)} run · ${w.milesSurprise ? 'surprise distance' : `${w.miles} mi`} · VDOT ${wizardVdot(w)?.toFixed(1)}`;
  const unitText = (u, what) => (u === 'time' ? `${what} by time` : u === 'distance' ? `${what} by distance` : null);
  const styleText = { simple: 'simple repeats', mixed: 'mixed up' }[w.style];
  const extras = [
    styleText,
    w.sport === 'run' && w.focus !== 'easy' ? unitText(w.repUnits, 'reps') : null,
    w.sport === 'run' && w.focus !== 'easy' ? unitText(w.restUnits, 'jogs') : null,
  ].filter(Boolean).join(' · ');
  return `<h1>Anything else?</h1>
    <p class="muted">${esc(summary)}${extras ? `<br>${esc(extras)}` : ''}</p>
    <label for="notes">Optional note for the coach</label>
    <textarea id="notes" maxlength="300" placeholder="e.g. on a track, legs feel heavy">${esc(w.notes)}</textarea>
    <div class="chips">${ideas.map((i) => `<button class="chip" data-idea="${esc(i)}">+ ${esc(i)}</button>`).join('')}</div>
    <button class="btn-block" data-act="generate" style="margin-top:.6rem">🔨 Forge my workout</button>`;
}

function advance() {
  state.wizard.step++;
  renderWizard();
  window.scrollTo(0, 0);
}

function wireWizard(key) {
  const w = state.wizard;
  const next = document.getElementById('next-slot');
  const nextBtn = (enabled) => {
    next.innerHTML = `<button data-act="next" ${enabled ? '' : 'disabled'}>Next →</button>`;
  };

  app.querySelectorAll('[data-act="back"]').forEach((b) => b.onclick = () => { w.step--; renderWizard(); });

  if (key === 'sport') {
    app.querySelectorAll('[data-choice]').forEach((b) => b.onclick = () => {
      const c = b.dataset.choice;
      const sport = c === 'surprise' ? pick(['bike', 'run']) : c;
      if (sport !== w.sport) w.focus = null;
      w.sport = sport;
      if (c === 'surprise') toast(sport === 'bike' ? '🎲 You’re riding today' : '🎲 You’re running today');
      advance();
    });
  }
  if (key === 'bike_focus' || key === 'run_focus') {
    app.querySelectorAll('[data-choice]').forEach((b) => b.onclick = () => { w.focus = b.dataset.choice; advance(); });
  }
  const field = { rep_units: 'repUnits', rest_units: 'restUnits', style: 'style' }[key];
  if (field) {
    app.querySelectorAll('[data-choice]').forEach((b) => b.onclick = () => { w[field] = b.dataset.choice; advance(); });
  }
  if (key === 'bike_length') {
    const h = document.getElementById('hours'), m = document.getElementById('minutes');
    const valid = () => w.durationSurprise || (w.hours * 60 + w.minutes >= 15);
    const sync = () => {
      w.durationSurprise = false;
      w.hours = Math.max(0, Math.min(5, parseInt(h.value || '0', 10) || 0));
      w.minutes = Math.max(0, Math.min(59, parseInt(m.value || '0', 10) || 0));
      app.querySelectorAll('[data-dur]').forEach((c) => c.classList.remove('selected'));
      nextBtn(valid());
    };
    h.oninput = sync; m.oninput = sync;
    app.querySelectorAll('[data-dur]').forEach((c) => c.onclick = () => {
      if (c.dataset.dur === 'surprise') w.durationSurprise = true;
      else { const [hh, mm] = c.dataset.dur.split(':').map(Number); w.hours = hh; w.minutes = mm; w.durationSurprise = false; }
      advance();
    });
    nextBtn(valid());
  }
  if (key === 'race') {
    const update = () => {
      w.raceDistance = document.getElementById('race-distance').value;
      w.raceTime = document.getElementById('race-time').value;
      const v = wizardVdot(w);
      document.getElementById('vdot-card').innerHTML = v
        ? `<div class="row spread"><span class="muted">Your VDOT</span><span class="vdot-badge">${v.toFixed(1)}</span></div>${paceTableHtml(v)}`
        : '<p class="muted small" style="margin:0">Enter a time to see your VDOT and training paces.</p>';
      nextBtn(!!v);
    };
    document.getElementById('race-distance').onchange = update;
    document.getElementById('race-time').oninput = update;
    nextBtn(!!wizardVdot(w));
    next.onclick = async (e) => {
      if (e.target.dataset.act !== 'next') return;
      // Remember the race time for next time.
      const secs = parseClock(w.raceTime);
      if (secs !== state.profile?.race_time_seconds || w.raceDistance !== state.profile?.race_distance) {
        supabase.from('profiles').update({ race_distance: w.raceDistance, race_time_seconds: Math.round(secs) })
          .eq('id', state.session.user.id).then(() => {
            Object.assign(state.profile, { race_distance: w.raceDistance, race_time_seconds: Math.round(secs) });
          });
      }
      advance();
    };
    return;
  }
  if (key === 'run_miles') {
    const input = document.getElementById('miles');
    const valid = () => w.milesSurprise || (Number(w.miles) >= 1 && Number(w.miles) <= 26);
    input.oninput = () => {
      w.miles = input.value; w.milesSurprise = false;
      app.querySelectorAll('[data-miles]').forEach((c) => c.classList.remove('selected'));
      nextBtn(valid());
    };
    app.querySelectorAll('[data-miles]').forEach((c) => c.onclick = () => {
      if (c.dataset.miles === 'surprise') w.milesSurprise = true;
      else { w.miles = c.dataset.miles; w.milesSurprise = false; }
      advance();
    });
    nextBtn(valid());
  }
  if (key === 'notes') {
    const ta = document.getElementById('notes');
    ta.oninput = () => { w.notes = ta.value; };
    app.querySelectorAll('[data-idea]').forEach((c) => c.onclick = () => {
      w.notes = (w.notes ? w.notes.replace(/[\s.,;]*$/, '') + ', ' : '') + c.dataset.idea.toLowerCase();
      ta.value = w.notes;
    });
    app.querySelector('[data-act="generate"]').onclick = () => generate(buildRequest(w));
  }
  if (next.querySelector('[data-act="next"]')) next.onclick = (e) => { if (e.target.dataset.act === 'next') advance(); };
}

function buildRequest(w) {
  if (w.sport === 'bike') {
    return {
      sport: 'bike',
      focus: w.focus || 'surprise',
      duration_minutes: w.durationSurprise ? null : w.hours * 60 + w.minutes,
      style: w.style || 'surprise',
      notes: w.notes.trim(),
    };
  }
  const vdot = wizardVdot(w);
  return {
    sport: 'run',
    focus: w.focus || 'surprise',
    total_miles: w.milesSurprise ? null : Number(w.miles),
    vdot: Math.round(vdot * 10) / 10,
    paces: trainingPaces(vdot),
    style: w.style || 'surprise',
    rep_units: w.focus === 'easy' ? 'surprise' : w.repUnits || 'surprise',
    rest_units: w.focus === 'easy' ? 'surprise' : w.restUnits || 'surprise',
    notes: w.notes.trim(),
  };
}

// ---------- generation ----------
const LOADING_LINES = [
  'Heating the forge…', 'Hammering out the main set…', 'Tempering the recoveries (you’ll need them)…',
  'Folding in a little extra pain…', 'Sharpening the finish…', 'Measuring twice, hurting once…',
  'Quenching…',
];

async function generate(request) {
  if (state.busy) return;
  state.busy = true;
  app.innerHTML = `<div class="loader"><div class="forge" aria-hidden="true"><div class="spinner"></div><span></span><span></span><span></span><span></span><span></span><span></span></div><h2 id="loading-line">${pick(LOADING_LINES)}</h2><p class="muted small">This usually takes 10–30 seconds.</p></div>`;
  const ticker = setInterval(() => {
    const el = document.getElementById('loading-line');
    if (el) el.textContent = pick(LOADING_LINES);
  }, 3500);
  try {
    const { workout: raw } = await callFunction('generate-workout', request);
    const focus = request.focus === 'surprise' ? (raw.chosen_focus || 'surprise') : request.focus;
    let workout, context;
    if (request.sport === 'bike') {
      const minutes = request.duration_minutes || Math.round(raw.chosen_total) || null;
      workout = normalizeBike(raw, minutes ? minutes * 60 : null);
      context = { ftp: state.profile?.ftp || null, target_minutes: minutes };
    } else {
      const miles = request.total_miles || Number(raw.chosen_total) || null;
      workout = normalizeRun(raw, miles, request.paces);
      context = { vdot: request.vdot, paces: request.paces, target_miles: miles };
    }
    workout.focus_label = focusLabel(request.sport, focus);

    const { data: saved, error } = await supabase.from('workouts').insert({
      sport: request.sport, focus, title: workout.title, request, workout, context,
    }).select('id, created_at').single();
    if (error) toast('Built it, but couldn’t save to history: ' + error.message, true);

    state.current = { id: saved?.id, created_at: saved?.created_at, sport: request.sport, focus, workout, context, request };
    if (location.hash === '#/result') renderResult();
    else location.hash = '#/result';
    window.scrollTo(0, 0);
    celebrate();
  } catch (err) {
    app.innerHTML = `<div class="card"><h1>That didn’t work</h1><p class="error-text">${esc(err.message)}</p>
      <div class="row"><button data-act="retry">Try again</button><button class="btn-secondary" data-act="restart">Start over</button></div></div>`;
    app.querySelector('[data-act="retry"]').onclick = () => generate(request);
    app.querySelector('[data-act="restart"]').onclick = () => { state.wizard = null; renderWizard(); };
  } finally {
    clearInterval(ticker);
    state.busy = false;
  }
}

// ---------- result rendering ----------
function bikeGraph(workout) {
  const flat = flatten(workout.steps);
  const total = flat.reduce((a, s) => a + s.seconds, 0) || 1;
  const maxP = Math.max(1.3, ...flat.map((s) => Math.max(s.power_start || 0, s.power_end || 0))) * 1.05;
  const W = 1000, H = 220;
  let x = 0;
  const shapes = flat.map((s) => {
    const w = (s.seconds / total) * W;
    const p1 = s.power_start ?? 0.5;
    const p2 = (['warmup', 'cooldown', 'ramp'].includes(s.kind) && s.power_end != null) ? s.power_end : p1;
    const y1 = H - (p1 / maxP) * H, y2 = H - (p2 / maxP) * H;
    const color = zoneFor(Math.max(p1, p2)).color;
    const poly = `<polygon points="${x.toFixed(1)},${H} ${x.toFixed(1)},${y1.toFixed(1)} ${(x + w).toFixed(1)},${y2.toFixed(1)} ${(x + w).toFixed(1)},${H}" fill="${color}" stroke="#0b0b0e" stroke-width="1"/>`;
    x += w;
    return poly;
  }).join('');
  const ftpY = H - (1 / maxP) * H;
  return `<svg class="graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Workout power profile">
    ${shapes}<line x1="0" x2="${W}" y1="${ftpY}" y2="${ftpY}" stroke="#ffffff55" stroke-dasharray="6 6"/></svg>`;
}

function runGraph(workout, paces) {
  const flat = flatten(workout.steps);
  const secs = flat.map((s) => runStepSeconds(s, paces));
  const total = secs.reduce((a, b) => a + b, 0) || 1;
  const W = 1000, H = 200;
  let x = 0;
  const bars = flat.map((s, i) => {
    const w = (secs[i] / total) * W;
    const h = (RUN_HEIGHT[s.pace] ?? 0.4) * H;
    const r = `<rect x="${x.toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(1, w).toFixed(1)}" height="${h.toFixed(1)}" fill="${RUN_COLORS[s.pace] || '#3b82f6'}" stroke="#0b0b0e" stroke-width="1"/>`;
    x += w;
    return r;
  }).join('');
  return `<svg class="graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Workout pace profile">${bars}</svg>`;
}

function bikeLeafHtml(s, ftp) {
  const pct = (p) => `${Math.round(p * 100)}%`;
  const ranged = ['warmup', 'cooldown', 'ramp'].includes(s.kind) && s.power_end != null && s.power_end !== s.power_start;
  if (s.kind === 'sprint') {
    const lbl = [s.label, s.cadence ? `${Math.round(s.cadence)} rpm` : '', 'ERG off'].filter(Boolean).join(' · ');
    return `<li class="step"><span class="bar" style="background:#a855f7"></span>
      <span class="amt">${esc(formatDuration(s.seconds))}</span>
      <span class="what">All-out sprint<span class="label">${esc(lbl)}</span></span></li>`;
  }
  const target = s.kind === 'freeride' ? 'Free ride'
    : ranged ? `${pct(s.power_start)} → ${pct(s.power_end)} FTP`
    : `${pct(s.power_start)} FTP`;
  const w = s.kind === 'freeride' || !ftp ? ''
    : ranged ? `${Math.round(s.power_start * ftp)}→${Math.round(s.power_end * ftp)} W` : `${Math.round(s.power_start * ftp)} W`;
  const kind = { warmup: 'Warmup', cooldown: 'Cooldown', ramp: 'Ramp', recovery: 'Recover', freeride: '', steady: '' }[s.kind] || '';
  const label = [kind, s.label, s.cadence ? `${Math.round(s.cadence)} rpm` : ''].filter(Boolean).join(' · ');
  const color = zoneFor(Math.max(s.power_start || 0, s.power_end || 0)).color;
  return `<li class="step"><span class="bar" style="background:${color}"></span>
    <span class="amt">${esc(formatDuration(s.seconds))}</span>
    <span class="what">${esc(target)}${label ? `<span class="label">${esc(label)}</span>` : ''}</span>
    ${w ? `<span class="split">${esc(w)}</span>` : ''}</li>`;
}

function runLeafHtml(s, paces) {
  const p = paces?.[s.pace];
  const longEasy = s.kind === 'warmup' || s.kind === 'cooldown';
  const amount = (s.distance_m && s.pace !== 'rest')
    ? (longEasy ? `${+(s.distance_m / METERS_PER_MILE).toFixed(2)} mi` : formatDistance(s.distance_m))
    : formatDuration(s.seconds || 0);
  let what, split = '';
  if (s.pace === 'rest' || s.kind === 'rest') what = 'Rest';
  else if (s.pace === 'walk') what = 'Walk';
  else if (s.pace === 'jog') what = 'Easy jog';
  else if (s.pace === 'easy') what = `Easy · ${formatClock(paces.easy.fast)}–${formatClock(paces.easy.slow)}/mi`;
  else {
    what = `${PACE_LABELS[s.pace] || s.pace} · ${p ? formatPace(p.target) : ''}`;
    if (p && s.distance_m && s.distance_m <= 3200) split = formatClock((s.distance_m / METERS_PER_MILE) * p.target, { tenths: s.distance_m <= 400 });
    if (p && s.seconds) split = `≈${formatDistance(runStepMeters(s, paces))}`;
  }
  const kind = s.kind === 'warmup' ? 'Warmup' : s.kind === 'cooldown' ? 'Cooldown' : '';
  const label = [kind, s.label].filter(Boolean).join(' · ');
  return `<li class="step"><span class="bar" style="background:${RUN_COLORS[s.pace] || '#3b82f6'}"></span>
    <span class="amt">${esc(amount)}</span>
    <span class="what">${esc(what)}${label ? `<span class="label">${esc(label)}</span>` : ''}</span>
    ${split ? `<span class="split">${esc(split)}</span>` : ''}</li>`;
}

function stepsHtml(steps, leaf) {
  return steps.map((s) => {
    if (!isRepeat(s)) return `<ul class="steps">${leaf(s)}</ul>`;
    const reps = Math.round(s.reps || 1);
    return `<div class="repeat"><div class="repeat-head">${reps > 1 ? `${reps} ×` : ''} ${esc(s.label || '')}</div>${stepsHtml(s.steps, leaf)}</div>`;
  }).join('');
}

function renderResult() {
  const cur = state.current;
  const { workout, sport, context } = cur;
  const paces = context?.paces;
  const ftp = state.profile?.ftp || context?.ftp;
  let totals;
  if (sport === 'bike') {
    totals = `<span class="pill">🚴 ${esc(workout.focus_label)}</span><span class="pill">⏱ ${formatDuration(bikeTotalSeconds(workout.steps))}</span>`;
  } else {
    const t = runTotals(workout.steps, paces);
    totals = `<span class="pill">🏃 ${esc(workout.focus_label)}</span><span class="pill">📏 ${(t.meters / METERS_PER_MILE).toFixed(1)} mi</span><span class="pill">⏱ about ${formatDuration(t.seconds)}</span><span class="pill">VDOT ${context.vdot}</span>`;
  }
  const leaf = sport === 'bike' ? (s) => bikeLeafHtml(s, ftp) : (s) => runLeafHtml(s, paces);
  let fitNote = '';
  if (sport === 'run' && context?.target_miles) {
    const actual = runTotals(workout.steps, paces).meters / METERS_PER_MILE;
    if (Math.abs(actual - context.target_miles) > Math.max(0.3, context.target_miles * 0.08)) {
      fitNote = `<p class="small muted">You asked for ${context.target_miles} mi. This session is ${actual.toFixed(1)} mi so the recoveries stay long enough for quality work.</p>`;
    }
  }
  const hasKey = !!state.profile?.intervals_api_key;
  const icuText = toIntervalsText(workout, sport, paces);

  const exportCard = sport === 'bike' ? `
    <div class="card export">
      <h2 style="margin-top:0">Import it into Zwift?</h2>
      ${hasKey ? `<p class="muted small">Sends it to your Intervals.icu calendar, which pushes it to Zwift. Look in the “For You” row or Workouts → Custom → Intervals.icu.</p>
        <div class="row"><input type="date" id="push-date" value="${todayISO()}"><button data-act="push">Send to Zwift</button></div>`
        : `<p class="muted small">Add your Intervals.icu key in <a href="#/settings">Settings</a> to send workouts straight to Zwift.</p>`}
      <div class="row" style="margin-top:.8rem"><button class="btn-secondary" data-act="zwo">Download .zwo file</button></div>
      <details style="margin-top:.6rem"><summary class="small">Where does the .zwo file go?</summary>
        <p class="small muted">On a Mac or PC, put it in <code>Documents/Zwift/Workouts/&lt;your Zwift ID&gt;/</code>, then restart Zwift. It shows up under Workouts → Custom Workouts. On iPad or Apple TV, use the Intervals.icu option instead.</p></details>
    </div>` : `
    <div class="card export">
      <h2 style="margin-top:0">Send it to your watch?</h2>
      ${hasKey ? `<p class="muted small">Adds it to your Intervals.icu calendar. If Intervals.icu is set to upload planned workouts to Garmin (or Coros, Suunto…), it lands on your watch with these paces.</p>
        <div class="row"><input type="date" id="push-date" value="${todayISO()}"><button data-act="push">Send to watch</button></div>`
        : `<p class="muted small">Add your Intervals.icu key in <a href="#/settings">Settings</a> to send runs to your watch.</p>`}
    </div>`;

  app.innerHTML = `
    <div class="result-head">
      <h1>${esc(workout.title)}</h1>
      <div class="pills">${totals}</div>
      <p>${esc(workout.summary)}</p>
      ${fitNote}
    </div>
    ${sport === 'bike' ? bikeGraph(workout) : runGraph(workout, paces)}
    <div class="card">${stepsHtml(workout.steps, leaf)}</div>
    ${exportCard}
    <details class="card"><summary>Intervals.icu workout text</summary><pre class="icu">${esc(icuText)}</pre>
      <button class="btn-secondary" data-act="copy">Copy</button></details>
    <div class="row" style="margin-top:1rem">
      ${cur.request ? '<button data-act="again">🎲 Another one like this</button>' : ''}
      <button class="btn-secondary" data-act="new">New workout</button>
    </div>`;

  const on = (act, fn) => { const b = app.querySelector(`[data-act="${act}"]`); if (b) b.onclick = fn; };
  on('zwo', () => download(zwoFilename(workout), toZwo(workout, { author: state.profile?.display_name || 'Painsmith' })));
  on('copy', async () => { await navigator.clipboard.writeText(icuText); toast('Copied'); });
  on('again', () => generate(cur.request));
  on('new', () => { state.wizard = null; location.hash = '#/new'; });
  on('push', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const secs = sport === 'bike' ? bikeTotalSeconds(workout.steps) : runTotals(workout.steps, paces).seconds;
    try {
      await callFunction('push-intervals', {
        action: 'push', sport, name: workout.title, description: icuText,
        date: document.getElementById('push-date').value || todayISO(), moving_time: secs,
      });
      burst(btn);
      toast(sport === 'bike' ? 'Sent! It should appear in Zwift within a few minutes.' : 'Sent! It will sync to your watch on its next sync.');
    } catch (err) { toast(err.message, true); }
    btn.disabled = false;
  });
}

async function renderSaved(id) {
  if (state.current?.id === id) return renderResult();
  app.innerHTML = '<div class="center muted">Loading…</div>';
  const { data, error } = await supabase.from('workouts').select('*').eq('id', id).maybeSingle();
  if (error || !data) { app.innerHTML = '<div class="card">Workout not found.</div>'; return; }
  state.current = data;
  renderResult();
}

// ---------- history ----------
async function renderHistory() {
  app.innerHTML = '<h1>History</h1><div class="card" id="hist"><p class="muted">Loading…</p></div>';
  const { data, error } = await supabase.from('workouts')
    .select('id, created_at, sport, focus, title, workout->focus_label, context->target_miles, context->target_minutes')
    .order('created_at', { ascending: false }).limit(200);
  const el = document.getElementById('hist');
  if (error) { el.innerHTML = `<p class="error-text">${esc(error.message)}</p>`; return; }
  if (!data.length) { el.innerHTML = '<p class="muted">Nothing forged yet. <a href="#/new">Forge your first workout</a>.</p>'; return; }
  el.innerHTML = data.map((w) => {
    const when = new Date(w.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const amount = w.sport === 'bike' ? (w.target_minutes ? formatDuration(w.target_minutes * 60) : '') : (w.target_miles ? `${w.target_miles} mi` : '');
    return `<div class="history-item">
      <a class="grow" href="#/w/${w.id}" style="text-decoration:none;color:inherit;display:flex;gap:.8rem;align-items:center">
        <span class="emoji">${w.sport === 'bike' ? '🚴' : '🏃'}</span>
        <span class="grow"><span class="title" style="display:block">${esc(w.title || 'Workout')}</span>
        <span class="muted small">${esc([w.focus_label, amount, when].filter(Boolean).join(' · '))}</span></span>
      </a>
      <button class="btn-ghost" data-del="${w.id}" aria-label="Delete">🗑</button>
    </div>`;
  }).join('');
  el.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!confirm('Delete this workout from your history?')) return;
    const { error: delErr } = await supabase.from('workouts').delete().eq('id', b.dataset.del);
    if (delErr) toast(delErr.message, true); else { b.closest('.history-item').remove(); toast('Deleted'); }
  });
}

// ---------- settings ----------
function renderSettings() {
  const p = state.profile || {};
  const race = p.race_time_seconds ? `${RACE_DISTANCES.find((d) => d.id === p.race_distance)?.label || ''} in ${formatClock(p.race_time_seconds)}` : 'Not set yet';
  app.innerHTML = `
    <h1>Settings</h1>
    <p class="muted small">Signed in as ${esc(displayLogin(state.session.user.email))}</p>
    <form class="card" id="profile-form">
      <h3>You</h3>
      <label for="s-name">Name</label><input id="s-name" value="${esc(p.display_name || '')}">
      <label for="s-ftp">FTP (watts, optional, shows watts next to % FTP)</label>
      <input id="s-ftp" type="number" inputmode="numeric" min="50" max="700" value="${p.ftp ?? ''}">
      <p class="small muted">Saved race time: ${esc(race)}. Change it in the run flow.</p>
      <button>Save</button>
    </form>
    <form class="card" id="icu-form">
      <h3>Intervals.icu (Zwift and watch sync)</h3>
      <p class="small muted">In Intervals.icu go to Settings → Developer Settings. Copy your Athlete ID and API key. Connect Zwift (and your watch) on the Intervals.icu Connections page.</p>
      <label for="s-athlete">Athlete ID</label><input id="s-athlete" placeholder="i123456" autocapitalize="none" value="${esc(p.intervals_athlete_id || '')}">
      <label for="s-key">API key</label><input id="s-key" type="password" autocomplete="off" placeholder="${p.intervals_api_key ? '•••••••• saved' : ''}">
      <div class="row" style="margin-top:.9rem"><button>Save</button><button type="button" class="btn-secondary" id="icu-test">Test connection</button>
      ${p.intervals_api_key ? '<button type="button" class="btn-danger" id="icu-clear">Remove</button>' : ''}</div>
    </form>
    <form class="card" id="pw-form">
      <h3>Change password</h3>
      <label for="s-pw">New password</label><input id="s-pw" type="password" minlength="8" autocomplete="new-password" required>
      <button style="margin-top:.8rem">Update password</button>
    </form>
    <button class="btn-secondary btn-block" id="signout">Sign out</button>`;

  const uid = state.session.user.id;
  const save = async (fields, msg) => {
    const { error } = await supabase.from('profiles').update(fields).eq('id', uid);
    if (error) return toast(error.message, true);
    Object.assign(state.profile, fields);
    toast(msg);
  };
  document.getElementById('profile-form').onsubmit = (e) => {
    e.preventDefault();
    const ftp = parseInt(document.getElementById('s-ftp').value, 10);
    save({ display_name: document.getElementById('s-name').value.trim() || null, ftp: ftp >= 50 && ftp <= 700 ? ftp : null }, 'Saved');
  };
  document.getElementById('icu-form').onsubmit = async (e) => {
    e.preventDefault();
    const fields = { intervals_athlete_id: document.getElementById('s-athlete').value.trim() || null };
    const key = document.getElementById('s-key').value.trim();
    if (key) fields.intervals_api_key = key;
    await save(fields, 'Saved');
    renderSettings();
  };
  document.getElementById('icu-test').onclick = async (e) => {
    e.currentTarget.disabled = true;
    try { const r = await callFunction('push-intervals', { action: 'test' }); toast(`Connected to ${r.name}`); } catch (err) { toast(err.message, true); }
    e.currentTarget.disabled = false;
  };
  const clear = document.getElementById('icu-clear');
  if (clear) clear.onclick = async () => { await save({ intervals_api_key: null }, 'Removed'); renderSettings(); };
  document.getElementById('pw-form').onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await supabase.auth.updateUser({ password: document.getElementById('s-pw').value });
    if (error) toast(error.message, true); else { toast('Password updated'); e.target.reset(); }
  };
  document.getElementById('signout').onclick = async () => { await supabase.auth.signOut(); location.hash = ''; };
}

// ---------- admin ----------
function randomPassword() {
  const words = ['tempo', 'stride', 'cadence', 'split', 'kick', 'pacer', 'hill', 'track', 'sprint', 'climb', 'surge', 'taper'];
  return `${pick(words)}-${pick(words)}-${Math.floor(100 + Math.random() * 900)}`;
}

async function renderAdmin() {
  app.innerHTML = `
    <h1>Users</h1>
    <form class="card" id="new-user">
      <h3>Add a friend</h3>
      <label for="u-login">Username (or email)</label><input id="u-login" autocapitalize="none" required placeholder="kris">
      <label for="u-name">Display name</label><input id="u-name" placeholder="Kris">
      <label for="u-pass">Password</label>
      <div class="row"><input id="u-pass" required minlength="8" value="${randomPassword()}" style="flex:1"><button type="button" class="btn-secondary" id="u-gen">New</button></div>
      <button style="margin-top:.9rem">Create user</button>
      <p class="small muted">Share the username and password with them. They can change the password in Settings.</p>
    </form>
    <div class="card" id="user-list"><p class="muted">Loading…</p></div>`;
  document.getElementById('u-gen').onclick = () => { document.getElementById('u-pass').value = randomPassword(); };
  document.getElementById('new-user').onsubmit = async (e) => {
    e.preventDefault();
    const login = document.getElementById('u-login').value;
    const password = document.getElementById('u-pass').value;
    try {
      await callFunction('admin-users', { action: 'create', email: toEmail(login), password, name: document.getElementById('u-name').value });
      try { await navigator.clipboard.writeText(`Painsmith: workouts forged to hurt\n${location.origin + location.pathname}\nUsername: ${login.trim()}\nPassword: ${password}`); toast('Created. Login details copied.'); }
      catch { toast('Created'); }
      renderAdmin();
    } catch (err) { toast(err.message, true); }
  };
  try {
    const { users } = await callFunction('admin-users', { action: 'list' });
    const el = document.getElementById('user-list');
    el.innerHTML = `<h3>${users.length} user${users.length === 1 ? '' : 's'}</h3>` + users
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((u) => `<div class="user-row">
        <div class="grow"><strong>${esc(u.name || displayLogin(u.email))}</strong>${u.admin ? ' <span class="pill">admin</span>' : ''}
          <div class="small muted">${esc(displayLogin(u.email))} · ${u.last_sign_in_at ? 'last in ' + new Date(u.last_sign_in_at).toLocaleDateString() : 'never signed in'}</div></div>
        <button class="btn-secondary" data-reset="${u.id}">Reset password</button>
        ${u.id === state.session.user.id ? '' : `<button class="btn-danger" data-delete="${u.id}" data-name="${esc(u.name || u.email)}">Remove</button>`}
      </div>`).join('');
    el.querySelectorAll('[data-reset]').forEach((b) => b.onclick = async () => {
      const pw = prompt('New password (8+ characters):', randomPassword());
      if (!pw) return;
      try { await callFunction('admin-users', { action: 'reset', id: b.dataset.reset, password: pw }); toast('Password changed'); } catch (err) { toast(err.message, true); }
    });
    el.querySelectorAll('[data-delete]').forEach((b) => b.onclick = async () => {
      if (!confirm(`Remove ${b.dataset.name}? Their saved workouts are deleted too.`)) return;
      try { await callFunction('admin-users', { action: 'delete', id: b.dataset.delete }); toast('Removed'); renderAdmin(); } catch (err) { toast(err.message, true); }
    });
  } catch (err) {
    document.getElementById('user-list').innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}