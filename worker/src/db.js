// Each book's accounts and transactions in Cloudflare D1 (binding DB), to move off Firestore's daily limit.
// Every account/transaction write goes to Firestore and here. Books listed in D1_READ (wrangler.toml: "all", or book ids
// separated by commas) are read from here; the rest still read Firestore. For a book on Firestore, Firestore is the reference: once a
// day a writer's device sends D1 what differs. For a book read from here, the owner's device merges both ways once a day,
// the newer save of each record winning, so Firestore stays a full fallback (see d1Merge in web/index.html).
//   POST /db/push?tenant=X  body {ops: [[coll, id, data | null], ...]}  the book's writers: saves each record (null = deleted)
//   GET  /db/pull?tenant=X&since=U  the book's members: records saved after U, oldest first, a page at a time (more: true);
//                                   read: whether the app should show this book from here
//   POST /db/seeded?tenant=X  the book's writers: a device's daily check found D1 holding the whole book (it compared
//                             it with Firestore and sent what differed). Only then is the book read from here.
//   GET  /db/live?tenant=X  (WebSocket, login sent as the protocol "bearer, <token>") the book's members: a message {u}
//                           after every save, so the app pulls what changed straight away (see Live below)
// tenant is a shop's id (its owner's uid) or "main" for the root book. Who may read or write follows firestore.rules
// (owner, active editors, active viewers read only), read from Firestore with the person's own login and kept a few
// minutes. Each record keeps u, a number from the book's own counter (ctr) that only goes up (and is at least the
// save's time in ms), so "since U" never misses a save. A delete keeps the row, marked del, so other devices learn of it and nothing is
// ever erased from here.

import { log } from "./log.js";

// D1 runs one query at a time per database, and refuses work for a few seconds when too much arrives at once ("D1 DB is
// overloaded", the 3000-person load test). Such a refusal changed nothing, so the same query can simply run again a moment
// later. A whole batch is one transaction, so retrying it is safe too.
export const busyErr = e => /overloaded|too many resources|D1_ERROR.*(reset|busy|timed out|try again)|SQLITE_BUSY/i.test(String(e && (e.message || e)));
export async function retry(fn, tries = 4, sleep = ms => new Promise(r => setTimeout(r, ms))) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) { if (i >= tries - 1 || !busyErr(e)) throw e; await sleep(150 * 2 ** i + Math.random() * 150); }
  }
}

// Pages of /db/pull kept in this worker's memory, keyed by book, since and the book's counter. Any save moves the counter,
// so a kept page is never older than the book: many devices asking the same thing (every device opening the book from 0,
// or all of them after one live message) cost D1 one tiny read of the counter instead of the whole page.
const PULLS = new Map(), PULL_MAX = 40, PULL_BYTES = 24e6;
let pullBytes = 0;
export function pullGet(k) { const v = PULLS.get(k); if (v) { PULLS.delete(k); PULLS.set(k, v); } return v; }
export function pullPut(k, v) {
  if (v.length > PULL_BYTES / 4) return;
  if (PULLS.has(k)) { pullBytes -= PULLS.get(k).length; PULLS.delete(k); }
  PULLS.set(k, v); pullBytes += v.length;
  for (const [old, x] of PULLS) { if (PULLS.size <= PULL_MAX && pullBytes <= PULL_BYTES) break; PULLS.delete(old); pullBytes -= x.length; }
}
// Full pull pages in the data centre's shared cache (Cache API), so every worker copy there shares them. Off in tests.
const EDGE_TTL = 3600;
const edgeKey = k => new Request("https://pull.cache.invalid/" + encodeURIComponent(k));
export async function edgeGet(k) {
  try { if (typeof caches === "undefined") return null; const r = await caches.default.match(edgeKey(k)); return r ? await r.text() : null; } catch (e) { return null; }
}
export async function edgePut(k, v) {
  try { if (typeof caches === "undefined" || v.length > 20e6) return; await caches.default.put(edgeKey(k), new Response(v, { headers: { "Cache-Control": "max-age=" + EDGE_TTL } })); } catch (e) {}
}
// Books already found filled (seeded) stay so; asked once per worker instead of on every pull.
const SEEDED = new Set();

