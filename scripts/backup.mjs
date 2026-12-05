// Telegram reports: signs in to Firebase as the read-only `backup` account, reads every collection the app
// uses, and sends backups in the same format as the app's «حفظ نسخة» (so «استعادة» accepts them).
//   MODE=periodic (every 5 hours from 2 AM Baghdad: 7 AM, noon, 5 PM, 10 PM): what changed in the debts app in the last five hours, what is still pending, and a PDF of all of today's
//   transactions so far. It reads little on purpose (see periodic()); the backup file comes with the daily run.
//   MODE=daily (02:00 Baghdad): end-of-day summary and a PDF with every transaction of the day, reading only that day.
//   On Fridays (and MODE=full) also the backup file and Excel files of who owes and who has not paid for a month.
// Runs from .github/workflows/backup.yml. Needs env: BACKUP_PASSWORD, TELEGRAM_TOKEN, TELEGRAM_CHAT_ID.
// The data never touches the repo or the logs.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { dayPdf, windowPdf } from "./day-report.mjs";
import { xlsx, XLSX_TYPE } from "./xlsx.mjs";

const env = name => {
  const v = (process.env[name] || "").trim();
  if (!v) { console.error(`Missing secret: ${name}`); process.exit(1); }
  return v;
};

// Public Firebase keys come from the app's own config so there is one place to change them.
const cfgSrc = readFileSync(new URL("../web/config.js", import.meta.url), "utf8");
const sandbox = { window: {} };
vm.runInNewContext(cfgSrc, sandbox);
const cfg = sandbox.window.FIREBASE_CONFIG;
const D1_URL = (process.env.D1_URL || sandbox.window.AI_URL || "").replace(/\/$/, "");
const AUTH_URL = process.env.AUTH_URL || "https://identitytoolkit.googleapis.com";
const DB_URL = process.env.FIRESTORE_URL || "https://firestore.googleapis.com";
const TG_URL = process.env.TELEGRAM_URL || "https://api.telegram.org";
const GH_URL = process.env.GITHUB_API_URL || "https://api.github.com";
const USER = process.env.BACKUP_USER || "backup";

// A dropped connection (Node says only «fetch failed») is tried again up to 3 more times, 3, 6 and 9 seconds apart,
// so one network blip on the runner no longer loses a report. Each retry is logged with the real cause and the host.
const netFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  for (let i = 0; ; i++) {
    try { return await netFetch(url, init); } catch (e) {
      const why = (e.cause && (e.cause.code || e.cause.message)) || e.message;
      let host = ""; try { host = new URL(String(url)).host; } catch {}
      if (i >= 3 || e.name === "AbortError") { e.message = `${e.message} (${host}: ${why})`; throw e; }
      console.warn(`Network error on ${host} (${why}), trying again in ${3 * (i + 1)} s`);
      await new Promise(r => setTimeout(r, 3000 * (i + 1)));
    }
  }
};

