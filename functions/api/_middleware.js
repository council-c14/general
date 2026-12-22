// Every /api route needs a signed-in, allowed Google account, except what respondents use:
// opening a form, sending a response, uploading a file with it, and loading files.
import { user } from './_auth.js';

const PUBLIC = [
  ['GET', /^\/api\/forms\/[^/]+$/],
  ['POST', /^\/api\/forms\/[^/]+\/(responses|files)$/],
  ['GET', /^\/api\/files\/[^/]+$/],
];

export async function onRequest({ request, env, next }) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/api/auth/') || PUBLIC.some(([m, re]) => m === request.method && re.test(pathname))) return next();
  if (!await user(request, env)) return Response.json({ error: 'Sign in required' }, { status: 401 });
  return next();
}
