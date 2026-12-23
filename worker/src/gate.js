// Three doors that used to be open to anyone holding the site's public Firebase key, now behind this server:
//   POST /acc/gate            the main book's owner: makes the "gate" account once (its password sealed in D1, sys_gate) and
//                             writes settings/gate {uid}. From then on firestore.rules lets only that account read whose
//                             e-mail a phone number (logins/{number}) leads to, and open cashier-only shops (/pos/signup).
//                             The owner's app calls it by itself; calling again only checks it still works.
//   POST /acc/login           { phone, pw } → { email } only when the password is that account's, otherwise {}.
//   POST /acc/forgot          { phone } → { mail } the e-mail with most of it hidden, after having Firebase send it the
//                             reset link; {} when the number leads to no real e-mail.
//   POST /acc/roles?tenant=X  the book's owner (or the owner's panel): someone's permissions changed, so every remembered
//                             role in that book is asked again within seconds (see rolesBumped in src/db.js).
// Until settings/gate exists the rules behave as before, so the app, the server and the rules can go out in any order.
import { access, bumpRoles, retry, validTenant } from "./db.js";
import { idt, signUp, signIn, fsGet, fsCommit, setW, sealPw, openPw, randomKey } from "./pos.js";
import { phoneId } from "./reset.js";
import { originOk } from "./origin.js";
import { log } from "./log.js";

let ready = false;
async function gateSchema(env) {
  if (ready) return;
  await retry(() => env.DB.prepare("CREATE TABLE IF NOT EXISTS sys_gate (k TEXT PRIMARY KEY, email TEXT NOT NULL, pw TEXT NOT NULL, uid TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID").run());
  ready = true;
}
const gateRow = env => retry(() => env.DB.prepare("SELECT email, pw, uid FROM sys_gate WHERE k = 'main'").first());

let kept = null;
// The gate account's login, or null when it was not made yet.
export async function gateToken(env) {
  if (kept && Date.now() < kept.exp) return kept;
  await gateSchema(env);
  const row = await gateRow(env);
  if (!row) return null;
  const j = await signIn(env, row.email, await openPw(env, row.pw));
  return kept = { token: j.idToken, uid: j.localId, exp: Date.now() + 45 * 60e3 };
}

