// firestore.rules: the cashier's internal chat. The team room is open to every active worker with the chat perm; a
// private room (id = the worker's uid) only to that worker and the manager; price answers and approvals only the manager.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs } from "firebase/firestore";

let env;
const NOW = Date.now();
const POS = "@pos.shahm-debts.app";
const perms = (o = {}) => ({ sell: true, chat: true, ...o });
const msg = (id, by, byName, extra = {}) => ({ id, by, byName, byRole: "staff", at: NOW, type: "text", text: "هلا", ...extra });
const IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

before(async () => {
  env = await initializeTestEnvironment({ projectId: "shahm-test-chat", firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") } });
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
    await setDoc(doc(db, "posStaff/mute"), { id: "mute", name: "ساكت", role: "staff", status: "active", perms: perms({ chat: false }) });
    await setDoc(doc(db, "posStaff/frozen"), { id: "frozen", name: "ميت", role: "staff", status: "disabled", perms: perms() });
    await setDoc(doc(db, "chat/ali/msgs/m0"), msg("m0", "ali", "علي"));
    await setDoc(doc(db, "chat/ali/msgs/q1"), msg("q1", "ali", "علي", { type: "price", price: { name: "بسكت", code: "" } }));
    await setDoc(doc(db, "chat/ali/msgs/a1"), msg("a1", "ali", "علي", { type: "approval", approval: { kind: "discount", amount: 500, status: "pending" } }));
    await setDoc(doc(db, "chatFiles/f1"), { id: "f1", room: "ali", by: "ali", at: NOW, kind: "image", data: IMG });
    await setDoc(doc(db, "shops/shopA"), { status: "active", pos: true, until: NOW + 30 * 864e5, name: "محل" });
    await setDoc(doc(db, "shops/shopA/posStaff/sboss"), { id: "sboss", name: "صاحب", role: "owner", status: "active", perms: {} });
    await setDoc(doc(db, "shops/shopA/posStaff/sali"), { id: "sali", name: "سالم", role: "staff", status: "active", perms: perms() });
    await setDoc(doc(db, "shops/shopA/chat/sali/msgs/m0"), msg("m0", "sali", "سالم"));
  });
});
const pos = uid => env.authenticatedContext(uid, { email: uid + POS }).firestore();
const as = uid => env.authenticatedContext(uid).firestore();

test("team room: workers with the chat perm talk under their own name", async () => {
  const db = pos("ali");
  await assertSucceeds(getDocs(collection(db, "chat/team/msgs")));
  await assertSucceeds(setDoc(doc(db, "chat/team/msgs/t1"), msg("t1", "ali", "علي")));
  await assertFails(setDoc(doc(db, "chat/team/msgs/t2"), msg("t2", "ali", "المدير")));
  await assertFails(setDoc(doc(db, "chat/team/msgs/t3"), msg("t3", "omar", "عمر")));
  await assertFails(setDoc(doc(db, "chat/team/msgs/t4"), msg("t5", "ali", "علي")));
  await assertFails(setDoc(doc(db, "chat/team/msgs/t6"), msg("t6", "ali", "علي", { type: "html" })));
  await assertFails(setDoc(doc(db, "chat/team/msgs/t7"), msg("t7", "ali", "علي", { text: "x".repeat(2001) })));
  await assertFails(setDoc(doc(db, "chat/team/msgs/t8"), msg("t8", "ali", "علي", { at: NOW + 3600e3 })));
  await assertFails(updateDoc(doc(db, "chat/team/msgs/t1"), { text: "غيرته" }));
  await assertFails(deleteDoc(doc(db, "chat/team/msgs/t1")));
  await assertSucceeds(deleteDoc(doc(pos("boss"), "chat/team/msgs/t1")));
});

test("without the chat perm, frozen, or a debt-book account: no posting", async () => {
  await assertFails(setDoc(doc(pos("mute"), "chat/team/msgs/x1"), msg("x1", "mute", "ساكت")));
  await assertFails(getDocs(collection(pos("frozen"), "chat/team/msgs")));
  await assertFails(setDoc(doc(pos("frozen"), "chat/team/msgs/x2"), msg("x2", "frozen", "ميت")));
  await assertFails(getDocs(collection(as("ed"), "chat/team/msgs")));
});

test("the debt book's owner talks as the manager, until the cashier is cut off from them (ownerAccess)", async () => {
  const db = as("own");
  await assertSucceeds(getDocs(collection(db, "chat/team/msgs")));
  await assertSucceeds(getDocs(collection(db, "chat/ali/msgs")));
  await assertSucceeds(setDoc(doc(db, "chat/ali/msgs/o1"), msg("o1", "own", "حسين", { byRole: "owner" })));
  await assertFails(setDoc(doc(db, "chat/ali/msgs/o2"), msg("o2", "ali", "علي")));
  await assertSucceeds(updateDoc(doc(db, "chat/ali/msgs/q1"), { price: { name: "بسكت", code: "", answer: 750 } }));
  await assertSucceeds(setDoc(doc(db, "chatReads/own"), { team: NOW }));
  await assertSucceeds(getDoc(doc(db, "chatFiles/f1")));
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), "settings/pos"), { ownerAccess: false }));
  await assertFails(getDocs(collection(db, "chat/team/msgs")));
  await assertFails(setDoc(doc(db, "chat/team/msgs/o3"), msg("o3", "own", "حسين")));
  // A shop's owner in their shop's cashier.
  await assertSucceeds(getDocs(collection(as("shopA"), "shops/shopA/chat/sali/msgs")));
  await assertSucceeds(setDoc(doc(as("shopA"), "shops/shopA/chat/team/msgs/s1"), msg("s1", "shopA", "صاحب المحل")));
  await assertFails(getDocs(collection(as("ed"), "shops/shopA/chat/team/msgs")));
});

