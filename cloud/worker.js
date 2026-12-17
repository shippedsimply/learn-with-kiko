// Kiko's family sync, on Cloudflare (a Worker with the site's files, and a D1 database).
// Each child's progress is kept as one JSON document per family, so it follows the child between the iPads
// and the laptop. Devices join a family with a short code; each device gets its own key (only a hash is kept).
// No passwords, no email, nothing secret in this file. The database is plain SQL (cloud/schema.sql), so it can
// be moved: see cloud/README.md.
//
//   POST   /api/family          {label}            -> {family, key}        (the first device)
//   POST   /api/pair            (key)              -> {code, expires}      (on a device in the family; one use, 15 minutes)
//   POST   /api/join            {code, label}      -> {family, key}        (on the new device)
//   GET    /api/kids            (key)              -> {kids: [{kid, name, updated}]}
//   GET    /api/kids/:kid       (key)              -> {kid, name, state, updated}
//   PUT    /api/kids/:kid       (key) {name, state, updated}
//   DELETE /api/kids/:kid       (key)
//   GET    /api/export          (key)              -> every child's progress, as a backup
//   GET    /api/devices         (key)              -> {devices: [{id, label, created, seen, me}]}
//   DELETE /api/devices/:id     (key)              (take a lost device out of the family)
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
const fail = (status, error) => json({ error }, status);
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const CODE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L: easy to read out and type
const MAX_STATE = 1_800_000; // bytes of JSON per child (D1 rows go up to 2 MB)

