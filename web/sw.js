/* Service worker de PC Monitor : notifications push + démarrage hors ligne de l'interface.
   Ne met jamais en cache les données (Supabase, GitHub) : uniquement les fichiers du site. */
const CACHE = "pcm-shell-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

// Réseau d'abord (toujours la dernière version), cache en secours si pas de réseau.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && res.type === "basic") (await caches.open(CACHE)).put(req, res.clone());
      return res;
    } catch {
      return (await caches.match(req)) || (req.mode === "navigate" ? caches.match("./index.html") : Response.error());
    }
  })());
});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: "PC Monitor", body: e.data?.text() || "" }; }
  const title = String(d.title || "PC Monitor").slice(0, 120);
  e.waitUntil(self.registration.showNotification(title, {
    body: String(d.body || "").slice(0, 300),
    icon: "icons/icon-192.png",
    badge: "icons/badge-96.png",
    tag: d.tag ? String(d.tag).slice(0, 80) : undefined,
    renotify: !!d.tag,
    data: { url: typeof d.url === "string" && /^#\/[\w\/:.-]*$/.test(d.url) ? d.url : "#/" },
  }));
});

// Clic : ramène l'app au premier plan sur la bonne page (jamais d'URL externe).
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = new URL("./" + (e.notification.data?.url || "#/"), self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) {
        await w.focus();
        try { await w.navigate(target); } catch { w.postMessage({ type: "navigate", url: e.notification.data?.url }); }
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
