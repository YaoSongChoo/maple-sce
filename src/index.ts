import { Hono, type Context } from 'hono';

type Env = { DB: D1Database; ACCESS_KEY: string; ADMIN_KEY: string };
type Vars = { actor: string; admin: boolean };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

class BadRequest extends Error {}
const bad = (msg: string): never => { throw new BadRequest(msg); };
const now = () => new Date().toISOString();

// ---------- auth ----------
async function sameSecret(a: string | undefined, b: string | undefined): Promise<boolean> {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  // Workers-only API, missing from some type versions.
  return (crypto.subtle as unknown as { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean }).timingSafeEqual(ha, hb);
}

app.use('/api/*', async (c, next) => {
  if (!c.env.ACCESS_KEY || !c.env.ADMIN_KEY) return c.json({ error: 'Server keys not configured' }, 500);
  const admin = await sameSecret(c.req.header('x-admin-key'), c.env.ADMIN_KEY);
  const access = admin || (await sameSecret(c.req.header('x-access-key'), c.env.ACCESS_KEY));
  if (!access) return c.json({ error: 'Wrong access key' }, 401);
  c.set('admin', admin);
  c.set('actor', (decodeURIComponent(c.req.header('x-actor') || '')).slice(0, 40));
  await next();
});

const requireAdmin = async (c: C, next: () => Promise<void>) => {
  if (!c.get('admin')) return c.json({ error: 'Admin key required' }, 403);
  await next();
};
app.use('/api/admin/*', requireAdmin);

app.onError((err, c) => {
  if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
  console.error(err);
  return c.json({ error: 'Server error' }, 500);
});

// ---------- helpers ----------
async function body(c: C): Promise<Record<string, any>> {
  try { return (await c.req.json()) ?? {}; } catch { return {}; }
}
function str(v: unknown, field: string, max = 100, required = true): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) bad(`${field} is required`);
  if (s.length > max) bad(`${field} is too long`);
  return s;
}
function intOrNull(v: unknown, field: string): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n)) bad(`${field} must be a whole number`);
  return n;
}
function int(v: unknown, field: string): number {
  const n = intOrNull(v, field);
  if (n === null) bad(`${field} is required`);
  return n as number;
}
function pct(v: unknown, field: string): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) bad(`${field} must be 0-100`);
  return n;
}
const idParam = (c: C, name = 'id') => int(c.req.param(name), name);

async function audit(c: C, action: string, entity: string, entityId: number | null, detail: unknown = {}) {
  await c.env.DB.prepare('INSERT INTO audit (actor, action, entity, entity_id, detail) VALUES (?,?,?,?,?)')
    .bind(c.get('actor'), action, entity, entityId, JSON.stringify(detail)).run();
}
async function one<T = any>(c: C, sql: string, ...args: unknown[]): Promise<T | null> {
  return (await c.env.DB.prepare(sql).bind(...args).first<T>()) ?? null;
}
async function mustExist(c: C, table: string, id: number, live = true) {
  const row = await one(c, `SELECT id FROM ${table} WHERE id = ?${live ? ' AND deleted_at IS NULL' : ''}`, id);
  if (!row) bad(`${table.replace(/s$/, '')} ${id} not found`);
}
async function globalFee(c: C): Promise<number> {
  const r = await one<{ value: string }>(c, "SELECT value FROM settings WHERE key = 'fee_pct'");
  return Number(r?.value ?? 0);
}

