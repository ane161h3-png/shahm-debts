// firestore.rules: the smart communication centre. Circulars (notice) only from the manager, price alerts only from whoever
// manages the items, everyone reacts / acknowledges under their own uid only; item discount approvals are decided by the
// manager and spent once by the sale that uses them; shortages and tasks.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, collection, getDocs, query, where, writeBatch } from "firebase/firestore";

let env;
const NOW = Date.now(), DAY = new Date().toISOString().slice(0, 10);
const POS = "@pos.shahm-debts.app";
const perms = (o = {}) => ({ sell: true, chat: true, shortages: true, ...o });
const msg = (id, by, byName, extra = {}) => ({ id, by, byName, at: NOW, type: "text", text: "هلا", ...extra });
const iap = (id, by, extra = {}) => ({ id, pid: "p1", name: "شاي", unit: "حبة", n: 1, qty: 2, origPrice: 1000, askPrice: 800, note: "زبون دائم", byId: by, byName: "علي", status: "pending", at: NOW, ...extra });
const sale = (id, by, price, extra = {}) => ({ id, no: "1", at: NOW, date: DAY, items: [{ pid: "p1", name: "شاي", qty: 2, price, total: price * 2 }], subtotal: price * 2, discount: 0, total: price * 2, cash: price * 2, debt: 0, by: "علي", byId: by, status: "done", ...extra });

before(async () => {
  env = await initializeTestEnvironment({ projectId: "shahm-test-smart", firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "settings/owner"), { uid: "own" });
    await setDoc(doc(db, "posStaff/boss"), { id: "boss", name: "المدير", role: "owner", status: "active", perms: {} });
    await setDoc(doc(db, "posStaff/ali"), { id: "ali", name: "علي", role: "staff", status: "active", perms: perms() });
    await setDoc(doc(db, "posStaff/omar"), { id: "omar", name: "عمر", role: "staff", status: "active", perms: perms() });
    await setDoc(doc(db, "posStaff/mgr"), { id: "mgr", name: "مسؤول", role: "staff", status: "active", perms: perms({ items: true, chat: false }) });
    await setDoc(doc(db, "products/p1"), { id: "p1", name: "شاي", price: 1000, stock: 10 });
    await setDoc(doc(db, "chat/notice/msgs/n1"), msg("n1", "boss", "المدير", { type: "notice", text: "عرض اليوم" }));
    await setDoc(doc(db, "chat/team/msgs/t1"), msg("t1", "omar", "عمر"));
    await setDoc(doc(db, "itemApprovals/i1"), iap("i1", "ali"));
    await setDoc(doc(db, "itemApprovals/i2"), iap("i2", "ali", { status: "approved", approvedPrice: 850, expiresAt: NOW + 3600e3, decidedById: "boss" }));
    await setDoc(doc(db, "itemApprovals/i3"), iap("i3", "ali", { status: "approved", approvedPrice: 850, expiresAt: NOW - 1000, decidedById: "boss" }));
    await setDoc(doc(db, "shops/shopA"), { status: "active", pos: true, until: NOW + 30 * 864e5, name: "محل" });
    await setDoc(doc(db, "shops/shopA/posStaff/sboss"), { id: "sboss", name: "صاحب", role: "owner", status: "active", perms: {} });
    await setDoc(doc(db, "shops/shopA/posStaff/sali"), { id: "sali", name: "سالم", role: "staff", status: "active", perms: perms() });
  });
});
const pos = uid => env.authenticatedContext(uid, { email: uid + POS }).firestore();
const as = uid => env.authenticatedContext(uid).firestore();

test("circulars: only the manager posts; each worker marks only their own «تم الاطلاع», once", async () => {
  await assertFails(setDoc(doc(pos("ali"), "chat/notice/msgs/n2"), msg("n2", "ali", "علي", { type: "notice" })));
  await assertSucceeds(setDoc(doc(pos("boss"), "chat/notice/msgs/n3"), msg("n3", "boss", "المدير", { type: "notice" })));
  await assertSucceeds(setDoc(doc(as("own"), "chat/notice/msgs/n4"), msg("n4", "own", "صاحب الدفتر", { type: "notice" })));
  await assertFails(setDoc(doc(pos("boss"), "chat/notice/msgs/n5"), msg("n5", "boss", "المدير", { type: "text" })));
  const a = pos("ali");
  await assertSucceeds(getDocs(collection(a, "chat/notice/msgs")));
  await assertSucceeds(updateDoc(doc(a, "chat/notice/msgs/n1"), { "acks.ali": NOW }));
  await assertFails(updateDoc(doc(a, "chat/notice/msgs/n1"), { "acks.ali": NOW + 5 }));
  await assertFails(updateDoc(doc(a, "chat/notice/msgs/n1"), { "acks.omar": NOW }));
  await assertFails(updateDoc(doc(a, "chat/notice/msgs/n1"), { text: "غيرته" }));
  await assertFails(updateDoc(doc(a, "chat/team/msgs/t1"), { "acks.ali": NOW }));
});

