// Sends a workout to the signed-in user's Intervals.icu calendar, which then
// syncs bike workouts to Zwift and runs to their watch (Garmin, Coros, etc.).
// Body: { action: 'test' } or { action: 'push', sport, name, description, date: 'YYYY-MM-DD', moving_time? }

import { corsHeaders, json, requireUser, serviceClient } from '../_shared/common.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const db = serviceClient();
  const user = await requireUser(req, db);
  if (user instanceof Response) return user;

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'Bad JSON' }, 400); }

  const { data: profile } = await db.from('profiles')
    .select('intervals_athlete_id, intervals_api_key').eq('id', user.id).single();
  const key = profile?.intervals_api_key?.trim();
  if (!key) return json({ error: 'Add your Intervals.icu API key in Settings first.' }, 400);
  const athlete = (profile?.intervals_athlete_id || '0').trim() || '0';
  const auth = 'Basic ' + btoa(`API_KEY:${key}`);
  const base = `https://intervals.icu/api/v1/athlete/${encodeURIComponent(athlete)}`;

  if (body.action === 'test') {
    const r = await fetch(base, { headers: { Authorization: auth } });
    if (!r.ok) return json({ error: `Intervals.icu said ${r.status}. Check the athlete ID and API key.` }, 400);
    const a = await r.json();
    return json({ ok: true, name: a.name || a.firstname || a.id });
  }

  if (body.action !== 'push') return json({ error: 'Unknown action' }, 400);
  if (!['bike', 'run'].includes(body.sport)) return json({ error: 'sport must be bike or run' }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) return json({ error: 'date must be YYYY-MM-DD' }, 400);
  const description = String(body.description || '').slice(0, 20000);
  if (!description.trim()) return json({ error: 'Empty workout' }, 400);

  const event = {
    category: 'WORKOUT',
    start_date_local: `${body.date}T00:00:00`,
    type: body.sport === 'bike' ? 'Ride' : 'Run',
    name: String(body.name || 'Workout').slice(0, 100),
    description,
    ...(body.moving_time ? { moving_time: Math.round(body.moving_time) } : {}),
  };

  const r = await fetch(`${base}/events`, {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(event),
  });
  if (!r.ok) {
    const detail = await r.text();
    console.error('Intervals.icu error', r.status, detail);
    return json({ error: `Intervals.icu rejected the workout (${r.status}). ${detail.slice(0, 200)}` }, 400);
  }
  const created = await r.json();
  return json({ ok: true, id: created.id });
});