const COLLS = new Set(["customers", "txns"]);
const MAX_OPS = 400;
const PAGE = 1000;
const MAX_DOC = 100_000; // characters of one record's JSON
const ROLE_TTL = 5 * 60e3; // each re-check costs Firestore reads (50,000 a day on the free plan), so not shorter

export const validTenant = t => typeof t === "string" && (t === "main" || /^[A-Za-z0-9]{10,40}$/.test(t));
export const validId = id => typeof id === "string" && id.length > 0 && id.length <= 100 && !id.includes("/");

let schemaReady = false;
// When the permissions of a book last changed (see rolesBumped below).
const ROLE_TABLE = env => env.DB.prepare("CREATE TABLE IF NOT EXISTS role_epoch (t TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID");
export async function schema(env) {
  if (schemaReady) return;
  await retry(() => env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS docs (t TEXT NOT NULL, c TEXT NOT NULL, id TEXT NOT NULL, d TEXT, u INTEGER NOT NULL, del INTEGER NOT NULL DEFAULT 0, by TEXT, PRIMARY KEY (t, c, id)) WITHOUT ROWID"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS docs_tu ON docs (t, u)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ctr (t TEXT PRIMARY KEY, u INTEGER NOT NULL)"),
    // An account's own records, for the statement link a customer opens (src/statement.js).
    env.DB.prepare("CREATE INDEX IF NOT EXISTS docs_cust ON docs (t, c, json_extract(d, '$.customerId'))"),
    // Books whose D1 copy a full check has filled (see seeded below); main was filled before this table existed.
    env.DB.prepare("CREATE TABLE IF NOT EXISTS books (t TEXT PRIMARY KEY, seeded INTEGER NOT NULL) WITHOUT ROWID"),
    ROLE_TABLE(env),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS stlinks (t TEXT NOT NULL, cid TEXT NOT NULL, k TEXT NOT NULL UNIQUE, nm TEXT, at INTEGER NOT NULL, by TEXT, PRIMARY KEY (t, cid)) WITHOUT ROWID"),
  ]));
  schemaReady = true;
}

// Firestore REST value → plain value (only the kinds the rules look at).
const val = f => f == null ? null : "stringValue" in f ? f.stringValue : "booleanValue" in f ? f.booleanValue
  : "integerValue" in f ? Number(f.integerValue) : "doubleValue" in f ? f.doubleValue : "timestampValue" in f ? Date.parse(f.timestampValue) : null;
const field = (doc, k) => doc && doc.fields ? val(doc.fields[k]) : null;
// The owner barred this worker from editing (users/{uid}.perms.edit == false, as in firestore.rules): adds only.
export const barred = doc => { const m = doc && doc.fields && doc.fields.perms && doc.fields.perms.mapValue;
  return !!(m && m.fields && m.fields.edit && m.fields.edit.booleanValue === false); };

