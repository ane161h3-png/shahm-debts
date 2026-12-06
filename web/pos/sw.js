// Offline shell for the cashier (scope: pos/). Same approach as the debt book's sw.js: the page is fetched from the
// network first so updates arrive, everything else comes from cache and refreshes in the background.
const CACHE = "shahm-pos-v79";
const SHELL = [
  "./", "index.html", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
  "../config.js", "../vendor/firebase-app-compat.js", "../vendor/firebase-auth-compat.js", "../vendor/firebase-firestore-compat.js",
  "../vendor/jspdf.umd.min.js", "../vendor/capacitor.js", "../vendor/fonts/fonts.css", "../support.js",
];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  // Only this app's old caches; the debt book's caches belong to its own worker.
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("shahm-pos-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put("index.html", copy)); } return r; })
      .catch(() => caches.open(CACHE).then(c => c.match("index.html"))));
    return;
  }
  e.respondWith(caches.open(CACHE).then(c => c.match(req)).then(hit => {
    const net = fetch(req).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return r; }).catch(() => hit);
    return hit || net;
  }));
});

// Phone notifications from the server (worker/src/pos.js /pos/push/msg): today's prices, a price change, a circular.
// While the cashier is on screen it shows the message itself, so the push is skipped then (except on iPhone, which stops
// pushes to a site whose push shows nothing).
const IOS = /iPhone|iPad|iPod/.test(self.navigator.userAgent);
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) {}
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    if (!IOS && list.some(c => c.focused && c.visibilityState === "visible" && new URL(c.url).pathname.includes("/pos/"))) return;
    return self.registration.showNotification(d.title || "كاشير الشهم", {
      body: d.body || "", tag: d.tag || undefined, renotify: !!d.tag, requireInteraction: /board|notice/.test(d.tag || ""),
      lang: "ar", dir: "rtl", icon: "icons/icon-192.png", badge: "icons/icon-192.png", vibrate: [120, 60, 120], data: { url: d.url || "./" },
    });
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const to = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    const app = list.find(c => new URL(c.url).pathname.includes("/pos/"));
    if (app) { app.postMessage({ open: to }); return app.focus(); }
    return self.clients.openWindow(new URL(to, self.registration.scope).href);
  }));
});
