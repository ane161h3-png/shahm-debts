// The cashier's own logins and its one link to the debt book (web/pos/).
//
// Cashier accounts are not debt-book accounts. The manager makes each worker's login (username + PIN) inside the cashier;
// this server keeps the PIN's hash in D1 (pos_creds) and, for each worker, a Firebase account with an e-mail under
// @pos.shahm-debts.app and a long random password that only this server knows. Signing in: the cashier sends the username
// and PIN here, gets that account's password back, and signs in to Firebase with it in its own app instance, so the
// session is apart from the debt book's. firestore.rules refuse every @pos. account on the debt book's collections, and
// open the cashier's collections by the worker's profile posStaff/{uid} (status, role owner/staff, perms).
//
// A cashier needs no debt book: a shop signs up by itself (/pos/signup) and gets shops/{managerUid} with kind "pos" and a free
// trial, and its manager can link a debt book later with a code the book's owner makes (/pos/link). The cashier's tenant (t,
// where products and sales live) and the linked book's tenant (pos_sys.book) are then different; for shops set up from their
// debt book (/pos/setup) they are the same.
//
// The debt book is reached only through the bridge below, under a dedicated account per book (pos_sys: an active editor
// of that book made at setup, with no name so its activity lines can carry the worker's): search customer names, add a
// customer or a supplier, send a sale's debt, cancel a cancelled sale's debt, open a locked account. Nothing of the debt
// book's logins or keys ever reaches the worker's browser.
//
//   POST /pos/login             {username, pin}                       anyone (rate limited): the Firebase login to use
//   POST /pos/signup            {shop, name, phone, username, pin, captcha}  anyone (limited): a new cashier-only shop + its manager
//   POST /pos/setup             {tenant, name, username, pin}         the book's owner (debt-book login): bridge + manager login
//   POST /pos/link/code         {tenant}                              a debt book's owner: a one-time code that links a cashier to it
//   POST /pos/link              {code}                                the cashier's manager: link this cashier to that book
//   GET  /pos/link                                                    any worker: {linked} (is a debt book linked)
//   POST /pos/link/off                                                the cashier's manager: unlink the debt book
//   POST /pos/staff             {name, username, pin, perms}          the cashier's manager: a new worker
//   POST /pos/staff/update      {uid, name?, username?, pin?, perms?, status?}  the manager: edit, new PIN, freeze / unfreeze
//   GET  /pos/info                                                    any worker: the shop's details the cashier shows
//   GET  /pos/customers                                               perms debt (customers) / items (suppliers)
//   GET  /pos/customer?id=                                            perms debt: lock state (+ balance with perms balance)
//   POST /pos/customers         {id, name, phone, kind, note}         perms debt (customer) / items (supplier)
//   POST /pos/debt              {saleId, customerId, amount, note, date, no, at}   perms debt
//   POST /pos/debt/void         {saleId, txnId, no}                   the manager, or perms void
//   GET  /pos/push                                                    any worker: {key} the server's public push key
//   POST /pos/push/sub          {e, p, a} | {off, e}                  any worker: this phone wants (or no longer wants) notifications
//   POST /pos/push/msg          {room, id} or {room:"short", ids} (new shortages: the manager's phones only)
//                                                                    the message's author: ring the shop's other phones for an
//                                                                     important message (today's prices, a price alert, a circular)
//   POST /pos/unlock            {customerId, code?}                   the manager; others with the debt book's unlock code
import { handleDb, schema, retry, validTenant, validId, readsHere, access } from "./db.js";
import { log } from "./log.js";
import { sendPush, vapidPublic, pushEntry } from "./push.js";
import { lockCodeOf, lockVerify } from "./lock.js";

export const POS_DOMAIN = "pos.shahm-debts.app";
export const PERMS = ["sell", "hold", "debt", "balance", "newCustomer", "shortages", "chat", "priceAsk", "discount", "void", "items", "reports", "cost"];
export const DEFAULT_PERMS = { sell: true, hold: true, debt: true, balance: false, newCustomer: true, shortages: true, chat: true, priceAsk: true, discount: false, void: false, items: false, reports: false, cost: false };
const ITER = 30000;
const MAX_FAILS = 5;
// A wrong PIN five times locks the login, each time longer while the wrong tries go on (a guesser gets about 20 tries a
// day after the first hours, not 1,440); a right PIN, or a day without a lock, starts again from 5 minutes.
export const LOCKS = [5 * 60e3, 30 * 60e3, 2 * 3600e3, 6 * 3600e3];
export const lockFor = n => LOCKS[Math.max(0, Math.min(n - 1, LOCKS.length - 1))];

export const isPosEmail = e => typeof e === "string" && e.toLowerCase().endsWith("@" + POS_DOMAIN);
export const validUser = u => typeof u === "string" && /^[a-z0-9_.]{3,30}$/.test(u);
export const validPin = p => typeof p === "string" && p.length >= 4 && p.length <= 32;
export const cleanName = n => String(n || "").replace(/\s+/g, " ").trim().slice(0, 60);
export function cleanPerms(p) {
  const o = {};
  for (const k of PERMS) o[k] = p && typeof p[k] === "boolean" ? p[k] : DEFAULT_PERMS[k];
  return o;
}
export const shopOpen = (sh, now = Date.now()) => !!sh && sh.status === "active" && sh.pos === true && (sh.until == null || sh.until > now);
export const can = (c, k) => !!c && (c.boss || (c.perms && c.perms[k] === true));
const path = (t, p) => t === "main" ? p : `shops/${t}/${p}`;
// The shop's day in Baghdad (UTC+3), 2 AM to 2 AM like todayISO() in the cashier and the debt book.
export const baghdadDay = (ms = Date.now()) => new Date(ms + (3 - 2) * 3600e3).toISOString().slice(0, 10);

/* ---------- small crypto ---------- */
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
export const randomKey = (n = 24) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/[+/=]/g, c => c === "+" ? "-" : c === "/" ? "_" : ""); };
const randomId = (n = 12) => { const s = "abcdefghijklmnopqrstuvwxyz0123456789", a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(x => s[x % 36]).join(""); };
export async function pinHash(pin, salt, iter = ITER) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(pin)), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: iter }, k, 256));
}
export const sameStr = (a, b) => { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };
const normDigits = s => String(s || "").replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
// The debt book's unlock code (settings/main.lockCode {salt, hash}), hashed the same way as lockHash() in the apps.
export async function lockHash(code, salt) { return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + normDigits(code).trim()))); }
export const foldAr = x => normDigits(x).toLowerCase().replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[ً-ْـ]/g, "").replace(/\s+/g, " ").trim();

/* ---------- Firestore REST values ---------- */
export function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: fields(v) } };
}
const fields = o => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined).map(([k, x]) => [k, enc(x)]));
export function dec(f) {
  if (!f || typeof f !== "object") return null;
  if ("stringValue" in f) return f.stringValue;
  if ("booleanValue" in f) return f.booleanValue;
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return f.doubleValue;
  if ("timestampValue" in f) return Date.parse(f.timestampValue);
  if ("nullValue" in f) return null;
  if ("arrayValue" in f) return (f.arrayValue.values || []).map(dec);
  if ("mapValue" in f) return decDoc(f.mapValue);
  return null;
}
export const decDoc = d => { const o = {}; for (const [k, x] of Object.entries((d && d.fields) || {})) o[k] = dec(x); return o; };

const authUrl = env => env.AUTH_URL || "https://identitytoolkit.googleapis.com";
const docsRoot = env => `projects/${env.FIREBASE_PROJECT}/databases/(default)/documents`;
const docsUrl = env => `${env.FIRESTORE_URL || "https://firestore.googleapis.com"}/v1/${docsRoot(env)}`;

class PosError extends Error { constructor(msg, status = 400, extra) { super(msg); this.status = status; this.extra = extra; } }