test("price alerts: whoever manages the items posts them, even without the chat perm; sellers read and acknowledge", async () => {
  const alert = (id, by, name) => msg(id, by, name, { type: "price_alert", text: "", alert: { pid: "p1", name: "شاي", from: 1000, to: 1250 } });
  await assertSucceeds(setDoc(doc(pos("mgr"), "chat/alerts/msgs/a1"), alert("a1", "mgr", "مسؤول")));
  await assertSucceeds(setDoc(doc(pos("boss"), "chat/alerts/msgs/a2"), alert("a2", "boss", "المدير")));
  await assertFails(setDoc(doc(pos("ali"), "chat/alerts/msgs/a3"), alert("a3", "ali", "علي")));
  await assertFails(setDoc(doc(pos("mgr"), "chat/alerts/msgs/a4"), { ...alert("a4", "mgr", "مسؤول"), type: "text" }));
  await assertSucceeds(getDocs(collection(pos("ali"), "chat/alerts/msgs")));
  await assertSucceeds(getDocs(collection(pos("mgr"), "chat/alerts/msgs")));
  await assertSucceeds(updateDoc(doc(pos("ali"), "chat/alerts/msgs/a1"), { "acks.ali": NOW }));
});

test("reactions, replies and read marks", async () => {
  const a = pos("ali");
  await assertSucceeds(setDoc(doc(a, "chat/team/msgs/r1"), msg("r1", "ali", "علي", { replyTo: { id: "t1", byName: "عمر", snip: "هلا" } })));
  await assertFails(setDoc(doc(a, "chat/team/msgs/r2"), msg("r2", "ali", "علي", { reacts: { omar: "👍" } })));
  await assertSucceeds(updateDoc(doc(a, "chat/team/msgs/t1"), { "reacts.ali": "👍" }));
  await assertFails(updateDoc(doc(a, "chat/team/msgs/t1"), { "reacts.omar": "👍" }));
  await assertSucceeds(updateDoc(doc(a, "chat/team/msgs/t1"), { "reacts.ali": deleteField() }));
  await assertSucceeds(setDoc(doc(a, "chatReads/ali"), { rooms: { team: NOW } }));
  await assertFails(getDoc(doc(pos("omar"), "chatReads/ali")));
  await assertSucceeds(getDoc(doc(pos("boss"), "chatReads/ali")));
  await assertSucceeds(getDoc(doc(a, "chatReads/boss")));
  await assertFails(setDoc(doc(pos("omar"), "chatReads/ali"), { rooms: {} }));
  await assertSucceeds(setDoc(doc(a, "chat/ali/msgs/pc"), msg("pc", "ali", "علي", { type: "product", product: { pid: "p1" } })));
});

test("item discount: the worker asks, only the manager decides, and the worker cancels only a pending one", async () => {
  const a = pos("ali"), b = pos("boss");
  await assertSucceeds(setDoc(doc(a, "itemApprovals/i9"), iap("i9", "ali")));
  await assertFails(setDoc(doc(a, "itemApprovals/i8"), iap("i8", "omar")));
  await assertFails(setDoc(doc(a, "itemApprovals/i7"), iap("i7", "ali", { status: "approved" })));
  await assertFails(setDoc(doc(a, "itemApprovals/i6"), iap("i6", "ali", { cost: 700 })));
  await assertFails(updateDoc(doc(a, "itemApprovals/i1"), { status: "approved", approvedPrice: 1, decidedById: "ali", expiresAt: NOW + 1000 }));
  await assertFails(updateDoc(doc(b, "itemApprovals/i1"), { status: "approved", approvedPrice: 850, decidedById: "boss", expiresAt: NOW + 3 * 864e5 }));
  await assertSucceeds(updateDoc(doc(b, "itemApprovals/i1"), { status: "approved", approvedPrice: 850, decidedById: "boss", decidedBy: "المدير", decidedAt: NOW, expiresAt: NOW + 7200e3 }));
  await assertSucceeds(updateDoc(doc(a, "itemApprovals/i9"), { status: "cancelled" }));
});

test("item discount is spent once, by the sale that uses it, at no less than the approved price", async () => {
  const a = pos("ali");
  const sell = (sid, price, aid, i = 0) => { const bt = writeBatch(a);
    bt.set(doc(a, "sales/" + sid), sale(sid, "ali", price, { iaps: [{ id: aid, i }] }));
    bt.update(doc(a, "itemApprovals/" + aid), { status: "used", saleId: sid, usedAt: NOW }); return bt.commit(); };
  await assertFails(sell("s1", 800, "i2"));          // below the approved 850
  await assertFails(sell("s2", 850, "i3"));          // expired
  await assertFails(sell("s3", 850, "i2", 1));       // no such line
  await assertFails(updateDoc(doc(a, "itemApprovals/i2"), { status: "used", saleId: "nosale", usedAt: NOW }));  // no sale with it
  await assertSucceeds(sell("s4", 850, "i2"));
  await assertFails(sell("s5", 850, "i2"));          // already used
  await assertFails(setDoc(doc(a, "sales/s6"), sale("s6", "ali", 850, { iaps: [{ id: "i2", i: 0 }] })));
});

