// Dedicated Web Worker for on-device Turkish speech recognition using TinyASR (Apache-2.0)
// Runs single-threaded WebAssembly (works on standard GitHub Pages without COOP/COEP headers).
'use strict';

let ex = null;
let MEM = null;
let modelPtr = 0;

const mem = () => new Uint8Array(MEM.buffer);

function readCStr(ptr) {
  if (!ptr) return null;
  const m = mem();
  let end = ptr;
  while (m[end]) end++;
  return new TextDecoder().decode(m.slice(ptr, end));
}

function allocBytes(bytes) {
  const ptr = ex.tinyasr_alloc(bytes.length);
  mem().set(bytes, ptr);
  return [ptr, bytes.length];
}

function allocCStr(text) {
  return allocBytes(new TextEncoder().encode(text + '\0'));
}

function freeBytes([ptr, len]) {
  ex.tinyasr_dealloc(ptr, len);
}

function withPcm(samples, fn) {
  const byteLen = samples.length * 4;
  const ptr = ex.tinyasr_alloc(byteLen);
  new Float32Array(MEM.buffer, ptr, samples.length).set(samples);
  try {
    return fn(ptr);
  } finally {
    ex.tinyasr_dealloc(ptr, byteLen);
  }
}

function hasAudibleSpeech(pcm) {
  let sumSq = 0;
  const step = Math.max(1, Math.floor(pcm.length / 16000));
  let count = 0;
  for (let i = 0; i < pcm.length; i += step) {
    const v = pcm[i];
    sumSq += v * v;
    count++;
  }
  const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
  return rms > 0.002;
}

function runFilePass(pcm, lang, beam, onProgress) {
  const l = allocCStr(lang);
  const errPtr = ex.tinyasr_alloc(512);
  mem()[errPtr] = 0;
  const f = ex.tinyasr_file_new(modelPtr, l[0], beam, errPtr, 512);
  const errMsg = readCStr(errPtr);
  freeBytes(l);
  ex.tinyasr_dealloc(errPtr, 512);
  if (!f) {
    throw new Error(errMsg || `Could not open TinyASR file decoder for "${lang}"`);
  }

  const words = [];
  const totalSec = pcm.length / 16000;
  const drain = () => {
    for (let r; (r = ex.tinyasr_file_next(f)); ) {
      const parsed = JSON.parse(readCStr(r));
      if (Array.isArray(parsed)) {
        for (const w of parsed) {
          if (w && typeof w.text === 'string' && w.text.trim()) {
            words.push(w);
          }
        }
      }
      if (onProgress && totalSec > 0) {
        const pos = ex.tinyasr_file_position(f);
        onProgress(Math.min(1, pos / totalSec));
      }
    }
  };

  try {
    const CHUNK = 80000; // 5s at 16 kHz
    for (let off = 0; off < pcm.length; off += CHUNK) {
      const slice = pcm.subarray(off, Math.min(off + CHUNK, pcm.length));
      withPcm(slice, (ptr) => ex.tinyasr_file_push(f, ptr, slice.length));
      drain();
    }
    ex.tinyasr_file_finish(f);
    drain();
    const detectedLang = readCStr(ex.tinyasr_file_lang(f)) || lang;
    return { words, lang: detectedLang };
  } finally {
    ex.tinyasr_file_free(f);
  }
}

onmessage = (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      const t0 = performance.now();
      const mod = new WebAssembly.Module(msg.wasm);
      ex = new WebAssembly.Instance(mod, {
        env: { now: () => performance.now() / 1000 },
      }).exports;
      MEM = ex.memory;

      const modelBytes = allocBytes(new Uint8Array(msg.model));
      const vadBytes = allocBytes(new Uint8Array(msg.vad));
      const errPtr = ex.tinyasr_alloc(256);
      mem()[errPtr] = 0;

      modelPtr = ex.tinyasr_load(modelBytes[0], modelBytes[1], vadBytes[0], vadBytes[1], errPtr, 256);
      freeBytes(modelBytes);
      freeBytes(vadBytes);
      const errMsg = readCStr(errPtr);
      ex.tinyasr_dealloc(errPtr, 256);

      if (!modelPtr) {
        throw new Error(errMsg || 'Could not load Turkish TinyASR model');
      }

      postMessage({
        type: 'ready',
        loadMs: Math.round(performance.now() - t0),
        version: ex.tinyasr_version ? ex.tinyasr_version() : null,
      });
    } else if (msg.type === 'transcribe') {
      if (!ex || !modelPtr) {
        throw new Error('TinyASR worker is not initialized');
      }
      const pcm = msg.pcm instanceof Float32Array ? msg.pcm : new Float32Array(msg.pcm);
      const lang = msg.lang || 'tr';
      // Default beam=1 (greedy), matching dkaraush/tinyasr official web demo and avoiding beam=4 dropped-chunk edge cases
      const reqBeam = typeof msg.beam === 'number' ? msg.beam : 1;
      const totalSec = pcm.length / 16000;
      const t0 = performance.now();

      let res = runFilePass(pcm, lang, reqBeam, (done) => {
        postMessage({ type: 'progress', done });
      });
      let usedBeam = reqBeam === 0 ? 4 : reqBeam;

      // Defensive fallback: if primary pass yields 0 words on audible speech, try alternate decoder mode
      if (res.words.length === 0 && hasAudibleSpeech(pcm)) {
        const altBeam = reqBeam === 1 ? 0 : 1;
        res = runFilePass(pcm, lang, altBeam, (done) => {
          postMessage({ type: 'progress', done });
        });
        usedBeam = altBeam === 0 ? 4 : altBeam;
      }

      const elapsedSec = (performance.now() - t0) / 1000;
      postMessage({
        type: 'done',
        words: res.words,
        lang: res.lang,
        beam: usedBeam,
        durationSec: totalSec,
        elapsedSec,
        rtf: totalSec > 0 ? elapsedSec / totalSec : 0,
      });
    }
  } catch (err) {
    postMessage({
      type: 'error',
      text: err && err.message ? err.message : String(err),
    });
  }
};
