/* Fitbox offline support.
   The app shell is cached so it opens without signal; your wardrobe itself is kept offline by Firebase. */
const VERSION = "fitbox-v196";
const SHELL = `${VERSION}-shell`, ASSETS = `${VERSION}-assets`;
/* the cut-out model and its engine are 57 MB: their own cache, so app updates don't download them again. Rename it when one of those files changes. */
const CUT = "fitcut-1";
const CORE = ["./", "./index.html", "./manifest.webmanifest", "./icon4-180.png", "./icon4-192.png", "./icon4-512.png", "./favicon4-32.png", "./cut/frame.html", "./cut/worker.js", "./bodies/bodies.json", "./walk/m.webp", "./walk/f.webp", "./walk/how-1.webp", "./walk/how-2.webp", "./fonts/anton.woff2", "./fonts/anton-ext.woff2", "./fonts/instrument.woff2", "./fonts/instrument-ext.woff2"];
const FB = "https://www.gstatic.com/firebasejs/10.12.2/"; /* same version as FB_VER in index.html */
const LIBS = ["firebase-app-compat.js", "firebase-auth-compat.js", "firebase-firestore-compat.js"].map(f => FB + f);

/* All or nothing. If one file doesn't arrive, this version isn't used and the one before stays, complete, until the next try:
   a half version would throw away the working one and not open offline. The libraries are copied from the version before when it has them. */
self.addEventListener("install", e => {
  e.waitUntil(Promise.all([
    caches.open(SHELL).then(c => Promise.all(CORE.map(u => c.add(new Request(u, { cache: "no-cache" }))))),
    caches.open(ASSETS).then(c => Promise.all(LIBS.map(async u => c.put(u, await caches.match(u) || await lib(u)))))
  ]).then(() => self.skipWaiting(), err => Promise.all([caches.delete(SHELL), caches.delete(ASSETS)]).then(() => { throw err; })));
});
async function lib(u) {
  const r = await fetch(u).catch(() => fetch(u, { mode: "no-cors" })); /* without cors an error can't be told from the file, so only if it must */
  if (!r.ok && r.type !== "opaque") throw new Error(u);
  return r;
}

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => (k.startsWith("fitbox-") && !k.startsWith(VERSION + "-")) || (k.startsWith("fitcut-") && k !== CUT)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isApp = req => req.mode === "navigate" && !req.url.includes("/cut/");
/* A weak signal is worse than none: the request neither works nor fails. After this long the saved copy opens, and the new one is kept for next time. */
const LATE = 3000;
async function networkFirst(e, req) {
  const c = await caches.open(SHELL), app = isApp(req), hit = (await c.match(req, { ignoreSearch: true })) || (app && await c.match("./index.html"));
  /* asks the server every time: the browser would otherwise show a page up to ten minutes old */
  const net = (app ? fetch(req.url, { cache: "no-cache", credentials: "same-origin" }) : fetch(req, { cache: "no-cache" })).then(async res => {
    if (!hit) { if (res.ok) e.waitUntil(c.put(app ? "./index.html" : req, res.clone()).catch(() => {})); return res; }
    if (res.status >= 500) return hit;
    await res.clone().arrayBuffer(); /* all of it has arrived: a page that stops halfway is no use */
    if (res.ok) await c.put(app ? "./index.html" : req, res.clone()).catch(() => {});
    return res;
  }).catch(() => hit || Response.error());
  if (!hit) return net;
  e.waitUntil(Promise.race([net, new Promise(r => setTimeout(r, LATE * 10))])); /* not for ever: a new version waits for this */
  return Promise.race([net, new Promise(r => setTimeout(() => r(hit), LATE))]);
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
  if (url.origin === self.location.origin && url.pathname.startsWith("/cut/")) { e.respondWith((/\/(frame\.html|worker\.js)$/.test(url.pathname) ? networkFirst(e, req) : cutFile(e, req)).then(isolated)); return; }
  // the letters never change for a given name
  if (url.origin === self.location.origin && url.pathname.startsWith("/fonts/")) { e.respondWith(caches.match(req).then(hit => hit || fetch(req))); return; }
  if (url.origin === self.location.origin) { e.respondWith(networkFirst(e, req)); return; }
  // The Firebase library never changes for a given URL
  if (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) e.respondWith(cacheFirst(req));
  // Everything else (Firebase sync) goes straight to the network
});