test("shortages: a worker reports, files it under a store and marks it bought; the rest stays as reported", async () => {
  const a = pos("ali"), sh = { id: "x1", name: "حليب نيدو", text: "سأل عنه زبون", byId: "ali", byName: "علي", at: NOW, status: "new" };
  await assertSucceeds(setDoc(doc(a, "shortages/x1"), sh));
  await assertSucceeds(setDoc(doc(a, "shortages/x3"), { ...sh, id: "x3", sup: "hamoodi" }));
  await assertFails(setDoc(doc(a, "shortages/x4"), { ...sh, id: "x4", sup: "x".repeat(61) }));
  await assertFails(setDoc(doc(a, "shortages/x2"), { ...sh, id: "x2", status: "ordered" }));
  await assertSucceeds(updateDoc(doc(a, "shortages/x1"), { sup: "aed", statusBy: "علي", statusAt: NOW }));
  await assertSucceeds(updateDoc(doc(pos("omar"), "shortages/x3"), { status: "stocked", statusBy: "عمر", statusAt: NOW }));
  await assertFails(updateDoc(doc(a, "shortages/x1"), { name: "غيرتها" }));
  await assertFails(updateDoc(doc(a, "shortages/x1"), { byId: "omar" }));
  await assertFails(updateDoc(doc(a, "shortages/x1"), { status: "lost" }));
  await assertSucceeds(updateDoc(doc(pos("boss"), "shortages/x1"), { status: "ordered", statusBy: "المدير", statusAt: NOW }));
  await assertFails(updateDoc(doc(pos("boss"), "shortages/x1"), { status: "lost" }));
  await assertFails(deleteDoc(doc(a, "shortages/x1")));
  await assertSucceeds(getDocs(collection(pos("omar"), "shortages")));
});

test("shortages: without the perm, or frozen, a worker can't touch them", async () => {
  await env.withSecurityRulesDisabled(async c => { const db = c.firestore();
    await setDoc(doc(db, "posStaff/noper"), { id: "noper", name: "بدون", role: "staff", status: "active", perms: { sell: true } });
    await setDoc(doc(db, "posStaff/froz"), { id: "froz", name: "موقوف", role: "staff", status: "disabled", perms: perms() });
    await setDoc(doc(db, "shortages/y1"), { id: "y1", name: "شاي", byId: "ali", byName: "علي", at: NOW, status: "new" }); });
  for (const u of ["noper", "froz"]) {
    await assertFails(updateDoc(doc(pos(u), "shortages/y1"), { status: "stocked", statusBy: "x", statusAt: NOW }));
    await assertFails(setDoc(doc(pos(u), "shortages/y2"), { id: "y2", name: "شاي", byId: u, byName: "x", at: NOW, status: "new" }));
  }
});

test("tasks: for one person, who ticks it off", async () => {
  const b = pos("boss"), tk = { id: "k1", text: "رتب رف الشاي", to: "ali", toName: "علي", byId: "boss", byName: "المدير", at: NOW, done: false };
  await assertSucceeds(setDoc(doc(b, "tasks/k1"), tk));
  await assertSucceeds(getDocs(query(collection(pos("ali"), "tasks"), where("to", "==", "ali"))));
  await assertFails(getDocs(query(collection(pos("omar"), "tasks"), where("to", "==", "ali"))));
  await assertFails(updateDoc(doc(pos("omar"), "tasks/k1"), { done: true }));
  await assertSucceeds(updateDoc(doc(pos("ali"), "tasks/k1"), { done: true, doneAt: NOW, doneBy: "علي" }));
  await assertFails(updateDoc(doc(pos("ali"), "tasks/k1"), { text: "غيرتها" }));
});

test("a shop has its own rooms, approvals and shortages", async () => {
  const s = pos("sali");
  await assertSucceeds(getDocs(collection(s, "shops/shopA/chat/notice/msgs")));
  await assertFails(setDoc(doc(s, "shops/shopA/chat/notice/msgs/n1"), msg("n1", "sali", "سالم", { type: "notice" })));
  await assertSucceeds(setDoc(doc(pos("sboss"), "shops/shopA/chat/notice/msgs/n2"), msg("n2", "sboss", "صاحب", { type: "notice" })));
  await assertSucceeds(setDoc(doc(s, "shops/shopA/itemApprovals/i1"), iap("i1", "sali")));
  await assertSucceeds(setDoc(doc(s, "shops/shopA/shortages/x1"), { id: "x1", name: "شاي", byId: "sali", byName: "سالم", at: NOW, status: "new", sup: "m1" }));
  await assertSucceeds(updateDoc(doc(s, "shops/shopA/shortages/x1"), { status: "stocked", statusBy: "سالم", statusAt: NOW }));
  await assertFails(getDocs(collection(pos("ali"), "shops/shopA/chat/notice/msgs")));
  await assertFails(getDocs(collection(s, "chat/notice/msgs")));
});
