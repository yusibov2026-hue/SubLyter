// TinyASR WebAssembly worker (multi-threaded with automatic single-thread fallback).
// One shared WASM instance hosts both tinyasr (ASR) and tinylid (language ID).
'use strict';

let MEM = null;
let H = 0;
let ctl = null;
let runTask = null;
let x = null;
let vadBytes = null;
let paraBytes = null;
let lidHandle = 0;
let lidNumLangs = 0;
let lidLangs = [];

const BEAM = 1;
const SPIN = 2000;
const MAX_LOADED_MODELS = 2;
const SLICE_SAMPLES = 80000; // 5 s at 16 kHz

// LRU order: oldest first, newest last
const loadedModels = new Map(); // file -> pointer

function mem() {
  return new Uint8Array(MEM.buffer);
}

function readCStr(p) {
  if (!p) return null;
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
}

function putBytes(bytes) {
  const p = x.tinyasr_alloc(bytes.length);
  mem().set(bytes, p);
  return [p, bytes.length];
}

function putCStr(s) {
  return putBytes(new TextEncoder().encode(String(s) + '\0'));
}

function freeBuf(pair) {
  if (pair && pair[0]) x.tinyasr_dealloc(pair[0], pair[1]);
}

function withPcm(a, fn) {
  const byteLen = a.length * 4;
  const p = x.tinyasr_alloc(byteLen);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try {
    return fn(p);
  } finally {
    x.tinyasr_dealloc(p, byteLen);
  }
}

function parallel_for(n, task, ctx) {
  ctl[1] = n;
  ctl[4] = task;
  ctl[5] = ctx;
  Atomics.store(ctl, 2, 0);
  Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1);
  Atomics.notify(ctl, 0);
  for (;;) {
    const i = Atomics.add(ctl, 2, 1);
    if (i >= n) break;
    runTask(task, ctx, i);
  }
  for (let k = 0, done; (done = Atomics.load(ctl, 3)) < H; k++) {
    if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
  }
}

const helpersList = [];

function terminateHelpers() {
  while (helpersList.length > 0) {
    try { helpersList.pop().terminate(); } catch (_) {}
  }
  H = 0;
  runTask = null;
}