function random(n, alphabet) {
  const out = [];
  const bytes = new Uint8Array(n * 2);
  crypto.getRandomValues(bytes);
  for (let i = 0; out.length < n && i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 256 - (256 % alphabet.length)) out.push(alphabet[b % alphabet.length]); // no bias
  }
  return out.length === n ? out.join('') : random(n, alphabet);
}
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const kidId = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '').slice(0, 24);
const label = (s) => String(s || '').replace(/[^\w .,'()-]+/g, '').slice(0, 60);

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}

/** The family (and this device's id) for the key in the Authorization header, or null. */
async function who(request, env) {
  const m = /^Bearer\s+([A-Za-z0-9]{20,80})$/.exec(request.headers.get('authorization') || '');
  if (!m) return null;
  const h = await sha256(m[1]);
  const row = await env.DB.prepare('SELECT family_id FROM devices WHERE key_hash = ?').bind(h).first();
  if (!row) return null;
  // note when the device was last seen (at most once an hour, to keep writes low)
  const now = Date.now();
  await env.DB.prepare('UPDATE devices SET last_seen = ? WHERE key_hash = ? AND last_seen < ?').bind(now, h, now - 3600_000).run();
  return { family: row.family_id, device: h.slice(0, 12), hash: h };
}

async function newDevice(env, family, deviceLabel) {
  const key = random(40, ALNUM);
  await env.DB.prepare('INSERT INTO devices (key_hash, family_id, label, created_at, last_seen) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(key), family, label(deviceLabel), Date.now(), Date.now()).run();
  return key;
}

async function api(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const [what, id] = parts;
  const m = request.method;

  if (what === 'health') return json({ ok: true, service: 'kiko-sync', v: 1 });

  if (what === 'family' && m === 'POST') {
    const b = await body(request);
    const family = random(16, ALNUM);
    await env.DB.prepare('INSERT INTO families (id, created_at) VALUES (?, ?)').bind(family, Date.now()).run();
    return json({ family, key: await newDevice(env, family, b.label) });
  }

  if (what === 'join' && m === 'POST') {
    const b = await body(request);
    const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 8) return fail(400, 'The code has 8 letters and numbers.');
    const row = await env.DB.prepare('SELECT family_id, expires_at FROM pair_codes WHERE code = ?').bind(code).first();
    if (!row || row.expires_at < Date.now()) return fail(404, 'That code is not right, or it is more than 15 minutes old. Make a new one.');
    await env.DB.prepare('DELETE FROM pair_codes WHERE code = ?').bind(code).run(); // each code adds one device
    return json({ family: row.family_id, key: await newDevice(env, row.family_id, b.label) });
  }

  const me = await who(request, env);
  if (!me) return fail(401, 'This device is not in a family yet.');

  if (what === 'pair' && m === 'POST') {
    const code = random(8, CODE);
    const expires = Date.now() + 15 * 60_000;
    await env.DB.prepare('DELETE FROM pair_codes WHERE expires_at < ?').bind(Date.now()).run();
    await env.DB.prepare('INSERT INTO pair_codes (code, family_id, expires_at) VALUES (?, ?, ?)').bind(code, me.family, expires).run();
    return json({ code, expires });
  }

  if (what === 'kids' && !id && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT kid_id, name, updated_at FROM kids WHERE family_id = ? ORDER BY name').bind(me.family).all();
    return json({ kids: results.map((r) => ({ kid: r.kid_id, name: r.name, updated: r.updated_at })) });
  }

  if (what === 'kids' && id) {
    const kid = kidId(id);
    if (!kid) return fail(400, 'Which child?');
    if (m === 'GET') {
      const r = await env.DB.prepare('SELECT kid_id, name, state, updated_at FROM kids WHERE family_id = ? AND kid_id = ?').bind(me.family, kid).first();
      if (!r) return fail(404, 'No progress saved for this child yet.');
      return json({ kid: r.kid_id, name: r.name, state: JSON.parse(r.state), updated: r.updated_at });
    }
    if (m === 'PUT') {
      const text = await request.text();
      if (text.length > MAX_STATE + 2000) return fail(413, 'That progress is too big to save.');
      let b;
      try { b = JSON.parse(text); } catch { return fail(400, 'That is not progress Kiko can read.'); }
      if (!b || typeof b.state !== 'object') return fail(400, 'No progress in it.');
      const state = JSON.stringify(b.state);
      if (state.length > MAX_STATE) return fail(413, 'That progress is too big to save.');
      const updated = Number(b.updated) || Date.now();
      await env.DB.prepare(`INSERT INTO kids (family_id, kid_id, name, state, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (family_id, kid_id) DO UPDATE SET name = excluded.name, state = excluded.state, updated_at = excluded.updated_at`)
        .bind(me.family, kid, label(b.name), state, updated).run();
      return json({ ok: true, kid, updated });
    }
    if (m === 'DELETE') {
      await env.DB.prepare('DELETE FROM kids WHERE family_id = ? AND kid_id = ?').bind(me.family, kid).run();
      return json({ ok: true });
    }
  }

  if (what === 'export' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT kid_id, name, state, updated_at FROM kids WHERE family_id = ?').bind(me.family).all();
    return json({ kind: 'kiko-family-backup', v: 1, exported: new Date().toISOString(), kids: results.map((r) => ({ kid: r.kid_id, name: r.name, updated: r.updated_at, state: JSON.parse(r.state) })) });
  }

  if (what === 'devices' && !id && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT key_hash, label, created_at, last_seen FROM devices WHERE family_id = ? ORDER BY created_at').bind(me.family).all();
    return json({ devices: results.map((r) => ({ id: r.key_hash.slice(0, 12), label: r.label, created: r.created_at, seen: r.last_seen, me: r.key_hash === me.hash })) });
  }
  if (what === 'devices' && id && m === 'DELETE') {
    const { results } = await env.DB.prepare('SELECT key_hash FROM devices WHERE family_id = ?').bind(me.family).all();
    const hit = results.find((r) => r.key_hash.startsWith(String(id)));
    if (!hit) return fail(404, 'No such device.');
    await env.DB.prepare('DELETE FROM devices WHERE key_hash = ?').bind(hit.key_hash).run();
    return json({ ok: true });
  }

  return fail(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await api(request, env, url); } catch (e) { return fail(500, 'Kiko could not save just now. It will try again.'); }
    }
    return env.ASSETS.fetch(request);
  },
};