async function idt(env, op, body) {
  const r = await fetch(`${authUrl(env)}/v1/accounts:${op}?key=${env.FIREBASE_API_KEY}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const m = (j.error && j.error.message) || String(r.status); if (r.status >= 500 || r.status === 429) throw new PosError("الخادم مشغول، حاول بعد شوية.", 503); throw new PosError("auth:" + m, 400); }
  return j;
}
const signUp = (env, email, password) => idt(env, "signUp", { email, password, returnSecureToken: true });
const signIn = (env, email, password) => idt(env, "signInWithPassword", { email, password, returnSecureToken: true });

async function fsGet(env, token, p) {
  const r = await fetch(`${docsUrl(env)}/${p}`, { headers: { Authorization: "Bearer " + token } });
  if (r.status === 404) return null;
  if (r.status === 403) throw new PosError("ما عندك صلاحية.", 403);
  if (!r.ok) throw new PosError("تعذّر الاتصال بقاعدة البيانات.", 503);
  return decDoc(await r.json());
}
// One atomic write of several documents. set: whole document; merge: only the keys given (null deletes a key); _u = server time.
export function setW(env, p, data, { stamp = false, merge = false } = {}) {
  const w = { update: { name: `${docsRoot(env)}/${p}`, fields: fields(Object.fromEntries(Object.entries(data).filter(([, v]) => v !== null))) } };
  if (merge) w.updateMask = { fieldPaths: Object.keys(data).map(k => "`" + k.replace(/`/g, "") + "`") };
  if (stamp) w.updateTransforms = [{ fieldPath: "_u", setToServerValue: "REQUEST_TIME" }];
  return w;
}
const delW = (env, p) => ({ delete: `${docsRoot(env)}/${p}` });
async function fsCommit(env, token, writes) {
  const r = await fetch(`${docsUrl(env)}:commit`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ writes }) });
  if (r.ok) return;
  const t = await r.text().catch(() => "");
  log("warn", "pos.commit.failed", { status: r.status, err: t.slice(0, 300) });
  if (r.status === 403) throw new PosError("قاعدة البيانات رفضت الحفظ. انشر قواعد firestore.rules الجديدة.", 403);
  throw new PosError("تعذّر الحفظ. حاول مرة ثانية.", 503);
}
async function fsQuery(env, token, t, coll, where) {
  const parent = t === "main" ? docsUrl(env) : `${docsUrl(env)}/shops/${t}`;
  const q = { from: [{ collectionId: coll }] };
  if (where) q.where = { fieldFilter: { field: { fieldPath: where[0] }, op: "EQUAL", value: enc(where[1]) } };
  const r = await fetch(`${parent}:runQuery`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ structuredQuery: q }) });
  if (!r.ok) throw new PosError("تعذّر قراءة الدفتر.", 503);
  return (await r.json()).filter(x => x.document).map(x => decDoc(x.document));
}

/* ---------- phone notifications ---------- */
const POS_PUSH_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|mozilla\.com|windows\.com|push\.apple\.com)\//;
const fmtN = n => Math.round(Number(n) || 0).toLocaleString("en-US");
// The notification for one chat message, built here from the saved message (never from what the phone sent).
// New shortages a worker wrote, for the manager's phone: who, and the first few items.
export function posShortMsg(by, l) {
  const cut = (x, n) => String(x || "").replace(/\s+/g, " ").trim().slice(0, n);
  const list = l.slice(0, 4).map(x => { const q = [x.qty > 0 ? String(x.qty) : "", cut(x.text, 20)].filter(Boolean).join(" "); return cut(x.name, 30) + (q ? ` (${q})` : ""); }).join("، ");
  return { title: l.length > 1 ? `🔴 ${l.length} نواقص جديدة من ${cut(by, 40)}` : `🔴 نقص جديد من ${cut(by, 40)}`, body: (list + (l.length > 4 ? ` و${l.length - 4} غيرها` : "")).slice(0, 200), tag: "pos-short-" + l[l.length - 1].id, url: "./#short", force: true };
}
export function posPushMsg(room, m) {
  const a = (m && m.alert) || {}, by = String((m && m.byName) || "").slice(0, 40), cut = (x, n) => String(x || "").replace(/\s+/g, " ").trim().slice(0, n);
  if (room === "notice") return { title: `📢 تعميم من ${by || "المدير"}`, body: cut(m.text, 180) || "تعميم جديد", tag: "pos-notice-" + m.id, url: "./#chat=notice", force: true };
  if (m.type === "price_board") {
    const n = Number(a.n) || 0, off = Array.isArray(a.off) ? a.off.length : 0, items = Array.isArray(a.items) ? a.items : [];
    const list = items.slice(0, 3).map(x => `${cut(x.name, 24)} ${fmtN(x.to)}`).join("، ");
    const parts = [n ? `تغيّر سعر ${n} مادة${list ? `: ${list}${items.length > 3 ? "…" : ""}` : ""}` : "الأسعار نفسها", off ? `${off} غير متوفرة` : "", "افتح الكاشير واضغط «تم الاطلاع»"];
    return { title: "☀️ أسعار الخضرة والفواكه لليوم", body: parts.filter(Boolean).join(" · ").slice(0, 200), tag: "pos-board-" + (a.date || m.id), url: "./#board", force: true };
  }
  if (m.type === "price_alert") {
    const items = Array.isArray(a.items) ? a.items : [];
    const r = a.rate || {};
    if (a.kind === "rate") return { title: "💵 تغيّر سعر الدولار", body: `${fmtN(r.from)} ← ${fmtN(r.to)} دينار`, tag: "pos-alert-" + m.id, url: "./#chat=alerts", force: true };
    if (a.kind !== "price" || !items.length) return null;  // new items are not worth ringing every phone
    const list = items.slice(0, 3).map(x => `${cut(x.name, 24)}: ${fmtN(x.from)} ← ${fmtN(x.to)}`).join("، ");
    return { title: items.length > 1 ? `🏷️ تغيّر سعر ${items.length} مواد` : "🏷️ تغيّر سعر", body: (list + (items.length > 3 ? ` و${items.length - 3} غيرها` : "")).slice(0, 200) || "افتح الكاشير", tag: "pos-alert-" + m.id, url: "./#chat=alerts", force: true };
  }
  return null;
}

/* ---------- the Firebase passwords this server keeps ---------- */
// pos_creds.fpw (each cashier worker), pos_sys.pw and pos_links.pw (each book's bridge: an active editor of the book) are
// kept sealed with AES-GCM under a key drawn from BK_SECRET, so the nightly D1 copy sent to Telegram
// (scripts/d1-dump.sh) and anyone reading D1 see "e1:…" and never a password that opens a book. A value without
// the prefix (from before this, or a server without BK_SECRET, as in the unit tests) is read as it is; posSchema seals those
// once. BK_SECRET already seals the cloud backups (src/backup.js): never regenerate it, or these logins stop opening.
const SEALED = "e1:";
let credKeyOf = null;
async function credKey(env) {
  if (credKeyOf && credKeyOf.s === env.BK_SECRET) return credKeyOf.k;
  const raw = Uint8Array.from(atob(env.BK_SECRET), c => c.charCodeAt(0));
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const k = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode("shahm-pos-creds-v1") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  credKeyOf = { s: env.BK_SECRET, k };
  return k;
}
const b64 = u => btoa(String.fromCharCode(...u));
export async function sealPw(env, pw) {
  if (!env.BK_SECRET || typeof pw !== "string" || pw.startsWith(SEALED)) return pw;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await credKey(env), new TextEncoder().encode(pw)));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return SEALED + b64(out);
}
export async function openPw(env, v) {
  if (typeof v !== "string" || !v.startsWith(SEALED)) return v;
  if (!env.BK_SECRET) throw new PosError("مفتاح السيرفر (BK_SECRET) ناقص.", 503);
  try {
    const u = Uint8Array.from(atob(v.slice(SEALED.length)), c => c.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: u.subarray(0, 12) }, await credKey(env), u.subarray(12)));
  } catch (e) { log("error", "pos.creds.open", { err: e }); throw new PosError("تعذّر فتح حساب الكاشير بالسيرفر. بلّغ صاحب البرنامج.", 503); }
}
// Seals what is still in the clear, once per server start. Only a row still holding that same clear value is changed, so a
// password changed meanwhile (a new PIN, a freeze) is never put back.
const CRED_COLS = [["pos_creds", "uid", "fpw"], ["pos_sys", "t", "pw"], ["pos_links", "code", "pw"]];
export async function sealOld(env) {
  if (!env.BK_SECRET) return 0;
  let n = 0;
  for (const [tb, key, col] of CRED_COLS) {
    const { results } = await retry(() => env.DB.prepare(`SELECT ${key} AS k, ${col} AS v FROM ${tb} WHERE ${col} NOT LIKE 'e1:%'`).all());
    if (!results.length) continue;
    const stmts = [];
    for (const r of results) stmts.push(env.DB.prepare(`UPDATE ${tb} SET ${col} = ? WHERE ${key} = ? AND ${col} = ?`).bind(await sealPw(env, r.v), r.k, r.v));
    for (let i = 0; i < stmts.length; i += 40) await retry(() => env.DB.batch(stmts.slice(i, i + 40)));
    n += results.length;
  }
  if (n) log("info", "pos.creds.sealed", { n });
  return n;
}

/* ---------- D1 ---------- */
let posReady = false;
async function posSchema(env) {
  if (!env.DB) throw new PosError("قاعدة البيانات بالسيرفر بعدها ما مفعّلة.", 503);
  await schema(env);
  if (posReady) return;
  await retry(() => env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pos_creds (username TEXT PRIMARY KEY, t TEXT NOT NULL, uid TEXT NOT NULL UNIQUE, email TEXT NOT NULL, fpw TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL) WITHOUT ROWID"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pos_sys (t TEXT PRIMARY KEY, email TEXT NOT NULL, pw TEXT NOT NULL, uid TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pos_signups (t TEXT PRIMARY KEY, ip TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS pos_signups_at ON pos_signups (at)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pos_push (h TEXT PRIMARY KEY, t TEXT NOT NULL, uid TEXT NOT NULL, e TEXT NOT NULL, p TEXT NOT NULL, a TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS pos_push_t ON pos_push (t)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pos_pushed (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pos_links (code TEXT PRIMARY KEY, book TEXT NOT NULL, email TEXT NOT NULL, pw TEXT NOT NULL, uid TEXT NOT NULL, exp INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID"),
    // How many times in a row a login was locked for wrong PINs (n), and when last (at): the next lock is longer.
    env.DB.prepare("CREATE TABLE IF NOT EXISTS pos_lockouts (uid TEXT PRIMARY KEY, n INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID"),
  ]));
  // The linked book of a cashier (null = the cashier's own tenant, as /pos/setup makes it). Added once to older databases.
  try { await env.DB.prepare("ALTER TABLE pos_sys ADD COLUMN book TEXT").run(); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; }
  // A phone signed in as the manager: the new shortages ring only there. Set at each sign-in (pushSync).
  try { await env.DB.prepare("ALTER TABLE pos_push ADD COLUMN boss INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; }
  // Never in the way of a sale: if sealing fails now it is tried again at the next server start.
  try { await sealOld(env); } catch (e) { log("warn", "pos.creds.seal_failed", { err: e }); }
  posReady = true;
}
const credBy = (env, k, v) => retry(() => env.DB.prepare(`SELECT * FROM pos_creds WHERE ${k} = ?`).bind(v).first());
export const waitText = ms => ms >= 3600e3 ? `${Math.ceil(ms / 3600e3)} ساعة` : `${Math.max(1, Math.ceil(ms / 60e3))} دقيقة`;
// A short note to the app's owner on Telegram (the backup bot), when the server has its keys. Never fails a request.
async function tgNote(env, text) {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }) });
    if (!r.ok) log("warn", "pos.telegram.failed", { status: r.status });
  } catch (e) { log("warn", "pos.telegram.failed", { err: e }); }
}

/* ---------- who is asking ---------- */
const lookups = new Map(), staffSeen = new Map();
const LOOKUP_TTL = 5 * 60e3, STAFF_TTL = 20e3;
const keep = (m, k, v) => { if (m.size > 2000) m.clear(); m.set(k, v); };
const tokenOf = request => (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
async function whoIs(env, token) {
  if (!token) throw new PosError("سجّل دخولك أولاً.", 401);
  const hit = lookups.get(token);
  if (hit && Date.now() - hit.at < LOOKUP_TTL) return hit;
  let j;
  try { j = await idt(env, "lookup", { idToken: token }); } catch (e) { if (e.status === 503) throw e; throw new PosError("انتهت الجلسة. اطلع وادخل من جديد.", 401); }
  const u = j.users && j.users[0];
  if (!u) throw new PosError("انتهت الجلسة. اطلع وادخل من جديد.", 401);
  const v = { at: Date.now(), uid: u.localId, email: u.email || "" };
  keep(lookups, token, v);
  return v;
}
// A cashier worker: their login, book and profile (refused when frozen). Profiles are read with the worker's own login.
async function worker(env, request) {
  const token = tokenOf(request), u = await whoIs(env, token);
  if (!isPosEmail(u.email)) throw new PosError("ادخل بحساب الكاشير.", 403);
  const k = u.uid, hit = staffSeen.get(k);
  if (hit && Date.now() - hit.at < STAFF_TTL) return { ...hit.c, token };
  const row = await credBy(env, "uid", u.uid);
  if (!row) throw new PosError("هذا الحساب انحذف. راجع المدير.", 403);
  const s = await fsGet(env, token, path(row.t, `posStaff/${u.uid}`));
  if (!s) throw new PosError("هذا الحساب انحذف. راجع المدير.", 403);
  if (s.status !== "active") throw new PosError("تم إيقاف هذا الحساب. راجع المدير.", 403, { frozen: true });
  // A shop's cashier works while the shop is active, its cashier on, and its trial or subscription not over (as posOn in the rules).
  if (row.t !== "main") {
    const sh = await fsGet(env, token, `shops/${row.t}`).catch(() => null);
    if (!shopOpen(sh)) throw new PosError("اشتراك المحل منتهي أو موقوف. المدير يفعّله من شاشة الكاشير.", 403, { closed: true });
  }
  const c = { uid: u.uid, t: row.t, name: s.name || row.username, username: row.username, role: s.role === "owner" ? "owner" : "staff", boss: s.role === "owner", perms: cleanPerms(s.perms) };
  keep(staffSeen, k, { at: Date.now(), c });
  return { ...c, token };
}

/* ---------- the bridge account of a book ---------- */
const bridges = new Map();
const linkOf = (env, t) => retry(() => env.DB.prepare("SELECT * FROM pos_sys WHERE t = ?").bind(t).first());
async function bridge(env, t) {
  const hit = bridges.get(t);
  if (hit && Date.now() < hit.exp) return hit;
  const row = await linkOf(env, t);
  if (!row) throw new PosError("الكاشير مو مربوط بدفتر ديون. المدير يربطه من «الإعدادات».", 409, { unlinked: true });
  const pw = await openPw(env, row.pw);
  const j = await signIn(env, row.email, pw).catch(e => { log("error", "pos.bridge.signin", { t, err: e }); throw new PosError("تعذّر الاتصال بدفتر الديون. حاول بعد شوية.", 503); });
  const b = { token: j.idToken, uid: j.localId, exp: Date.now() + 45 * 60e3, book: row.book || row.t };
  bridges.set(t, b);
  return b;
}
// The book owner's phones hear of what a cashier worker records (a debt, a new customer, a cancelled invoice), as they do for
// entries made in the debts app; the cashier manager's own entries included, since that is often not the book's owner.
function ringOwner(env, t, btok, act, ctx) {
  const p = pushEntry(env, t === "main" ? "" : t, btok, act);
  if (ctx && ctx.waitUntil) ctx.waitUntil(p); else return p;
}
// Saves records in the book's D1 copy through /db/push under the bridge's login, so every device of the book gets them live.
async function d1Push(env, t, btok, ops, ctx) {
  const req = new Request(`https://pos.internal/db/push?tenant=${encodeURIComponent(t)}`, { method: "POST", headers: { Authorization: "Bearer " + btok, "Content-Type": "application/json" }, body: JSON.stringify({ ops }) });
  const json = (b, s) => new Response(JSON.stringify(b), { status: s });
  try { const r = await handleDb(req, env, json, {}, ctx); if (!r.ok) log("warn", "pos.d1.push", { t, status: r.status, body: (await r.text()).slice(0, 200) }); }
  catch (e) { log("warn", "pos.d1.push", { t, err: e }); }
}

/* ---------- the debt book's records ---------- */
const settingsSeen = new Map();
async function bookSettings(env, t, btok) {
  const hit = settingsSeen.get(t);
  if (hit && Date.now() - hit.at < 5 * 60e3) return hit.s;
  const s = (await fsGet(env, btok, path(t, "settings/main"))) || {};
  settingsSeen.set(t, { at: Date.now(), s });
  return s;
}
async function allCustomers(env, t, btok) {
  if (env.DB && await readsHere(env, t).catch(() => false)) {
    const { results } = await retry(() => env.DB.prepare("SELECT d FROM docs WHERE t = ? AND c = 'customers' AND del = 0").bind(t).all());
    return results.map(r => JSON.parse(r.d));
  }
  return fsQuery(env, btok, t, "customers");
}
async function oneCustomer(env, t, btok, id) {
  if (env.DB && await readsHere(env, t).catch(() => false)) {
    const r = await retry(() => env.DB.prepare("SELECT d FROM docs WHERE t = ? AND c = 'customers' AND id = ? AND del = 0").bind(t, id).first());
    if (r) return JSON.parse(r.d);
  }
  return fsGet(env, btok, path(t, `customers/${id}`));
}
async function custTxns(env, t, btok, id) {
  let rows;
  if (env.DB && await readsHere(env, t).catch(() => false)) {
    const { results } = await retry(() => env.DB.prepare("SELECT d FROM docs WHERE t = ? AND c = 'txns' AND del = 0 AND json_extract(d, '$.customerId') = ?").bind(t, id).all());
    rows = results.map(r => JSON.parse(r.d));
  } else rows = await fsQuery(env, btok, t, "txns", ["customerId", id]);
  return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.createdAt || 0) - (b.createdAt || 0)));
}