async function instantiateEngine(opts) {
  const now = () => performance.now() / 1000;
  const canMt = Boolean(
    opts.mt &&
    opts.threads > 1 &&
    self.crossOriginIsolated &&
    typeof SharedArrayBuffer === 'function'
  );

  if (canMt) {
    let timeout = null;
    try {
      const helperUrl = opts.helperUrl || new URL('tinyasr-helper.js', self.location.href).href;
      MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
      ctl = new Int32Array(new SharedArrayBuffer(64));
      const mod = new WebAssembly.Module(opts.mt);
      const ex = new WebAssembly.Instance(mod, {
        env: { memory: MEM, now, parallel_for }
      }).exports;
      runTask = ex.tinyasr_web_task;
      if (!runTask) throw new Error('WASM binary is not a threaded build');

      const STACK = 1 << 20;
      const alloc = ex.tinyasr_alloc;
      const count = opts.threads - 1;

      await new Promise((resolve, reject) => {
        let up = 0;
        timeout = setTimeout(() => reject(new Error('TinyASR helper startup timed out')), 10000);
        for (let k = 0; k < count; k++) {
          const w = new Worker(helperUrl);
          helpersList.push(w);
          w.onerror = w.onmessageerror = (e) => {
            if (e && typeof e.preventDefault === 'function') e.preventDefault();
            reject(e instanceof Error ? e : new Error((e && e.message) || 'Helper worker error'));
          };
          w.onmessage = () => {
            if (++up === count) resolve();
          };
          w.postMessage({
            mod,
            name: 'tinyasr',
            memory: MEM,
            ctl,
            top: alloc(STACK) + STACK,
            tls: alloc(ex.__tls_size.value),
            spin: SPIN
          });
        }
      });

      H = helpersList.length;
      for (const w of helpersList) {
        w.onerror = w.onmessageerror = w.onmessage = null;
      }
      return ex;
    } catch (err) {
      terminateHelpers();
      console.warn('[TinyASR] Falling back to single-threaded WASM:', err);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  const ex = new WebAssembly.Instance(new WebAssembly.Module(opts.wasm), {
    env: { now }
  }).exports;
  MEM = ex.memory;
  H = 0;
  return ex;
}

function loadLid(lidBuf) {
  if (!lidBuf || !x || typeof x.tinylid_load !== 'function') return;
  if (lidHandle) {
    try { x.tinylid_free(lidHandle); } catch (_) {}
    lidHandle = 0;
    lidNumLangs = 0;
    lidLangs = [];
  }
  const bytes = new Uint8Array(lidBuf);
  const p = x.tinylid_alloc(bytes.length);
  mem().set(bytes, p);
  lidHandle = x.tinylid_load(p, bytes.length);
  x.tinylid_dealloc(p, bytes.length);
  if (!lidHandle) return;
  if (vadBytes && typeof x.tinylid_set_vad === 'function') {
    const vp = x.tinylid_alloc(vadBytes.length);
    mem().set(vadBytes, vp);
    try { x.tinylid_set_vad(lidHandle, vp, vadBytes.length); } catch (_) {}
    x.tinylid_dealloc(vp, vadBytes.length);
  }
  if (H > 0 && typeof x.tinylid_set_parallel_for === 'function') {
    x.tinylid_set_parallel_for(lidHandle, x.tinyasr_web_parallel_for(), 0, H + 1);
  }
  lidNumLangs = x.tinylid_num_languages(lidHandle);
  lidLangs = [];
  for (let i = 0; i < lidNumLangs; i++) {
    lidLangs.push(readCStr(x.tinylid_language(lidHandle, i)));
  }
}

function touchModel(file) {
  if (!loadedModels.has(file)) return 0;
  const ptr = loadedModels.get(file);
  loadedModels.delete(file);
  loadedModels.set(file, ptr);
  return ptr;
}

function ensureModel(file, buf) {
  const existing = touchModel(file);
  if (existing) return existing;

  while (loadedModels.size >= MAX_LOADED_MODELS) {
    const oldestKey = loadedModels.keys().next().value;
    const oldestPtr = loadedModels.get(oldestKey);
    loadedModels.delete(oldestKey);
    if (oldestPtr) {
      try { x.tinyasr_free(oldestPtr); } catch (_) {}
    }
  }

  const a = putBytes(new Uint8Array(buf));
  const v = putBytes(vadBytes);
  const errPtr = x.tinyasr_alloc(256);
  mem()[errPtr] = 0;
  const ptr = x.tinyasr_load(a[0], a[1], v[0], v[1], errPtr, 256);
  freeBuf(a);
  freeBuf(v);
  const errStr = readCStr(errPtr);
  x.tinyasr_dealloc(errPtr, 256);
  if (!ptr) throw new Error(errStr || ('Could not load TinyASR model ' + file));

  if (paraBytes && typeof x.tinyasr_set_para === 'function') {
    const pb = putBytes(paraBytes);
    const pe = x.tinyasr_alloc(256);
    mem()[pe] = 0;
    try { x.tinyasr_set_para(ptr, pb[0], pb[1], pe, 256); } catch (_) {}
    freeBuf(pb);
    x.tinyasr_dealloc(pe, 256);
  }
  if (H > 0) {
    x.tinyasr_set_parallel_for(ptr, x.tinyasr_web_parallel_for(), 0, H + 1);
  }
  loadedModels.set(file, ptr);
  return ptr;
}

function freeModel(file) {
  const ptr = loadedModels.get(file);
  if (!ptr) return;
  loadedModels.delete(file);
  try { x.tinyasr_free(ptr); } catch (_) {}
}

function freeAllModels() {
  for (const ptr of loadedModels.values()) {
    if (ptr) {
      try { x.tinyasr_free(ptr); } catch (_) {}
    }
  }
  loadedModels.clear();
}

function createFileHandle(modelPtr, lang, beam) {
  const l = putCStr(lang || '');
  const errPtr = x.tinyasr_alloc(512);
  mem()[errPtr] = 0;
  const f = x.tinyasr_file_new(modelPtr, l[0], beam, errPtr, 512);
  const errStr = readCStr(errPtr);
  freeBuf(l);
  x.tinyasr_dealloc(errPtr, 512);
  if (!f) throw new Error(errStr || ('Could not start TinyASR file decoder for ' + lang));
  return f;
}

function speechOnly(a) {
  const hop = 480; // 30 ms at 16 kHz
  const nf = Math.floor(a.length / hop);
  if (!nf) return a.subarray(0, 0);
  const db = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    let e = 0;
    const start = f * hop;
    const end = start + hop;
    for (let i = start; i < end; i++) e += a[i] * a[i];
    db[f] = 10 * Math.log10(e / hop + 1e-12);
  }
  const sorted = Array.from(db).sort((u, v) => u - v);
  const floor = sorted[Math.floor(nf * 0.1)];
  const thr = Math.max(floor + 12, -55);
  const pad = Math.round(0.2 / 0.03);
  const keep = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) {
    if (db[f] > thr) {
      const lo = Math.max(0, f - pad);
      const hi = Math.min(nf - 1, f + pad);
      for (let g = lo; g <= hi; g++) keep[g] = 1;
    }
  }
  let kept = 0;
  for (let f = 0; f < nf; f++) if (keep[f]) kept++;
  const out = new Float32Array(kept * hop);
  let o = 0;
  for (let f = 0; f < nf; f++) {
    if (keep[f]) {
      out.set(a.subarray(f * hop, (f + 1) * hop), o);
      o += hop;
    }
  }
  return out;
}