const bearer = request => (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
export const hideMail = m => m.replace(/^(.{2}).*(@.*)$/, "$1•••$2");
const slow = async (env, key) => !!env.POS_LIMIT && !(await env.POS_LIMIT.limit({ key })).success;
// The owner's panel account, or the owner while the panel has none (as isAdmin in firestore.rules).
async function isPanel(env, token, uid) {
  const o = await fsGet(env, token, "settings/owner").catch(() => null);
  return !!o && (o.admin ? o.admin === uid : o.uid === uid);
}

export async function handleGate(request, env, json, cors) {
  const url = new URL(request.url), what = url.pathname.slice("/acc/".length);
  if (request.method !== "POST" || !["gate", "login", "forgot", "roles"].includes(what)) return json({ error: "Not found" }, 404, cors);

  if (what === "login") {
    if (await slow(env, "al:" + (request.headers.get("CF-Connecting-IP") || "x"))) return json({ error: "محاولات كثيرة. انتظر دقيقة." }, 429, cors);
    const b = await request.json().catch(() => null), phone = phoneId(b && b.phone), pw = b && b.pw;
    if (!phone || typeof pw !== "string" || !pw || pw.length > 128) return json({}, 200, cors);
    const g = await gateToken(env);
    const l = await fsGet(env, g && g.token, "logins/" + phone);
    if (!l || typeof l.email !== "string" || !l.email) return json({}, 200, cors);
    try { await signIn(env, l.email, pw); }
    catch (e) {
      if (e.status === 503) throw e;
      if (/TOO_MANY_ATTEMPTS/.test(e.message)) return json({ error: "محاولات كثيرة. انتظر شوية." }, 429, cors);
      return json({}, 200, cors);
    }
    return json({ email: l.email }, 200, cors);
  }

  if (what === "forgot") {
    const b = await request.json().catch(() => null), phone = phoneId(b && b.phone);
    // Per address and per number, so nobody's mailbox is flooded from many addresses.
    for (const key of ["fg:" + (request.headers.get("CF-Connecting-IP") || "x"), "fg:" + phone])
      if (env.RESET_LIMIT && !(await env.RESET_LIMIT.limit({ key })).success) return json({ error: "طلبات كثيرة. انتظر دقيقة وحاول." }, 429, cors);
    if (!phone) return json({}, 200, cors);
    const g = await gateToken(env), l = await fsGet(env, g && g.token, "logins/" + phone), mail = l && typeof l.email === "string" ? l.email : "";
    if (!mail || mail.endsWith("@shahm-debts.app")) return json({}, 200, cors);
    // The link comes back to the app that asked (its address is one of ours: src/origin.js).
    const origin = request.headers.get("Origin");
    try { await idt(env, "sendOobCode", { requestType: "PASSWORD_RESET", email: mail, ...(origin && originOk(origin, env) ? { continueUrl: origin + "/" } : {}) }, { "X-Firebase-Locale": "ar" }); }
    catch (e) {
      if (/EMAIL_NOT_FOUND/.test(e.message)) return json({}, 200, cors);
      if (/EXCEED|TOO_MANY/.test(e.message)) return json({ error: "طلبات كثيرة. انتظر شوية وحاول." }, 429, cors);
      throw e;
    }
    return json({ mail: hideMail(mail) }, 200, cors);
  }

  const tenant = what === "gate" ? "main" : url.searchParams.get("tenant") || "main";
  if (!validTenant(tenant)) return json({ error: "طلب غير صحيح." }, 400, cors);
  const a = await access(request, env, tenant);
  if (a.error) return json({ error: a.error }, a.status, cors);
  if (await slow(env, "ac:" + a.uid)) return json({ error: "انتظر دقيقة." }, 429, cors);
  const token = bearer(request);

  if (what === "roles") {
    if (a.role !== "owner" && !(await isPanel(env, token, a.uid))) return json({ error: "لصاحب الدفتر فقط." }, 403, cors);
    await bumpRoles(env, tenant);
    return json({ ok: true }, 200, cors);
  }

  if (a.role !== "owner") return json({ error: "لصاحب الدفتر فقط." }, 403, cors);
  await gateSchema(env);
  // An account that no longer opens (deleted in Firebase) is replaced; a busy server is not a reason to.
  kept = null;
  try { await gateToken(env); }
  catch (e) {
    if (!/INVALID_LOGIN|EMAIL_NOT_FOUND|INVALID_PASSWORD|USER_DISABLED/.test(e.message)) throw e;
    await retry(() => env.DB.prepare("DELETE FROM sys_gate WHERE k = 'main'").run());
  }
  if (!(await gateRow(env))) {
    const email = `gate-${randomKey(12).replace(/[^A-Za-z0-9]/g, "").toLowerCase()}@shahm-debts.app`, pw = randomKey(24);
    const j = await signUp(env, email, pw), sealed = await sealPw(env, pw);
    // Two devices at once: the first row wins, and both then write its uid.
    await retry(() => env.DB.prepare("INSERT OR IGNORE INTO sys_gate (k, email, pw, uid, at) VALUES ('main', ?, ?, ?, ?)").bind(email, sealed, j.localId, Date.now()).run());
    log("info", "gate.created", { uid: j.localId });
  }
  // Only an account this server can really sign in to may close the doors.
  const g = await gateToken(env), cur = await fsGet(env, token, "settings/gate");
  if (!cur || cur.uid !== g.uid) await fsCommit(env, token, [setW(env, "settings/gate", { uid: g.uid, at: Date.now() })]);
  return json({ ok: true }, 200, cors);
}