async function signIn() {
  const r = await fetch(`${AUTH_URL}/v1/accounts:signInWithPassword?key=${cfg.apiKey}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `${USER}@shahm-debts.app`, password: env("BACKUP_PASSWORD"), returnSecureToken: true }),
  });
  const j = await r.json();
  if (!r.ok) {
    const code = (j.error && j.error.message) || "";
    if (/INVALID_PASSWORD|INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND/.test(code))
      throw new Error(`كلمة مرور حساب ${USER} غلط، أو الحساب غير موجود (${code})`);
    throw new Error("Sign-in failed: " + code);
  }
  return j.idToken;
}

// Firestore REST values -> plain JSON.
function plain(v) {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("mapValue" in v) return fields(v.mapValue.fields || {});
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(plain);
  return null;
}
const fields = f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, plain(v)]));

async function readAll(token, coll) {
  const out = [];
  let page = "";
  do {
    const url = `${DB_URL}/v1/projects/${cfg.projectId}/databases/(default)/documents/${coll}?pageSize=300${page ? "&pageToken=" + page : ""}`;
    const r = await fetch(url, { headers: { Authorization: "Bearer " + token } });
    const j = await r.json();
    if (r.status === 403) throw new Error(`حساب ${USER} غير مفعّل أو موقوف. فعّله من الإعدادات ← المستخدمين.`);
    if (!r.ok) throw new Error(`Reading ${coll} failed: ${j.error && j.error.message}`);
    for (const d of j.documents || []) out.push({ id: d.name.split("/").pop(), ...fields(d.fields || {}) });
    page = j.nextPageToken || "";
  } while (page);
  return out;
}

async function readDoc(token, path) {
  const r = await fetch(`${DB_URL}/v1/projects/${cfg.projectId}/databases/(default)/documents/${path}`, { headers: { Authorization: "Bearer " + token } });
  if (r.status === 404) return {};
  if (r.status === 403) throw new Error(`حساب ${USER} غير مفعّل أو موقوف. فعّله من الإعدادات ← المستخدمين.`);
  const j = await r.json();
  if (!r.ok) throw new Error(`Reading ${path} failed: ${j.error && j.error.message}`);
  return fields(j.fields || {});
}

// A Firestore query (runQuery) with one filter: the periodic report reads only the documents it shows, because the free plan
// allows 50,000 reads a day and every document read counts, so it must not re-read the whole history each time.
async function query(token, coll, field, op, value) {
  const r = await fetch(`${DB_URL}/v1/projects/${cfg.projectId}/databases/(default)/documents:runQuery`, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: coll }], where: { fieldFilter: { field: { fieldPath: field }, op, value } } } }),
  });
  const j = await r.json();
  if (r.status === 403) throw new Error(`Reading ${coll} was refused (rules).`);
  if (!r.ok) throw new Error(`Reading ${coll} failed: ${(Array.isArray(j) ? j[0] : j).error?.message}`);
  return j.filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...fields(x.document.fields || {}) }));
}
// Only the documents whose numeric `field` is at or after `from`.
const readSince = (token, coll, field, from) => query(token, coll, field, "GREATER_THAN_OR_EQUAL", { integerValue: String(Math.floor(from)) });

// Just the listed documents of a collection (one read each); missing ones are left out.
async function readIds(token, coll, ids) {
  const base = `projects/${cfg.projectId}/databases/(default)/documents`, out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const r = await fetch(`${DB_URL}/v1/${base}:batchGet`, {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ documents: ids.slice(i, i + 100).map(id => `${base}/${coll}/${id}`) }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`Reading ${coll} failed: ${(Array.isArray(j) ? j[0] : j).error?.message}`);
    for (const x of j) if (x.found) out.push({ id: x.found.name.split("/").pop(), ...fields(x.found.fields || {}) });
  }
  return out;
}

// The main book's accounts and transactions from the new database (Cloudflare D1, see worker/src/db.js) when the worker
// reads the book from there (D1_READ): all of it in a few requests, with no Firestore reads. null (and the old Firestore
// reads run) when the worker doesn't read the book from D1 or can't be reached.
async function d1Book(token) {
  if (!D1_URL) return null;
  try {
    const rows = new Map();
    let since = 0;
    for (;;) {
      const r = await fetch(`${D1_URL}/db/pull?tenant=main&since=${since}`, { headers: { Authorization: "Bearer " + token } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
      if (!j.read) { console.log("D1: the worker still reads this book from Firestore."); return null; }
      for (const [c, id, d] of j.rows) rows.set(c + "|" + id, [c, id, d]);
      since = j.u;
      if (!j.more) break;
    }
    const out = { customers: [], txns: [] };
    for (const [c, id, d] of rows.values()) if (d && out[c]) out[c].push({ ...d, id });
    console.log(`D1: ${out.customers.length} accounts, ${out.txns.length} transactions.`);
    return out;
  } catch (e) { console.warn("D1 not reachable, reading Firestore:", e.message); return null; }
}

// The cashier's collections are newer than the backup account's rules may be: until firestore.rules is published
// they read as forbidden, and the report goes on without them instead of failing.
async function readOptional(token, coll) {
  try { return await readAll(token, coll); } catch (e) { console.warn(`Skipping ${coll}: ${e.message}`); return []; }
}

const fmt = n => Math.round(n).toLocaleString("en-US");

// Cashier sales (web/pos/) in a time range: totals, how they were paid, and the best sellers.
function salesSummary(sales, inRange) {
  const list = sales.filter(s => s.status !== "void" && inRange(Number(s.at) || 0));
  const sum = k => list.reduce((a, s) => a + (Number(s[k]) || 0), 0);
  const items = new Map();
  // Profit counts only items sold with a known purchase price (cost per sold unit), minus the discounts.
  let margin = 0, costed = 0, uncosted = 0;
  for (const s of list) for (const i of s.items || []) {
    const x = items.get(i.name) || { qty: 0, total: 0 };
    x.qty += Number(i.qty) || 0; x.total += Number(i.total) || 0; items.set(i.name, x);
    if (Number(i.cost) > 0) { costed++; margin += (Number(i.total) || 0) - Number(i.cost) * (Number(i.qty) || 0); }
    else uncosted += Number(i.total) || 0;
  }
  return { n: list.length, total: sum("total"), cash: sum("cash"), debt: sum("debt"), discount: sum("discount"), usd: Math.round(sum("usd") * 100) / 100,
    profit: costed ? margin - sum("discount") : null, uncosted,
    top: [...items].sort((a, b) => b[1].total - a[1].total).slice(0, 5) };
}
const salesLine = p => `🛒 مبيعات الكاشير: ${fmt(p.total)} د.ع (${p.n} فاتورة) · كاش ${fmt(p.cash)}${p.debt ? ` · دين ${fmt(p.debt)}` : ""}`;

const profitLine = p => p.profit === null ? "" : `💰 الربح: ${fmt(p.profit)} د.ع${p.uncosted ? ` (مبيعات ${fmt(p.uncosted)} بدون سعر شراء ما محسوبة)` : ""}`;

// Items to reorder or check: out of stock, at or under their minimum, expired or expiring within 30 days.
function stockAlerts(products, today) {
  const out = [];
  const days = iso => Math.round((Date.parse(iso + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) / 864e5);
  for (const p of products) {
    if (p.active === false) continue;
    const w = [];
    if (p.track === true) {
      const s = Number(p.stock) || 0, u = p.unit || "حبة";
      if (s <= 0) w.push("خلصت");
      else if (Number(p.min) > 0 && s <= Number(p.min)) w.push(`باقي ${Math.round(s * 1000) / 1000} ${u}`);
    }
    if (p.expiry) { const d = days(p.expiry); if (d < 0) w.push(`انتهت ${p.expiry}`); else if (d <= 30) w.push(`تنتهي ${p.expiry}`); }
    if (w.length) out.push(`  • ${p.name}: ${w.join("، ")}`);
  }
  return out;
}

const BAGHDAD = 3 * 3600e3;
const isoDay = ms => new Date(ms + BAGHDAD).toISOString().slice(0, 10);
// The shop's working day runs 2 AM to 2 AM Baghdad (it stays open past midnight); day reports and the day PDF use it.
const DAY_START = 2 * 3600e3;
const bizDay = ms => isoDay(ms - DAY_START);
const bizDayStart = day => Date.parse(day + "T00:00:00Z") - BAGHDAD + DAY_START;

// End-of-day report. The job runs at 02:00 Baghdad time, so between 2 AM and noon it reports the working day that just
// ended (2 AM to 2 AM); any other run reports the working day so far. Counts what was recorded that day (createdAt).
function reportDay(now) {
  const h = new Date(now.getTime() + BAGHDAD).getUTCHours();
  return bizDay(now.getTime() - (h >= 2 && h < 12 ? 24 * 3600e3 : 0));
}
function daySummary(customers, txns, settings, now, sales = [], products = [], shifts = [], stocktakes = []) {
  const day = reportDay(now);
  const next = isoDay(Date.parse(day + "T12:00:00Z") + 24 * 3600e3);
  const byId = new Map(customers.map(c => [c.id, c]));
  const sup = id => (byId.get(id) || {}).kind === "supplier";
  const done = txns.filter(t => t.createdAt && bizDay(Number(t.createdAt)) === day);
  const sum = (list, type, supplier) => list.filter(t => t.type === type && sup(t.customerId) === supplier)
    .reduce((a, t) => ({ n: a.n + 1, v: a.v + (Number(t.amount) || 0) }), { n: 0, v: 0 });
  const debt = sum(done, "debt", false), pay = sum(done, "pay", false);
  const buy = sum(done, "debt", true), paySup = sum(done, "pay", true);
  const newCust = customers.filter(c => c.kind !== "supplier" && c.createdAt && bizDay(Number(c.createdAt)) === day).length;

  const who = new Map();
  for (const t of done) { const k = t.by || "غير معروف"; who.set(k, (who.get(k) || 0) + 1); }
  const top = new Map();
  for (const t of done) if (t.type === "debt" && !sup(t.customerId)) top.set(t.customerId, (top.get(t.customerId) || 0) + Number(t.amount || 0));
  const topList = [...top].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, v]) => `  • ${(byId.get(id) || {}).name || "؟"}: ${fmt(v)}`);

  // Promises to pay that fall on the coming day, so the owner knows whom to expect or remind.
  const promised = customers.filter(c => c.promise && c.promise.date === next)
    .map(c => `  • ${c.name}${c.promise.amount ? ": " + fmt(c.promise.amount) : ""}`);

  const shop = settings.shopName || "ماركت الشهم";
  const lines = [`📊 ملخص يوم ${day}: ${shop}`, "من 2 الفجر لـ 2 الفجر", ""];
  const pos = salesSummary(sales, ms => bizDay(ms) === day);
  if (pos.n) {
    lines.push(salesLine(pos));
    if (profitLine(pos)) lines.push(profitLine(pos));
    if (pos.discount) lines.push(`🏷 خصومات: ${fmt(pos.discount)} د.ع`);
    if (pos.usd) lines.push(`💵 مدفوع بالدولار: $${pos.usd}`);
    if (pos.top.length) lines.push("أكثر المواد مبيعاً:", ...pos.top.map(([n, x]) => `  • ${n}: ${fmt(x.total)}`));
    lines.push("");
  }
  // Shifts closed that day (cashier Z reports): how the drawer counted against what it should hold.
  const closed = shifts.filter(x => x.status === "closed" && x.closedAt && bizDay(Number(x.closedAt)) === day).sort((a, b) => a.closedAt - b.closedAt);
  if (closed.length) {
    const dt = d => d === 0 ? "مضبوط ✅" : d > 0 ? `زايد ${fmt(d)}` : `ناقص ${fmt(-d)} ⚠️`;
    lines.push("🔒 الورديات:", ...closed.map(x => `  • ${x.openedBy || "؟"} ${hm(Number(x.openedAt))} إلى ${hm(Number(x.closedAt))}: مبيعات ${fmt((x.z && x.z.total) || 0)}، الدرج ${dt(Number(x.diff) || 0)}${x.noSale ? `، فتح الدرج بدون بيع ${x.noSale} مرة` : ""}`), "");
  }
  // Stocktakes saved that day: how many items were counted and what was missing, at purchase price.
  const takes = stocktakes.filter(x => x.at && bizDay(Number(x.at)) === day);
  if (takes.length) lines.push("📋 الجرد:", ...takes.map(x => `  • ${x.by || "؟"}: ${x.n || 0} مادة، ناقص ${x.short || 0}${x.shortValue ? ` (${fmt(x.shortValue)} د.ع)` : ""}، زايد ${x.extra || 0}`), "");
  if (!done.length && !newCust) lines.push("ما انسجلت أي حركة ديون بهذا اليوم.");
  else {
    lines.push(`🔴 ديون جديدة: ${fmt(debt.v)} د.ع (${debt.n} حركة)`);
    lines.push(`🟢 واصل: ${fmt(pay.v)} د.ع (${pay.n} حركة)`);
    const net = debt.v - pay.v;
    lines.push(`${net > 0 ? "📈" : "📉"} الصافي: ${net > 0 ? "زادت" : net < 0 ? "نقصت" : "ثابتة"} الديون ${net ? fmt(Math.abs(net)) + " د.ع" : ""}`.trim());
    if (newCust) lines.push(`👤 زبائن جدد: ${newCust}`);
    if (buy.n || paySup.n) lines.push(`🚚 الموردين: مشتريات ${fmt(buy.v)} · دفعات ${fmt(paySup.v)} د.ع`);
    if (topList.length) lines.push("", "أكثر الديون اليوم:", ...topList);
    if (who.size) lines.push("", "منو سجّل:", ...[...who].sort((a, b) => b[1] - a[1]).map(([k, v]) => `  • ${k}: ${v}`));
  }
  if (promised.length) lines.push("", `🤝 وعدوا يدفعون يوم ${next}:`, ...promised);
  const alerts = stockAlerts(products, isoDay(now.getTime()));
  if (alerts.length) lines.push("", "📦 تنبيهات المخزن:", ...alerts.slice(0, 15), ...(alerts.length > 15 ? [`  … و ${alerts.length - 15} غيرها (تبويب المواد بالكاشير)`] : []));
  return lines.join("\n");
}

// Baghdad wall-clock helpers (UTC+3, no DST).
const hm = ms => { const d = new Date(ms + BAGHDAD); let h = d.getUTCHours(); const ap = h < 12 ? "ص" : "م"; h = h % 12 || 12; return `${h}:${String(d.getUTCMinutes()).padStart(2, "0")} ${ap}`; };
const isSup = (byId, id) => (byId.get(id) || {}).kind === "supplier";

// One line per activity entry, worded like the app's activity log.
function actText(a) {
  const amt = a.amount ? ` ${fmt(a.amount)}` : "", c = a.customerName || "";
  const k = a.kind;
  switch (a.what) {
    case "debt": return a.sup ? (k === "add" ? `فاتورة شراء${amt} من ${c}` : k === "edit" ? `عدّل فاتورة ${c}${a.detail ? " (" + a.detail + ")" : ""}` : `حذف فاتورة${amt} من ${c}`)
      : (k === "add" ? `دين${amt} على ${c}` : k === "edit" ? `عدّل دين ${c}${a.detail ? " (" + a.detail + ")" : ""}` : `حذف دين${amt} من ${c}`);
    case "pay": return a.sup ? (k === "add" ? `دفعة${amt} للمورد ${c}` : k === "edit" ? `عدّل دفعة ${c}` : `حذف دفعة${amt} من ${c}`)
      : (k === "add" ? `تسديد${amt} من ${c}` : k === "edit" ? `عدّل تسديد ${c}${a.detail ? " (" + a.detail + ")" : ""}` : `حذف تسديد${amt} من ${c}`);
    case "customer": return k === "add" ? `حساب جديد: ${c}` : k === "edit" ? `عدّل حساب ${c}${a.detail ? " (" + a.detail + ")" : ""}` : `حذف حساب ${c}`;
    case "remind": return `تذكير واتساب إلى ${c}`;
    case "list": return k === "delete" ? `حذف صورة قائمة من المورد ${c}` : `صورة قائمة للمورد ${c}`;
    default: return a.detail || "";
  }
}
// Cashier log lines (items, shifts, the drawer, discounts, its settings) stay out of the periodic report; a credit sale still
// shows, since it adds a debt to the customer's account.
const cashierOnly = a => ["product", "shift", "drawer", "discount"].includes(a.what) || (a.source === "pos" && !["debt", "pay", "customer"].includes(a.what));
const ICON = { add: "➕", edit: "✏️", delete: "🗑", remind: "💬" };

// The periodic report covers five-hour slots of the working day (2 AM, 7 AM, noon, 5 PM, 10 PM Baghdad); the daily run
// at 2 AM covers the rest of the night. A scheduled run reports the slot that just closed, so a late run neither skips nor
// repeats entries; a manual run reports the last five hours.
const SLOT = 5 * 3600e3, SLOTS = 4;
function slotEnd(now, manual) {
  if (manual) return now.getTime();
  const day = bizDayStart(bizDay(now.getTime()));
  return day + Math.min(Math.floor((now.getTime() - day) / SLOT), SLOTS) * SLOT;
}

// Periodic report, debts app only (cashier sales come with the daily run).
// `customers` and `txns` need only cover today's transactions and the promised customers; `bal` holds those customers' balances.
function periodicReport(customers, txns, activity, settings, now, manual, bal) {
  const end = slotEnd(now, manual), start = end - SLOT;
  const byId = new Map(customers.map(c => [c.id, c]));
  const inWin = ms => ms >= start && ms < end;
  const acts = activity.filter(a => a.kind !== "login" && !cashierOnly(a) && inWin(Number(a.at) || 0)).sort((a, b) => a.at - b.at);
  const made = txns.filter(t => inWin(Number(t.createdAt) || 0));
  const sum = (type, sup) => made.filter(t => t.type === type && isSup(byId, t.customerId) === sup).reduce((a, t) => ({ n: a.n + 1, v: a.v + (Number(t.amount) || 0) }), { n: 0, v: 0 });
  const debt = sum("debt", false), pay = sum("pay", false), buy = sum("debt", true), paySup = sum("pay", true);
  const shop = settings.shopName || "ماركت الشهم";
  const lines = [`🕑 تحديث ${shop}: من ${hm(start)} إلى ${hm(end)}`, ""];
  if (!acts.length && !made.length) lines.push("ما صار شي بهالفترة.");
  else {
    if (debt.n) lines.push(`🔴 ديون: ${fmt(debt.v)} د.ع (${debt.n})`);
    if (pay.n) lines.push(`🟢 واصل: ${fmt(pay.v)} د.ع (${pay.n})`);
    if (buy.n || paySup.n) lines.push(`🚚 الموردين: مشتريات ${fmt(buy.v)} · دفعات ${fmt(paySup.v)}`);
    const edits = acts.filter(a => a.kind === "edit").length, dels = acts.filter(a => a.kind === "delete").length;
    if (edits || dels) lines.push(`⚠️ ${edits ? edits + " تعديل" : ""}${edits && dels ? " و " : ""}${dels ? dels + " حذف" : ""}`);
    lines.push("", "شنو صار:");
    const MAX = 40;
    for (const a of acts.slice(0, MAX)) lines.push(`${ICON[a.kind] || "•"} ${hm(a.at)} · ${actText(a)}${a.by ? " · " + a.by : ""}`);
    if (acts.length > MAX) lines.push(`… و ${acts.length - MAX} غيرها (كلها بالنسخة المرفقة)`);
  }
  // Still pending: promises due today (or overdue) that have not been paid yet.
  const today = isoDay(now.getTime());
  const waiting = customers.filter(c => c.kind !== "supplier" && c.promise && c.promise.date && c.promise.date <= today && (bal.get(c.id) || 0) > 0)
    .map(c => `  • ${c.name}${c.promise.amount ? ": " + fmt(c.promise.amount) : ""}${c.promise.date < today ? " (فات موعده)" : ""}`);
  if (waiting.length) lines.push("", "🤝 ما صار بعد: وعدوا يدفعون وما دفعوا", ...waiting.slice(0, 20), ...(waiting.length > 20 ? [`  … و ${waiting.length - 20} غيرهم`] : []));
  return { text: lines.join("\n").slice(0, 4000), changed: acts.length > 0 || made.length > 0, start, end, stamp: `${today}-${hm(end).replace(/[:\s]/g, "")}` };
}

// Two spreadsheets for the daily run, like the shop's old app sent: every customer who owes, and those who have not
// paid for LATE_DAYS days (same rule as the app's «متأخرين»: counted from the last payment, or the first debt if never paid).
const LATE_DAYS = 30;
function debtSheets(customers, txns, today) {
  const per = new Map();
  for (const t of txns) {
    const x = per.get(t.customerId) || { bal: 0, last: "", lastPay: "", firstDebt: "" };
    const amt = Number(t.amount) || 0, d = t.date || "";
    x.bal += t.type === "debt" ? amt : -amt;
    if (d > x.last) x.last = d;
    if (t.type === "pay") { if (d > x.lastPay) x.lastPay = d; }
    else if (d && (!x.firstDebt || d < x.firstDebt)) x.firstDebt = d;
    per.set(t.customerId, x);
  }
  const days = iso => Math.round((Date.parse(today + "T12:00:00Z") - Date.parse(iso + "T12:00:00Z")) / 864e5);
  const owing = customers.filter(c => c.kind !== "supplier" && ((per.get(c.id) || {}).bal || 0) > 0)
    .map(c => ({ c, ...per.get(c.id) })).sort((a, b) => b.bal - a.bal);
  const total = list => list.reduce((a, x) => a + x.bal, 0);
  const all = {
    name: "ديون الزبائن", widths: [6, 28, 16, 16, 14, 14],
    head: ["ت", "الاسم", "الهاتف", "الدين (د.ع)", "آخر حركة", "آخر تسديد"],
    rows: owing.map((x, i) => [i + 1, x.c.name || "؟", x.c.phone || "", x.bal, x.last, x.lastPay || "ما دافع"]),
    total: ["", `المجموع (${owing.length} زبون)`, "", total(owing), "", ""],
  };
  const lateList = owing.map(x => ({ ...x, from: x.lastPay || x.firstDebt })).filter(x => x.from && days(x.from) >= LATE_DAYS)
    .sort((a, b) => days(b.from) - days(a.from));
  const late = {
    name: "لم يسددوا منذ شهر", widths: [6, 28, 16, 16, 14, 12],
    head: ["ت", "الاسم", "الهاتف", "الدين (د.ع)", "آخر تسديد", "الأيام"],
    rows: lateList.map((x, i) => [i + 1, x.c.name || "؟", x.c.phone || "", x.bal, x.lastPay || "ما دافع من أول دين", days(x.from)]),
    total: ["", `المجموع (${lateList.length} زبون)`, "", total(lateList), "", ""],
  };
  return { all, late, owing: owing.length, lateCount: lateList.length, lateTotal: total(lateList) };
}

async function tg(method, body) {
  const isForm = body instanceof FormData;
  const r = await fetch(`${TG_URL}/bot${env("TELEGRAM_TOKEN")}/${method}`, { method: "POST", ...(isForm ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const j = await r.json();
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
}
async function sendFile(name, data, type, caption, quiet) {
  const form = new FormData();
  form.append("chat_id", env("TELEGRAM_CHAT_ID"));
  if (caption) form.append("caption", caption.slice(0, 1000));
  if (quiet) form.append("disable_notification", "true");
  form.append("document", new Blob([data], { type }), name);
  await tg("sendDocument", form);
}

// The periodic report reads only what it shows: today's transactions and activity, the customers they name, and the customers
// with a promise due (with their transactions, for the balance). The full backup file and the cashier sales come with the
// daily run, so a day of reports costs a few hundred reads instead of the whole database twelve times.
const MAX_PROMISES = 40;
async function periodic(token, book) {
  const now = new Date();
  const manual = process.env.MANUAL === "true";
  const end = slotEnd(now, manual);
  const dayStart = bizDayStart(bizDay(end - 1));
  const from = Math.min(end - SLOT, dayStart);
  const today = isoDay(now.getTime());
  const [txns, settings, activity, promised] = await Promise.all([
    book ? book.txns.filter(t => Number(t.createdAt) >= from) : readSince(token, "txns", "createdAt", from),
    readDoc(token, "settings/main"), readSince(token, "activity", "at", from),
    book ? book.customers.filter(c => c.promise && c.promise.date && c.promise.date <= today)
      : query(token, "customers", "promise.date", "LESS_THAN_OR_EQUAL", { stringValue: today }),
  ]);
  const due = promised.filter(c => c.kind !== "supplier").slice(0, MAX_PROMISES);
  const bal = new Map();
  let promiseTxns = 0;
  await Promise.all(due.map(async c => {
    const list = book ? book.txns.filter(t => t.customerId === c.id) : await query(token, "txns", "customerId", "EQUAL", { stringValue: c.id });
    promiseTxns += list.length;
    bal.set(c.id, list.reduce((a, t) => a + (t.type === "debt" ? 1 : -1) * (Number(t.amount) || 0), 0));
  }));
  const known = new Set(due.map(c => c.id));
  const named = [...new Set(txns.map(t => t.customerId).filter(id => id && !known.has(id)))];
  const customers = [...due, ...(book ? book.customers.filter(c => named.includes(c.id)) : await readIds(token, "customers", named))];
  const chat = env("TELEGRAM_CHAT_ID");
  const rep = periodicReport(customers, txns, activity, settings, now, manual, bal);
  // Quiet slots (usually at night) get a silent one-line message.
  await tg("sendMessage", { chat_id: chat, text: rep.text, ...(rep.changed ? {} : { disable_notification: true }) });
  if (rep.changed) {
    // The PDF grows through the working day: every transaction since 2 AM Baghdad, up to the end of this slot.
    const file = await windowPdf({ start: dayStart, end: rep.end, customers, txns, activity, settings, fmt, isoDay: bizDay, hm,
      subText: "كل حركات اليوم لحد هسه", timeText: `لحد ${hm(rep.end)}` });
    if (file) await sendFile(file.name, file.data, file.type, `📄 كل حركات اليوم ${bizDay(rep.end - 1)} لحد ${hm(rep.end)}`);
  }
  if (!manual && (end - dayStart === SLOT || end - dayStart === 2 * SLOT)) {
    const note = await startMissedBackup(dayStart, (end - dayStart) / SLOT).catch(e => (console.warn("Backup check failed:", e.message), null));
    if (note) await tg("sendMessage", { chat_id: chat, text: note });
  }
  const reads = txns.length + 1 + activity.length + promised.length + promiseTxns + customers.length - due.length;
  console.log(`Sent periodic report (${rep.changed ? "with" : "no"} changes): about ${reads} reads (${txns.length} transactions today, ${activity.length} activity, ${customers.length} customers, ${due.length} promises).`);
}

/* Health checks, so the reports never stop without anyone noticing:
   - daily run: the token the Cloudflare cron uses to start the 5-hour reports (DISPATCH_TOKEN) has expired or soon will,
     or no 5-hour report has run for a day (whatever broke on the way);
   - first 5-hour report of the day (7 AM): the 2 AM backup did not run (GitHub sometimes skips its schedule), so it starts it.
   A failed check never stops the backup or the report. */
const TOKEN_WARN_DAYS = 14;
const TOKEN_FIX = "الحل: سوّي توكن جديد (دليل الصيانة، القسم 8)، حطه بمكان DISPATCH_TOKEN، وشغّل AI worker.";
const gh = (path, token, init = {}) => fetch(`${GH_URL}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
  "User-Agent": "shahm-backup", "X-GitHub-Api-Version": "2022-11-28", ...(init.body ? { "Content-Type": "application/json" } : {}) } });
