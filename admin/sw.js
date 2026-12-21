/* Service worker for the /admin panel: Web Push only. No offline cache,
   so the panel always loads the current version from the server. */
"use strict";

self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (event) { event.waitUntil(self.clients.claim()); });

// Safari revokes permission if a push is not shown, so every push shows a
// notification, even an unreadable one.
self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  var title = data.title || "Mvrtin Grow® CRM";
  var url = typeof data.url === "string" && data.url.indexOf("/admin/") === 0 ? data.url : "/admin/";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "Tienes una notificación nueva.",
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    icon: "/admin/icons/icon-192.png",
    badge: "/admin/icons/icon-192.png",
    data: { url: url },
  }));
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || "/admin/";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf(self.location.origin + "/admin") === 0 && "focus" in c) {
        c.navigate(url).catch(function () {});
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  }));
});
