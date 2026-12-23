// firestore.rules: the cashier sold on its own. A cashier account signs a shop up (shops/{its uid}, kind 'pos', 14-day trial,
// its own owner profile, in one write), activates it with a one-time code from this app's owner (posCodes), and the debt book's
// owner can be kept out of the cashier (settings/pos.ownerAccess == false).
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, writeBatch } from "firebase/firestore";

let env;
const NOW = Date.now(), DAY = 864e5, POS = "@pos.shahm-debts.app";
before(async () => {
  env = await initializeTestEnvironment({ projectId: "shahm-test-posshop", firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "settings/owner"), { uid: "own" });
    await setDoc(doc(db, "products/p1"), { id: "p1", name: "شاي", price: 1000, stock: 10 });
    await setDoc(doc(db, "posStaff/boss"), { id: "boss", name: "المدير", role: "owner", status: "active", perms: {} });
    await setDoc(doc(db, "posCodes/CODE30DAYS0001"), { id: "CODE30DAYS0001", days: 30, used: false, at: NOW });
    await setDoc(doc(db, "posCodes/CODE30DAYS0002"), { id: "CODE30DAYS0002", days: 30, used: false, at: NOW });
    // A shop whose trial ended yesterday, with its manager.
    await setDoc(doc(db, "shops/old"), { id: "old", owner: "old", kind: "pos", name: "محل قديم", ownerName: "أبو علي", phone: "07700000000", username: "abuali", status: "active", trial: true, until: NOW - DAY, pos: true, book: false, createdAt: NOW - 15 * DAY });
    await setDoc(doc(db, "shops/old/posStaff/old"), { id: "old", name: "أبو علي", username: "abuali", role: "owner", status: "active", perms: {} });
    await setDoc(doc(db, "shops/old/posStaff/w1"), { id: "w1", name: "عامل", username: "w1", role: "staff", status: "active", perms: { sell: true } });
    await setDoc(doc(db, "shops/old/products/p1"), { id: "p1", name: "شاي", price: 1000, stock: 10 });
  });
});
const pos = uid => env.authenticatedContext(uid, { email: uid + POS }).firestore();
const as = uid => env.authenticatedContext(uid).firestore();
const shopDoc = (uid, o = {}) => ({ id: uid, owner: uid, kind: "pos", name: "ماركت النور", ownerName: "حسن", phone: "07711111111", username: "hasan", status: "active", trial: true, until: NOW + 14 * DAY, pos: true, book: false, createdAt: NOW, ...o });
const ownerProf = (uid, o = {}) => ({ id: uid, name: "حسن", username: "hasan", role: "owner", status: "active", perms: {}, createdAt: NOW, by: "", ...o });
function signup(db, uid, shop = {}, prof = {}) {
  const b = writeBatch(db);
  b.set(doc(db, "shops/" + uid), shopDoc(uid, shop));
  b.set(doc(db, `shops/${uid}/posStaff/${uid}`), ownerProf(uid, prof));
  return b.commit();
}

test("a cashier account signs its own shop up, with a trial of at most 14 days", async () => {
  await assertSucceeds(signup(pos("n1"), "n1"));
  const db = pos("n1");
  await assertSucceeds(getDoc(doc(db, "shops/n1")));
  await assertSucceeds(setDoc(doc(db, "shops/n1/products/p1"), { id: "p1", name: "شاي", price: 500 }));
});

test("sign-up can't stretch the trial, skip the owner profile, or take another uid", async () => {
  await assertFails(signup(pos("n2"), "n2", { until: NOW + 40 * DAY }));
  await assertFails(signup(pos("n2"), "n2", { trial: false }));
  await assertFails(signup(pos("n2"), "n2", { book: true }));
  await assertFails(signup(pos("n2"), "n2", { kind: "book" }));
  await assertFails(signup(pos("n2"), "n2", {}, { role: "staff" }));
  await assertFails(setDoc(doc(pos("n2"), "shops/n2"), shopDoc("n2")));
  await assertFails(signup(pos("n2"), "n3"));
  // A debt-book account can't make a cashier-only shop this way.
  await assertFails(signup(as("n4"), "n4"));
  // Nor can a cashier account add itself as owner of an existing shop.
  await assertFails(setDoc(doc(pos("old2"), "shops/old/posStaff/old2"), ownerProf("old2")));
});

test("after the trial the shop is closed, but its manager can still read it and activate it", async () => {
  const db = pos("old");
  await assertFails(getDoc(doc(db, "shops/old/products/p1")));
  await assertSucceeds(getDoc(doc(db, "shops/old")));
  await assertSucceeds(getDoc(doc(db, "posCodes/CODE30DAYS0001")));
  await assertFails(getDocs(collection(db, "posCodes")));
  const b = writeBatch(db), until = NOW + 30 * DAY;
  b.update(doc(db, "shops/old"), { until, trial: false, code: "CODE30DAYS0001", paidAt: NOW });
  b.update(doc(db, "posCodes/CODE30DAYS0001"), { used: true, shop: "old", usedAt: NOW });
  await assertSucceeds(b.commit());
  await assertSucceeds(getDoc(doc(db, "shops/old/products/p1")));
});