// ---------- read everything ----------
// Data is small (a few parties, years of weekly clears), so the client gets it all and computes views.
app.get('/api/data', async (c) => {
  const db = c.env.DB;
  const q = (sql: string) => db.prepare(sql);
  const res = await db.batch([
    q('SELECT key, value FROM settings'),
    q('SELECT id, name FROM persons WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE'),
    q('SELECT id, person_id, ign, job FROM characters WHERE deleted_at IS NULL ORDER BY ign COLLATE NOCASE'),
    q('SELECT id, name, difficulty, custom, sort, drops, kind FROM bosses ORDER BY custom, sort DESC, name, difficulty'),
    q('SELECT id, name FROM parties WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE'),
    q('SELECT party_id, person_id, default_char_id FROM party_members'),
    q('SELECT party_id, boss_id FROM party_bosses'),
    q('SELECT id, party_id, boss_id, cleared_at, note, created_by FROM clears WHERE deleted_at IS NULL ORDER BY cleared_at DESC'),
    q('SELECT cm.clear_id, cm.person_id, cm.char_id, cm.shares FROM clear_members cm JOIN clears cl ON cl.id = cm.clear_id WHERE cl.deleted_at IS NULL'),
    q(`SELECT d.id, d.clear_id, d.item, d.holder_id, d.status, d.price, d.currency, d.fee_mode, d.fee_pct,
              d.fee_applied, d.sold_at, d.remark, d.created_by
       FROM drops d JOIN clears cl ON cl.id = d.clear_id WHERE d.deleted_at IS NULL AND cl.deleted_at IS NULL`),
    q('SELECT drop_id, person_id, paid_at, paid_by FROM payouts'),
  ]);
  const [settings, persons, characters, bosses, parties, party_members, party_bosses, clears, clear_members, drops, payouts] =
    res.map((r) => r.results as any[]);
  return c.json({
    admin: c.get('admin'),
    settings: Object.fromEntries(settings.map((s) => [s.key, s.value])),
    persons, characters,
    bosses: bosses.map((b) => ({ ...b, drops: JSON.parse(b.drops || '[]') })),
    parties, party_members, party_bosses, clears, clear_members, drops, payouts,
  });
});

// ---------- persons & characters ----------
app.post('/api/persons', async (c) => {
  const b = await body(c);
  const name = str(b.name, 'name', 40);
  if (await one(c, 'SELECT id FROM persons WHERE name = ? COLLATE NOCASE AND deleted_at IS NULL', name)) bad('Name already exists');
  const r = await c.env.DB.prepare('INSERT INTO persons (name) VALUES (?)').bind(name).run();
  const id = r.meta.last_row_id;
  await audit(c, 'create', 'person', id, { name });
  return c.json({ id });
});
app.patch('/api/persons/:id', async (c) => {
  const id = idParam(c); await mustExist(c, 'persons', id);
  const name = str((await body(c)).name, 'name', 40);
  if (await one(c, 'SELECT id FROM persons WHERE name = ? COLLATE NOCASE AND deleted_at IS NULL AND id != ?', name, id)) bad('Name already exists');
  await c.env.DB.prepare('UPDATE persons SET name = ? WHERE id = ?').bind(name, id).run();
  await audit(c, 'rename', 'person', id, { name });
  return c.json({ ok: true });
});
app.post('/api/persons/:id/characters', async (c) => {
  const pid = idParam(c); await mustExist(c, 'persons', pid);
  const b = await body(c);
  const ign = str(b.ign, 'IGN', 30); const job = str(b.job, 'job', 30, false);
  const r = await c.env.DB.prepare('INSERT INTO characters (person_id, ign, job) VALUES (?,?,?)').bind(pid, ign, job).run();
  const id = r.meta.last_row_id;
  await audit(c, 'create', 'character', id, { person_id: pid, ign, job });
  return c.json({ id });
});
app.patch('/api/characters/:id', async (c) => {
  const id = idParam(c); await mustExist(c, 'characters', id);
  const b = await body(c);
  const ign = str(b.ign, 'IGN', 30); const job = str(b.job, 'job', 30, false);
  await c.env.DB.prepare('UPDATE characters SET ign = ?, job = ? WHERE id = ?').bind(ign, job, id).run();
  await audit(c, 'update', 'character', id, { ign, job });
  return c.json({ ok: true });
});
app.delete('/api/characters/:id', async (c) => {
  const id = idParam(c); await mustExist(c, 'characters', id);
  await c.env.DB.prepare('UPDATE characters SET deleted_at = ? WHERE id = ?').bind(now(), id).run();
  await audit(c, 'delete', 'character', id);
  return c.json({ ok: true });
});

