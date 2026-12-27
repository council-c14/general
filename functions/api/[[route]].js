// Shared storage for forms and responses, backed by the D1 binding `DB`.
// Routes: GET/PUT/DELETE /api/forms/:id, GET/POST /api/forms/:id/responses, DELETE /api/forms/:id/responses/:rid, GET /api/forms,
//         POST /api/forms/:id/files (raw body), GET /api/files/:fileId

const json = (data, status = 200) => Response.json(data, { status });
// Uploaded files (answers and form images) live in D1. A row holds at most about 2 MB, so a file is kept in 1 MB parts:
// the first in `files`, the rest in `file_parts` by sequence number.
// ponytail: files stop at 2 MB; move them to an R2 bucket for bigger ones.
const FILES = 'CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, form_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, data BLOB NOT NULL)';
const PARTS = 'CREATE TABLE IF NOT EXISTS file_parts (id TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, seq))';
const MAX_FILE = 2 * 1024 * 1024;
const PART = 1000 * 1000;
const tables = db => db.batch([db.prepare(FILES), db.prepare(PARTS)]);

// Form ids are 5 letters and digits, case sensitive, so responder links stay short (/<id>). Forms made with the older,
// longer ids get one the first time the form list loads; the old id stays as an alias, so links already shared still open.
const ALIASES = 'CREATE TABLE IF NOT EXISTS form_aliases (old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL)';
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const formId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), b => CHARS[b % 62]).join('');
async function shortenIds(db) {
  const { results } = await db.prepare('SELECT id FROM forms WHERE length(id) != 5').all();
  if (!results.length) return;
  await db.batch([db.prepare(ALIASES), db.prepare(FILES), db.prepare(PARTS)]);
  for (const { id: old } of results) {
    let id = formId();
    while (await db.prepare('SELECT 1 FROM forms WHERE id = ? UNION SELECT 1 FROM form_aliases WHERE old_id = ?').bind(id, id).first()) id = formId();
    // One transaction: the form under its new id, its responses and files moved over, the old row gone.
    await db.batch([
      db.prepare("INSERT INTO forms (id, data, created_at, updated_at) SELECT ?, json_set(data, '$.id', ?), created_at, updated_at FROM forms WHERE id = ?").bind(id, id, old),
      db.prepare('UPDATE responses SET form_id = ? WHERE form_id = ?').bind(id, old),
      db.prepare('UPDATE files SET form_id = ? WHERE form_id = ?').bind(id, old),
      db.prepare('DELETE FROM forms WHERE id = ?').bind(old),
      db.prepare('INSERT INTO form_aliases (old_id, new_id) VALUES (?, ?)').bind(old, id),
    ]);
  }
}
// An old, longer id reads as the form's current one.
const resolveId = async (db, id) => id && id.length !== 5
  ? (await db.prepare('SELECT new_id FROM form_aliases WHERE old_id = ?').bind(id).first().catch(() => null))?.new_id ?? id : id;

