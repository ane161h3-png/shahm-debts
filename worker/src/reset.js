// «نسيت كلمة المرور» by a code to the account's phone number (for accounts that sign in with their number and have no
// real e-mail, which Firebase's reset e-mail can't reach). Firebase's own SMS needs the Blaze plan (not available from
// Iraq), so the code goes out on WhatsApp:
//   - automatically, through Meta's WhatsApp Cloud API, once WA_TOKEN + WA_PHONE_ID and an approved Authentication
//     template (WA_TPL_CODE, e.g. "shahm_code") are set;
//   - otherwise the app's owner gets it on Telegram with a button that opens WhatsApp with the message ready to send.
// The new password is set with the Firebase Admin API, which needs the FIREBASE_SA secret (a service account key JSON).
//   GET  /reset          → { on, auto }   is it set up, and does the code go out by itself
//   POST /reset/start    { phone }                 → { ok, auto }   (the same answer whether the number has an account or not)
//                                                   a number with no account is counted and answered the same way at every step
//   POST /reset/finish   { phone, code, pw }       → { ok }         sets the new password; the app then signs in with it
// Codes: 6 digits, kept only as an HMAC, 5 wrong tries end a code, at most 3 codes per number an hour.
import { log } from "./log.js";

const DOMAIN = "shahm-debts.app";
export const CODE_TTL_AUTO = 15 * 60e3, CODE_TTL_MANUAL = 60 * 60e3, MAX_TRIES = 5, MAX_PER_HOUR = 3, PW_MIN = 8;

// The same one way of writing a number as the app's phoneId (07xxxxxxxxx for Iraqi mobiles).
export function phoneId(v) {
  let d = String(v == null ? "" : v).replace(/[٠-٩]/g, c => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/[۰-۹]/g, c => "۰۱۲۳۴۵۶۷۸۹".indexOf(c)).replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (/^964\d{10}$/.test(d)) d = "0" + d.slice(3);
  if (/^7\d{9}$/.test(d)) d = "0" + d;
  return /^\d{10,15}$/.test(d) ? d : "";
}
// For wa.me and the WhatsApp API: international digits, no plus.
export const waNumber = p => (/^07\d{9}$/.test(p) ? "964" + p.slice(1) : p.replace(/^0+/, ""));
export const newCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, "0");

async function hmac(env, s) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("shahm-reset-v1:" + (env.BK_SECRET || env.FIREBASE_PROJECT || "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join("");
}
// Constant-time compare of two hex strings.
const same = (a, b) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

/* ---------- Firebase Admin (service account → OAuth token) ---------- */
const local = env => /^http:\/\/(127\.0\.0\.1|localhost)/.test(env.AUTH_URL || "");
let tok = null; // { t, exp, sa }
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uStr = s => b64u(new TextEncoder().encode(s));
export function readSa(env) {
  try { const sa = JSON.parse(env.FIREBASE_SA || ""); return sa && sa.client_email && sa.private_key ? sa : null; } catch (e) { return null; }
}
export const configured = env => !!(readSa(env) || local(env));
async function adminToken(env) {
  // The local Auth and Firestore emulators take "owner" as an admin token (tests only; never on a live address).
  if (local(env)) return "owner";
  const sa = readSa(env);
  if (!sa) return "";
  if (tok && tok.sa === sa.client_email && tok.exp > Date.now() + 60e3) return tok.t;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000), aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const head = b64uStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64uStr(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud, iat: now, exp: now + 3600 }));
  const sig = b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + body)));
  const r = await fetch(aud, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + head + "." + body + "." + sig });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) { log("error", "reset.token.failed", { status: r.status, err: String(j.error_description || j.error || "").slice(0, 160) }); return ""; }
  tok = { t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, sa: sa.client_email };
  return tok.t;
}
const authBase = env => `${env.AUTH_URL || "https://identitytoolkit.googleapis.com"}/v1/projects/${env.FIREBASE_PROJECT}`;
const docsBase = env => `${env.FIRESTORE_URL || "https://firestore.googleapis.com"}/v1/projects/${env.FIREBASE_PROJECT}/databases/(default)/documents`;