// ---------- bosses ----------
app.post('/api/bosses', async (c) => {
  const b = await body(c);
  const name = str(b.name, 'boss name', 40); const difficulty = str(b.difficulty, 'difficulty', 20, false);
  const existing = await one<{ id: number }>(c, 'SELECT id FROM bosses WHERE name = ? AND difficulty = ?', name, difficulty);
  if (existing) return c.json({ id: existing.id });
  const r = await c.env.DB.prepare('INSERT INTO bosses (name, difficulty, custom) VALUES (?,?,1)').bind(name, difficulty).run();
  const id = r.meta.last_row_id;
  await audit(c, 'create', 'boss', id, { name, difficulty });
  return c.json({ id });
});

// ---------- parties ----------
app.post('/api/parties', async (c) => {
  const name = str((await body(c)).name, 'party name', 40);
  const r = await c.env.DB.prepare('INSERT INTO parties (name) VALUES (?)').bind(name).run();
  const id = r.meta.last_row_id;
  await audit(c, 'create', 'party', id, { name });
  return c.json({ id });
});
app.patch('/api/parties/:id', async (c) => {
  const id = idParam(c); await mustExist(c, 'parties', id);
  const name = str((await body(c)).name, 'party name', 40);
  await c.env.DB.prepare('UPDATE parties SET name = ? WHERE id = ?').bind(name, id).run();
  await audit(c, 'rename', 'party', id, { name });
  return c.json({ ok: true });
});
app.delete('/api/parties/:id', requireAdmin, async (c) => {
  const id = idParam(c); await mustExist(c, 'parties', id);
  await c.env.DB.prepare('UPDATE parties SET deleted_at = ? WHERE id = ?').bind(now(), id).run();
  await audit(c, 'delete', 'party', id);
  return c.json({ ok: true });
});
app.put('/api/parties/:id/members/:pid', async (c) => {
  const id = idParam(c); const pid = idParam(c, 'pid');
  await mustExist(c, 'parties', id); await mustExist(c, 'persons', pid);
  const charId = intOrNull((await body(c)).default_char_id, 'default_char_id');
  if (charId !== null && !(await one(c, 'SELECT id FROM characters WHERE id = ? AND person_id = ? AND deleted_at IS NULL', charId, pid))) bad('Character does not belong to that person');
  await c.env.DB.prepare(`INSERT INTO party_members (party_id, person_id, default_char_id) VALUES (?,?,?)
    ON CONFLICT (party_id, person_id) DO UPDATE SET default_char_id = excluded.default_char_id`).bind(id, pid, charId).run();
  await audit(c, 'set-member', 'party', id, { person_id: pid, default_char_id: charId });
  return c.json({ ok: true });
});
app.delete('/api/parties/:id/members/:pid', async (c) => {
  const id = idParam(c); const pid = idParam(c, 'pid');
  await c.env.DB.prepare('DELETE FROM party_members WHERE party_id = ? AND person_id = ?').bind(id, pid).run();
  await audit(c, 'remove-member', 'party', id, { person_id: pid });
  return c.json({ ok: true });
});
app.put('/api/parties/:id/bosses/:bid', async (c) => {
  const id = idParam(c); const bid = idParam(c, 'bid');
  await mustExist(c, 'parties', id); await mustExist(c, 'bosses', bid, false);
  await c.env.DB.prepare('INSERT OR IGNORE INTO party_bosses (party_id, boss_id) VALUES (?,?)').bind(id, bid).run();
  await audit(c, 'add-boss', 'party', id, { boss_id: bid });
  return c.json({ ok: true });
});
app.delete('/api/parties/:id/bosses/:bid', async (c) => {
  const id = idParam(c); const bid = idParam(c, 'bid');
  await c.env.DB.prepare('DELETE FROM party_bosses WHERE party_id = ? AND boss_id = ?').bind(id, bid).run();
  await audit(c, 'remove-boss', 'party', id, { boss_id: bid });
  return c.json({ ok: true });
});

