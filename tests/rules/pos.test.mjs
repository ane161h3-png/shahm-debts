// firestore.rules: cashier accounts (@pos.shahm-debts.app, profile posStaff/{uid}) never reach the debt book, work in the
// cashier by their perms, stop the moment they are frozen; debt-book accounts open the cashier only while legacyLogin allows.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs } from "firebase/firestore";

let env;
const NOW = Date.now(), DAY = new Date().toISOString().slice(0, 10);
const POS = "@pos.shahm-debts.app";
const perms = (o = {}) => ({ sell: true, debt: true, items: false, void: false, ...o });
const sale = (id, by, extra = {}) => ({ id, no: "1", at: NOW, date: DAY, items: [{ pid: "p1", name: "شاي", qty: 1, price: 1000, total: 1000 }], subtotal: 1000, discount: 0, total: 1000, cash: 1000, debt: 0, by: "x", byId: by, status: "done", ...extra });

before(async () => {
  env = await initializeTestEnvironment({ projectId: "shahm-test-pos", firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "settings/owner"), { uid: "own" });
    await setDoc(doc(db, "settings/main"), { lockCode: { salt: "s", hash: "h" } });
    await setDoc(doc(db, "users/ed"), { status: "active", role: "editor", name: "ed" });
    await setDoc(doc(db, "customers/c1"), { id: "c1", name: "زبون" });
    await setDoc(doc(db, "txns/t1"), { id: "t1", customerId: "c1", type: "debt", amount: 5000, date: DAY });
    await setDoc(doc(db, "products/p1"), { id: "p1", name: "شاي", price: 1000, stock: 10 });
    await setDoc(doc(db, "posStaff/boss"), { id: "boss", name: "المدير", role: "owner", status: "active", perms: {} });
    await setDoc(doc(db, "posStaff/ali"), { id: "ali", name: "علي", role: "staff", status: "active", perms: perms() });
    await setDoc(doc(db, "posStaff/frozen"), { id: "frozen", name: "ميت", role: "staff", status: "disabled", perms: perms() });
    await setDoc(doc(db, "shops/shopA"), { status: "active", pos: true, until: NOW + 30 * 864e5, name: "محل" });
    await setDoc(doc(db, "shops/shopA/customers/c1"), { id: "c1", name: "زبون" });
    await setDoc(doc(db, "shops/shopA/posStaff/sali"), { id: "sali", name: "سالم", role: "staff", status: "active", perms: perms() });
    await setDoc(doc(db, "shops/shopA/products/p1"), { id: "p1", name: "شاي", price: 1000, stock: 10 });
  });
});
const pos = uid => env.authenticatedContext(uid, { email: uid + POS }).firestore();
const as = uid => env.authenticatedContext(uid).firestore();

test("cashier account can't read or write the debt book", async () => {
  for (const uid of ["ali", "boss"]) {
    const db = pos(uid);
    await assertFails(getDoc(doc(db, "customers/c1")));
    await assertFails(getDocs(collection(db, "customers")));
    await assertFails(getDoc(doc(db, "txns/t1")));
    await assertFails(setDoc(doc(db, "txns/t9"), { id: "t9", customerId: "c1", type: "debt", amount: 1 }));
    await assertFails(setDoc(doc(db, "customers/c9"), { id: "c9", name: "x" }));
    await assertFails(getDoc(doc(db, "settings/main")));
    await assertFails(getDocs(collection(db, "activity")));
    await assertFails(getDocs(collection(db, "users")));
    await assertFails(setDoc(doc(db, "users/" + uid), { id: uid, name: "x", username: "x", role: "viewer", status: "pending", createdAt: 1 }));
  }
  await assertFails(getDoc(doc(pos("sali"), "shops/shopA/customers/c1")));
});