test("private room: only that worker and the manager", async () => {
  await assertSucceeds(getDocs(collection(pos("ali"), "chat/ali/msgs")));
  await assertSucceeds(getDocs(collection(pos("boss"), "chat/ali/msgs")));
  await assertFails(getDocs(collection(pos("omar"), "chat/ali/msgs")));
  await assertFails(setDoc(doc(pos("omar"), "chat/ali/msgs/o1"), msg("o1", "omar", "عمر")));
  await assertSucceeds(setDoc(doc(pos("boss"), "chat/ali/msgs/b1"), msg("b1", "boss", "المدير", { byRole: "owner" })));
  await assertSucceeds(getDoc(doc(pos("ali"), "chatFiles/f1")));
  await assertFails(getDoc(doc(pos("omar"), "chatFiles/f1")));
});

test("price enquiry: the worker asks, only the manager answers", async () => {
  await assertFails(setDoc(doc(pos("ali"), "chat/ali/msgs/q2"), msg("q2", "ali", "علي", { type: "price", price: { name: "x", answer: { price: 1 } } })));
  await assertFails(updateDoc(doc(pos("ali"), "chat/ali/msgs/q1"), { "price.answer": { price: 1, by: "علي", at: NOW } }));
  await assertSucceeds(updateDoc(doc(pos("boss"), "chat/ali/msgs/q1"), { "price.answer": { price: 1250, by: "المدير", at: NOW } }));
  await assertFails(updateDoc(doc(pos("boss"), "chat/ali/msgs/q1"), { text: "x" }));
});

test("approval request: only pending at birth; the worker may cancel, the manager decides", async () => {
  await assertFails(setDoc(doc(pos("ali"), "chat/ali/msgs/a2"), msg("a2", "ali", "علي", { type: "approval", approval: { kind: "void", status: "approved" } })));
  await assertFails(updateDoc(doc(pos("ali"), "chat/ali/msgs/a1"), { "approval.status": "approved" }));
  await assertSucceeds(updateDoc(doc(pos("boss"), "chat/ali/msgs/a1"), { "approval.status": "approved", "approval.decidedBy": "المدير" }));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "chat/ali/msgs/a3"), msg("a3", "ali", "علي", { type: "approval", approval: { kind: "void", status: "pending" } })));
  await assertSucceeds(updateDoc(doc(pos("ali"), "chat/ali/msgs/a3"), { "approval.status": "cancelled" }));
});

test("files: images and voice only, small, in a room you can reach", async () => {
  const db = pos("ali");
  await assertSucceeds(setDoc(doc(db, "chatFiles/f2"), { id: "f2", room: "team", by: "ali", at: NOW, kind: "image", data: IMG }));
  await assertSucceeds(setDoc(doc(db, "chatFiles/f3"), { id: "f3", room: "ali", by: "ali", at: NOW, kind: "voice", data: "data:audio/webm;codecs=opus;base64,GkXfow==" }));
  await assertFails(setDoc(doc(db, "chatFiles/f4"), { id: "f4", room: "team", by: "ali", at: NOW, kind: "x", data: "data:text/html;base64,PGI+" }));
  await assertFails(setDoc(doc(db, "chatFiles/f5"), { id: "f5", room: "omar", by: "ali", at: NOW, kind: "image", data: IMG }));
  await assertFails(setDoc(doc(db, "chatFiles/f6"), { id: "f6", room: "team", by: "omar", at: NOW, kind: "image", data: IMG }));
  await assertFails(setDoc(doc(db, "chatFiles/f7"), { id: "f7", room: "team", by: "ali", at: NOW, kind: "image", data: IMG, extra: 1 }));
});

test("read marks are each one's own", async () => {
  await assertSucceeds(setDoc(doc(pos("ali"), "chatReads/ali"), { rooms: { team: NOW } }));
  await assertFails(getDoc(doc(pos("omar"), "chatReads/ali")));
  await assertFails(setDoc(doc(pos("omar"), "chatReads/ali"), { rooms: {} }));
});

test("shops: same chat rooms inside the shop", async () => {
  await assertSucceeds(getDocs(collection(pos("sali"), "shops/shopA/chat/sali/msgs")));
  await assertSucceeds(setDoc(doc(pos("sali"), "shops/shopA/chat/team/msgs/s1"), msg("s1", "sali", "سالم")));
  await assertFails(setDoc(doc(pos("sali"), "shops/shopA/chat/team/msgs/s2"), msg("s2", "sali", "علي")));
  await assertSucceeds(getDocs(collection(pos("sboss"), "shops/shopA/chat/sali/msgs")));
  await assertFails(getDocs(collection(pos("ali"), "shops/shopA/chat/team/msgs")));
  await assertSucceeds(setDoc(doc(pos("sali"), "shops/shopA/chatFiles/f1"), { id: "f1", room: "team", by: "sali", at: NOW, kind: "image", data: IMG }));
});
