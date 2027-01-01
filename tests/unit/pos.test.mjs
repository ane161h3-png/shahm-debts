// worker/src/pos.js pure parts: perms, logins, Firestore values and the account-lock rules the bridge applies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPerms, can, validUser, validPin, isPosEmail, pinHash, sameStr, enc, dec, decDoc, lockOf, balanceOf, lockHash, setW, DEFAULT_PERMS } from "../../worker/src/pos.js";

test("perms: only known keys, booleans, defaults for the rest", () => {
  const p = cleanPerms({ sell: false, items: true, admin: true, debt: "yes" });
  assert.equal(p.sell, false); assert.equal(p.items, true); assert.equal(p.debt, DEFAULT_PERMS.debt);
  assert.ok(!("admin" in p));
  assert.ok(can({ boss: true, perms: {} }, "void"));
  assert.ok(!can({ boss: false, perms: { void: false } }, "void"));
  assert.ok(!can(null, "sell"));
});

test("usernames, PINs and cashier e-mails", () => {
  for (const u of ["ali", "ali_2", "a.b.c"]) assert.ok(validUser(u), u);
  for (const u of ["al", "Ali", "علي", "a b", "x".repeat(31), 5]) assert.ok(!validUser(u), String(u));
  assert.ok(validPin("1234")); assert.ok(!validPin("123")); assert.ok(!validPin(1234));
  assert.ok(isPosEmail("abc@pos.shahm-debts.app")); assert.ok(isPosEmail("ABC@POS.SHAHM-DEBTS.APP"));
  assert.ok(!isPosEmail("admin@shahm-debts.app")); assert.ok(!isPosEmail("x@pos.shahm-debts.app.evil.com"));
});

test("PIN hash is salted and compared in full", async () => {
  const a = await pinHash("1234", "s1", 1000), b = await pinHash("1234", "s2", 1000);
  assert.equal(a.length, 64); assert.notEqual(a, b);
  assert.ok(sameStr(a, await pinHash("1234", "s1", 1000)));
  assert.ok(!sameStr(a, b)); assert.ok(!sameStr(a, a.slice(1)));
});

test("unlock code hashed like the apps' lockHash (Arabic digits too)", async () => {
  assert.equal(await lockHash("١٢٣٤", "salt"), await lockHash(" 1234 ", "salt"));
});

test("Firestore values round trip", () => {
  const o = { s: "x", n: 5, f: 1.5, b: true, z: null, a: [1, "y"], m: { k: { q: 2 } } };
  assert.deepEqual(decDoc({ fields: enc(o).mapValue.fields }), o);
  assert.equal(dec({ integerValue: "7" }), 7);
  const w = setW({ FIREBASE_PROJECT: "p" }, "customers/c1", { lockNow: null, lockReset: "2026-12-01" }, { merge: true, stamp: true });
  assert.deepEqual(Object.keys(w.update.fields), ["lockReset"]);
  assert.deepEqual(w.updateMask.fieldPaths, ["`lockNow`", "`lockReset`"]);
  assert.equal(w.updateTransforms[0].fieldPath, "_u");
});

const d = (date, amount, type = "debt", extra = {}) => ({ date, amount, type, createdAt: Date.parse(date + "T10:00:00Z"), ...extra });
test("locks: days, limit, manual, month, and opened accounts", () => {
  const today = "2026-12-20";
  // Owes since Dec 1, 10 days allowed: locked.
  assert.equal(lockOf({ lockDays: 10 }, { id: "c" }, [d("2026-12-01", 5000)], today).locked, true);
  assert.equal(lockOf({ lockDays: 30 }, { id: "c" }, [d("2026-12-01", 5000)], today).locked, false);
  // Paid off in full: no lock.
  assert.equal(lockOf({ lockDays: 10 }, { id: "c" }, [d("2026-12-01", 5000), d("2026-12-02", 5000, "pay")], today), null);
  // Over the limit.
  const L = lockOf({}, { id: "c", limit: 10000 }, [d("2026-12-18", 8000), d("2026-12-19", 4000)], today);
  assert.equal(L.locked, true); assert.equal(L.limit, true);
  // Opened after the debt that went over: open.
  assert.equal(lockOf({}, { id: "c", limit: 10000, lockReset: "2026-12-19", lockResetAt: Date.parse("2026-12-19T12:00:00Z") }, [d("2026-12-18", 8000), d("2026-12-19", 4000)], today), null);
  // Locked by hand until opened.
  assert.equal(lockOf({}, { id: "c", lockNow: "2026-12-10" }, [], today).manual, true);
  // Month start lock: owes from last month after the 5th.
  const M = lockOf({ lockMonth: 5 }, { id: "c" }, [d("2026-11-20", 3000)], today);
  assert.equal(M.month, true); assert.equal(M.owe, 3000);
  // Suppliers and «بدون قفل» customers never lock.
  assert.equal(lockOf({ lockDays: 1 }, { id: "s", kind: "supplier" }, [d("2026-12-01", 5000)], today), null);
  assert.equal(lockOf({ lockDays: 1 }, { id: "c", noLock: true }, [d("2026-12-01", 5000)], today), null);
  assert.equal(balanceOf([d("2026-12-01", 5000), d("2026-12-02", 1500, "pay")]), 3500);
});