// The account a number signs in to: the account made with that number (number@domain) first, else the one the number was
// moved to (logins/{number}, written only by that account itself, and only with its own e-mail and uid).
async function accountOf(env, t, phone) {
  const H = { Authorization: "Bearer " + t, "Content-Type": "application/json" };
  const look = async email => {
    const r = await fetch(`${authBase(env)}/accounts:lookup`, { method: "POST", headers: H, body: JSON.stringify({ email: [email] }) });
    const j = await r.json().catch(() => ({}));
    return (r.ok && j.users && j.users[0]) || null;
  };
  const own = await look(`${phone}@${DOMAIN}`);
  if (own) return own.disabled ? null : own;
  const l = await fetch(`${docsBase(env)}/logins/${phone}`, { headers: { Authorization: "Bearer " + t } });
  const f = l.ok ? ((await l.json().catch(() => ({}))).fields || {}) : {};
  const email = f.email && f.email.stringValue, uid = f.uid && f.uid.stringValue;
  if (!email || !uid) return null;
  const u = await look(email);
  return u && u.localId === uid && !u.disabled ? u : null;
}

async function ensureTable(env) {
  if (ensureTable.done) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS reset_codes (p TEXT PRIMARY KEY, uid TEXT NOT NULL, h TEXT NOT NULL, exp INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, n INTEGER NOT NULL DEFAULT 0, win INTEGER NOT NULL DEFAULT 0)").run();
  ensureTable.done = true;
}

