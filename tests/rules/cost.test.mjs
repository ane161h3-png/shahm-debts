// firestore.rules: purchase prices live in productCosts / saleCosts, readable by the manager and a cashier account with
// perms.cost only; an item never gets a cost back inside it, and receipts / stocktakes stay with whoever manages the items.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, collection, getDocs, writeBatch } from "firebase/firestore";

let env;
const NOW = Date.now(), DAY = new Date().toISOString().slice(0, 10);
const POS = "@pos.shahm-debts.app";
const perms = (o = {}) => ({ sell: true, debt: true, items: false, ...o });
const sale = (id, by) => ({ id, no: "1", at: NOW, date: DAY, items: [{ pid: "p1", name: "شاي", qty: 1, price: 1000, total: 1000 }], subtotal: 1000, discount: 0, total: 1000, cash: 1000, debt: 0, by: "x", byId: by, status: "done" });

before(async () => {
  env = await initializeTestEnvironment({ projectId: "shahm-test-cost", firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "settings/owner"), { uid: "own" });
    await setDoc(doc(db, "products/p1"), { id: "p1", name: "شاي", price: 1000, stock: 10 });
    await setDoc(doc(db, "products/old"), { id: "old", name: "قديم", price: 1000, cost: 700 });
    await setDoc(doc(db, "productCosts/p1"), { cost: 750, at: NOW, by: "المدير" });
    await setDoc(doc(db, "saleCosts/s0"), { id: "s0", date: DAY, at: NOW, c: [750] });
    await setDoc(doc(db, "receipts/r1"), { id: "r1", cost: 7500 });
    await setDoc(doc(db, "stocktakes/k1"), { id: "k1", items: [{ pid: "p1", cost: 750 }] });
    await setDoc(doc(db, "posStaff/boss"), { id: "boss", name: "المدير", role: "owner", status: "active", perms: {} });
    await setDoc(doc(db, "posStaff/ali"), { id: "ali", name: "علي", role: "staff", status: "active", perms: perms() });
    await setDoc(doc(db, "posStaff/mgr"), { id: "mgr", name: "مسؤول", role: "staff", status: "active", perms: perms({ items: true }) });
    await setDoc(doc(db, "posStaff/acc"), { id: "acc", name: "محاسب", role: "staff", status: "active", perms: perms({ items: true, cost: true }) });
    await setDoc(doc(db, "shops/shopA"), { status: "active", pos: true, until: NOW + 30 * 864e5, name: "محل" });
    await setDoc(doc(db, "shops/shopA/productCosts/p1"), { cost: 750, at: NOW, by: "x" });
    await setDoc(doc(db, "shops/shopA/products/p1"), { id: "p1", name: "شاي", price: 1000 });
    await setDoc(doc(db, "shops/shopA/posStaff/sali"), { id: "sali", name: "سالم", role: "staff", status: "active", perms: perms({ items: true }) });
    await setDoc(doc(db, "shops/shopA/posStaff/sboss"), { id: "sboss", name: "مدير", role: "owner", status: "active", perms: {} });
  });
});
const pos = uid => env.authenticatedContext(uid, { email: uid + POS }).firestore();
const as = uid => env.authenticatedContext(uid).firestore();

test("a worker never reads a purchase price, even one who manages the items", async () => {
  for (const uid of ["ali", "mgr"]) {
    const db = pos(uid);
    await assertFails(getDoc(doc(db, "productCosts/p1")));
    await assertFails(getDocs(collection(db, "productCosts")));
    await assertFails(getDoc(doc(db, "saleCosts/s0")));
    await assertFails(setDoc(doc(db, "productCosts/p1"), { cost: 1, at: NOW, by: "x" }));
  }
  await assertFails(getDoc(doc(pos("sali"), "shops/shopA/productCosts/p1")));
});

test("the manager, the book's owner and a worker with perms.cost read and write them", async () => {
  for (const db of [pos("boss"), as("own"), pos("acc")]) {
    await assertSucceeds(getDoc(doc(db, "productCosts/p1")));
    await assertSucceeds(getDocs(collection(db, "saleCosts")));
    await assertSucceeds(setDoc(doc(db, "productCosts/p1"), { cost: 800, at: NOW, by: "x" }, { merge: true }));
  }
  await assertFails(setDoc(doc(pos("boss"), "productCosts/p1"), { cost: -1, at: NOW, by: "x" }));
  await assertFails(setDoc(doc(pos("boss"), "productCosts/p1"), { cost: 1, at: NOW, by: "x", price: 5 }));
  await assertSucceeds(getDoc(doc(pos("sboss"), "shops/shopA/productCosts/p1")));
});

test("a sale's line costs go in with the sale, from an allowed device only", async () => {
  const ok = pos("acc"), b = writeBatch(ok);
  b.set(doc(ok, "sales/s1"), sale("s1", "acc"));
  b.set(doc(ok, "saleCosts/s1"), { id: "s1", date: DAY, at: NOW, c: [750] });
  await assertSucceeds(b.commit());
  await assertFails(setDoc(doc(pos("ali"), "saleCosts/s2"), { id: "s2", date: DAY, at: NOW, c: [1] }));
  await assertFails(updateDoc(doc(ok, "saleCosts/s1"), { c: [1] }));
});

test("an item can't get a cost back inside it; the old one can only be kept or dropped", async () => {
  const db = pos("acc");
  await assertFails(updateDoc(doc(db, "products/p1"), { cost: 500 }));
  await assertFails(setDoc(doc(db, "products/p9"), { id: "p9", name: "x", price: 1, cost: 1 }));
  await assertSucceeds(updateDoc(doc(db, "products/old"), { price: 1100 }));
  await assertFails(updateDoc(doc(db, "products/old"), { cost: 1 }));
  await assertSucceeds(updateDoc(doc(db, "products/old"), { cost: deleteField() }));
  await assertSucceeds(deleteDoc(doc(db, "products/p1")));
  await assertFails(updateDoc(doc(pos("sali"), "shops/shopA/products/p1"), { cost: 1 }));
  await assertSucceeds(updateDoc(doc(pos("sali"), "shops/shopA/products/p1"), { price: 1200 }));
});

test("receipts and stocktakes: whoever manages the items, not the sellers", async () => {
  await assertFails(getDoc(doc(pos("ali"), "receipts/r1")));
  await assertFails(getDoc(doc(pos("ali"), "stocktakes/k1")));
  await assertSucceeds(getDoc(doc(pos("mgr"), "receipts/r1")));
  await assertSucceeds(getDoc(doc(pos("boss"), "stocktakes/k1")));
});