// Who is asking and what they may do in this book: {uid, role: "owner" | "editor" | "viewer" | ""}.
// Two memories, so a busy hour costs Firebase little: a login (token) → its account for a few minutes, and an account's
// role in a book for ROLE_TTL. When Firestore can't answer (its daily limit, an outage) the last role it gave is used for
// up to ROLE_KEEP instead of refusing everyone; with none known the answer is 503 (try again), never a cached refusal.
const roles = new Map(), logins = new Map();
const ROLE_KEEP = 6 * 3600e3, LOGIN_TTL = 5 * 60e3;
const remember = (m, k, v) => { if (m.size > 2000) m.clear(); m.set(k, v); };
// A stopped worker must not go on saving for the rest of ROLE_TTL: the owner's app says so (POST /acc/roles, src/gate.js)
// as soon as it changed someone, and any role remembered from before that moment is asked again. Each worker copy looks at
// the book's mark in D1 at most every EPOCH_TTL, which costs Firestore nothing. No mark, or D1 not answering: ROLE_TTL alone.
const epochs = new Map();
const EPOCH_TTL = 10e3, EPOCH_MARGIN = 2e3; // the margin covers clocks that differ between worker copies
export const isStale = (seenAt, bumpedAt) => bumpedAt > 0 && seenAt <= bumpedAt + EPOCH_MARGIN;
async function rolesBumped(env, tenant) {
  const e = epochs.get(tenant), now = Date.now();
  if (e && now - e.at < EPOCH_TTL) return e.v;
  let v = e ? e.v : 0;
  try { v = Number(await env.DB.prepare("SELECT at FROM role_epoch WHERE t = ?").bind(tenant).first("at")) || 0; } catch (x) {}
  remember(epochs, tenant, { at: now, v });
  return v;
}
export async function bumpRoles(env, tenant) {
  const at = Date.now();
  await retry(() => env.DB.batch([ROLE_TABLE(env), env.DB.prepare("INSERT INTO role_epoch (t, at) VALUES (?, ?) ON CONFLICT(t) DO UPDATE SET at = MAX(at, excluded.at)").bind(tenant, at)]));
  epochs.set(tenant, { at, v: at });
}
export async function access(request, env, tenant) {
  // A browser can't set headers on a WebSocket, so the live link sends the login as its second protocol.
  const proto = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map(x => x.trim());
  const token = proto[0] === "bearer" && proto[1] ? proto[1] : (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return { error: "سجّل دخولك أولاً.", status: 401 };
  const now = Date.now();
  let user = logins.get(token);
  if (!user || now - user.at > LOGIN_TTL) {
    const authUrl = env.AUTH_URL || "https://identitytoolkit.googleapis.com";
    const r = await fetch(`${authUrl}/v1/accounts:lookup?key=${env.FIREBASE_API_KEY}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: token }) });
    const j = await r.json().catch(() => ({}));
    const u = r.ok && j.users && j.users[0];
    if (!u) return r.status >= 500 || r.status === 429 ? { error: "الخادم مشغول، حاول بعد شوية.", status: 503 } : { error: "انتهت الجلسة. اطلع وادخل من جديد.", status: 401 };
    user = { at: now, uid: u.localId, email: u.email };
    remember(logins, token, user);
  }
  const uid = user.uid, key = tenant + "|" + uid, last = roles.get(key);
  const hit = last && !isStale(last.at, await rolesBumped(env, tenant)) ? last : null;
  if (hit && now - hit.at < ROLE_TTL) return hit.a;
  const docs = `${env.FIRESTORE_URL || "https://firestore.googleapis.com"}/v1/projects/${env.FIREBASE_PROJECT}/databases/(default)/documents`;
  let down = false;
  const get = async p => { const x = await fetch(`${docs}/${p}`, { headers: { Authorization: "Bearer " + token } });
    if (!x.ok && x.status !== 404 && x.status !== 403) down = true;
    return { status: x.status, doc: x.ok ? await x.json().catch(() => null) : null }; };
  let role = "", noEdit = false;
  if (tenant === "main") {
    const o = await get("settings/owner"), ownerUid = field(o.doc, "uid");
    if (ownerUid ? ownerUid === uid : o.status === 404 && user.email === env.OWNER_EMAIL) role = "owner";
    else if (!down) {
      const p = await get(`users/${uid}`);
      if (p.doc && field(p.doc, "status") === "active") { role = field(p.doc, "role") === "editor" ? "editor" : "viewer"; noEdit = barred(p.doc); }
    }
  } else {
    const s = await get(`shops/${tenant}`), until = field(s.doc, "until");
    if (s.doc && field(s.doc, "status") === "active" && (until == null || until > Date.now())) {
      if (uid === tenant) role = "owner";
      else {
        const p = await get(`shops/${tenant}/users/${uid}`);
        if (p.doc && field(p.doc, "status") === "active") { role = field(p.doc, "role") === "editor" ? "editor" : "viewer"; noEdit = barred(p.doc); }
      }
    }
  }
  if (down && !role) {
    log("warn", "db.access.firestore_down", { tenant, uid, kept: !!hit });
    if (hit && now - hit.at < ROLE_KEEP) return hit.a;
    return { error: "الخادم مشغول، حاول بعد شوية.", status: 503 };
  }
  const a = { uid, role, noEdit };
  remember(roles, key, { at: now, a });
  return a;
}

// What a writer other than the owner may save, as in firestore.rules (the owner is exempt: a restored backup goes as it is).
function shapeOk(c, id, d) {
  if (d.id !== id) return false;
  if (c === "customers") return typeof d.name === "string" && d.name.length > 0 && d.name.length <= 100;
  return typeof d.customerId === "string" && (d.type === "debt" || d.type === "pay")
    && typeof d.amount === "number" && d.amount > 0 && d.amount < 1e10;
}

// For a worker barred from editing (as in firestore.rules): what of one save they may still send. A new record always;
// a change or delete only of a record they could undo (made in the last 15 minutes), or a WhatsApp-sent mark;
// a customer's name and limit never change, and a customer is never deleted.
export const FRESH_MS = 15 * 60e3;
export function editAllowed(c, d, old, now = Date.now()) {
  if (!old) return d !== null;
  if (c === "customers") return d !== null && d.name === old.name && JSON.stringify(d.limit ?? null) === JSON.stringify(old.limit ?? null);
  if (typeof old.createdAt === "number" && old.createdAt > now - FRESH_MS) return true;
  if (d === null) return false;
  const keys = new Set([...Object.keys(d), ...Object.keys(old)]);
  for (const k of keys) if (k !== "waSent" && k !== "waId" && JSON.stringify(d[k]) !== JSON.stringify(old[k])) return false;
  return true;
}

const readOn = (env, tenant) => { const l = String(env.D1_READ || "").split(",").map(x => x.trim()); return l.includes("all") || l.includes(tenant); };
// Listed in D1_READ and filled: a shop listed (through "all") before any of its devices ran a full check keeps reading
// Firestore until one has, so nobody ever opens a half-copied book. A new shop's first check (nothing to copy) fills it.
export const readsHere = async (env, tenant) => {
  if (!readOn(env, tenant)) return false;
  if (tenant === "main" || SEEDED.has(tenant)) return true;
  const yes = !!(await retry(() => env.DB.prepare("SELECT 1 AS x FROM books WHERE t = ?").bind(tenant).first("x")));
  if (yes) SEEDED.add(tenant);
  return yes;
};

// One per book: holds the open live links of its devices and tells them when something was saved. Idle links hibernate
// (no cost), and the keep-alive ping is answered without waking it.
export class Live {
  constructor(ctx) { this.ctx = ctx; ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong")); }
  async fetch(request) {
    if (request.headers.get("Upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "bearer" } });
    }
    const msg = JSON.stringify(await request.json());
    for (const ws of this.ctx.getWebSockets()) try { ws.send(msg); } catch (e) {}
    return new Response("ok");
  }
  webSocketClose(ws, code) { try { ws.close(code === 1005 ? 1000 : code, "bye"); } catch (e) {} }
}
const liveOf = (env, tenant) => env.LIVE.get(env.LIVE.idFromName(tenant));

export async function handleDb(request, env, json, cors, ctx) {
  if (!env.DB) return json({ error: "قاعدة البيانات الجديدة بعدها ما مفعّلة على السيرفر.", off: true }, 503, cors);
  const url = new URL(request.url), what = url.pathname.slice(4), tenant = url.searchParams.get("tenant");
  if (!validTenant(tenant)) return json({ error: "طلب غير صحيح." }, 400, cors);
  const a = await access(request, env, tenant);
  if (a.error) return json({ error: a.error }, a.status, cors);
  if (!a.role) return json({ error: "ما عندك صلاحية على هذا الدفتر." }, 403, cors);
  if (what === "live") {
    if (!env.LIVE || request.headers.get("Upgrade") !== "websocket") return json({ error: "طلب غير صحيح." }, 400, cors);
    return liveOf(env, tenant).fetch(request);
  }
  await schema(env);

  if (what === "pull" && request.method === "GET") {
    const since = Math.max(0, Math.floor(Number(url.searchParams.get("since")) || 0));
    const [ctr, read] = await Promise.all([
      retry(() => env.DB.prepare("SELECT u FROM ctr WHERE t = ?").bind(tenant).first("u")), readsHere(env, tenant)]);
    // Nothing saved after since: answer without reading the book.
    if (ctr != null && since >= ctr) return json({ rows: [], more: false, u: since, read }, 200, cors);
    // A full page (more: true) never goes wrong with age: every save takes a u above the counter, so nothing new can enter
    // (since, page end]; a record saved again only leaves it and comes back on a later page with its new value. Such pages
    // are kept by book + since alone, in this worker and in the data centre's cache, so a whole shop opening the book at
    // once reads each page from D1 about once. The last page (more: false) is kept against the counter as before.
    const full = tenant + "|" + since, key = full + "|" + (ctr == null ? "-" : ctr);
    let page = pullGet(full) || pullGet(key);
    if (!page) page = await edgeGet(full);
    if (!page) {
      const { results } = await retry(() => env.DB.prepare("SELECT c, id, d, u, del FROM docs WHERE t = ? AND u > ? ORDER BY u LIMIT ?").bind(tenant, since, PAGE + 1).all());
      const more = results.length > PAGE, rows = results.slice(0, PAGE).map(x => [x.c, x.id, x.del ? null : JSON.parse(x.d), x.u]);
      page = JSON.stringify({ rows, more, u: rows.length ? rows[rows.length - 1][3] : since }).slice(0, -1);
      if (more) { pullPut(full, page); ctx && ctx.waitUntil ? ctx.waitUntil(edgePut(full, page)) : await edgePut(full, page); }
      else if (ctr != null) pullPut(key, page);
    } else if (!pullGet(full) && !pullGet(key)) pullPut(full, page);
    return new Response(page + ',"read":' + read + "}", { status: 200, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });
  }

  if (what === "seeded" && request.method === "POST") {
    if (a.role === "viewer") return json({ error: "ما عندك صلاحية لهذا التعديل." }, 403, cors);
    await retry(() => env.DB.prepare("INSERT OR IGNORE INTO books (t, seeded) VALUES (?, ?)").bind(tenant, Date.now()).run());
    return json({ ok: true }, 200, cors);
  }

  if (what === "push" && request.method === "POST") {
    if (a.role === "viewer") return json({ error: "ما عندك صلاحية لهذا التعديل." }, 403, cors);
    if (env.DB_LIMIT && !(await env.DB_LIMIT.limit({ key: a.uid })).success) return json({ error: "انتظر شوية." }, 429, cors);
    const body = await request.json().catch(() => null), ops = body && body.ops;
    if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS) return json({ error: "طلب غير صحيح." }, 400, cors);
    // Last save of each record wins if one arrives twice.
    const keep = new Map();
    for (const op of ops) {
      if (!Array.isArray(op) || op.length !== 3) return json({ error: "طلب غير صحيح." }, 400, cors);
      const [c, id, d] = op;
      if (!COLLS.has(c) || !validId(id)) return json({ error: "طلب غير صحيح." }, 400, cors);
      let s = null;
      if (d !== null) {
        if (typeof d !== "object" || Array.isArray(d)) return json({ error: "طلب غير صحيح." }, 400, cors);
        if (a.role !== "owner" && !shapeOk(c, id, d)) return json({ error: "ما عندك صلاحية لهذا التعديل." }, 403, cors);
        s = JSON.stringify(d);
        if (s.length > MAX_DOC) return json({ error: "السجل كبير هواية." }, 413, cors);
      }
      keep.delete(c + "|" + id); keep.set(c + "|" + id, [c, id, s]);
    }
    // A worker barred from editing: drop what they may not change (Firestore refuses the same write), keep the rest.
    let skipped = 0;
    if (a.noEdit && a.role !== "owner") {
      const recs0 = [...keep.values()];
      for (const c of COLLS) {
        const ids = recs0.filter(r => r[0] === c).map(r => r[1]);
        for (let i = 0; i < ids.length; i += 90) {
          const part = ids.slice(i, i + 90);
          const { results } = await retry(() => env.DB.prepare(`SELECT id, d FROM docs WHERE t = ? AND c = ? AND del = 0 AND id IN (${part.map(() => "?").join(", ")})`).bind(tenant, c, ...part).all());
          const old = new Map(results.map(x => [x.id, JSON.parse(x.d)]));
          for (const id of part) { const r = keep.get(c + "|" + id);
            if (!editAllowed(c, r[2] === null ? null : JSON.parse(r[2]), old.get(id) || null)) { keep.delete(c + "|" + id); skipped++; } }
        }
      }
      if (!keep.size) return json({ ok: true, n: 0, skipped }, 200, cors);
      if (skipped) log("warn", "db.push.skipped", { tenant, uid: a.uid, skipped });
    }
    // The book's counter moves up by the number of records (and at least to now), then each record takes one number of
    // that range, in order. It all runs as one transaction, so two saves can't mix their numbers or land out of order.
    // Few statements (many records each), because the free plan allows 50 queries per request.
    const recs = [...keep.values()], n = recs.length, stmts = [env.DB.prepare(
      "INSERT INTO ctr (t, u) VALUES (?, ?) ON CONFLICT (t) DO UPDATE SET u = MAX(ctr.u + ?, ?)").bind(tenant, Date.now() + n, n, Date.now() + n)];
    const PER = 16; // 6 values a record; D1 takes at most 100 in one statement
    for (const del of [false, true]) {
      const part = recs.map((r, i) => [r, i]).filter(([r]) => (r[2] === null) === del);
      for (let i = 0; i < part.length; i += PER) {
        const chunk = part.slice(i, i + PER), args = [];
        const rows = chunk.map(([[c, id, s], k]) => { args.push(tenant, c, id, s, tenant, a.uid); return `(?, ?, ?, ?, (SELECT u FROM ctr WHERE t = ?) - ${n - 1 - k}, ${del ? 1 : 0}, ?)`; });
        stmts.push(env.DB.prepare(`INSERT INTO docs (t, c, id, d, u, del, by) VALUES ${rows.join(", ")}
          ON CONFLICT (t, c, id) DO UPDATE SET ${del ? "" : "d = excluded.d, "}u = excluded.u, del = excluded.del, by = excluded.by`).bind(...args));
      }
    }
    // The new counter is read in the same batch: one trip to D1 a save instead of two (it runs one query at a time).
    stmts.push(env.DB.prepare("SELECT u FROM ctr WHERE t = ?").bind(tenant));
    const u = (await retry(() => env.DB.batch(stmts))).at(-1).results[0].u;
    if (env.LIVE) try { await liveOf(env, tenant).fetch("https://live/notify", { method: "POST", body: JSON.stringify({ u }) }); } catch (e) { log("warn", "db.live.notify.failed", { tenant, err: e }); }
    return json({ ok: true, n, u, ...(skipped ? { skipped } : {}) }, 200, cors);
  }
  return json({ error: "Not found" }, 404, cors);
}