// "2026-12-01 10:00:00 UTC" or "2026-12-01 10:00:00 +0300" → ms, or NaN.
const ghTime = s => Date.parse(String(s).trim().replace(" ", "T").replace(/ UTC$/, "Z").replace(/ ([+-]\d{2})(\d{2})$/, "$1:$2"));
async function dispatchTokenWarning(now) {
  const tok = (process.env.DISPATCH_TOKEN || "").trim(), repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return null;
  if (!tok) return `⚠️ ماكو DISPATCH_TOKEN، فتقارير الـ5 ساعات ما تشتغل.\n${TOKEN_FIX}`;
  const r = await gh(`/repos/${repo}`, tok);
  if (r.status === 401) return `⚠️ توكن تقارير الـ5 ساعات (DISPATCH_TOKEN) انتهى أو انحذف، فالتقارير وقفت.\n${TOKEN_FIX}`;
  if (!r.ok) return null;
  const exp = r.headers.get("github-authentication-token-expiration");
  const at = exp ? ghTime(exp) : NaN;
  if (!Number.isFinite(at)) return null;
  const days = Math.ceil((at - now.getTime()) / 864e5);
  if (days > TOKEN_WARN_DAYS) return null;
  return `⏳ توكن تقارير الـ5 ساعات (DISPATCH_TOKEN) ينتهي ${days <= 0 ? "اليوم" : `بعد ${days} يوم`} (${isoDay(at)}). لما ينتهي، التقارير توقف.\n${TOKEN_FIX}`;
}
// Runs of this workflow started by `event` since `since` (ms), or null if GitHub can't be asked.
async function runsSince(event, since) {
  const tok = process.env.GH_TOKEN, repo = process.env.GITHUB_REPOSITORY;
  if (!tok || !repo) return null;
  const r = await gh(`/repos/${repo}/actions/workflows/backup.yml/runs?event=${event}&created=${encodeURIComponent(">=" + new Date(since).toISOString())}&per_page=1`, tok);
  if (!r.ok) { console.warn(`Run list failed: ${r.status}`); return null; }
  return (await r.json()).total_count;
}
async function dailyChecks(now) {
  const notes = [];
  const tokenNote = await dispatchTokenWarning(now).catch(e => (console.warn("Token check failed:", e.message), null));
  if (tokenNote) notes.push(tokenNote);
  // The cron starts four reports a day; none in 24 hours means the chain is broken somewhere (token, Cloudflare, GitHub).
  const n = await runsSince("workflow_dispatch", now.getTime() - 24 * 3600e3).catch(() => null);
  if (n === 0 && !tokenNote) notes.push("⚠️ تقارير الـ5 ساعات ما اشتغلت من 24 ساعة. شوف دليل الصيانة، القسم 8 (أغلب الأحيان DISPATCH_TOKEN، أو حساب Cloudflare).");
  return notes;
}
// The daily backup runs of today's working day (backup.yml names each run "Daily backup" or "Periodic report"), or null.
async function dailyRunsSince(since) {
  const tok = process.env.GH_TOKEN, repo = process.env.GITHUB_REPOSITORY;
  if (!tok || !repo) return null;
  const r = await gh(`/repos/${repo}/actions/workflows/backup.yml/runs?created=${encodeURIComponent(">=" + new Date(since).toISOString())}&per_page=50`, tok);
  if (!r.ok) { console.warn(`Run list failed: ${r.status}`); return null; }
  return ((await r.json()).workflow_runs || []).filter(x => /^daily/i.test(x.display_title || ""));
}
// 7 AM report: GitHub skipped the 2 AM run altogether → start it.
// Noon report (after the free read limit resets at 10 AM): the 2 AM run failed, usually that limit → start it again.
async function startMissedBackup(dayStart, slot) {
  const runs = await dailyRunsSince(dayStart - 30 * 60e3);
  if (!runs) return null;
  if (slot === 1 && runs.length) return null;
  if (slot === 2 && runs.some(x => x.conclusion === "success" || x.status !== "completed")) return null;
  const r = await gh(`/repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/backup.yml/dispatches`, process.env.GH_TOKEN,
    { method: "POST", body: JSON.stringify({ ref: "main", inputs: { mode: "daily" } }) });
  const what = runs.length ? "فشلت بالليل" : "ما اشتغلت (GitHub تخطاها)";
  return r.ok ? `ℹ️ النسخة الاحتياطية الليلية ${what}، فشغلتها هسه. توصلك بعد دقائق.`
    : `⚠️ النسخة الاحتياطية الليلية ${what}، وما گدرت أشغلها (${r.status}). شغّلها يدوياً: GitHub ← Actions ← Daily backup ← Run workflow.`;
}