test("a code opens one shop once, for exactly its days, and only by that shop's manager", async () => {
  const redeem = (db, code, until, shop = "old") => { const b = writeBatch(db);
    b.update(doc(db, "shops/" + shop), { until, trial: false, code, paidAt: NOW });
    b.update(doc(db, "posCodes/" + code), { used: true, shop, usedAt: NOW }); return b.commit(); };
  await assertFails(redeem(pos("old"), "CODE30DAYS0001", NOW + 90 * DAY));
  await assertFails(redeem(pos("w1"), "CODE30DAYS0001", NOW + 30 * DAY));
  await assertFails(redeem(pos("old"), "NOSUCHCODE0000", NOW + 30 * DAY));
  // Shop alone, without marking the code.
  const o = pos("old"), b = writeBatch(o); b.update(doc(o, "shops/old"), { until: NOW + 30 * DAY, trial: false, code: "CODE30DAYS0001", paidAt: NOW });
  await assertFails(b.commit());
  await assertSucceeds(redeem(pos("old"), "CODE30DAYS0001", NOW + 30 * DAY));
  // Used: can't be used again. A second code adds on top of the time still left.
  await assertFails(redeem(pos("old"), "CODE30DAYS0001", NOW + 60 * DAY));
  await assertSucceeds(redeem(pos("old"), "CODE30DAYS0002", NOW + 60 * DAY));
});

test("only this app's owner makes and reads codes", async () => {
  await assertSucceeds(setDoc(doc(as("own"), "posCodes/ABCDEFGHJKLM"), { id: "ABCDEFGHJKLM", days: 30, used: false, at: NOW }));
  await assertFails(setDoc(doc(as("own"), "posCodes/SHORT"), { id: "SHORT", days: 30, used: false, at: NOW }));
  await assertFails(setDoc(doc(pos("old"), "posCodes/ABCDEFGHJKLN"), { id: "ABCDEFGHJKLN", days: 30, used: false, at: NOW }));
  await assertSucceeds(getDocs(collection(as("own"), "posCodes")));
  await assertFails(getDoc(doc(as("ed"), "posCodes/CODE30DAYS0001")));
});

test("the manager edits the shop's name, never its dates or status", async () => {
  await assertSucceeds(signup(pos("n5"), "n5"));
  const db = pos("n5");
  await assertSucceeds(updateDoc(doc(db, "shops/n5"), { name: "ماركت النور 2", phone: "07722222222" }));
  await assertFails(updateDoc(doc(db, "shops/n5"), { until: NOW + 400 * DAY }));
  await assertFails(updateDoc(doc(db, "shops/n5"), { status: "active", trial: false }));
});

test("ownerAccess off keeps the debt book's owner out of the cashier, and they can turn it back on", async () => {
  await assertSucceeds(getDoc(doc(as("own"), "products/p1")));
  await assertSucceeds(setDoc(doc(pos("boss"), "settings/pos"), { ownerAccess: false }, { merge: true }));
  await assertFails(getDoc(doc(as("own"), "products/p1")));
  await assertFails(getDoc(doc(as("own"), "posStaff/boss")));
  await assertSucceeds(getDoc(doc(pos("boss"), "products/p1")));
  await assertSucceeds(setDoc(doc(as("own"), "settings/pos"), { ownerAccess: true }, { merge: true }));
  await assertSucceeds(getDoc(doc(as("own"), "products/p1")));
});

// The server's gate account (settings/gate, worker/src/gate.js): once it exists only it opens cashier-only shops.
const gate = () => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), "settings/gate"), { uid: "gate", at: NOW }));
test("with the gate account, only it opens a trial shop, within the same limits", async () => {
  await gate();
  await assertFails(signup(pos("n5"), "n5"));
  await assertFails(signup(as("n5"), "n5"));
  const g = as("gate");
  await assertFails(signup(g, "n5", { until: NOW + 40 * DAY }));
  await assertFails(signup(g, "n5", { status: "pending" }));
  await assertFails(signup(g, "n5", {}, { role: "staff" }));
  await assertSucceeds(signup(g, "n5"));
  // The shop's manager then works in it as before; the gate account has no other business there.
  await assertSucceeds(setDoc(doc(pos("n5"), "shops/n5/products/p1"), { id: "p1", name: "شاي", price: 500 }));
  await assertFails(getDoc(doc(g, "shops/n5/products/p1")));
  await assertFails(updateDoc(doc(g, "shops/n5"), { until: NOW + 90 * DAY }));
  await assertFails(setDoc(doc(g, "shops/old/posStaff/x"), ownerProf("x")));
});