/* ---------- delivery ---------- */
const autoWa = env => !!(env.WA_TOKEN && env.WA_PHONE_ID && env.WA_TPL_CODE);
async function sendWa(env, phone, code) {
  const graph = env.GRAPH_URL || `https://graph.facebook.com/${env.WA_GRAPH_VERSION || "v23.0"}`;
  // An Authentication template: the body carries the code, and its «Copy code» button carries it again.
  const r = await fetch(`${graph}/${env.WA_PHONE_ID}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${env.WA_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: waNumber(phone), type: "template", template: {
      name: env.WA_TPL_CODE, language: { code: env.WA_LANG || "ar" },
      components: [{ type: "body", parameters: [{ type: "text", text: code }] }, { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] }],
    } }),
  }).catch(() => null);
  if (r && r.ok) return true;
  const e = r ? ((await r.json().catch(() => ({}))).error || {}) : {};
  log("warn", "reset.wa.failed", { status: r && r.status, code: e.code, err: String(e.message || "").slice(0, 160) });
  return false;
}
export function manualText(phone, code, shop) {
  const msg = `رمز استرجاع حسابك بديون الشهم: ${code}\nاكتبه بصفحة «نسيت كلمة المرور» بالبرنامج. لا تعطيه لأحد.`;
  return {
    text: `🔑 طلب استرجاع كلمة مرور\nالرقم: ${phone}${shop ? "\nالمحل: " + shop : ""}\nالرمز: ${code} (يبقى ساعة)\nاضغط الزر يفتح واتساب والرسالة جاهزة، بس اضغط إرسال. إذا ما انت تعرف هذا الطلب لا تدزه.`,
    url: `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(msg)}`,
  };
}
async function telegram(env, text, button) {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true,
      ...(button ? { reply_markup: { inline_keyboard: [[{ text: button.text, url: button.url }]] } } : {}) }),
  }).catch(() => null);
  if (!r || !r.ok) log("warn", "reset.telegram.failed", { status: r && r.status });
  return !!(r && r.ok);
}
async function shopName(env, t, uid) {
  const r = await fetch(`${docsBase(env)}/shops/${uid}`, { headers: { Authorization: "Bearer " + t } }).catch(() => null);
  const f = r && r.ok ? ((await r.json().catch(() => ({}))).fields || {}) : {};
  return (f.name && f.name.stringValue || "").slice(0, 60);
}

export async function handleReset(request, env, json, cors, ctx) {
  const path = new URL(request.url).pathname;
  const on = configured(env) && !!env.DB;
  if (path === "/reset" && request.method === "GET") return json({ on, auto: autoWa(env) }, 200, cors);
  if (request.method !== "POST" || !["/reset/start", "/reset/finish"].includes(path)) return json({ error: "Not found" }, 404, cors);
  if (!on) return json({ error: "الاسترجاع بالرقم بعده ما مفعّل. استعمل الإيميل أو تواصل ويانا.", off: true }, 503, cors);
  const ip = request.headers.get("CF-Connecting-IP") || "?";
  if (env.RESET_LIMIT && !(await env.RESET_LIMIT.limit({ key: ip })).success) return json({ error: "طلبات كثيرة. انتظر دقيقة وحاول." }, 429, cors);
  const b = await request.json().catch(() => null) || {};
  const phone = phoneId(b.phone);
  if (!phone) return json({ error: "اكتب رقم هاتف صحيح، مثل 07701234567." }, 400, cors);
  await ensureTable(env);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT * FROM reset_codes WHERE p = ?").bind(phone).first();

  if (path === "/reset/start") {
    const auto = autoWa(env);
    if (row && row.win > now - 3600e3 && row.n >= MAX_PER_HOUR) return json({ error: "طلبت رموز كثيرة لهذا الرقم. انتظر ساعة وحاول، أو تواصل ويانا." }, 429, cors);
    const t = await adminToken(env);
    if (!t) return json({ error: "تعذّر الاتصال بحسابات Firebase. حاول بعد شوية." }, 502, cors);
    const u = await accountOf(env, t, phone);
    // No account: a code nobody knows is still kept (uid ""), so the hourly limit and the wrong-code answers below don't
    // tell a stranger which numbers have accounts. Old rows are dropped as new ones come.
    const code = newCode();
    const fresh = !row || row.win <= now - 3600e3;
    let sent = auto && (!u || await sendWa(env, phone, code));
    const ttl = sent ? CODE_TTL_AUTO : CODE_TTL_MANUAL;
    await env.DB.prepare("INSERT INTO reset_codes (p, uid, h, exp, tries, n, win) VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6) ON CONFLICT(p) DO UPDATE SET uid = ?2, h = ?3, exp = ?4, tries = 0, n = ?5, win = ?6")
      .bind(phone, u ? u.localId : "", await hmac(env, phone + ":" + code), now + ttl, fresh ? 1 : row.n + 1, fresh ? now : row.win).run();
    const later = p => (ctx && ctx.waitUntil ? ctx.waitUntil(p) : p);
    later(env.DB.prepare("DELETE FROM reset_codes WHERE exp < ? AND win < ?").bind(now - 86400e3, now - 86400e3).run().catch(() => {}));
    if (!u) { log("info", "reset.start.none", {}); return json({ ok: true, auto }, 200, cors); }
    // After the answer, so its time doesn't differ either.
    if (!sent) later((async () => {
      const m = manualText(phone, code, await shopName(env, t, u.localId));
      await telegram(env, m.text, { text: "📲 إرسال الرمز على واتساب", url: m.url });
    })());
    log("info", "reset.start", { uid: u.localId, auto: !!sent });
    // Browser tests on the local emulators read the code back (RESET_ECHO); never on a live address (local() is false there).
    return json({ ok: true, auto: !!sent, ...(local(env) && env.RESET_ECHO === "1" ? { code } : {}) }, 200, cors);
  }

  // finish
  const code = String(b.code || "").replace(/[٠-٩]/g, c => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g, "");
  const pw = typeof b.pw === "string" ? b.pw : "";
  if (pw.length < PW_MIN || pw.length > 128) return json({ error: `كلمة المرور ${PW_MIN} أحرف على الأقل.` }, 400, cors);
  const gone = () => json({ error: "الرمز انتهى. اطلب رمز جديد.", expired: true }, 400, cors);
  if (!row || row.exp < now || row.tries >= MAX_TRIES) return gone();
  // This try is counted before the code is checked, in one statement, so tries sent at the same moment can't pass the
  // limit together; the code checked is the one the count was taken on.
  const cur = await env.DB.prepare("UPDATE reset_codes SET tries = tries + 1 WHERE p = ? AND tries < ? AND exp >= ? RETURNING tries, h, uid").bind(phone, MAX_TRIES, now).first();
  if (!cur) return gone();
  if (code.length !== 6 || !cur.uid || !same(await hmac(env, phone + ":" + code), cur.h)) {
    const left = MAX_TRIES - cur.tries;
    log("info", "reset.wrong", { left });
    return json(left > 0 ? { error: `الرمز غلط. باقي ${left} ${left === 1 ? "محاولة" : "محاولات"}.` } : { error: "الرمز غلط وانتهت المحاولات. اطلب رمز جديد.", expired: true }, 400, cors);
  }
  const t = await adminToken(env);
  if (!t) return json({ error: "تعذّر الاتصال بحسابات Firebase. حاول بعد شوية." }, 502, cors);
  const r = await fetch(`${authBase(env)}/accounts:update`, { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
    body: JSON.stringify({ localId: cur.uid, password: pw }) });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))).error || {};
    log("error", "reset.update.failed", { status: r.status, err: String(e.message || "").slice(0, 160) });
    return json({ error: /WEAK_PASSWORD/.test(e.message || "") ? "كلمة المرور ضعيفة. اختار وحدة أطول." : "تعذّر تغيير كلمة المرور. حاول مرة ثانية." }, 502, cors);
  }
  await env.DB.prepare("DELETE FROM reset_codes WHERE p = ?").bind(phone).run();
  log("info", "reset.done", { uid: cur.uid });
  await telegram(env, `✅ تغيّرت كلمة مرور الحساب ${phone} بالرمز.`);
  return json({ ok: true }, 200, cors);
}