export async function onRequest({ request, env, params }) {
  let [kind, id, sub, rid] = [].concat(params.route || []);
  const db = env.DB;
  if (kind === 'forms') id = await resolveId(db, id);
  const method = request.method;

  if (kind === 'files' && id && method === 'GET') {
    await tables(db);
    const file = await db.prepare('SELECT name, type, data FROM files WHERE id = ?').bind(id).first();
    if (!file) return json({ error: 'Not found' }, 404);
    const { results: parts } = await db.prepare('SELECT data FROM file_parts WHERE id = ? ORDER BY seq').bind(id).all();
    const chunks = [file.data, ...parts.map(p => p.data)].map(d => new Uint8Array(d));
    const body = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    chunks.reduce((at, c) => (body.set(c, at), at + c.length), 0);
    // Images show inline; anything else downloads, so an uploaded page can't run on this site.
    const inline = /^image\/(png|jpeg|gif|webp)$/.test(file.type);
    return new Response(body, {
      headers: {
        'Content-Type': inline ? file.type : 'application/octet-stream',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  if (kind !== 'forms') return json({ error: 'Not found' }, 404);

  if (!id) {
    if (method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    await shortenIds(db);
    const { results } = await db.prepare(
      `SELECT f.data, COUNT(r.id) AS responses
         FROM forms f LEFT JOIN responses r ON r.form_id = f.id
         GROUP BY f.id ORDER BY f.created_at DESC`
    ).all();
    return json(results.map(r => ({ ...JSON.parse(r.data), responseCount: r.responses })));
  }

  if (sub === 'responses') {
    if (rid) {
      if (method !== 'DELETE') return json({ error: 'Method not allowed' }, 405);
      const row = await db.prepare('SELECT answers FROM responses WHERE id = ? AND form_id = ?').bind(rid, id).first();
      if (!row) return json({ error: 'Not found' }, 404);
      // Files uploaded with this response go too.
      const fileIds = [...row.answers.matchAll(/\/api\/files\/([\w-]+)/g)].map(m => m[1]);
      await tables(db);
      await db.batch([
        ...fileIds.map(f => db.prepare('DELETE FROM file_parts WHERE id IN (SELECT id FROM files WHERE id = ? AND form_id = ?)').bind(f, id)),
        ...fileIds.map(f => db.prepare('DELETE FROM files WHERE id = ? AND form_id = ?').bind(f, id)),
        db.prepare('DELETE FROM responses WHERE id = ?').bind(rid),
      ]);
      return json({ ok: true });
    }
    if (method === 'GET') {
      const { results } = await db.prepare(
        'SELECT id, submitted_at AS at, answers FROM responses WHERE form_id = ? ORDER BY submitted_at'
      ).bind(id).all();
      return json(results.map(r => ({ id: r.id, at: r.at, answers: JSON.parse(r.answers) })));
    }
    if (method === 'POST') {
      const body = await request.json();
      const form = await db.prepare('SELECT data FROM forms WHERE id = ?').bind(id).first();
      if (!form) return json({ error: 'Form not found' }, 404);
      // Closed by hand, by its close date, or by its response limit (see isClosed in index.html).
      // ponytail: the limit can be passed by responses sent at the same moment; fine for council forms.
      const f = JSON.parse(form.data);
      const count = f.maxResponses > 0
        ? (await db.prepare('SELECT COUNT(*) AS n FROM responses WHERE form_id = ?').bind(id).first()).n : 0;
      if (f.accepting === false || (f.closeAt && Date.parse(f.closeAt) <= Date.now()) || (f.maxResponses > 0 && count >= f.maxResponses))
        return json({ error: 'Form is not accepting responses' }, 403);
      const at = new Date().toISOString();
      const rid = crypto.randomUUID();
      await db.prepare('INSERT INTO responses (id, form_id, submitted_at, answers) VALUES (?, ?, ?, ?)')
        .bind(rid, id, at, JSON.stringify(body.answers ?? {})).run();
      return json({ id: rid, at }, 201);
    }
    return json({ error: 'Method not allowed' }, 405);
  }

  if (sub === 'files' && method === 'POST') {
    const form = await db.prepare('SELECT id FROM forms WHERE id = ?').bind(id).first();
    if (!form) return json({ error: 'Form not found' }, 404);
    const data = await request.arrayBuffer();
    if (data.byteLength > MAX_FILE) return json({ error: 'File too large' }, 413);
    const fid = crypto.randomUUID();
    const name = decodeURIComponent(request.headers.get('X-File-Name') || 'file').slice(0, 200);
    await tables(db);
    const part = n => data.slice(n * PART, (n + 1) * PART);
    await db.batch([
      db.prepare('INSERT INTO files (id, form_id, name, type, data) VALUES (?, ?, ?, ?, ?)')
        .bind(fid, id, name, request.headers.get('Content-Type') || 'application/octet-stream', part(0)),
      ...Array.from({ length: Math.ceil(data.byteLength / PART) - 1 }, (_, n) =>
        db.prepare('INSERT INTO file_parts (id, seq, data) VALUES (?, ?, ?)').bind(fid, n + 1, part(n + 1))),
    ]);
    return json({ id: fid, url: `/api/files/${fid}` }, 201);
  }

  if (sub) return json({ error: 'Not found' }, 404);

  if (method === 'GET') {
    const row = await db.prepare(
      'SELECT f.data, COUNT(r.id) AS responses FROM forms f LEFT JOIN responses r ON r.form_id = f.id WHERE f.id = ? GROUP BY f.id'
    ).bind(id).first();
    if (!row) return json({ error: 'Form not found' }, 404);
    return json({ ...JSON.parse(row.data), responseCount: row.responses });
  }

  if (method === 'PUT') {
    const { responses, responseCount, ...form } = await request.json();
    const now = new Date().toISOString();
    await db.prepare(
      `INSERT INTO forms (id, data, created_at, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
    ).bind(id, JSON.stringify({ ...form, id }), now, now).run();
    return json({ ok: true });
  }

  if (method === 'DELETE') {
    await tables(db);
    await db.batch([
      db.prepare('DELETE FROM file_parts WHERE id IN (SELECT id FROM files WHERE form_id = ?)').bind(id),
      db.prepare('DELETE FROM files WHERE form_id = ?').bind(id),
      db.prepare('DELETE FROM responses WHERE form_id = ?').bind(id),
      db.prepare('DELETE FROM forms WHERE id = ?').bind(id),
    ]);
    return json({ ok: true });
  }

  return json({ error: 'Method not allowed' }, 405);
}
