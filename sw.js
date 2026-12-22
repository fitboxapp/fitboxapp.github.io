/* Fitbox offline support.
   The app shell is cached so it opens without signal; your wardrobe itself is kept offline by Firebase. */
const VERSION = "fitbox-v1";
const SHELL = `${VERSION}-shell`, ASSETS = `${VERSION}-assets`;
const CORE = ["./", "./index.html", "./manifest.webmanifest", "./icon-180.png", "./icon-192.png", "./icon-512.png", "./favicon-32.png"];
const FB = "https://www.gstatic.com/firebasejs/10.12.2/"; /* same version as FB_VER in index.html */
const LIBS = ["firebase-app-compat.js", "firebase-auth-compat.js", "firebase-firestore-compat.js"].map(f => FB + f);

/* The first visit loads the libraries before this worker is in charge, so fetch them here too */
self.addEventListener("install", e => {
  e.waitUntil(Promise.all([
    caches.open(SHELL).then(c => Promise.all(CORE.map(u => c.add(u).catch(() => {})))),
    caches.open(ASSETS).then(c => Promise.all(LIBS.map(u => fetch(u, { mode: "no-cors" }).then(r => c.put(u, r)).catch(() => {}))))
  ]).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("fitbox-") && !k.startsWith(VERSION + "-")).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function networkFirst(req) {
  const c = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res && res.ok) c.put(req.mode === "navigate" ? "./index.html" : req, res.clone());
    return res;
  } catch (e) {
    return (await c.match(req, { ignoreSearch: true })) || (req.mode === "navigate" && await c.match("./index.html")) || Response.error();
  }
}

async function cacheFirst(req) {
  const c = await caches.open(ASSETS), hit = await c.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === "opaque")) await c.put(req, res.clone());
    return res;
  } catch (e) { return Response.error(); }
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // The page and its own files: try the network so updates arrive, fall back to the cache offline
  if (url.origin === self.location.origin) { e.respondWith(networkFirst(req)); return; }
  // Fonts and the Firebase library never change for a given URL
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com" ||
      (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/"))) e.respondWith(cacheFirst(req));
  // Everything else (Firebase sync) goes straight to the network
});