// The same check number the app shows in Settings > backup (dataPrint in web/index.html): if both match, no account and no
// transaction differs between the app and this file. FNV-1a over every account and transaction, sorted by id.
function dataPrint(customers, txns) {
  let h = 0x811c9dc5;
  const mix = s => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } };
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const cs = [...customers].sort(byId), ts = [...txns].sort(byId);
  for (const c of cs) mix(c.id + "|" + (c.name || "") + "|" + (c.kind === "supplier" ? "supplier" : "customer") + "\n");
  let debt = 0, pay = 0;
  const bal = new Map();
  for (const t of ts) {
    mix(t.id + "|" + t.customerId + "|" + t.type + "|" + Number(t.amount) + "|" + (t.date || "") + "\n");
    if (t.type === "debt") debt += Number(t.amount); else pay += Number(t.amount);
    bal.set(t.customerId, (bal.get(t.customerId) || 0) + (t.type === "debt" ? 1 : -1) * Number(t.amount));
  }
  let owed = 0;
  for (const c of cs) if (c.kind !== "supplier") { const b = bal.get(c.id) || 0; if (b > 0) owed += b; }
  const hx = h.toString(16).padStart(8, "0").toUpperCase();
  return { code: hx.slice(0, 4) + "-" + hx.slice(4), customers: cs.length, txns: ts.length, debt, pay, owed };
}

