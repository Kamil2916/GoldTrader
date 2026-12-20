// Minimal service worker: lets Android Chrome show system notifications
// (it refuses `new Notification()` from a page) and focuses the app when one is tapped.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const c = all[0];
    if (c) { await c.focus(); c.postMessage({ type: "open-alerts" }); }
    else await self.clients.openWindow("./#alerts");
  })());
});
