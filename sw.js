/* Fitbox offline support.
   The app shell is cached so it opens without signal; your wardrobe itself is kept offline by Firebase. */
const VERSION = "fitbox-v119";
const SHELL = `${VERSION}-shell`, ASSETS = `${VERSION}-assets`;
/* the cut-out model and its engine are 57 MB: their own cache, so app updates don't download them again. Rename it when one of those files changes. */
const CUT = "fitcut-1";
const CORE = ["./", "./index.html", "./manifest.webmanifest", "./icon4-180.png", "./icon4-192.png", "./icon4-512.png", "./favicon4-32.png", "./cut/frame.html", "./cut/worker.js", "./bodies/bodies.json", "./walk/m.webp", "./walk/f.webp"];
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
    .then(keys => Promise.all(keys.filter(k => (k.startsWith("fitbox-") && !k.startsWith(VERSION + "-")) || (k.startsWith("fitcut-") && k !== CUT)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isApp = req => req.mode === "navigate" && !req.url.includes("/cut/");
async function networkFirst(req) {
  const c = await caches.open(SHELL);
  try {
    /* asks the server every time: the browser would otherwise show a page up to ten minutes old */
    const res = await (isApp(req) ? fetch(req.url, { cache: "no-cache", credentials: "same-origin" }) : fetch(req, { cache: "no-cache" }));
    if (res && res.ok) c.put(isApp(req) ? "./index.html" : req, res.clone());
    return res;
  } catch (e) {
    return (await c.match(req, { ignoreSearch: true })) || (isApp(req) && await c.match("./index.html")) || Response.error();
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

async function cutFile(e, req) {
  const c = await caches.open(CUT), hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) e.waitUntil(c.put(req, res.clone()).catch(() => {})); /* not awaited, so the page can show download progress */
  return res;
}

/* Isolating the hidden cut-out page lets it use several processor cores (Chrome; other browsers ignore this header) */
function isolated(res) {
  if (!res.ok) return res;
  const h = new Headers(res.headers); h.set("Document-Isolation-Policy", "isolate-and-credentialless");
  return new Response(res.body, { status: res.status, headers: h });
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // The page and its own files: try the network so updates arrive, fall back to the cache offline
  if (url.origin === self.location.origin && url.pathname.startsWith("/cut/")) { e.respondWith((/\/(frame\.html|worker\.js)$/.test(url.pathname) ? networkFirst(req) : cutFile(e, req)).then(isolated)); return; }
  if (url.origin === self.location.origin) { e.respondWith(networkFirst(req)); return; }
  // Fonts and the Firebase library never change for a given URL
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com" ||
      (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/"))) e.respondWith(cacheFirst(req));
  // Everything else (Firebase sync) goes straight to the network
});