/* The nightly run on most days: only the day's transactions (the free plan allows 50,000 reads a day, and the full backup
   reads every account and transaction ever recorded). The full backup file and the debt spreadsheets go out every Friday
   night, and any time with mode full or backup. */
const FULL_WEEKDAY = 5; // Friday, Baghdad time
async function dayOnly(token, now) {
  const day = reportDay(now), start = bizDayStart(day), end = start + 24 * 3600e3, next = isoDay(Date.parse(day + "T12:00:00Z") + 24 * 3600e3);
  const opt = p => p.catch(e => (console.warn("Skipping:", e.message), []));
  const [all, settings, activity, promised, fresh, sales, shifts, stocktakes] = await Promise.all([
    readSince(token, "txns", "createdAt", start), readDoc(token, "settings/main"), readSince(token, "activity", "at", start),
    query(token, "customers", "promise.date", "EQUAL", { stringValue: next }), readSince(token, "customers", "createdAt", start),
    opt(readSince(token, "sales", "at", start)), opt(readSince(token, "shifts", "closedAt", start)), opt(readSince(token, "stocktakes", "at", start)),
  ]);
  const txns = all.filter(t => Number(t.createdAt) < end);
  const known = new Map([...promised, ...fresh].map(c => [c.id, c]));
  const customers = [...known.values(), ...await readIds(token, "customers", [...new Set(txns.map(t => t.customerId).filter(id => id && !known.has(id)))])];
  const chat = env("TELEGRAM_CHAT_ID");
  await tg("sendMessage", { chat_id: chat, text: (daySummary(customers, txns, settings, now, sales, [], shifts, stocktakes)
    + "\n\n💾 النسخة الاحتياطية الكاملة وملفات الإكسل توصلك كل جمعة الساعة 2 بالليل.").slice(0, 4000) });
  const file = await dayPdf({ day, customers, txns, activity, settings, fmt, isoDay: bizDay, hm });
  if (file) await sendFile(file.name, file.data, file.type, `📄 كل حركات يوم ${day}`);
  const notes = await dailyChecks(now);
  if (notes.length) await tg("sendMessage", { chat_id: chat, text: notes.join("\n\n") });
  const reads = all.length + 1 + activity.length + promised.length + fresh.length + sales.length + shifts.length + stocktakes.length + customers.length - known.size;
  console.log(`Sent the day's transactions only: about ${reads} reads (${txns.length} transactions, ${activity.length} activity, ${customers.length} customers).`);
}

