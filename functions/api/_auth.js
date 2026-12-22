// Google sign-in sessions. A session is a random id in an HttpOnly cookie, kept in D1.
// ALLOWED_EMAILS (comma separated, in wrangler.toml) is checked on every request, so removing an address signs it out.
const SESSIONS = 'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at TEXT NOT NULL)';
export const DAYS = 30;
export const allowed = (env, email) =>
  String(env.ALLOWED_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean).includes(String(email).toLowerCase());
export const sessions = db => db.prepare(SESSIONS).run();
export const sid = request => request.headers.get('Cookie')?.match(/(?:^|;\s*)sid=([\w-]+)/)?.[1];

// The signed-in email, or null.
export async function user(request, env) {
  const id = sid(request);
  if (!id) return null;
  await sessions(env.DB);
  const row = await env.DB.prepare('SELECT email, expires_at FROM sessions WHERE id = ?').bind(id).first();
  return row && row.expires_at > new Date().toISOString() && allowed(env, row.email) ? row.email : null;
}
