// Picks up new deploys without anyone clearing their cache.
// An app saved to the home screen can stay open for days, so when it comes back to the
// foreground (and every 15 minutes while open) we fetch the app's files fresh and compare
// them with what was there at start. If anything changed, reload: right away when the
// person isn't in the middle of something, or when they tap the "update" banner.

const FILES = ['index.html', 'styles.css', 'js/app.js', 'js/workout.js', 'js/vdot.js', 'js/export.js', 'js/fx.js', 'js/update.js'];
const EVERY_MS = 15 * 60 * 1000;
let baseline = null;
let checking = false;

async function fingerprint() {
  const texts = await Promise.all(FILES.map(async (f) => {
    const r = await fetch(new URL(`../${f}`, import.meta.url), { cache: 'no-store' });
    if (!r.ok) throw new Error(`${f} ${r.status}`);
    return r.text();
  }));
  const bytes = new TextEncoder().encode(texts.join('\u0000'));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Safe to reload without losing anything: not partway through the wizard or forging a workout.
function idle() {
  const page = (location.hash || '#/new').split('/')[1];
  if (page === 'result') return false;
  if (document.querySelector('.progress span.on ~ span.on')) return false; // wizard past step 1
  if (document.querySelector('textarea:focus, input:focus')) return false;
  return true;
}

function offerReload() {
  if (document.getElementById('update-banner')) return;
  const b = document.createElement('button');
  b.id = 'update-banner';
  b.className = 'update-banner';
  b.textContent = '✨ New version ready. Tap to update';
  b.onclick = () => location.reload();
  document.body.appendChild(b);
}

async function check() {
  if (checking || !navigator.onLine) return;
  checking = true;
  try {
    const now = await fingerprint();
    if (baseline === null) baseline = now;
    else if (now !== baseline) {
      if (idle()) location.reload();
      else offerReload();
    }
  } catch { /* offline or mid-deploy: try again next time */ }
  checking = false;
}

check();
setInterval(check, EVERY_MS);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
