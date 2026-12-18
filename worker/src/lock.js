// The debt book's unlock code («رمز الفتح»): the owner gives it to whoever may open a locked account (in the debt book or
// the cashier). It used to sit, hashed, in settings/main, which every active account can read, so a worker could try every
// short code on their own device in a moment. Now only this server keeps it (D1, PBKDF2) and checks a typed code, five
// wrong tries per person and then a 15-minute wait.
//   GET  /lock?tenant=X           the book's members: { set } (is there a code)
//   POST /lock/set?tenant=X       the book's owner: { code } a new code | { clear: true } no code |
//                                 { salt, hash } the old code moved here as it was (the app does it once, then empties settings)
//   POST /lock/check?tenant=X     the book's owner and editors: { code } → { ok: true } | 401 wrong (left) | 429 wait
// tenant is "main" or a shop's id, as in src/db.js. The cashier checks codes through lockVerify (src/pos.js /pos/unlock).
import { access, retry, validTenant } from "./db.js";
import { pinHash, lockHash, randomKey, sameStr } from "./pos.js";
import { log } from "./log.js";

export const LOCK_TRIES = 5, LOCK_WAIT = 15 * 60e3;
const normDigits = s => String(s == null ? "" : s).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
export const cleanCode = v => normDigits(v).trim();
export const validCode = v => typeof v === "string" && v.length >= 4 && v.length <= 12;

let ready = false;
async function lockSchema(env) {
  if (ready) return;
  await retry(() => env.DB.batch([
    // alg: "pb" = PBKDF2 (pinHash), "sha" = the old SHA-256 (lockHash) of a code moved from settings/main.
    env.DB.prepare("CREATE TABLE IF NOT EXISTS lock_codes (t TEXT PRIMARY KEY, alg TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, by TEXT) WITHOUT ROWID"),
    // Wrong tries per book and person (k = "t|who"): n so far, or a wait until.
    env.DB.prepare("CREATE TABLE IF NOT EXISTS lock_tries (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID"),
  ]));
  ready = true;
}

export async function lockCodeOf(env, t) {
  await lockSchema(env);
  return retry(() => env.DB.prepare("SELECT alg, salt, hash FROM lock_codes WHERE t = ?").bind(t).first());
}

const waitMsg = ms => `محاولات كثيرة غلط. انتظر ${Math.max(1, Math.ceil(ms / 60e3))} دقيقة.`;

// Checks a code typed by someone (who: a stable id of the person). legacy: settings/main.lockCode, for a book whose owner's
// app has not moved it here yet. → { ok } | { none } (no code at all) | { error, status, left? }
export async function lockVerify(env, t, who, code, legacy) {
  const rec = (await lockCodeOf(env, t)) || (legacy && typeof legacy.hash === "string" && legacy.hash ? { alg: "sha", salt: String(legacy.salt || ""), hash: legacy.hash } : null);
  if (!rec) return { none: true };
  const v = cleanCode(code);
  if (!v) return { error: "اكتب الرمز.", status: 400 };
  const k = t + "|" + who, now = Date.now();
  await retry(() => env.DB.prepare("INSERT OR IGNORE INTO lock_tries (k, n, until) VALUES (?, 0, 0)").bind(k).run());
  // This try is counted before the code is checked, in one statement, so tries sent at the same moment can't pass the limit.
  const n = await retry(() => env.DB.prepare("UPDATE lock_tries SET n = n + 1 WHERE k = ? AND until <= ? AND n < ? RETURNING n").bind(k, now, LOCK_TRIES).first("n"));
  if (n == null) {
    const r = (await retry(() => env.DB.prepare("SELECT n, until FROM lock_tries WHERE k = ?").bind(k).first())) || {};
    // Tries in flight right now, or a request that stopped before it set the wait: a minute at most, never stuck.
    if (!(r.until > now)) await retry(() => env.DB.prepare("UPDATE lock_tries SET n = 0, until = ? WHERE k = ? AND until <= ?").bind(now + 60e3, k, now).run());
    return { error: waitMsg(r.until > now ? r.until - now : 60e3), status: 429 };
  }
  const right = rec.alg === "pb" ? sameStr(await pinHash(v, rec.salt), rec.hash) : sameStr(await lockHash(v, rec.salt), rec.hash);
  if (right) { await retry(() => env.DB.prepare("DELETE FROM lock_tries WHERE k = ?").bind(k).run()); return { ok: true }; }
  log("warn", "lock.code.bad", { t, who, n });
  if (n >= LOCK_TRIES) {
    await retry(() => env.DB.prepare("UPDATE lock_tries SET n = 0, until = ? WHERE k = ?").bind(now + LOCK_WAIT, k).run());
    return { error: waitMsg(LOCK_WAIT), status: 429 };
  }
  return { error: "الرمز غلط.", status: 401, left: LOCK_TRIES - n };
}

