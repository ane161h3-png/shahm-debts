// worker/src/reset.js pure parts: one form for a number, the WhatsApp number, the code, and the owner's ready message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneId, waNumber, newCode, manualText, configured, readSa } from "../../worker/src/reset.js";

test("numbers reach one form", () => {
  for (const v of ["07701234567", "+964 770 123 4567", "00964 7701234567", "7701234567", "٠٧٧٠١٢٣٤٥٦٧"]) assert.equal(phoneId(v), "07701234567", v);
  for (const v of ["", "123", null, "abc", "0770123"]) assert.equal(phoneId(v), "", String(v));
});
test("WhatsApp number", () => {
  assert.equal(waNumber("07701234567"), "9647701234567");
  assert.equal(waNumber("0012025550123"), "12025550123");
});
test("codes are 6 digits", () => {
  for (let i = 0; i < 200; i++) assert.match(newCode(), /^\d{6}$/);
});
test("the owner's message opens WhatsApp to that number with the code", () => {
  const m = manualText("07701234567", "123456", "ماركت النور");
  assert.ok(m.text.includes("123456") && m.text.includes("ماركت النور"));
  assert.ok(m.url.startsWith("https://wa.me/9647701234567?text="));
  assert.ok(decodeURIComponent(m.url).includes("123456"));
});
test("on only with a service account, or on the local emulator", () => {
  assert.equal(configured({}), false);
  assert.equal(configured({ AUTH_URL: "https://identitytoolkit.googleapis.com" }), false);
  assert.equal(configured({ AUTH_URL: "http://127.0.0.1:9099/identitytoolkit.googleapis.com" }), true);
  assert.equal(configured({ FIREBASE_SA: "{bad" }), false);
  assert.ok(readSa({ FIREBASE_SA: JSON.stringify({ client_email: "a@b", private_key: "k" }) }));
});
