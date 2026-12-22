// Fitbox tidy-up: a small Cloudflare Worker that turns a clothes cut-out into a neat product photo with Workers AI.
// Only the owner's signed-in Fitbox account may use it. Nothing is stored.
//
// Set up in Cloudflare (Settings of this Worker):
//   Bindings:  AI     type "Workers AI"
//   Variables: OWNER  type "Secret": the Google email that may use it
//
// POST /tidy  multipart form: image, detail (optional close-up), type (top, bottom, ...), seed
//             header Authorization: Bearer <Firebase ID token>. Answers with the picture, or {error}.
const VERSION = "2026.12.22.2";
const PROJECT = "fitbox-618ef";
const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const ORIGINS = ["https://fitboxapp.github.io"];
const KEYS = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const MAX = 1500000;

// Per type: what it is, its name, how to show it, what to keep. Naming only the parts a type can have matters:
// a prompt that mentioned a collar and sleeves for everything once gave a pair of trousers a shirt collar and a chest pocket.
const IRON = "ironed smooth, laid flat, symmetrical, front view";
const TYPES = {
  top: ["a top, worn on the upper body", "top", IRON, "same neckline, front, sleeve length, body length and hem"],
  base: ["an undershirt or thin base layer, worn on the upper body", "undershirt", IRON, "same neckline, straps or sleeve length, body length and hem"],
  outer: ["a jacket, coat or other outer layer, worn on the upper body", "outer layer", IRON, "same neckline, front fastening, sleeve length (or sleeveless), body length and hem"],
  bottom: ["clothing for the legs only: trousers, jeans, shorts or a skirt", "legwear", "ironed smooth, laid flat, front view, fully fastened, any fly or front opening shut flat, the waistband one straight closed line at the top", "same shape, not longer than in image 1, same waistband, pockets, seams and hem"],
  shoes: ["a pair of shoes", "shoes", "clean, the pair side by side, seen from the same angle", "same shape, sole, upper and fastening"],
  hat: ["a hat", "hat", "clean, in good shape, seen from the same angle", "same shape, brim and trim"],
  belt: ["a belt", "belt", "clean, neatly laid out", "same width, buckle and holes"],
  scarf: ["a scarf", "scarf", "ironed smooth, neatly folded", "same edges and fringe"],
  tie: ["a necktie", "necktie", "ironed smooth, laid flat and straight", "same width and tip"]
};
function prompt(type, detail) {
  const [what, name, how, keep] = Object.hasOwn(TYPES, type) ? TYPES[type] : ["a piece of clothing", "garment", IRON, "same shape and length"];
  return "Image 1 shows " + what + ". Turn it into a professional online-shop product photo of the same " + name + ": " + how +
    ", soft even light, plain light grey background, no hanger, no person. Keep it identical to image 1: same exact colour and shade, " +
    "same pattern spacing and line thickness, same loose proportions, " + keep +
    ". Buttons, pockets, seams and logos only where image 1 has them. Do not add anything." +
    (detail ? " Image 2 is only a close-up of the same fabric: copy its pattern, colour and texture." : "") +
    (type === "bottom" ? " Remove any belt." : "");
}

let keys = null, keysTill = 0;
async function keyFor(kid) {
  if (!keys || Date.now() > keysTill || !keys.some(k => k.kid === kid)) {
    const r = await fetch(KEYS); if (!r.ok) throw new Error("keys");
    keys = (await r.json()).keys; keysTill = Date.now() + 3600e3;
  }
  const k = keys.find(k => k.kid === kid);
  return k && crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const json = s => JSON.parse(new TextDecoder().decode(bytes(s)));

// Is this a genuine, current Firebase sign-in for this project, by the owner?
async function allowed(req, env) {
  const p = (req.headers.get("authorization") || "").replace(/^Bearer /, "").split(".");
  if (p.length !== 3 || !env.OWNER) return false;
  let head, c; try { head = json(p[0]); c = json(p[1]); } catch (e) { return false; }
  const now = Date.now() / 1000;
  if (head.alg !== "RS256" || c.aud !== PROJECT || c.iss !== "https://securetoken.google.com/" + PROJECT || !c.sub || !(c.exp > now) || !(c.iat < now + 60)) return false;
  if (c.email_verified !== true || String(c.email).toLowerCase() !== env.OWNER.trim().toLowerCase()) return false;
  const key = await keyFor(head.kid); if (!key) return false;
  try { return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(p[2]), new TextEncoder().encode(p[0] + "." + p[1])); } catch (e) { return false; }
}

async function tidy(req, env) {
  if (Number(req.headers.get("content-length")) > MAX) return [413, "size"];
  const f = await req.formData(), image = f.get("image"), detail = f.get("detail"), type = String(f.get("type") || "");
  const ok = x => x && typeof x !== "string" && /^image\/(png|jpeg|webp)$/.test(x.type) && x.size < MAX;
  if (!ok(image) || (detail && !ok(detail))) return [400, "image"];
  const seed = Math.abs(parseInt(f.get("seed"), 10) || 1);
  for (let i = 0; ; i++) {
    const form = new FormData();
    form.append("prompt", prompt(type, !!detail)); form.append("input_image_0", image, "a"); if (detail) form.append("input_image_1", detail, "b");
    form.append("width", "1024"); form.append("height", "1024"); form.append("seed", String(seed + i));
    const wrap = new Response(form);
    try {
      const r = await env.AI.run(MODEL, { multipart: { body: wrap.body, contentType: wrap.headers.get("content-type") } });
      return r && r.image ? bytes(r.image) : [502, "ai"];
    } catch (e) {
      console.log("ai", String(e));
      if (/4006|neurons|allocation/i.test(String(e))) return [429, "limit"];
      if (!/3030|flagged/i.test(String(e)) || i) return [502, "ai"]; /* the safety filter sometimes trips on plain clothes: one more try */
    }
  }
}

export default {
  async fetch(req, env) {
    const o = req.headers.get("origin") || "", h = { "Vary": "Origin", "Cache-Control": "no-store" };
    if (ORIGINS.includes(o)) h["Access-Control-Allow-Origin"] = o;
    const say = (status, x) => new Response(JSON.stringify(x), { status, headers: { ...h, "Content-Type": "application/json" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...h, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "authorization", "Access-Control-Max-Age": "86400" } });
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/version") return say(200, { version: VERSION, ready: !!(env.AI && env.OWNER) });
    if (req.method !== "POST" || path !== "/tidy") return say(404, { error: "not found" });
    try {
      if (!(await allowed(req, env))) return say(403, { error: "account" });
      const r = await tidy(req, env);
      return Array.isArray(r) ? say(r[0], { error: r[1] }) : new Response(r, { headers: { ...h, "Content-Type": r[0] === 0x89 ? "image/png" : "image/jpeg" } });
    } catch (e) { console.log("error", String(e)); return say(500, { error: "server" }); }
  }
};