// ---------- clears ----------
type MemberIn = { person_id: number; char_id: number | null; shares: number };
async function readClear(c: C, b: Record<string, any>) {
  const boss_id = int(b.boss_id, 'boss'); await mustExist(c, 'bosses', boss_id, false);
  const d = new Date(String(b.cleared_at ?? ''));
  if (Number.isNaN(d.getTime())) bad('cleared_at must be a date');
  const note = str(b.note, 'note', 500, false);
  if (!Array.isArray(b.members) || b.members.length === 0) bad('Pick at least one member');
  const seen = new Set<number>();
  const members: MemberIn[] = [];
  for (const m of b.members) {
    const person_id = int(m.person_id, 'member');
    if (seen.has(person_id)) bad('Same person listed twice');
    seen.add(person_id);
    await mustExist(c, 'persons', person_id);
    const char_id = intOrNull(m.char_id, 'character');
    if (char_id !== null && !(await one(c, 'SELECT id FROM characters WHERE id = ? AND person_id = ?', char_id, person_id))) bad('Character does not belong to that person');
    const shares = m.shares === undefined ? 1 : int(m.shares, 'shares');
    if (shares < 1 || shares > 10) bad('shares must be 1-10');
    members.push({ person_id, char_id, shares });
  }
  return { boss_id, cleared_at: d.toISOString(), note, members };
}
function memberStmts(c: C, clearId: number, members: MemberIn[]) {
  return [
    c.env.DB.prepare('DELETE FROM clear_members WHERE clear_id = ?').bind(clearId),
    ...members.map((m) => c.env.DB.prepare('INSERT INTO clear_members (clear_id, person_id, char_id, shares) VALUES (?,?,?,?)')
      .bind(clearId, m.person_id, m.char_id, m.shares)),
  ];
}
app.post('/api/clears', async (c) => {
  const b = await body(c);
  const party_id = int(b.party_id, 'party'); await mustExist(c, 'parties', party_id);
  const v = await readClear(c, b);
  const r = await c.env.DB.prepare('INSERT INTO clears (party_id, boss_id, cleared_at, note, created_by) VALUES (?,?,?,?,?)')
    .bind(party_id, v.boss_id, v.cleared_at, v.note, c.get('actor')).run();
  const id = r.meta.last_row_id;
  await c.env.DB.batch(memberStmts(c, id, v.members));
  await audit(c, 'create', 'clear', id, { party_id, ...v });
  return c.json({ id });
});
app.patch('/api/clears/:id', async (c) => {
  const id = idParam(c); await mustExist(c, 'clears', id);
  const v = await readClear(c, await body(c));
  const holders = (await c.env.DB.prepare('SELECT DISTINCT holder_id FROM drops WHERE clear_id = ? AND deleted_at IS NULL AND holder_id IS NOT NULL').bind(id).all<{ holder_id: number }>()).results;
  const ids = new Set(v.members.map((m) => m.person_id));
  if (holders.some((h) => !ids.has(h.holder_id))) bad('Cannot remove a member who holds a drop. Change the holder first.');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE clears SET boss_id = ?, cleared_at = ?, note = ? WHERE id = ?').bind(v.boss_id, v.cleared_at, v.note, id),
    ...memberStmts(c, id, v.members),
  ]);
  await audit(c, 'update', 'clear', id, v);
  return c.json({ ok: true });
});
app.delete('/api/clears/:id', async (c) => {
  const id = idParam(c); await mustExist(c, 'clears', id);
  await c.env.DB.prepare('UPDATE clears SET deleted_at = ? WHERE id = ?').bind(now(), id).run();
  await audit(c, 'delete', 'clear', id);
  return c.json({ ok: true });
});