/* ---------- account locks: the same rules as custLock() in web/pos/index.html and the debt book ---------- */
const isSup = c => c && c.kind === "supplier";
const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / 864e5);
const afterAt = (x, at, day) => at && x.createdAt ? x.createdAt > at : !!day && x.date > day;
export function lockOf(st, c, rows, today = baghdadDay()) {
  if (!c || isSup(c)) return null;
  const ld = Number(st.lockDays) > 0 ? Number(st.lockDays) : 0;
  const n = c.noLock ? 0 : (() => { const v = Number(c.lockDays != null ? c.lockDays : ld); return v > 0 ? v : 0; })();
  const lim = st.lockLimit !== false && !c.noLock && c.lockDays !== 0 && Number(c.limit) > 0 ? Number(c.limit) : 0;
  let bal = 0, since = null, over = null, last = null, paid = false;
  for (const x of rows) {
    const d = x.type === "debt"; bal += d ? Number(x.amount) || 0 : -(Number(x.amount) || 0);
    if (bal <= 0) { since = null; over = null; last = null; if (!d && c.lockNow && afterAt(x, c.lockAt, c.lockNow)) paid = true; }
    else { if (!since) since = x.date; if (lim && d && bal > lim) { if (!over) over = x.date; last = x; } }
  }
  if (c.lockNow && !paid) return { locked: true, left: 0, since: c.lockNow, start: c.lockNow, n, manual: true };
  if (last && !(c.lockReset && (c.lockResetAt && last.createdAt ? c.lockResetAt > last.createdAt : c.lockReset >= last.date)))
    return { locked: true, left: 0, since: over, start: over, n, limit: true, lim };
  const md = Number(st.lockMonth);
  if (md >= 1 && md <= 28 && !c.noLock && c.lockDays !== 0) {
    const m = today.slice(0, 8) + "01", day = today.slice(0, 8) + String(md).padStart(2, "0");
    if (!(today < day || (c.lockReset && c.lockReset >= day))) {
      let carried = 0, pd = 0;
      for (const x of rows) { const a = Number(x.amount) || 0; if (!x.date) continue; if (x.date < m) carried += x.type === "debt" ? a : -a; else if (x.type === "pay") pd += a; }
      if (carried > 0 && pd < carried) return { locked: true, left: 0, since: day, start: day, n: 0, month: true, owe: carried - pd };
    }
  }
  if (!n || !since) return null;
  const start = c.lockReset && c.lockReset > since ? c.lockReset : since;
  const left = n - daysBetween(start, today);
  return { locked: left <= 0, left, since, start, n };
}
export const balanceOf = rows => rows.reduce((b, x) => b + (x.type === "debt" ? Number(x.amount) || 0 : -(Number(x.amount) || 0)), 0);

