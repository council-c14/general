// GET /api/auth/me → { email } or 401 { clientId }
// POST /api/auth/login { credential } (a Google ID token) → sets the session cookie
// POST /api/auth/logout → clears it
import { allowed, sessions, sid, user, DAYS } from '../_auth.js';

const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers });
const cookie = (value, maxAge) => `sid=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

export async function onRequest({ request, env, params }) {
  const [action] = [].concat(params.route || []);
  const db = env.DB;

  if (action === 'me' && request.method === 'GET') {
    const email = await user(request, env);
    return email ? json({ email }) : json({ clientId: env.GOOGLE_CLIENT_ID || null }, 401);
  }

  if (action === 'login' && request.method === 'POST') {
    if (!env.GOOGLE_CLIENT_ID) return json({ error: 'GOOGLE_CLIENT_ID is not set' }, 500);
    const { credential } = await request.json().catch(() => ({}));
    if (!credential) return json({ error: 'Missing credential' }, 400);
    // Google checks the token's signature and expiry; we check it was issued for this app.
    // ponytail: one tokeninfo call per sign-in; verify the JWT locally against Google's keys if sign-ins get frequent.
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    const t = res.ok ? await res.json() : {};
    const valid = t.aud === env.GOOGLE_CLIENT_ID && ['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)
      && String(t.email_verified) === 'true';
    if (!valid) return json({ error: 'Google sign-in failed' }, 401);
    if (!allowed(env, t.email)) return json({ error: 'This Google account is not allowed', email: t.email }, 403);
    const id = crypto.randomUUID();
    await sessions(db);
    await db.batch([
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(new Date().toISOString()),
      db.prepare('INSERT INTO sessions (id, email, expires_at) VALUES (?, ?, ?)')
        .bind(id, t.email.toLowerCase(), new Date(Date.now() + DAYS * 864e5).toISOString()),
    ]);
    return json({ email: t.email }, 200, { 'Set-Cookie': cookie(id, DAYS * 86400) });
  }

  if (action === 'logout' && request.method === 'POST') {
    const id = sid(request);
    if (id) { await sessions(db); await db.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run(); }
    return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
  }

  return json({ error: 'Not found' }, 404);
}