test("cashier-only shops: sign-up shape, reserved names, phones, open or closed", async () => {
  const { shopDocs, reservedUser, cleanPhone, shopOpen, TRIAL_DAYS } = await import("../../worker/src/pos.js");
  const now = 1_800_000_000_000, [s, p] = shopDocs({ FIREBASE_PROJECT: "p" }, "u1", { shop: "ماركت", name: "حسن", phone: "0770", username: "hasan" }, now);
  const f = decDoc({ fields: s.update.fields }), g = decDoc({ fields: p.update.fields });
  assert.ok(s.update.name.endsWith("/documents/shops/u1")); assert.ok(p.update.name.endsWith("/documents/shops/u1/posStaff/u1"));
  assert.equal(f.kind, "pos"); assert.equal(f.book, false); assert.equal(f.trial, true); assert.equal(f.until, now + TRIAL_DAYS * 864e5);
  assert.equal(TRIAL_DAYS, 14); assert.equal(g.role, "owner"); assert.equal(g.status, "active");
  for (const u of ["admin", "admin2", "shahm", "pos.x", "support_1"]) assert.ok(reservedUser(u), u);
  for (const u of ["hasan", "administrator", "alnoor"]) assert.ok(!reservedUser(u), u);
  assert.equal(cleanPhone("٠٧٧٠ ١٢٣-٤٥٦٧"), "07701234567");
  assert.ok(shopOpen({ status: "active", pos: true, until: now + 1 }, now));
  assert.ok(shopOpen({ status: "active", pos: true }, now));
  assert.ok(!shopOpen({ status: "active", pos: true, until: now }, now));
  assert.ok(!shopOpen({ status: "disabled", pos: true }, now));
  assert.ok(!shopOpen({ status: "active", pos: false }, now));
  assert.ok(!shopOpen(null, now));
});

test("phone notifications: text built from the saved message", async () => {
  const { posPushMsg } = await import("../../worker/src/pos.js");
  const b = posPushMsg("alerts", { id: "m1", type: "price_board", byName: "علي", alert: { date: "2026-12-06", n: 4, off: ["موز"], items: [{ name: "طماطة", to: 1250 }, { name: "خيار", to: 1000 }, { name: "تفاح", to: 2000 }, { name: "ليمون", to: 1500 }] } });
  assert.match(b.title, /أسعار الخضرة والفواكه/); assert.match(b.body, /تغيّر سعر 4 مادة/); assert.match(b.body, /طماطة 1,250/); assert.match(b.body, /1 غير متوفرة/);
  assert.equal(b.tag, "pos-board-2026-12-06"); assert.equal(b.url, "./#board");
  const p = posPushMsg("alerts", { id: "m2", type: "price_alert", alert: { kind: "price", items: [{ name: "زيت", from: 2250, to: 2500 }] } });
  assert.match(p.body, /زيت: 2,250 ← 2,500/);
  assert.match(posPushMsg("alerts", { id: "m3", type: "price_alert", alert: { kind: "rate", rate: { from: 1500, to: 1520 } } }).body, /1,500 ← 1,520/);
  assert.equal(posPushMsg("alerts", { id: "m4", type: "price_alert", alert: { kind: "new", items: [{ name: "x" }] } }), null);
  assert.equal(posPushMsg("alerts", { id: "m5", type: "text", text: "hi" }), null);
  const n = posPushMsg("notice", { id: "m6", type: "notice", byName: "المدير", text: "  الدوام   باچر ٨ الصبح " });
  assert.match(n.title, /تعميم من المدير/); assert.equal(n.body, "الدوام باچر ٨ الصبح"); assert.equal(n.url, "./#chat=notice");
});