/* ---------- staff ---------- */
async function createStaff(env, t, wtok, { name, username, pin, role, perms, by }) {
  if (!cleanName(name)) throw new PosError("اكتب اسم العامل.");
  if (!validUser(username)) throw new PosError("اسم المستخدم: 3 إلى 30 حرف إنجليزي صغير أو رقم أو _ .");
  if (!validPin(pin)) throw new PosError("الرمز لازم يكون 4 خانات على الأقل.");
  if (await credBy(env, "username", username)) throw new PosError("اسم المستخدم هذا مأخوذ. اختار غيره.", 409);
  const email = `${randomId(14)}@${POS_DOMAIN}`, fpw = randomKey(24);
  const a = await signUp(env, email, fpw);
  const uid = a.localId, salt = randomKey(12), hash = await pinHash(pin, salt), now = Date.now();
  const prof = { id: uid, name: cleanName(name), username, role: role === "owner" ? "owner" : "staff", status: "active", perms: cleanPerms(perms), createdAt: now, by: by || "" };
  try { await fsCommit(env, wtok, [setW(env, path(t, `posStaff/${uid}`), prof)]); }
  catch (e) { await idt(env, "delete", { idToken: a.idToken }).catch(() => {}); throw e; }
  const sealed = await sealPw(env, fpw);
  await retry(() => env.DB.prepare("INSERT INTO pos_creds (username, t, uid, email, fpw, salt, hash, fails, until, at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)").bind(username, t, uid, email, sealed, salt, hash, now).run());
  log("info", "pos.staff.created", { t, uid, role: prof.role });
  return prof;
}
// A new Firebase password for a worker's account: every device signed in with the old one is signed out.
async function rotate(env, row) {
  const j = await signIn(env, row.email, await openPw(env, row.fpw));
  const fpw = randomKey(24);
  await idt(env, "update", { idToken: j.idToken, password: fpw, returnSecureToken: false });
  const sealed = await sealPw(env, fpw);
  await retry(() => env.DB.prepare("UPDATE pos_creds SET fpw = ? WHERE uid = ?").bind(sealed, row.uid).run());
}


/* ---------- a new cashier-only shop ---------- */
export const TRIAL_DAYS = 14;
const SIGNUP_PER_IP_HOUR = 3, SIGNUP_PER_DAY = 20;
// Names a shop can't take as its manager's username (they read as this app's own accounts).
const RESERVED = /^(admin|root|support|shahm|alshahm|sahm|alsahm|owner|manager|pos|cashier|test|system)([._0-9]|$)/;
export const reservedUser = u => RESERVED.test(String(u || ""));
export const cleanPhone = p => normDigits(p).replace(/[^\d+]/g, "").slice(0, 20);
// Cloudflare Turnstile, when this server has its secret (TURNSTILE_SECRET, set with wrangler secret, never in the code).
async function human(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return;
  if (typeof token !== "string" || !token || token.length > 4096) throw new PosError("أكّد إنك مو روبوت.", 400);
  const f = new FormData(); f.append("secret", env.TURNSTILE_SECRET); f.append("response", token); if (ip !== "x") f.append("remoteip", ip);
  const r = await fetch(env.TURNSTILE_URL || "https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: f }).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => ({})) : {};
  if (!j.success) throw new PosError("التحقق ما نجح. حاول مرة ثانية.", 400);
}
// The shop's document and its manager's profile, written in one go with the manager's own login (firestore.rules: a cashier
// account may create shops/{its uid} of kind "pos" with a trial of at most TRIAL_DAYS, and its own owner profile in it).
export function shopDocs(env, uid, { shop, name, phone, username }, now) {
  const doc = { id: uid, owner: uid, kind: "pos", name: shop, ownerName: name, phone, username, status: "active", trial: true, until: now + TRIAL_DAYS * 864e5, pos: true, book: false, createdAt: now };
  const prof = { id: uid, name, username, role: "owner", status: "active", perms: cleanPerms({}), createdAt: now, by: "" };
  return [setW(env, `shops/${uid}`, doc), setW(env, `shops/${uid}/posStaff/${uid}`, prof)];
}
const digits = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return String(a[0] % 10 ** n).padStart(n, "0"); };

