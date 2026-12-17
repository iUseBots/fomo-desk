/* Service worker: web push only (no offline cache, so numbers are never stale). */
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener("push", function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Grok Bot · now", {
    body: d.body || "", icon: d.icon || "icons/icon-192.png", badge: "icons/icon-192.png", data: { url: d.url || null }
  }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var url = e.notification.data && e.notification.data.url; // links.coin_url from webpush.py
  if (url && /^https:\/\//.test(url)) e.waitUntil(self.clients.openWindow(url));
  else e.waitUntil(self.clients.openWindow("./#/home"));
});