// ---------- drops ----------
async function readDrop(c: C, clearId: number, b: Record<string, any>) {
  const item = str(b.item, 'item', 80);
  const holder_id = intOrNull(b.holder_id, 'holder');
  if (holder_id !== null && !(await one(c, 'SELECT 1 AS x FROM clear_members WHERE clear_id = ? AND person_id = ?', clearId, holder_id))) bad('Holder must be in this clear');
  const status = b.status === 'sold' ? 'sold' : 'pending';
  const currency = b.currency === 'SGD' ? 'SGD' : 'MESO';
  const fee_mode = ['default', 'none', 'custom'].includes(b.fee_mode) ? b.fee_mode : 'default';
  const fee_pct = fee_mode === 'custom' ? pct(b.fee_pct, 'fee %') : null;
  const price = intOrNull(b.price, 'price');
  if (price !== null && price < 0) bad('price cannot be negative');
  if (status === 'sold') {
    if (price === null) bad('Sold drop needs a price');
    if (holder_id === null) bad('Sold drop needs a holder');
  }
  const remark = str(b.remark, 'remark', 500, false);
  let fee_applied: number | null = null;
  if (status === 'sold') fee_applied = fee_mode === 'none' ? 0 : fee_mode === 'custom' ? fee_pct : await globalFee(c);
  return { item, holder_id, status, price, currency, fee_mode, fee_pct, fee_applied, remark };
}
app.post('/api/clears/:id/drops', async (c) => {
  const clearId = idParam(c); await mustExist(c, 'clears', clearId);
  const v = await readDrop(c, clearId, await body(c));
  const r = await c.env.DB.prepare(`INSERT INTO drops (clear_id, item, holder_id, status, price, currency, fee_mode, fee_pct, fee_applied, sold_at, remark, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(clearId, v.item, v.holder_id, v.status, v.price, v.currency, v.fee_mode, v.fee_pct,
    v.fee_applied, v.status === 'sold' ? now() : null, v.remark, c.get('actor')).run();
  const id = r.meta.last_row_id;
  await audit(c, 'create', 'drop', id, { clear_id: clearId, ...v });
  return c.json({ id });
});
app.patch('/api/drops/:id', async (c) => {
  const id = idParam(c);
  const cur = await one<any>(c, 'SELECT * FROM drops WHERE id = ? AND deleted_at IS NULL', id);
  if (!cur) bad('drop not found');
  const v = await readDrop(c, cur.clear_id, await body(c));
  // Keep the frozen global fee unless the fee setup or price actually changed.
  if (v.status === 'sold' && cur.status === 'sold' && v.fee_mode === 'default' && cur.fee_mode === 'default') v.fee_applied = cur.fee_applied;
  const sold_at = v.status === 'sold' ? (cur.sold_at ?? now()) : null;
  await c.env.DB.prepare(`UPDATE drops SET item=?, holder_id=?, status=?, price=?, currency=?, fee_mode=?, fee_pct=?, fee_applied=?, sold_at=?, remark=? WHERE id=?`)
    .bind(v.item, v.holder_id, v.status, v.price, v.currency, v.fee_mode, v.fee_pct, v.fee_applied, sold_at, v.remark, id).run();
  // Holder never owes themselves.
  if (v.holder_id !== null) await c.env.DB.prepare('DELETE FROM payouts WHERE drop_id = ? AND person_id = ?').bind(id, v.holder_id).run();
  await audit(c, 'update', 'drop', id, { before: cur, after: v });
  return c.json({ ok: true });
});
app.delete('/api/drops/:id', async (c) => {
  const id = idParam(c); await mustExist(c, 'drops', id);
  await c.env.DB.prepare('UPDATE drops SET deleted_at = ? WHERE id = ?').bind(now(), id).run();
  await audit(c, 'delete', 'drop', id);
  return c.json({ ok: true });
});
app.put('/api/drops/:id/payouts/:pid', async (c) => {
  const id = idParam(c); const pid = idParam(c, 'pid');
  const d = await one<any>(c, 'SELECT clear_id, holder_id FROM drops WHERE id = ? AND deleted_at IS NULL', id);
  if (!d) bad('drop not found');
  if (d.holder_id === pid) bad('Holder does not pay themselves');
  if (!(await one(c, 'SELECT 1 AS x FROM clear_members WHERE clear_id = ? AND person_id = ?', d.clear_id, pid))) bad('Person not in this clear');
  const paid = (await body(c)).paid !== false;
  if (paid) {
    await c.env.DB.prepare('INSERT OR REPLACE INTO payouts (drop_id, person_id, paid_at, paid_by) VALUES (?,?,?,?)').bind(id, pid, now(), c.get('actor')).run();
  } else {
    await c.env.DB.prepare('DELETE FROM payouts WHERE drop_id = ? AND person_id = ?').bind(id, pid).run();
  }
  await audit(c, paid ? 'paid' : 'unpaid', 'drop', id, { person_id: pid });
  return c.json({ ok: true });
});

// ---------- admin ----------
app.put('/api/admin/settings', async (c) => {
  const b = await body(c);
  const fee = pct(b.fee_pct, 'fee %');
  const dow = int(b.reset_dow, 'reset day'); if (dow < 0 || dow > 6) bad('reset day must be 0-6');
  const hour = int(b.reset_hour_utc, 'reset hour'); if (hour < 0 || hour > 23) bad('reset hour must be 0-23');
  const s = c.env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  await c.env.DB.batch([s.bind('fee_pct', String(fee)), s.bind('reset_dow', String(dow)), s.bind('reset_hour_utc', String(hour))]);
  await audit(c, 'update', 'settings', null, { fee_pct: fee, reset_dow: dow, reset_hour_utc: hour });
  return c.json({ ok: true });
});
const RESTORABLE = ['persons', 'characters', 'parties', 'clears', 'drops'] as const;
app.get('/api/admin/deleted', async (c) => {
  const out: Record<string, unknown[]> = {};
  const cols: Record<string, string> = {
    persons: 'id, name AS label', characters: 'id, ign AS label', parties: 'id, name AS label',
    clears: "id, cleared_at AS label", drops: 'id, item AS label',
  };
  for (const t of RESTORABLE) {
    out[t] = (await c.env.DB.prepare(`SELECT ${cols[t]}, deleted_at FROM ${t} WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`).all()).results;
  }
  return c.json(out);
});
app.post('/api/admin/restore', async (c) => {
  const b = await body(c);
  const table = String(b.table);
  if (!(RESTORABLE as readonly string[]).includes(table)) bad('Unknown table');
  const id = int(b.id, 'id');
  await c.env.DB.prepare(`UPDATE ${table} SET deleted_at = NULL WHERE id = ?`).bind(id).run();
  await audit(c, 'restore', table, id);
  return c.json({ ok: true });
});
app.post('/api/admin/persons/:id/delete', async (c) => {
  const id = idParam(c); await mustExist(c, 'persons', id);
  await c.env.DB.prepare('UPDATE persons SET deleted_at = ? WHERE id = ?').bind(now(), id).run();
  await audit(c, 'delete', 'person', id);
  return c.json({ ok: true });
});
app.get('/api/admin/audit', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 300').all();
  return c.json(r.results);
});
app.get('/api/admin/export', async (c) => {
  const tables = ['settings', 'persons', 'characters', 'bosses', 'parties', 'party_members', 'party_bosses',
    'clears', 'clear_members', 'drops', 'payouts', 'audit'];
  const res = await c.env.DB.batch(tables.map((t) => c.env.DB.prepare(`SELECT * FROM ${t}`)));
  const out = Object.fromEntries(tables.map((t, i) => [t, res[i].results]));
  return c.json({ exported_at: now(), ...out });
});

app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

export default app;
