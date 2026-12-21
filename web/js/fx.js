// Visual effects: drifting sparks behind the page, orange waves, page transitions
// and a spark burst for big moments. Everything here is decoration: if the
// particle library fails to load, the app works exactly the same without it.

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const small = window.matchMedia('(max-width: 600px)');
const COLORS = ['#f97316', '#fb923c', '#fdba74', '#ffffff', '#facc15'];

let libPromise = null;
function loadLib() {
  if (!libPromise) {
    libPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/tsparticles.confetti.bundle.min.js', import.meta.url).href;
      s.async = true;
      s.onload = async () => {
        try {
          await globalThis.confetti.init(); // registers shapes and updaters on the shared engine
          resolve({ tsParticles: globalThis.tsParticles, confetti: globalThis.confetti });
        } catch (e) { reject(e); }
      };
      s.onerror = () => reject(new Error('fx library failed to load'));
      document.head.appendChild(s);
    });
    libPromise.catch(() => {});
  }
  return libPromise;
}

function sparkOptions() {
  const phone = small.matches || (navigator.hardwareConcurrency || 8) <= 4;
  return {
    fullScreen: { enable: false },
    background: { color: 'transparent' },
    detectRetina: true,
    fpsLimit: phone ? 30 : 60,
    particles: {
      number: { value: phone ? 35 : 90, density: { enable: true } },
      color: { value: COLORS },
      shape: { type: ['circle', 'star'] },
      opacity: {
        value: { min: 0.15, max: 1 },
        animation: { enable: true, speed: 0.9, sync: false },
      },
      size: {
        value: { min: 0.8, max: 3.4 },
        animation: { enable: true, speed: 1.5, sync: false },
      },
      move: {
        enable: true,
        direction: 'top',
        speed: { min: 0.15, max: 0.9 },
        random: true,
        straight: false,
        outModes: { default: 'out' },
      },
      shadow: { enable: !phone, color: '#f97316', blur: 10 },
    },
  };
}

let sparks = null;
async function startSparks() {
  if (reduceMotion.matches || sparks) return;
  const host = document.getElementById('fx-sparks');
  if (!host) return;
  try {
    const { tsParticles } = await loadLib();
    sparks = await tsParticles.load({ id: 'fx-sparks', options: sparkOptions() });
  } catch (e) {
    console.warn('Sparkles are off:', e.message);
  }
}

function stopSparks() {
  if (sparks) { sparks.destroy(); sparks = null; }
}

// A burst of sparks from an element (or the top of the page when none is given).
export async function burst(el) {
  if (reduceMotion.matches) return;
  let x = 50, y = 30;
  if (el?.getBoundingClientRect) {
    const r = el.getBoundingClientRect();
    x = ((r.left + r.width / 2) / window.innerWidth) * 100;
    y = ((r.top + r.height / 2) / window.innerHeight) * 100;
  }
  const n = small.matches ? 0.5 : 1;
  try {
    const { confetti } = await loadLib();
    const base = { colors: COLORS, shapes: ['star', 'circle'], zIndex: 50, ticks: 160, gravity: 0.9, decay: 0.92, scalar: 0.9 };
    confetti({ ...base, count: Math.round(90 * n), spread: 80, startVelocity: 38, position: { x, y } });
    setTimeout(() => confetti({ ...base, count: Math.round(50 * n), spread: 130, startVelocity: 24, scalar: 0.6, position: { x, y } }), 140);
  } catch { /* no burst, no problem */ }
}

// Fireworks from both sides, for a freshly forged workout.
export async function celebrate() {
  if (reduceMotion.matches) return;
  const n = small.matches ? 0.5 : 1;
  try {
    const { confetti } = await loadLib();
    const base = { colors: COLORS, shapes: ['star', 'circle'], zIndex: 50, ticks: 200, startVelocity: 48, spread: 60, scalar: 0.95 };
    confetti({ ...base, count: Math.round(70 * n), angle: 60, position: { x: 0, y: 75 } });
    confetti({ ...base, count: Math.round(70 * n), angle: 120, position: { x: 100, y: 75 } });
    setTimeout(() => confetti({ ...base, count: Math.round(60 * n), angle: 90, spread: 100, startVelocity: 35, position: { x: 50, y: 40 } }), 250);
  } catch { /* fine */ }
}

// Replay the page-enter animation whenever #app gets new content.
function watchPages() {
  const app = document.getElementById('app');
  if (!app) return;
  let last = null;
  new MutationObserver(() => {
    const first = app.firstElementChild;
    if (first === last) return;
    last = first;
    app.classList.remove('page-enter');
    void app.offsetWidth; // restart the animation
    app.classList.add('page-enter');
  }).observe(app, { childList: true });
}

// Button sheen follows the pointer.
function watchPointer() {
  document.addEventListener('pointermove', (e) => {
    const b = e.target.closest?.('button, .btn, .choice, .card');
    if (!b) return;
    const r = b.getBoundingClientRect();
    b.style.setProperty('--mx', `${e.clientX - r.left}px`);
    b.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });
}

function init() {
  watchPages();
  watchPointer();
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 300));
  idle(startSparks);
  reduceMotion.addEventListener?.('change', () => (reduceMotion.matches ? stopSparks() : startSparks()));
  small.addEventListener?.('change', () => { if (sparks) { stopSparks(); startSparks(); } });
}

init();