/* ---------- routes ---------- */
export async function handlePos(request, env, json, cors, ctx) {
  const url = new URL(request.url), what = url.pathname.slice(5), M = request.method;
  try {
    await posSchema(env);
    const body = M === "POST" ? await request.json().catch(() => ({})) || {} : {};

    if (what === "login" && M === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || "x";
      if (env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key: "ip:" + ip })).success) throw new PosError("محاولات كثيرة. انتظر دقيقة.", 429);
      const username = String(body.username || "").trim().toLowerCase(), pin = normDigits(body.pin);
      const bad = new PosError("اسم المستخدم أو الرمز غير صحيح.", 401);
      if (!validUser(username) || !validPin(pin)) throw bad;
      const row = await credBy(env, "username", username);
      if (!row) { await pinHash(pin, "x"); throw bad; }
      const now = Date.now();
      const locked = until => new PosError(until > now ? `محاولات كثيرة غلط. انتظر ${waitText(until - now)} أو راجع المدير.` : "محاولات كثيرة. انتظر دقيقة.", 429);
      if (row.until > now) throw locked(row.until);
      // This try is counted before the PIN is checked, in one statement: tries sent at the same moment can't pass the limit together.
      const tries = await retry(() => env.DB.prepare("UPDATE pos_creds SET fails = fails + 1 WHERE uid = ? AND until <= ? AND fails < ? RETURNING fails")
        .bind(row.uid, now, MAX_FAILS).first("fails"));
      if (tries == null) {
        const r2 = (await credBy(env, "uid", row.uid)) || {};
        // Five tries are in flight right now, or a request stopped before it could set the lock: never left stuck, a minute at most.
        if (!(r2.until > now)) await retry(() => env.DB.prepare("UPDATE pos_creds SET fails = 0, until = ? WHERE uid = ? AND until <= ? AND fails >= ?").bind(now + 60e3, row.uid, now, MAX_FAILS).run());
        throw locked(r2.until || 0);
      }
      if (!sameStr(await pinHash(pin, row.salt), row.hash)) {
        log("warn", "pos.login.bad", { t: row.t, uid: row.uid, fails: tries });
        if (tries >= MAX_FAILS) {
          const n = await retry(() => env.DB.prepare("INSERT INTO pos_lockouts (uid, n, at) VALUES (?1, 1, ?2) ON CONFLICT(uid) DO UPDATE SET n = CASE WHEN at < ?2 - 86400000 THEN 1 ELSE n + 1 END, at = ?2 RETURNING n")
            .bind(row.uid, now).first("n"));
          const ms = lockFor(n);
          await retry(() => env.DB.prepare("UPDATE pos_creds SET fails = 0, until = ? WHERE uid = ?").bind(now + ms, row.uid).run());
          log("warn", "pos.login.locked", { t: row.t, uid: row.uid, n, minutes: ms / 60e3 });
          // From the second lock in a row someone is probably guessing: the app's owner hears of it.
          if (n >= 2) {
            const note = tgNote(env, `🔐 تخمين رمز كاشير؟\nالحساب: ${row.username}\nانقفل ${n} مرات ورا بعض (${MAX_FAILS} رموز غلط كل مرة). القفل هسه ${waitText(ms)}.\nإذا ما تعرف السبب بلّغ مدير المحل يغيّر الرمز.`);
            if (ctx && ctx.waitUntil) ctx.waitUntil(note); else await note;
          }
          throw locked(now + ms);
        }
        throw bad;
      }
      await retry(() => env.DB.batch([env.DB.prepare("UPDATE pos_creds SET fails = 0, until = 0 WHERE uid = ?").bind(row.uid),
        env.DB.prepare("DELETE FROM pos_lockouts WHERE uid = ?").bind(row.uid)]));
      // A frozen account is told so here, not after it has signed in.
      const fpw = await openPw(env, row.fpw);
      const j = await signIn(env, row.email, fpw);
      const s = await fsGet(env, j.idToken, path(row.t, `posStaff/${row.uid}`)).catch(() => null);
      if (!s) throw new PosError("هذا الحساب انحذف. راجع المدير.", 403);
      if (s.status !== "active") throw new PosError("تم إيقاف هذا الحساب. راجع المدير.", 403, { frozen: true });
      log("info", "pos.login", { t: row.t, uid: row.uid });
      return json({ email: row.email, password: fpw, tenant: row.t, uid: row.uid }, 200, cors);
    }

    if (what === "signup" && M === "POST") {
      if (env.POS_SIGNUP === "off") throw new PosError("التسجيل متوقف حالياً. تواصل ويانا.", 403);
      const ip = request.headers.get("CF-Connecting-IP") || "x";
      if (env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key: "su:" + ip })).success) throw new PosError("محاولات كثيرة. انتظر دقيقة.", 429);
      const shop = cleanName(body.shop), name = cleanName(body.name), phone = cleanPhone(body.phone);
      const username = String(body.username || "").trim().toLowerCase(), pin = normDigits(body.pin);
      if (shop.length < 2) throw new PosError("اكتب اسم المحل.");
      if (!name) throw new PosError("اكتب اسمك.");
      if (phone.replace(/\D/g, "").length < 10) throw new PosError("اكتب رقم هاتف صحيح.");
      if (!validUser(username)) throw new PosError("اسم المستخدم: 3 إلى 30 حرف إنجليزي صغير أو رقم أو _ .");
      if (reservedUser(username)) throw new PosError("اسم المستخدم هذا محجوز. اختار غيره.", 409);
      if (!validPin(pin)) throw new PosError("الرمز لازم يكون 4 خانات على الأقل.");
      const now = Date.now();
      const perIp = await retry(() => env.DB.prepare("SELECT COUNT(*) AS n FROM pos_signups WHERE ip = ? AND at > ?").bind(ip, now - 3600e3).first("n"));
      if (perIp >= SIGNUP_PER_IP_HOUR) throw new PosError("سجّلت محلات كثيرة من هذا الاتصال. حاول بعد ساعة.", 429);
      const perDay = await retry(() => env.DB.prepare("SELECT COUNT(*) AS n FROM pos_signups WHERE at > ?").bind(now - 864e5).first("n"));
      if (perDay >= (Number(env.POS_SIGNUP_DAY) || SIGNUP_PER_DAY)) { log("warn", "pos.signup.cap", { perDay }); throw new PosError("التسجيل مزدحم اليوم. حاول باچر أو تواصل ويانا.", 429); }
      await human(env, body.captcha, ip);
      if (await credBy(env, "username", username)) throw new PosError("اسم المستخدم هذا مأخوذ. اختار غيره.", 409);
      const email = `${randomId(14)}@${POS_DOMAIN}`, fpw = randomKey(24);
      const a = await signUp(env, email, fpw), uid = a.localId, salt = randomKey(12), hash = await pinHash(pin, salt);
      const undo = async () => { await idt(env, "delete", { idToken: a.idToken }).catch(() => {}); };
      // The username is claimed first (its key is unique), so two shops can't end up with it.
      const sealed = await sealPw(env, fpw);
      try { await retry(() => env.DB.prepare("INSERT INTO pos_creds (username, t, uid, email, fpw, salt, hash, fails, until, at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)").bind(username, uid, uid, email, sealed, salt, hash, now).run()); }
      catch (e) { await undo(); if (/UNIQUE|constraint/i.test(String(e && e.message))) throw new PosError("اسم المستخدم هذا مأخوذ. اختار غيره.", 409); throw e; }
      try { await fsCommit(env, a.idToken, shopDocs(env, uid, { shop, name, phone, username }, now)); }
      catch (e) { await retry(() => env.DB.prepare("DELETE FROM pos_creds WHERE uid = ?").bind(uid).run()).catch(() => {}); await undo(); throw e; }
      await retry(() => env.DB.prepare("INSERT INTO pos_signups (t, ip, name, phone, at) VALUES (?, ?, ?, ?, ?)").bind(uid, ip, shop, phone, now).run());
      log("info", "pos.signup", { t: uid });
      return json({ email, password: fpw, tenant: uid, uid }, 200, cors);
    }

    // A debt book's owner makes a code that links a cashier to their book (the cashier's manager enters it). The book's
    // bridge account is made here, with the owner's login, if this book has none yet.
    if (what === "link/code" && M === "POST") {
      const book = String(body.tenant || "main");
      if (!validTenant(book)) throw new PosError("طلب غير صحيح.");
      const a = await access(request, env, book);
      if (a.error) throw new PosError(a.error, a.status);
      if (a.role !== "owner") throw new PosError("ربط الكاشير لصاحب الدفتر فقط.", 403);
      const otok = tokenOf(request), u = await whoIs(env, otok);
      if (isPosEmail(u.email)) throw new PosError("ادخل بحساب دفتر الديون.", 403);
      if (env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key: "lc:" + u.uid })).success) throw new PosError("انتظر دقيقة.", 429);
      let sys = await retry(() => env.DB.prepare("SELECT email, pw, uid FROM pos_sys WHERE COALESCE(book, t) = ? LIMIT 1").bind(book).first());
      if (!sys) sys = await retry(() => env.DB.prepare("SELECT email, pw, uid FROM pos_links WHERE book = ? LIMIT 1").bind(book).first());
      if (!sys) {
        const email = `bridge-${randomId(12)}@shahm-debts.app`, pw = randomKey(24);
        const j = await signUp(env, email, pw);
        await fsCommit(env, otok, [setW(env, path(book, `users/${j.localId}`), { id: j.localId, name: "", username: "pos-bridge", role: "editor", status: "active", createdAt: Date.now(), bridge: true })]);
        sys = { email, pw, uid: j.localId };
        log("info", "pos.bridge.created", { t: book, uid: j.localId });
      }
      const now = Date.now(), code = digits(8), spw = await sealPw(env, sys.pw);
      await retry(() => env.DB.batch([
        env.DB.prepare("DELETE FROM pos_links WHERE exp < ? OR book = ?").bind(now, book),
        env.DB.prepare("INSERT INTO pos_links (code, book, email, pw, uid, exp) VALUES (?, ?, ?, ?, ?, ?)").bind(code, book, sys.email, spw, sys.uid, now + 15 * 60e3),
      ]));
      return json({ code, exp: now + 15 * 60e3 }, 200, cors);
    }

    if (what === "setup" && M === "POST") {
      const t = String(body.tenant || "main");
      if (!validTenant(t)) throw new PosError("طلب غير صحيح.");
      const a = await access(request, env, t);
      if (a.error) throw new PosError(a.error, a.status);
      if (a.role !== "owner") throw new PosError("تجهيز حسابات الكاشير لصاحب الدفتر فقط.", 403);
      const otok = tokenOf(request), u = await whoIs(env, otok);
      if (isPosEmail(u.email)) throw new PosError("ادخل بحساب دفتر الديون للتجهيز.", 403);
      let sys = await retry(() => env.DB.prepare("SELECT * FROM pos_sys WHERE t = ?").bind(t).first());
      if (!sys) {
        const email = `bridge-${randomId(12)}@shahm-debts.app`, pw = randomKey(24);
        const j = await signUp(env, email, pw);
        // An active editor of the book with no name: its activity lines carry the cashier worker's name (selfSigned in the rules).
        await fsCommit(env, otok, [setW(env, path(t, `users/${j.localId}`), { id: j.localId, name: "", username: "pos-bridge", role: "editor", status: "active", createdAt: Date.now(), bridge: true })]);
        const spw = await sealPw(env, pw);
        await retry(() => env.DB.prepare("INSERT INTO pos_sys (t, email, pw, uid, at) VALUES (?, ?, ?, ?, ?)").bind(t, email, spw, j.localId, Date.now()).run());
        sys = { t, uid: j.localId };
        log("info", "pos.bridge.created", { t, uid: j.localId });
      }
      const existing = await retry(() => env.DB.prepare("SELECT COUNT(*) AS n FROM pos_creds WHERE t = ?").bind(t).first("n"));
      // Already set up: the book's owner sees the manager's username and, if forgotten, gives the manager a new PIN.
      // The manager is the first cashier account of the shop (the one made at setup).
      if (existing && (body.peek || body.pin != null) && !body.username) {
        const row = await retry(() => env.DB.prepare("SELECT * FROM pos_creds WHERE t = ? ORDER BY at ASC LIMIT 1").bind(t).first());
        if (!row) throw new PosError("ما لكينا حساب المدير.", 404);
        if (body.pin != null) {
          const pin = normDigits(body.pin);
          if (!validPin(pin)) throw new PosError("الرمز لازم يكون 4 خانات على الأقل.");
          if (env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key: "mp:" + u.uid })).success) throw new PosError("انتظر دقيقة.", 429);
          const salt = randomKey(12), hash = await pinHash(pin, salt);
          await retry(() => env.DB.batch([env.DB.prepare("UPDATE pos_creds SET salt = ?, hash = ?, fails = 0, until = 0 WHERE uid = ?").bind(salt, hash, row.uid),
          env.DB.prepare("DELETE FROM pos_lockouts WHERE uid = ?").bind(row.uid)]));
          await rotate(env, row);
          staffSeen.delete(row.uid);
          log("info", "pos.manager.pin", { t, uid: row.uid });
        }
        return json({ ok: true, manager: row.username }, 200, cors);
      }
      let prof = null;
      if (!existing) prof = await createStaff(env, t, otok, { name: body.name || "المدير", username: String(body.username || "").trim().toLowerCase(), pin: normDigits(body.pin), role: "owner", by: "" });
      else if (body.username) throw new PosError("حسابات الكاشير متجهزة من قبل. ادخل بحساب المدير.", 409);
      await fsCommit(env, otok, [setW(env, path(t, "settings/pos"), { staffLogin: true, bridgeUid: sys.uid }, { merge: true })]);
      return json({ ok: true, manager: prof && prof.username }, 200, cors);
    }

    // Everything below: a signed-in cashier worker.
    const c = await worker(env, request);
    if (env.DB_LIMIT && !(await env.DB_LIMIT.limit({ key: "pos:" + c.uid })).success) throw new PosError("انتظر شوية.", 429);
    let t = c.t;

    // Phone notifications (standard Web Push, worker/src/push.js). Each phone's subscription is kept here per shop and worker.
    if (what === "push" && M === "GET") return json({ key: vapidPublic(env) }, 200, cors);
    if (what === "push/sub" && M === "POST") {
      const e = typeof body.e === "string" ? body.e.slice(0, 600) : "";
      if (!POS_PUSH_HOSTS.test(e)) throw new PosError("طلب غير صحيح.");
      const h = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(e)));
      if (body.off) { await retry(() => env.DB.prepare("DELETE FROM pos_push WHERE h = ? AND uid = ?").bind(h, c.uid).run()); return json({ ok: true }, 200, cors); }
      const pk = typeof body.p === "string" ? body.p.slice(0, 200) : "", au = typeof body.a === "string" ? body.a.slice(0, 100) : "";
      if (!/^[A-Za-z0-9_-]{40,}$/.test(pk) || !/^[A-Za-z0-9_-]{8,}$/.test(au)) throw new PosError("طلب غير صحيح.");
      const n = await retry(() => env.DB.prepare("SELECT COUNT(*) AS n FROM pos_push WHERE t = ?").bind(t).first("n"));
      if (n >= 200) throw new PosError("أجهزة كثيرة مسجلة للإشعارات.", 429);
      await retry(() => env.DB.prepare("INSERT OR REPLACE INTO pos_push (h, t, uid, e, p, a, at, boss) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(h, t, c.uid, e, pk, au, Date.now(), c.boss ? 1 : 0).run());
      return json({ ok: true }, 200, cors);
    }
    if (what === "push/msg" && M === "POST") {
      const short = body.room === "short", room = short ? "short" : body.room === "notice" ? "notice" : body.room === "alerts" ? "alerts" : "";
      const ids = short ? (Array.isArray(body.ids) ? body.ids.slice(0, 10).map(String) : []) : [String(body.id || "")];
      if (!room || !ids.length || !ids.every(validId)) throw new PosError("طلب غير صحيح.");
      if (env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key: "pu:" + c.uid })).success) throw new PosError("انتظر دقيقة.", 429);
      // Each one must be this worker's own, fresh, and saved already (the rules decide who may write where).
      const at = id => path(t, short ? `shortages/${id}` : `chat/${room}/msgs/${id}`);
      const found = (await Promise.all(ids.map(id => fsGet(env, c.token, at(id))))).filter(m => m && (short ? m.byId : m.by) === c.uid && Date.now() - Number(m.at) < 15 * 60e3 && (!short || m.status === "new"));
      if (!found.length) throw new PosError("الرسالة مو موجودة.", 404);
      if (!env.VAPID_JWK) throw new PosError("الإشعارات بعدها ما مفعّلة على السيرفر.", 503);
      const fresh = [];
      for (const m of found) {
        const once = await retry(() => env.DB.prepare("INSERT OR IGNORE INTO pos_pushed (id, at) VALUES (?, ?)").bind(t + "/" + m.id, Date.now()).run());
        if (once.meta && once.meta.changes) fresh.push(m);
      }
      if (!fresh.length) return json({ sent: 0, dup: true }, 200, cors);
      const msg = short ? posShortMsg(c.name, fresh) : posPushMsg(room, fresh[0]);
      if (!msg) return json({ sent: 0 }, 200, cors);
      const { results } = await retry(() => env.DB.prepare(`SELECT * FROM pos_push WHERE t = ? AND uid != ?${short ? " AND boss = 1" : ""}`).bind(t, c.uid).all());
      const res = await Promise.all(results.map(s => sendPush(env, s, msg).catch(() => 0)));
      const gone = results.filter((s, i) => res[i] === 404 || res[i] === 410).map(s => s.h);
      if (gone.length) await env.DB.batch(gone.map(h => env.DB.prepare("DELETE FROM pos_push WHERE h = ?").bind(h))).catch(() => {});
      ctx && ctx.waitUntil && ctx.waitUntil(env.DB.prepare("DELETE FROM pos_pushed WHERE at < ?").bind(Date.now() - 2 * 864e5).run().catch(() => {}));
      const sent = res.filter(x => x >= 200 && x < 300).length;
      log("info", "pos.push", { t, room, sent, of: results.length });
      return json({ sent, tried: results.length }, 200, cors);
    }

    if (what === "staff" && M === "POST") {
      if (!c.boss) throw new PosError("إدارة العمال للمدير فقط.", 403);
      const prof = await createStaff(env, t, c.token, { name: body.name, username: String(body.username || "").trim().toLowerCase(), pin: normDigits(body.pin), role: "staff", perms: body.perms, by: c.name });
      return json({ ok: true, staff: prof }, 200, cors);
    }

    if (what === "staff/update" && M === "POST") {
      if (!c.boss) throw new PosError("إدارة العمال للمدير فقط.", 403);
      const row = typeof body.uid === "string" ? await credBy(env, "uid", body.uid) : null;
      if (!row || row.t !== t) throw new PosError("العامل غير موجود.", 404);
      const self = row.uid === c.uid, upd = {};
      if (body.name != null) { if (!cleanName(body.name)) throw new PosError("اكتب اسم العامل."); upd.name = cleanName(body.name); }
      if (body.perms != null) { if (self) throw new PosError("صلاحيات المدير كاملة دائماً."); upd.perms = cleanPerms(body.perms); }
      if (body.status != null) {
        if (!["active", "disabled"].includes(body.status)) throw new PosError("طلب غير صحيح.");
        if (self) throw new PosError("ما تقدر توقف حسابك.");
        upd.status = body.status;
      }
      if (body.username != null && body.username !== row.username) {
        const nu = String(body.username).trim().toLowerCase();
        if (!validUser(nu)) throw new PosError("اسم المستخدم: 3 إلى 30 حرف إنجليزي صغير أو رقم أو _ .");
        if (await credBy(env, "username", nu)) throw new PosError("اسم المستخدم هذا مأخوذ. اختار غيره.", 409);
        upd.username = nu;
      }
      if (body.pin != null && !validPin(normDigits(body.pin))) throw new PosError("الرمز لازم يكون 4 خانات على الأقل.");
      if (Object.keys(upd).length) { upd.updatedAt = Date.now(); upd.updatedBy = c.name; await fsCommit(env, c.token, [setW(env, path(t, `posStaff/${row.uid}`), upd, { merge: true })]); }
      if (upd.username) await retry(() => env.DB.prepare("UPDATE pos_creds SET username = ? WHERE uid = ?").bind(upd.username, row.uid).run());
      if (body.pin != null) {
        const salt = randomKey(12), hash = await pinHash(normDigits(body.pin), salt);
        await retry(() => env.DB.batch([env.DB.prepare("UPDATE pos_creds SET salt = ?, hash = ?, fails = 0, until = 0 WHERE uid = ?").bind(salt, hash, row.uid),
          env.DB.prepare("DELETE FROM pos_lockouts WHERE uid = ?").bind(row.uid)]));
      }
      // A new PIN or a freeze signs the account out everywhere (its devices also see the profile change at once).
      if ((body.pin != null && !self) || upd.status === "disabled") await rotate(env, { ...row, ...(await credBy(env, "uid", row.uid)) });
      staffSeen.delete(row.uid);
      log("info", "pos.staff.updated", { t, uid: row.uid, keys: Object.keys(upd).concat(body.pin != null ? ["pin"] : []) });
      return json({ ok: true }, 200, cors);
    }

    if (what === "link" && M === "GET") {
      const row = await linkOf(env, t);
      return json({ linked: !!row, same: !!row && (row.book || row.t) === t }, 200, cors);
    }

    if (what === "link" && M === "POST") {
      if (!c.boss) throw new PosError("ربط الدفتر للمدير فقط.", 403);
      if (env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key: "lk:" + c.uid })).success) throw new PosError("محاولات كثيرة. انتظر دقيقة.", 429);
      const code = normDigits(body.code).replace(/\D/g, "");
      const bad = new PosError("الرمز غلط أو منتهي. اطلب رمز جديد من صاحب الدفتر.", 400);
      if (code.length !== 8) throw bad;
      const l = await retry(() => env.DB.prepare("SELECT * FROM pos_links WHERE code = ?").bind(code).first());
      if (!l || l.exp < Date.now()) throw bad;
      await retry(() => env.DB.batch([
        env.DB.prepare("INSERT INTO pos_sys (t, email, pw, uid, at, book) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(t) DO UPDATE SET email = excluded.email, pw = excluded.pw, uid = excluded.uid, at = excluded.at, book = excluded.book")
          .bind(t, l.email, l.pw, l.uid, Date.now(), l.book === t ? null : l.book),
        env.DB.prepare("DELETE FROM pos_links WHERE code = ?").bind(code),
      ]));
      bridges.delete(t); settingsSeen.delete(l.book);
      await fsCommit(env, c.token, [setW(env, path(t, "settings/pos"), { linked: true, linkedAt: Date.now() }, { merge: true })]).catch(() => {});
      log("info", "pos.linked", { t, book: l.book });
      return json({ ok: true }, 200, cors);
    }

    if (what === "link/off" && M === "POST") {
      if (!c.boss) throw new PosError("ربط الدفتر للمدير فقط.", 403);
      await retry(() => env.DB.prepare("DELETE FROM pos_sys WHERE t = ?").bind(t).run());
      bridges.delete(t);
      await fsCommit(env, c.token, [setW(env, path(t, "settings/pos"), { linked: false }, { merge: true })]).catch(() => {});
      log("info", "pos.unlinked", { t });
      return json({ ok: true }, 200, cors);
    }

    const b = await bridge(env, t);
    t = b.book;

    if (what === "info" && M === "GET") {
      const s = await bookSettings(env, t, b.token);
      const tpl = s.templates && typeof s.templates === "object" ? { debt: s.templates.debt || "" } : {};
      return json({ shopName: s.shopName || "", address: s.address || "", phone: s.phone || "", ownerName: s.ownerName || "", categories: Array.isArray(s.categories) ? s.categories : [],
        templates: tpl, lockDays: s.lockDays ?? null, lockLimit: s.lockLimit ?? null, lockMonth: s.lockMonth ?? null, hasLockCode: !!(s.lockCode && s.lockCode.hash) || !!(await lockCodeOf(env, t)) }, 200, cors);
    }

    if (what === "customers" && M === "GET") {
      const cu = can(c, "debt"), su = can(c, "items");
      if (!cu && !su) throw new PosError("ما عندك صلاحية على الزبائن.", 403);
      const list = (await allCustomers(env, t, b.token)).filter(x => x && x.name && (isSup(x) ? su : cu))
        .map(x => ({ id: x.id, name: x.name, phone: x.phone || "", kind: isSup(x) ? "supplier" : "customer", ...(isSup(x) && x.note ? { note: x.note } : {}) }));
      return json({ customers: list }, 200, cors);
    }

    if (what === "customer" && M === "GET") {
      if (!can(c, "debt")) throw new PosError("ما عندك صلاحية على الزبائن.", 403);
      const id = url.searchParams.get("id");
      if (!validId(id)) throw new PosError("طلب غير صحيح.");
      const cust = await oneCustomer(env, t, b.token, id);
      if (!cust || isSup(cust)) throw new PosError("الزبون غير موجود.", 404);
      const [st, rows] = await Promise.all([bookSettings(env, t, b.token), custTxns(env, t, b.token, id)]);
      return json({ id, lock: lockOf(st, cust, rows), ...(can(c, "balance") ? { bal: balanceOf(rows) } : {}) }, 200, cors);
    }

    if (what === "customers" && M === "POST") {
      const kind = body.kind === "supplier" ? "supplier" : "customer";
      if (kind === "supplier" ? !can(c, "items") : !(can(c, "debt") && can(c, "newCustomer"))) throw new PosError("ما عندك صلاحية تضيف زبائن.", 403);
      const name = cleanName(body.name), phone = normDigits(body.phone).replace(/[^\d+\s-]/g, "").trim().slice(0, 20), note = String(body.note || "").trim().slice(0, 200);
      if (!name) throw new PosError("اكتب الاسم.");
      const id = validId(body.id) ? body.id : randomId(12);
      const all = await allCustomers(env, t, b.token), old = all.find(x => x.id === id);
      if (all.some(x => x.id !== id && (isSup(x) === (kind === "supplier")) && foldAr(x.name) === foldAr(name))) throw new PosError("أكو نفس الاسم. اختاره من القائمة.", 409);
      let rec;
      if (old) {
        if (!isSup(old) || kind !== "supplier") throw new PosError("ما تقدر تعدّل حساب زبون من الكاشير.", 403);
        rec = { ...old, name, phone, note };
      } else rec = kind === "supplier" ? { id, name, kind, visit: [], limit: 0, phone, note, createdAt: Date.now(), by: c.name }
        : { id, name, phone, kind, limit: 0, note: "", createdAt: Date.now(), by: c.name };
      delete rec._u;
      const act = { id: randomId(14), at: Date.now(), kind: old ? "edit" : "add", what: "customer", by: c.name, byRole: c.boss ? "owner" : "editor", source: "pos", customerName: name };
      await fsCommit(env, b.token, [setW(env, path(t, `customers/${id}`), rec, { stamp: true }), setW(env, path(t, `activity/${act.id}`), act)]);
      await d1Push(env, t, b.token, [["customers", id, rec]], ctx);
      await ringOwner(env, t, b.token, act, ctx);
      return json({ ok: true, customer: { id, name, phone, kind, ...(note && kind === "supplier" ? { note } : {}) } }, 200, cors);
    }

    if (what === "debt" && M === "POST") {
      if (!can(c, "debt")) throw new PosError("ما عندك صلاحية ترسل دين.", 403);
      const { saleId, customerId } = body, amount = Math.round(Number(body.amount));
      if (!validId(saleId) || !validId(customerId) || !(amount > 0 && amount < 1e10)) throw new PosError("طلب غير صحيح.");
      const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || "") ? body.date : baghdadDay();
      const id = "pos_" + saleId;
      if (await fsGet(env, b.token, path(t, `txns/${id}`))) return json({ ok: true, id, again: true }, 200, cors);
      // The debt is the credit part of this worker's own invoice, as it was saved. Checked once the invoice is on the server
      // (one still on its way, saved offline a moment ago, goes through as before).
      const sale = await fsGet(env, c.token, path(c.t, `sales/${saleId}`)).catch(() => null);
      if (sale && (sale.byId !== c.uid || sale.customerId !== customerId || Math.round(Number(sale.debt) || 0) !== amount)) {
        log("warn", "pos.debt.mismatch", { t: c.t, uid: c.uid, saleId });
        throw new PosError("مبلغ الدين ما يطابق الفاتورة المحفوظة. بلّغ المدير.", 409);
      }
      const cust = await oneCustomer(env, t, b.token, customerId);
      if (!cust || isSup(cust)) throw new PosError("الزبون غير موجود بدفتر الديون.", 404);
      // A debt sent late (the device was offline) goes through even if the account locked meanwhile: the goods already left.
      const fresh = !(Number(body.at) > 0) || Date.now() - Number(body.at) < 15 * 60e3;
      if (fresh) {
        const [st, rows] = await Promise.all([bookSettings(env, t, b.token), custTxns(env, t, b.token, customerId)]);
        const L = lockOf(st, cust, rows);
        if (L && L.locked) throw new PosError("حساب الزبون مقفول بدفتر الديون.", 409, { locked: true });
      }
      const now = Date.now(), no = String(body.no || "").slice(0, 20);
      const txn = { id, customerId, type: "debt", amount, note: String(body.note || "").slice(0, 500), date, createdAt: now, by: c.name, byId: c.uid, source: "pos", saleId };
      const act = { id: randomId(14), at: now, kind: "add", what: "debt", by: c.name, byRole: c.boss ? "owner" : "editor", source: "pos", customerName: cust.name, amount, detail: `فاتورة كاشير #${no}` };
      await fsCommit(env, b.token, [setW(env, path(t, `txns/${id}`), txn, { stamp: true }), setW(env, path(t, `activity/${act.id}`), act)]);
      await d1Push(env, t, b.token, [["txns", id, txn]], ctx);
      await ringOwner(env, t, b.token, act, ctx);
      log("info", "pos.debt", { t, uid: c.uid, saleId });
      return json({ ok: true, id }, 200, cors);
    }

    if (what === "debt/void" && M === "POST") {
      if (!can(c, "void")) throw new PosError("إلغاء الفواتير للمدير.", 403);
      const { saleId, txnId } = body;
      if (!validId(saleId) || !validId(txnId)) throw new PosError("طلب غير صحيح.");
      const x = await fsGet(env, b.token, path(t, `txns/${txnId}`));
      if (!x) return json({ ok: true, gone: true }, 200, cors);
      if (x.source !== "pos" || x.saleId !== saleId) throw new PosError("هذا الدين مو من فاتورة الكاشير هذي.", 403);
      const cust = await oneCustomer(env, t, b.token, x.customerId).catch(() => null);
      const act = { id: randomId(14), at: Date.now(), kind: "delete", what: "debt", by: c.name, byRole: c.boss ? "owner" : "editor", source: "pos", customerName: (cust && cust.name) || "", amount: x.amount, detail: `إلغاء فاتورة كاشير #${String(body.no || "").slice(0, 20)}` };
      await fsCommit(env, b.token, [delW(env, path(t, `txns/${txnId}`)), setW(env, path(t, `gone/txns_${txnId}`), { c: "txns", id: txnId }, { stamp: true }), setW(env, path(t, `activity/${act.id}`), act)]);
      await d1Push(env, t, b.token, [["txns", txnId, null]], ctx);
      await ringOwner(env, t, b.token, act, ctx);
      return json({ ok: true }, 200, cors);
    }

    if (what === "unlock" && M === "POST") {
      if (!can(c, "debt")) throw new PosError("ما عندك صلاحية.", 403);
      const id = body.customerId;
      if (!validId(id)) throw new PosError("طلب غير صحيح.");
      if (!c.boss) {
        if (env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key: "lk:" + c.uid })).success) throw new PosError("محاولات كثيرة. انتظر دقيقة.", 429);
        // The code is kept on this server (src/lock.js); a book whose owner's app hasn't moved it yet still has it in settings.
        const st = await bookSettings(env, t, b.token), r = await lockVerify(env, t, "pos:" + c.uid, body.code, st.lockCode);
        if (r.none) throw new PosError("فتح القفل للمدير.", 403);
        if (r.error) throw new PosError(r.error, r.status);
      }
      const cust = await oneCustomer(env, t, b.token, id);
      if (!cust || isSup(cust)) throw new PosError("الزبون غير موجود.", 404);
      const day = baghdadDay(), at = Date.now(), { lockNow, lockAt, _u, ...rest } = cust, rec = { ...rest, lockReset: day, lockResetAt: at };
      const act = { id: randomId(14), at, kind: "edit", what: "lock", by: c.name, byRole: c.boss ? "owner" : "editor", source: "pos", customerName: cust.name, detail: `فتح قفل حساب ${cust.name}${c.boss ? "" : " بالرمز"}` };
      await fsCommit(env, b.token, [setW(env, path(t, `customers/${id}`), { lockReset: day, lockResetAt: at, lockNow: null, lockAt: null }, { stamp: true, merge: true }), setW(env, path(t, `activity/${act.id}`), act)]);
      await d1Push(env, t, b.token, [["customers", id, rec]], ctx);
      return json({ ok: true }, 200, cors);
    }

    return json({ error: "Not found" }, 404, cors);
  } catch (e) {
    if (e instanceof PosError) {
      if (/^auth:/.test(e.message)) { log("warn", "pos.auth", { err: e.message }); return json({ error: "تعذّر إنشاء الحساب. حاول مرة ثانية." }, 400, cors); }
      return json({ error: e.message, ...(e.extra || {}) }, e.status, cors);
    }
    throw e;
  }
}