self.onmessage = async function (ev) {
  const m = ev.data || {};
  const id = m.id;
  try {
    if (m.type === 'init') {
      vadBytes = m.vad ? new Uint8Array(m.vad) : null;
      paraBytes = m.para ? new Uint8Array(m.para) : null;
      x = await instantiateEngine(m);
      if (m.lid) loadLid(m.lid);
      self.postMessage({
        type: 'ready',
        id,
        threads: H + 1,
        mt: H > 0,
        lidReady: Boolean(lidHandle),
        lidLangs
      });
    } else if (m.type === 'loadLid') {
      loadLid(m.buf);
      self.postMessage({
        type: 'lidReady',
        id,
        lidReady: Boolean(lidHandle),
        lidLangs
      });
    } else if (m.type === 'ensureModel') {
      const t0 = performance.now();
      ensureModel(m.file, m.buf);
      self.postMessage({ type: 'modelReady', id, file: m.file, ms: performance.now() - t0 });
    } else if (m.type === 'hasModel') {
      self.postMessage({ type: 'hasModel', id, file: m.file, loaded: loadedModels.has(m.file) });
    } else if (m.type === 'detectLang') {
      if (!lidHandle || !lidNumLangs) {
        self.postMessage({ type: 'detectResult', id, probs: null, lidLangs });
        return;
      }
      const raw = m.pcm instanceof Float32Array ? m.pcm : new Float32Array(m.pcm);
      const sp = speechOnly(raw);
      const clip = sp.length >= 8000 ? sp.subarray(0, Math.min(sp.length, 30 * 16000)) : raw.subarray(0, Math.min(raw.length, 30 * 16000));
      if (clip.length === 0) {
        self.postMessage({ type: 'detectResult', id, probs: null, lidLangs });
        return;
      }
      const a = x.tinylid_alloc(clip.length * 4);
      const o = x.tinylid_alloc(lidNumLangs * 4);
      new Float32Array(MEM.buffer, a, clip.length).set(clip);
      const predict = H > 0 && typeof x.tinylid_predict_parallel === 'function'
        ? x.tinylid_predict_parallel
        : x.tinylid_predict;
      const rc = predict(lidHandle, a, clip.length, 16000, 0, o);
      const probs = rc === 0 ? Array.from(new Float32Array(MEM.buffer, o, lidNumLangs)) : null;
      x.tinylid_dealloc(a, clip.length * 4);
      x.tinylid_dealloc(o, lidNumLangs * 4);
      self.postMessage({ type: 'detectResult', id, probs, lidLangs });
    } else if (m.type === 'transcribe') {
      const modelPtr = touchModel(m.file);
      if (!modelPtr) throw new Error('TinyASR model not loaded in worker: ' + m.file);
      const pcm = m.pcm instanceof Float32Array ? m.pcm : new Float32Array(m.pcm);
      const beam = typeof m.beam === 'number' && m.beam >= 0 ? m.beam : BEAM;
      const f = createFileHandle(modelPtr, m.lang, beam);
      try {
        if (m.glossary && typeof x.tinyasr_file_set_context === 'function') {
          const g = putCStr(m.glossary);
          try { x.tinyasr_file_set_context(f, 0, g[0], 0, 1.5); } finally { freeBuf(g); }
        }
        const words = [];
        const totalSec = pcm.length / 16000;
        const drain = () => {
          for (let r; (r = x.tinyasr_file_next(f));) {
            const parsed = JSON.parse(readCStr(r) || '[]');
            if (Array.isArray(parsed)) {
              for (let i = 0; i < parsed.length; i++) words.push(parsed[i]);
            }
          }
          if (totalSec > 0) {
            const pos = x.tinyasr_file_position(f);
            self.postMessage({
              type: 'progress',
              id,
              fraction: Math.min(1, Math.max(0, pos / totalSec))
            });
          }
        };
        for (let off = 0; off < pcm.length; off += SLICE_SAMPLES) {
          const slice = pcm.subarray(off, Math.min(off + SLICE_SAMPLES, pcm.length));
          withPcm(slice, (p) => x.tinyasr_file_push(f, p, slice.length));
          drain();
        }
        x.tinyasr_file_finish(f);
        drain();
        const finalLang = readCStr(x.tinyasr_file_lang(f)) || m.lang;
        self.postMessage({
          type: 'result',
          id,
          lang: finalLang,
          file: m.file,
          words,
          threads: H + 1
        });
      } finally {
        x.tinyasr_file_free(f);
      }
    } else if (m.type === 'freeModel') {
      freeModel(m.file);
      self.postMessage({ type: 'ok', id });
    } else if (m.type === 'freeAll') {
      freeAllModels();
      self.postMessage({ type: 'ok', id });
    } else if (m.type === 'dispose') {
      freeAllModels();
      if (lidHandle && x && typeof x.tinylid_free === 'function') {
        try { x.tinylid_free(lidHandle); } catch (_) {}
        lidHandle = 0;
      }
      terminateHelpers();
      self.postMessage({ type: 'ok', id });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      error: String((err && err.message) || err)
    });
  }
};