export async function handleLock(request, env, json, cors) {
  if (!env.DB) return json({ error: "قاعدة البيانات بالسيرفر بعدها ما مفعّلة.", off: true }, 503, cors);
  const url = new URL(request.url), what = url.pathname.slice(6), tenant = url.searchParams.get("tenant");
  if (!validTenant(tenant)) return json({ error: "طلب غير صحيح." }, 400, cors);
  const a = await access(request, env, tenant);
  if (a.error) return json({ error: a.error }, a.status, cors);
  if (!a.role) return json({ error: "ما عندك صلاحية على هذا الدفتر." }, 403, cors);

  if (what === "" && request.method === "GET") return json({ set: !!(await lockCodeOf(env, tenant)) }, 200, cors);
  if (request.method !== "POST") return json({ error: "Not found" }, 404, cors);
  if (env.DB_LIMIT && !(await env.DB_LIMIT.limit({ key: "lock:" + a.uid })).success) return json({ error: "انتظر شوية." }, 429, cors);
  const b = (await request.json().catch(() => null)) || {};

  if (what === "set") {
    if (a.role !== "owner") return json({ error: "رمز الفتح يحدده صاحب الدفتر." }, 403, cors);
    await lockSchema(env);
    if (b.clear === true) {
      await retry(() => env.DB.prepare("DELETE FROM lock_codes WHERE t = ?").bind(tenant).run());
      log("info", "lock.code.cleared", { t: tenant });
      return json({ ok: true, set: false }, 200, cors);
    }
    let alg, salt, hash;
    if (typeof b.hash === "string") {
      // The old code moved as it was (its hash only: nobody, this server included, learns the code).
      if (!/^[0-9a-f]{64}$/.test(b.hash) || typeof b.salt !== "string" || !b.salt || b.salt.length > 64) return json({ error: "طلب غير صحيح." }, 400, cors);
      alg = "sha"; salt = b.salt; hash = b.hash;
      // Moved once: a code the owner set here since is never put back to the old one.
      const has = await lockCodeOf(env, tenant);
      if (has) return json({ ok: true, set: true, kept: true }, 200, cors);
    } else {
      const v = cleanCode(b.code);
      if (!validCode(v)) return json({ error: "الرمز لازم 4 إلى 12 رقم أو حرف." }, 400, cors);
      alg = "pb"; salt = randomKey(12); hash = await pinHash(v, salt);
    }
    await retry(() => env.DB.prepare("INSERT INTO lock_codes (t, alg, salt, hash, at, by) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(t) DO UPDATE SET alg = ?2, salt = ?3, hash = ?4, at = ?5, by = ?6")
      .bind(tenant, alg, salt, hash, Date.now(), a.uid).run());
    // A new code starts everyone's tries again.
    await retry(() => env.DB.prepare("DELETE FROM lock_tries WHERE k >= ? AND k < ?").bind(tenant + "|", tenant + "}").run());
    log("info", "lock.code.set", { t: tenant, alg });
    return json({ ok: true, set: true }, 200, cors);
  }

  if (what === "check") {
    if (a.role !== "owner" && a.role !== "editor") return json({ error: "ما عندك صلاحية." }, 403, cors);
    const r = await lockVerify(env, tenant, a.uid, b.code, null);
    if (r.none) return json({ error: "ماكو رمز فتح. بس صاحب الدفتر يفتح الحسابات.", none: true }, 404, cors);
    if (r.error) return json({ error: r.error, ...(r.left ? { left: r.left } : {}) }, r.status, cors);
    return json({ ok: true }, 200, cors);
  }
  return json({ error: "Not found" }, 404, cors);
}
