// Which web pages may call this worker from a browser.
// The app's own addresses only. A page on http://localhost counts just when the worker itself runs on the local emulators
// (AUTH_URL, tests/e2e/run.sh), never on the live server.
export function originOk(origin, env) {
  if (!origin) return false;
  if ((env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).includes(origin)) return true;
  return /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(env.AUTH_URL || "") && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}