test("cashier worker sells under their own uid and reads the cashier", async () => {
  const db = pos("ali");
  await assertSucceeds(getDoc(doc(db, "products/p1")));
  await assertSucceeds(getDoc(doc(db, "settings/pos")));
  await assertSucceeds(setDoc(doc(db, "sales/s1"), sale("s1", "ali")));
  // A worker's invoice must add up: no hidden discount, no credit above the total, no empty or negative invoice.
  await assertFails(setDoc(doc(db, "sales/t1"), sale("t1", "ali", { total: 500 })));
  await assertFails(setDoc(doc(db, "sales/t2"), sale("t2", "ali", { cash: 0, debt: 5000 })));
  await assertFails(setDoc(doc(db, "sales/t3"), sale("t3", "ali", { cash: -1000 })));
  await assertFails(setDoc(doc(db, "sales/t4"), sale("t4", "ali", { items: [] })));
  await assertFails(setDoc(doc(db, "sales/t5"), sale("t5", "ali", { subtotal: -1000, total: -1000 })));
  await assertFails(setDoc(doc(db, "sales/t6"), sale("t6", "ali", { discount: -500, total: 1500 })));
  await assertSucceeds(setDoc(doc(db, "sales/t7"), sale("t7", "ali", { cash: 400, debt: 600 })));
  await assertFails(setDoc(doc(db, "sales/s2"), sale("s2", "boss")));
  await assertSucceeds(updateDoc(doc(db, "products/p1"), { stock: 9 }));
  await assertFails(updateDoc(doc(db, "products/p1"), { price: 1 }));
  await assertSucceeds(updateDoc(doc(db, "sales/s1"), { debtStatus: "sent" }));
  await assertFails(updateDoc(doc(db, "sales/s1"), { total: 1 }));
  await assertFails(deleteDoc(doc(db, "sales/s1")));
  await assertSucceeds(setDoc(doc(db, "activity/a1"), { id: "a1", at: NOW, kind: "edit", what: "stock", by: "علي", source: "pos" }));
  await assertFails(setDoc(doc(db, "activity/a2"), { id: "a2", at: NOW, kind: "edit", what: "stock", by: "المدير", source: "pos" }));
});

test("perms: no sell, no sale; items perm edits items", async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "posStaff/ali"), { id: "ali", name: "علي", role: "staff", status: "active", perms: perms({ sell: false, items: true }) }));
  const db = pos("ali");
  await assertFails(setDoc(doc(db, "sales/s1"), sale("s1", "ali")));
  await assertSucceeds(updateDoc(doc(db, "products/p1"), { price: 1500 }));
});

test("frozen account is refused everywhere at once, but reads its own profile", async () => {
  const db = pos("frozen");
  await assertFails(getDoc(doc(db, "products/p1")));
  await assertFails(setDoc(doc(db, "sales/s1"), sale("s1", "frozen")));
  await assertSucceeds(getDoc(doc(db, "posStaff/frozen")));
});

test("manager manages workers and settings/pos; a worker can't", async () => {
  await assertSucceeds(getDocs(collection(pos("boss"), "posStaff")));
  await assertSucceeds(updateDoc(doc(pos("boss"), "posStaff/ali"), { status: "disabled" }));
  await assertSucceeds(setDoc(doc(pos("boss"), "settings/pos"), { legacyLogin: false }, { merge: true }));
  await assertFails(getDocs(collection(pos("ali"), "posStaff")));
  await assertFails(getDoc(doc(pos("ali"), "posStaff/boss")));
  await assertFails(updateDoc(doc(pos("ali"), "posStaff/ali"), { role: "owner" }));
  await assertFails(setDoc(doc(pos("ali"), "settings/pos"), { legacyLogin: true }, { merge: true }));
  // A self-made @pos. account with no profile gets nothing.
  await assertFails(getDoc(doc(pos("stranger"), "products/p1")));
});

test("debt-book accounts: unchanged on the debt book, cashier only while legacyLogin allows", async () => {
  await assertSucceeds(getDoc(doc(as("ed"), "customers/c1")));
  await assertSucceeds(getDoc(doc(as("ed"), "products/p1")));
  await assertSucceeds(setDoc(doc(as("ed"), "sales/s1"), sale("s1", "ed")));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "settings/pos"), { legacyLogin: false }));
  await assertFails(getDoc(doc(as("ed"), "products/p1")));
  await assertFails(setDoc(doc(as("ed"), "sales/s2"), sale("s2", "ed")));
  await assertSucceeds(getDoc(doc(as("ed"), "customers/c1")));
  await assertSucceeds(getDoc(doc(as("own"), "products/p1")));
  await assertSucceeds(getDoc(doc(as("own"), "posStaff/ali")));
});

test("shop cashier accounts work in their shop only", async () => {
  const db = pos("sali");
  await assertSucceeds(getDoc(doc(db, "shops/shopA/products/p1")));
  await assertSucceeds(setDoc(doc(db, "shops/shopA/sales/s1"), sale("s1", "sali")));
  await assertFails(setDoc(doc(db, "shops/shopA/sales/s2"), sale("s2", "sali", { total: 1 })));
  await assertFails(getDoc(doc(db, "products/p1")));
  await assertFails(getDoc(doc(pos("ali"), "shops/shopA/products/p1")));
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "shops/shopA"), { pos: false }));
  await assertFails(getDoc(doc(db, "shops/shopA/products/p1")));
});
