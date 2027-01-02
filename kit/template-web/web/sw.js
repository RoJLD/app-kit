// {name}'s service worker, from the hub's app kit (PWA piece, ADR-028): the app shell from its cache, so the
// installed app opens offline; the API (/api/, /auth/) is never cached here: what the page last read is kept by the kit's
// reads (/kit/reads.js), with its age, and what it writes offline goes to the kit's outbox (/kit/outbox.js), replayed
// once the network is back. The kit's server has this file asked for
// again each time, so a new shell reaches the installed app. Raise VERSION with any change of SHELL; add the page's own files to SHELL.
// It also shows the app's notifications (Web Push, ADR-038): the push and notificationclick handlers below.
const VERSION = "{id}-shell-v13";
const OFFLINE = "/offline.html";
const SHELL = ["/", "/index.html", "/app.js", OFFLINE, "/look.css", "/look.json", "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png", "/devkit/devkit.js", "/ui/tokens.css", "/ui/base.css", "/ui/hubui.js", "/ui/hubui-forms.js", "/ui/motion.css", "/ui/motion.js", "/ui/words.js", "/ui/gestures.js", "/ui/status.js", "/ui/look.js", "/kit/push.js", "/kit/reads.js", "/kit/alerts.js", "/kit/panel.js", "/kit/update.js", "/kit/copies.js", "/kit/hubs.js", "/kit/hub-page.js", "/kit/hub-page.css"];
const NEVER = ["/api/", "/auth/"];
// How long the server is waited for when a copy is here; one that did not answer is then left alone as long: an opening
// asks for its files one after the other, and Windows takes 2 s to refuse each while the server is off.
const PATIENCE = 3000;
let awayUntil = 0;
// The server is asked each time, never the browser's own cache: that one can hold a file from before an update. An
// unchanged file costs a 304.
const FRESH = { cache: "no-cache" };

self.addEventListener("install", (event) => {
  // Each file on its own: a shell still installs when one is missing (the icons before install.ps1 drew them).
  event.waitUntil(
    caches
      .open(VERSION)
      .then((c) => Promise.all(SHELL.map((url) => c.add(new Request(url, FRESH)).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || NEVER.some((p) => url.pathname.startsWith(p))) return;
  // What the page asks for past every cache, as its reads do wherever they are, never comes from this one.
  if (req.cache === "no-store") return;
  event.respondWith(answer(req, url));
});

// The network first (a fresh page when online), kept for later; the copy kept when it does not answer, or not in time; a
// page then falls back to the cached shell, else the offline page.
async function answer(req, url) {
  const page = req.mode === "navigate";
  // (the hub opens the page with its theme in the address: it is the same page)
  const copy = (await caches.match(req)) || (page && url.pathname === "/" ? await caches.match("/") : undefined);
  if (copy && Date.now() < awayUntil) return copy;
  // (a request for part of a file goes as it is: made again, it would lose its range)
  const asked = fetch(req, req.headers.has("range") ? undefined : FRESH).then((res) => {
    if (res.ok) {
      const kept = res.clone();
      caches.open(VERSION).then((c) => c.put(req, kept));
    }
    return res;
  });
  try {
    return await (copy ? Promise.race([asked, new Promise((_, late) => setTimeout(late, PATIENCE))]) : asked);
  } catch (why) {
    // (a request the page gave up says nothing of the server)
    if (why?.name !== "AbortError") awayUntil = Date.now() + PATIENCE;
    return copy || (page && ((await caches.match("/")) || (await caches.match(OFFLINE)))) || Response.error();
  }
}

// Web Push (ADR-038): the server's message shown as a notification, the app's icon on it; none is ever made
// up here. The server sends { title, body, url, tag } (@hub/web-kit/push's notify); a message with the same tag
// replaces the last one.
self.addEventListener("push", (event) => {
  let m;
  try {
    m = event.data ? event.data.json() : {};
  } catch {
    m = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(m.title || "{id}", {
      body: m.body || "",
      tag: m.tag || "{id}",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: m.url || "/" },
    }),
  );
});

// A tap opens the app where the message points (its own origin only), in a window already open when there is one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  const url = target.origin === self.location.origin ? target.href : self.location.origin + "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => new URL(c.url).origin === self.location.origin);
      if (open) return open.focus().then((c) => (c && "navigate" in c ? c.navigate(url) : c));
      return self.clients.openWindow(url);
    }),
  );
});
