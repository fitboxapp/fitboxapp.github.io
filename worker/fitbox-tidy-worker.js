// Fitbox AI: a small Cloudflare Worker between Fitbox and Workers AI: tidies up clothes photos, draws an outfit on a mannequin, answers the stylist's questions.
// Only the owner's signed-in Fitbox account may use it, and the guests the owner lists. They all share one free allowance. Nothing is stored.
//
// Set up in Cloudflare (Settings of this Worker):
//   Bindings:  AI     type "Workers AI"
//   Variables: OWNER  type "Secret": the Google email that may use it
//              GUESTS type "Secret", optional: more Google emails that may use it, with a comma between them
//
// POST /tidy  multipart form: image, detail (optional close-up), type (top, bottom, ...), seed
//             header Authorization: Bearer <Firebase ID token>. Answers with the picture, or {error}.
// POST /show  multipart form: prompt, image0 to image2, width, height, seed. Same sign-in. Answers with the picture, or {error}.
// POST /ask   JSON: messages, schema (optional), max, temperature. Same sign-in. Answers with {text}, or {error}.
const VERSION = "2026.12.23.2";
const PROJECT = "fitbox-618ef";
const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const TEXT = "@cf/google/gemma-4-26b-a4b-it";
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
  const may = (env.OWNER + "," + (env.GUESTS || "")).toLowerCase().split(/[\s,;]+/).filter(Boolean);
  if (c.email_verified !== true || !may.includes(String(c.email).toLowerCase())) return false;
  const key = await keyFor(head.kid); if (!key) return false;
  try { return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(p[2]), new TextEncoder().encode(p[0] + "." + p[1])); } catch (e) { return false; }
}

const isPic = x => x && typeof x !== "string" && /^image\/(png|jpeg|webp)$/.test(x.type) && x.size < MAX;
const why = e => { console.log("ai", String(e)); return /4006|neurons|allocation/i.test(String(e)) ? [429, "limit"] : [502, "ai"]; };
async function draw(env, text, pics, w, h, seed) {
  for (let i = 0; ; i++) {
    const form = new FormData();
    form.append("prompt", text); pics.forEach((p, n) => form.append("input_image_" + n, p, "p" + n));
    form.append("width", String(w)); form.append("height", String(h)); form.append("seed", String(seed + i));
    const wrap = new Response(form);
    try {
      const r = await env.AI.run(MODEL, { multipart: { body: wrap.body, contentType: wrap.headers.get("content-type") } });
      return r && r.image ? bytes(r.image) : [502, "ai"];
    } catch (e) {
      const no = why(e); if (no[0] === 429 || !/3030|flagged/i.test(String(e)) || i) return no; /* the safety filter sometimes trips on plain clothes: one more try */
    }
  }
}
const seedOf = f => Math.abs(parseInt(f.get("seed"), 10) || 1);

async function show(req, env) {
  if (Number(req.headers.get("content-length")) > 2 * MAX) return [413, "size"];
  const f = await req.formData(), text = String(f.get("prompt") || ""), pics = [0, 1, 2].map(n => f.get("image" + n)).filter(Boolean);
  if (!pics.length || !pics.every(isPic) || !text || text.length > 4000) return [400, "image"];
  const side = k => Math.min(1024, Math.max(256, parseInt(f.get(k), 10) || 512));
  return draw(env, text, pics, side("width"), side("height"), seedOf(f));
}

async function ask(req, env) {
  if (Number(req.headers.get("content-length")) > MAX) return [413, "size"];
  const q = await req.json(); if (!Array.isArray(q.messages) || !q.messages.length) return [400, "question"];
  const body = { messages: q.messages, max_completion_tokens: Math.min(1500, q.max || 700), temperature: q.temperature ?? 0.6, chat_template_kwargs: { enable_thinking: false } };
  if (q.schema) body.response_format = { type: "json_schema", json_schema: { name: "answer", schema: q.schema } };
  try {
    const r = await env.AI.run(TEXT, body), t = r && (r.response ?? r.choices?.[0]?.message?.content);
    return t ? { text: typeof t === "string" ? t : JSON.stringify(t) } : [502, "ai"];
  } catch (e) { return why(e); }
}

async function tidy(req, env) {
  if (Number(req.headers.get("content-length")) > MAX) return [413, "size"];
  const f = await req.formData(), image = f.get("image"), detail = f.get("detail"), type = String(f.get("type") || "");
  if (!isPic(image) || (detail && !isPic(detail))) return [400, "image"];
  return draw(env, prompt(type, !!detail), detail ? [image, detail] : [image], 1024, 1024, seedOf(f));
}

export default {
  async fetch(req, env) {
    const o = req.headers.get("origin") || "", h = { "Vary": "Origin", "Cache-Control": "no-store" };
    if (ORIGINS.includes(o)) h["Access-Control-Allow-Origin"] = o;
    const say = (status, x) => new Response(JSON.stringify(x), { status, headers: { ...h, "Content-Type": "application/json" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...h, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "authorization", "Access-Control-Max-Age": "86400" } });
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/version") return say(200, { version: VERSION, ready: !!(env.AI && env.OWNER) });
    const job = { "/tidy": tidy, "/show": show, "/ask": ask }[path];
    if (req.method !== "POST" || !job) return say(404, { error: "not found" });
    try {
      if (!(await allowed(req, env))) return say(403, { error: "account" });
      const r = await job(req, env);
      if (r.text) return say(200, r);
      return Array.isArray(r) ? say(r[0], { error: r[1] }) : new Response(r, { headers: { ...h, "Content-Type": r[0] === 0x89 ? "image/png" : "image/jpeg" } });
    } catch (e) { console.log("error", String(e)); return say(500, { error: "server" }); }
  }
};