async function main() {
  const mode = (process.env.MODE || "daily").trim();
  const token = await signIn();
  const book = await d1Book(token);
  if (mode === "periodic") return periodic(token, book);
  const friday = new Date(Date.now() + BAGHDAD).getUTCDay() === FULL_WEEKDAY;
  if (mode === "daily" && !friday && !book) return dayOnly(token, new Date());
  // With the book in D1 the backup file goes out every night with every account and transaction (they cost no Firestore
  // reads). The activity log and the cashier's records still come from Firestore: only the day's on most nights, all of
  // them on Fridays and with mode full or backup.
  const light = mode === "daily" && !friday, from = bizDayStart(reportDay(new Date()));
  const opt = p => p.catch(e => (console.warn("Skipping:", e.message), []));
  const part = (coll, field) => light ? opt(readSince(token, coll, field, from)) : readOptional(token, coll);
  const [customers, txns, activity, settings, sales, products, shifts, stocktakes, productCosts, saleCosts] = await Promise.all([
    book ? book.customers : readAll(token, "customers"), book ? book.txns : readAll(token, "txns"),
    light ? readSince(token, "activity", "at", from) : readAll(token, "activity"), readDoc(token, "settings/main"),
    part("sales", "at"), readOptional(token, "products"), part("shifts", "closedAt"), part("stocktakes", "at"),
    // Purchase prices live apart from the items (only the manager reads them in the cashier).
    readOptional(token, "productCosts"), part("saleCosts", "at"),
  ]);
  const now = new Date();
  // Files are named after the working day they close (the 2 AM run closes yesterday's day).
  const day = reportDay(now);
  const shop = settings.shopName || "ماركت الشهم";
  const slug = shop.replace(/\s+/g, "-");
  const backup = { app: "shahm-debts", version: 3, exportedAt: now.toISOString(), source: "daily-telegram", settings, customers, txns, accounts: [], activity, products, sales, shifts, stocktakes, productCosts, saleCosts };
  const backupJson = JSON.stringify(backup);
  const chat = env("TELEGRAM_CHAT_ID");
  // Read the file back before sending it: same accounts, same transactions, same check number.
  const print = dataPrint(customers, txns), back = JSON.parse(backupJson), again = dataPrint(back.customers, back.txns);
  if (again.code !== print.code || back.customers.length !== customers.length || back.txns.length !== txns.length)
    throw new Error("ملف النسخة ما طابق البيانات بعد قراءته. ما انرسل.");

  const bal = new Map();
  for (const t of txns) bal.set(t.customerId, (bal.get(t.customerId) || 0) + (t.type === "debt" ? t.amount : -t.amount));
  let owed = 0, owing = 0;
  for (const c of customers) if (c.kind !== "supplier") { const b = bal.get(c.id) || 0; if (b > 0) { owed += b; owing++; } }
  const caption = [
    `💾 نسخة احتياطية يومية: ${shop}`,
    `📅 ${day}`,
    `👥 ${customers.length} حساب · ${txns.length} حركة`,
    `💰 مجموع الديون: ${fmt(owed)} د.ع (${owing} زبون)`,
    `🔐 بصمة البيانات: ${print.code} (ديون مسجلة ${fmt(print.debt)} · تسديدات ${fmt(print.pay)})`,
    `✓ الملف انقرأ بعد الحفظ وطابق: نفس الحسابات والحركات`,
    `🗄️ المصدر: ${book ? "قاعدة Cloudflare" : "Firebase"}${light ? " · سجل النشاط ومبيعات الكاشير لليوم بس (الكاملة كل جمعة)" : ""}`,
    `للاستعادة: الإعدادات ← النسخ الاحتياطي ← اختيار ملف النسخة`,
  ].join("\n");
  const name = mode === "backup" ? `نسخة-ديون-${slug}-${isoDay(now.getTime())}-قبل-التحديث.json` : `نسخة-ديون-${slug}-${day}.json`;
  await sendFile(name, backupJson, "application/json", mode === "backup" ? caption.replace("💾 نسخة احتياطية يومية", "💾 نسخة احتياطية قبل تحديث البرنامج") : caption);
  console.log(`Sent backup: ${customers.length} accounts, ${txns.length} transactions, ${activity.length} activity entries.`);
  // A backup on request (before an update): the file only, no day reports.
  if (mode === "backup") return;

  await tg("sendMessage", { chat_id: chat, text: daySummary(customers, txns, settings, now, sales, products, shifts, stocktakes).slice(0, 4000) });
  console.log("Sent end-of-day summary.");

  // Every transaction of the reported day in one PDF (CSV if no browser is available to print it).
  const rDay = day;
  const file = await dayPdf({ day: rDay, customers, txns, activity, settings, fmt, isoDay: bizDay, hm });
  if (file) { await sendFile(file.name, file.data, file.type, `📄 كل حركات يوم ${rDay}`); console.log("Sent day file:", file.type); }

  const sh = debtSheets(customers, txns, isoDay(now.getTime()));
  await sendFile(`ديون-الزبائن-${day}.xlsx`, xlsx(sh.all), XLSX_TYPE, `📗 ${day} - ديون الزبائن (${sh.owing} زبون)`);
  await sendFile(`لم-يسددوا-منذ-شهر-${day}.xlsx`, xlsx(sh.late), XLSX_TYPE, `📕 ${day} - الزبائن اللي ما سددوا من شهر: ${sh.lateCount} زبون، ${fmt(sh.lateTotal)} د.ع`);
  console.log(`Sent spreadsheets: ${sh.owing} owing, ${sh.lateCount} late.`);

  const notes = await dailyChecks(now);
  if (notes.length) { await tg("sendMessage", { chat_id: chat, text: notes.join("\n\n") }); console.log("Sent health notes:", notes.length); }
}

main().catch(async e => {
  console.error(e.message);
  // Tell the owner on Telegram too, so a broken backup does not go unnoticed.
  const tok = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (tok && chat) {
    try { await fetch(`${TG_URL}/bot${tok}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text: (process.env.MODE === "periodic" ? "⚠️ فشل تقرير الـ5 ساعات: " : "⚠️ فشلت النسخة الاحتياطية اليومية: ") + e.message
      + (process.env.MODE !== "periodic" && /quota/i.test(e.message) ? "\nخلص حد القراءة المجاني لليوم. تنعاد وحدها ويّا تقرير الساعة 12 الظهر، بعد ما يتجدد الحد." : "") }) }); } catch {}
  }
  process.exit(1);
});
