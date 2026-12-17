// Admin-only user management. Body: { action: 'list' | 'create' | 'reset' | 'delete', ... }

import { corsHeaders, isAdmin, json, requireUser, serviceClient } from '../_shared/common.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const db = serviceClient();
  const user = await requireUser(req, db);
  if (user instanceof Response) return user;
  if (!(await isAdmin(db, user.id))) return json({ error: 'Admins only' }, 403);

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'Bad JSON' }, 400); }

  switch (body.action) {
    case 'list': {
      const { data, error } = await db.auth.admin.listUsers({ perPage: 500 });
      if (error) return json({ error: error.message }, 500);
      const { data: admins } = await db.from('admins').select('user_id');
      const { data: profiles } = await db.from('profiles').select('id, display_name');
      const adminIds = new Set((admins || []).map((a) => a.user_id));
      const names = new Map((profiles || []).map((p) => [p.id, p.display_name]));
      return json({
        users: data.users.map((u) => ({
          id: u.id,
          email: u.email,
          name: names.get(u.id) || '',
          admin: adminIds.has(u.id),
          created_at: u.created_at,
          last_sign_in_at: u.last_sign_in_at,
        })),
      });
    }
    case 'create': {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email.includes('@')) return json({ error: 'Enter a username or email' }, 400);
      if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, 400);
      const { data, error } = await db.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: String(body.name || '').trim() || email.split('@')[0] },
      });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, id: data.user?.id });
    }
    case 'reset': {
      const password = String(body.password || '');
      if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, 400);
      const { error } = await db.auth.admin.updateUserById(String(body.id), { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }
    case 'delete': {
      if (body.id === user.id) return json({ error: "You can't delete yourself" }, 400);
      const { error } = await db.auth.admin.deleteUser(String(body.id));
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }
    default:
      return json({ error: 'Unknown action' }, 400);
  }
});
