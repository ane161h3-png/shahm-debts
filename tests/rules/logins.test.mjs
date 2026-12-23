// firestore.rules: logins/{number} (the login e-mail a moved phone number leads to) and settings/gate, the server's account.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, deleteDoc } from "firebase/firestore";

let env;
const PH = "07701234567", FREE = "07709999999", OLD = "07708888888";
before(async () => { env = await initializeTestEnvironment({ projectId: "shahm-test-logins", firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") } }); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "settings/owner"), { uid: "own" });
    await setDoc(doc(db, "users/w1"), { id: "w1", name: "عامل", role: "editor", status: "active" });
    await setDoc(doc(db, "logins/" + PH), { email: "real@example.com", uid: "u1", at: 1 });
  });
});
const as = (uid, email = uid + "@shahm-debts.app") => env.authenticatedContext(uid, { email }).firestore();
const out = () => env.unauthenticatedContext().firestore();
const close = () => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), "settings/gate"), { uid: "gate", at: 1 }));

test("before the gate account a number can be looked up as before", async () => {
  await assertSucceeds(getDoc(doc(out(), "logins/" + PH)));
});
test("with it, only the server and the account itself read whose e-mail a number leads to", async () => {
  await close();
  await assertFails(getDoc(doc(out(), "logins/" + PH)));
  await assertFails(getDoc(doc(as("u2"), "logins/" + PH)));
  await assertFails(getDoc(doc(as("own"), "logins/" + PH)));
  await assertSucceeds(getDoc(doc(as("u1"), "logins/" + PH)));
  await assertSucceeds(getDoc(doc(as("gate"), "logins/" + PH)));
  await assertSucceeds(getDoc(doc(out(), "logins/" + FREE)));
});
test("moving a number still works, and another account's stays its own", async () => {
  await close();
  const u2 = as("u2");
  await assertSucceeds(setDoc(doc(u2, "logins/" + OLD), { email: "u2@shahm-debts.app", uid: "u2", at: 2 }));
  await assertSucceeds(deleteDoc(doc(u2, "logins/" + OLD)));
  await assertFails(setDoc(doc(u2, "logins/" + PH), { email: "u2@shahm-debts.app", uid: "u2", at: 2 }));
  await assertFails(deleteDoc(doc(as("gate"), "logins/" + PH)));
});
test("only the main book's owner names the gate account", async () => {
  const v = { uid: "x", at: 1 };
  await assertFails(setDoc(doc(as("w1"), "settings/gate"), v));
  await assertFails(setDoc(doc(as("u1"), "settings/gate"), v));
  await assertSucceeds(setDoc(doc(as("own"), "settings/gate"), v));
});
