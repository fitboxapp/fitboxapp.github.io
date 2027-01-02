/* Background cut-out, off the main thread. In: {size, px: RGBA bytes of a size x size picture}. Out: {mask: size x size alpha}.
   {size} without a picture only downloads the model, so it is there by the time a photo is picked. */
"use strict";
importScripts("ort.wasm.min.js");
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1; /* several cores only where sw.js could isolate frame.html */
ort.env.wasm.wasmPaths = new URL("./", self.location.href).href;
let ready = null, readySize = 0, file = null;

async function download() {
  const res = await fetch("model.onnx"); if (!res.ok) throw new Error("download");
  const total = Number(res.headers.get("content-length")) || 44297879, rd = res.body.getReader();
  let buf = new Uint8Array(total), at = 0;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    if (at + value.length > buf.length) { const b = new Uint8Array(Math.max(buf.length * 2, at + value.length)); b.set(buf); buf = b; }
    buf.set(value, at); at += value.length; postMessage({ load: Math.min(1, at / total) });
  }
  return buf.subarray(0, at);
}

/* the engine's own files too, so that after this the tool also works without internet (sw.js keeps them) */
function engine() { for (const f of ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm", "small.json"]) fetch(f).then(r => r.arrayBuffer()).catch(() => {}); }

async function load(size) {
  if (!file) file = download();
  let buf; try { buf = await file; } finally { file = null; }
  if (size === 768) for (const [i, v] of await (await fetch("small.json")).json()) buf[i] = v;
  postMessage({ load: 1 });
  return ort.InferenceSession.create(buf, { executionProviders: ["wasm"], enableCpuMemArena: false, enableMemPattern: false });
}

/* Make faint leftovers disappear, and drop loose bits much smaller than the garment (a pair of shoes stays a pair) */
function tidy(a, S) {
  const out = new Uint8ClampedArray(S * S), C = 4, N = S / C, on = new Uint8Array(N * N), lab = new Int32Array(N * N), area = [0];
  for (let i = 0; i < a.length; i++) { const t = Math.min(1, Math.max(0, (a[i] - .25) / .5)); out[i] = 255 * t * t * (3 - 2 * t); }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0; for (let j = 0; j < C; j++) for (let i = 0; i < C; i++) s += out[(y * C + j) * S + x * C + i];
    on[y * N + x] = s > 128 * C * C ? 1 : 0;
  }
  for (let k = 0; k < on.length; k++) {
    if (!on[k] || lab[k]) continue;
    const id = area.length, st = [k]; lab[k] = id; let n = 0;
    while (st.length) {
      const p = st.pop(), x = p % N, y = (p - x) / N; n++;
      for (const [q, ok] of [[p - 1, x > 0], [p + 1, x < N - 1], [p - N, y > 0], [p + N, y < N - 1]]) if (ok && on[q] && !lab[q]) { lab[q] = id; st.push(q); }
    }
    area.push(n);
  }
  const big = Math.max(...area), keep = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (lab[y * N + x] && area[lab[y * N + x]] >= big * .08)
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) if (y + j >= 0 && y + j < N && x + i >= 0 && x + i < N) keep[(y + j) * N + x + i] = 1;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (!keep[(y >> 2) * N + (x >> 2)]) out[y * S + x] = 0;
  return big ? out : null;
}

onmessage = async e => {
  const { size, px } = e.data;
  if (!px) { if (!file && !ready) { file = download(); file.then(engine, () => { file = null; }); } return; }
  try {
    if (!ready || readySize !== size) { ready = load(size); readySize = size; }
    const ses = await ready, n = size * size, f = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) { f[i] = (px[i * 4] - 128) / 256; f[n + i] = (px[i * 4 + 1] - 128) / 256; f[2 * n + i] = (px[i * 4 + 2] - 128) / 256; }
    postMessage({ run: true });
    const r = await ses.run({ input: new ort.Tensor("float32", f, [1, 3, size, size]) }), mask = tidy(r.output.data, size);
    if (mask) postMessage({ mask }, [mask.buffer]); else postMessage({ empty: true });
  } catch (x) { ready = null; postMessage({ error: /download|fetch|network/i.test(String(x)) ? "download" : "run", detail: String(x).slice(0, 200) }); }
};