test("new shortages ring the manager as one notification", async () => {
  const { posShortMsg } = await import("../../worker/src/pos.js");
  const one = posShortMsg("كرار", [{ id: "a", name: "سكر", text: "2 كيس" }]);
  assert.match(one.title, /نقص جديد من كرار/); assert.equal(one.body, "سكر (2 كيس)"); assert.equal(one.url, "./#short");
  const many = posShortMsg("كرار", ["سكر", "زيت", "شاي", "رز", "ملح"].map((name, i) => ({ id: "x" + i, name, qty: i })));
  assert.match(many.title, /5 نواقص جديدة/); assert.match(many.body, /زيت \(1\)/); assert.match(many.body, /و1 غيرها/);
});

test("cashier and bridge passwords are sealed at rest, opened back, and old clear ones sealed once", async () => {
  const { sealPw, openPw, sealOld } = await import("../../worker/src/pos.js");
  const env = { BK_SECRET: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=" };
  const s = await sealPw(env, "pw-123");
  assert.ok(s.startsWith("e1:")); assert.ok(!s.includes("pw-123"));
  assert.notEqual(s, await sealPw(env, "pw-123"));        // a fresh IV each time
  assert.equal(await sealPw(env, s), s);                   // sealing twice changes nothing
  assert.equal(await openPw(env, s), "pw-123");
  assert.equal(await openPw(env, "clear"), "clear");      // from before sealing
  assert.equal(await sealPw({}, "pw"), "pw");             // no key: as before
  await assert.rejects(openPw({ BK_SECRET: "MTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTE=" }, s));
  // sealOld: only rows still in the clear, and only if they still hold that value.
  const rows = { pos_creds: [{ k: "u1", v: "a" }, { k: "u2", v: "e1:x" }], pos_sys: [{ k: "main", v: "b" }], pos_links: [] };
  const done = [];
  const DB = {
    prepare: sql => ({
      all: async () => ({ results: rows[sql.match(/FROM (\w+)/)[1]].filter(r => !r.v.startsWith("e1:")) }),
      bind: (...a) => ({ sql, a }),
    }),
    batch: async st => { done.push(...st); return []; },
  };
  assert.equal(await sealOld({ ...env, DB }), 2);
  assert.equal(done.length, 2);
  assert.match(done[0].sql, /UPDATE pos_creds SET fpw = \? WHERE uid = \? AND fpw = \?/);
  assert.equal(await openPw(env, done[0].a[0]), "a"); assert.deepEqual(done[0].a.slice(1), ["u1", "a"]);
  assert.equal(await openPw(env, done[1].a[0]), "b");
  assert.equal(await sealOld({ DB }), 0);                 // no key: nothing touched
});

test("wrong PINs lock the login longer each time in a row", async () => {
  const { lockFor, LOCKS, waitText } = await import("../../worker/src/pos.js");
  assert.equal(lockFor(1), 5 * 60e3);
  assert.equal(lockFor(2), 30 * 60e3);
  assert.equal(lockFor(3), 2 * 3600e3);
  assert.equal(lockFor(4), 6 * 3600e3);
  assert.equal(lockFor(40), LOCKS[LOCKS.length - 1]);
  assert.equal(lockFor(0), 5 * 60e3);
  assert.equal(waitText(5 * 60e3), "5 دقيقة");
  assert.equal(waitText(2 * 3600e3), "2 ساعة");
  assert.equal(waitText(1000), "1 دقيقة");
});

test("the shop's day runs 2 AM to 2 AM Baghdad", async () => {
  const { baghdadDay } = await import("../../worker/src/pos.js");
  assert.equal(baghdadDay(Date.parse("2026-12-27T00:30:00+03:00")), "2026-12-26");
  assert.equal(baghdadDay(Date.parse("2026-12-27T01:59:00+03:00")), "2026-12-26");
  assert.equal(baghdadDay(Date.parse("2026-12-27T02:00:00+03:00")), "2026-12-27");
});
