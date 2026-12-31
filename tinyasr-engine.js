/* On-device Turkish speech recognition (TinyASR WASM) + reading alignment & pause analyzer.
 * Pure analysis functions are also exported via module.exports for Node.js unit tests.
 */
(function (root) {
  'use strict';

  const MODEL_CACHE_NAME = 'tinyasr-models-v1';
  const MODEL_FILES = {
    model: {
      cacheKey: 'https://tinyasr.local/models/tr-az.tzf.gz',
      urls: [
        'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/tr-az.tzf.gz',
        'https://dkaraush.github.io/tinyasr/models/tr-az.tzf.gz',
      ],
      approxBytes: 31313500,
      label: 'Turkish speech model (tr-az)',
    },
    vad: {
      cacheKey: 'https://tinyasr.local/models/silero_vad.onnx.gz',
      urls: [
        'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz',
        'https://dkaraush.github.io/tinyasr/models/silero_vad.onnx.gz',
      ],
      approxBytes: 1936861,
      label: 'Silero VAD',
    },
  };

  const TR_VOWELS = new Set('âîûÂÎÛaeıioöuüAEIİOÖUÜ'.split(''));

  // Common Turkish Grade 1–2 morphological suffix patterns to suggest when a child hesitates on them
  const TR_PATTERN_RULES = [
    { re: /(?:y?[ae]m[ıiuü]yord[uü]?|y?[ae]m[ıiuü]yor)/i, pattern: '-yemiyor / -amıyor', note: 'inability + continuous' },
    { re: /(?:m[ıiuü]yord[uü]|m[ıiuü]yor)/i, pattern: '-mıyor / -miyor', note: 'negative continuous' },
    { re: /(?:[ıiuü]?yord[uü]k?|[ıiuü]?yorlard[ıi])/, pattern: '-yordu', note: 'past continuous' },
    { re: /(?:y?[ae]c[ae][kğ][ıiuü]?m?|y?[ae]c[ae]kl[ae]r)/, pattern: '-acak / -ecek', note: 'future tense' },
    { re: /(?:[dt][ıiuü][kğ][ıiuü]n?[ıiuü]?|t[ıiuü][kğ][ıiuü])/, pattern: '-dığı / -diği', note: 'participle + softening' },
    { re: /(?:[dt][ae]yd[ıi]|y[dt][ıiuü])/, pattern: '-deydi / -daydı', note: 'locative + past' },
    { re: /(?:[dt][ae]ki)/, pattern: '-deki / -daki', note: 'locative + -ki' },
    { re: /(?:l[ae]r[ıiuü]?n?[dt]?[ae]n?|l[ae]r[ıiuü]?n?[dt]?[ae])/, pattern: '-ler / -lar + case', note: 'plural + case chain' },
    { re: /(?:[dt][ae]n)$/, pattern: '-den / -dan / -ten / -tan', note: 'ablative' },
    { re: /(?:m[ıiuü]ş[dt]?[ıiuü]?)$/, pattern: '-miş / -mış', note: 'reported past' },
  ];

  // ---------- Pure Turkish Text & Alignment Utilities ----------

  function normalizeTrLower(str) {
    return String(str || '')
      .normalize('NFC')
      .replace(/İ/g, 'i')
      .replace(/I/g, 'ı')
      .toLowerCase();
  }

  function normalizeTrCompare(str) {
    return normalizeTrLower(str)
      .replace(/['’`´]/g, '')
      .replace(/â/g, 'a')
      .replace(/î/g, 'i')
      .replace(/û/g, 'u')
      .replace(/[^\p{L}\p{N}]/gu, '');
  }

  function countTrSyllables(word) {
    let n = 0;
    for (const ch of String(word || '').normalize('NFC')) {
      if (TR_VOWELS.has(ch)) n++;
    }
    return n;
  }

  function fmtClock(totalSec) {
    const s = Math.max(0, Math.floor(Number(totalSec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function tokenizePassage(text) {
    if (!text) return [];
    const norm = String(text).normalize('NFC');
    const matches = norm.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
    return matches.map((raw) => ({
      raw,
      norm: normalizeTrCompare(raw),
    })).filter((t) => t.norm.length > 0);
  }

  function normalizeAsrWords(rawWords) {
    const out = [];
    for (const item of rawWords || []) {
      if (!item || typeof item.text !== 'string') continue;
      const start = Number(item.start) || 0;
      const end = Number(item.end) || start;
      const parts = item.text.normalize('NFC').match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
      if (!parts.length) continue;
      const step = parts.length > 1 ? (end - start) / parts.length : 0;
      parts.forEach((p, idx) => {
        const norm = normalizeTrCompare(p);
        if (!norm) return;
        out.push({
          raw: p,
          display: parts.length === 1 ? item.text.trim() : p,
          norm,
          start: start + idx * step,
          end: parts.length === 1 ? end : start + (idx + 1) * step,
        });
      });
    }
    return out;
  }

  function charEditDistance(a, b) {
    const m = a.length;
    const n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      curr[0] = i;
      const ca = a[i - 1];
      for (let j = 1; j <= n; j++) {
        const cost = ca === b[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }
    return prev[n];
  }

  function wordSubCost(refNorm, hypNorm) {
    if (refNorm === hypNorm) return 0;
    const maxLen = Math.max(refNorm.length, hypNorm.length);
    const dist = charEditDistance(refNorm, hypNorm);
    const ratio = maxLen > 0 ? dist / maxLen : 1;
    // Soft cost for near-identical words (helps keep alignment locked onto the right words)
    if (ratio <= 0.25) return 0.35;
    if (ratio <= 0.45) return 0.65;
    return 1.05;
  }

  /**
   * Aligns printed reference tokens with timestamped ASR tokens using weighted Levenshtein DP.
   * Returns array of ops: { op: 'match'|'sub'|'del'|'ins', ref?, hyp? }
   */
  function alignTokens(refTokens, hypTokens) {
    const m = refTokens.length;
    const n = hypTokens.length;
    const GAP_DEL = 0.85;
    const GAP_INS = 0.85;

    const dp = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
    const back = Array.from({ length: m + 1 }, () => new Uint8Array(n + 1)); // 1=diag, 2=up(del), 3=left(ins)

    for (let i = 1; i <= m; i++) {
      dp[i][0] = i * GAP_DEL;
      back[i][0] = 2;
    }
    for (let j = 1; j <= n; j++) {
      dp[0][j] = j * GAP_INS;
      back[0][j] = 3;
    }

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const sub = dp[i - 1][j - 1] + wordSubCost(refTokens[i - 1].norm, hypTokens[j - 1].norm);
        const del = dp[i - 1][j] + GAP_DEL;
        const ins = dp[i][j - 1] + GAP_INS;

        if (sub <= del && sub <= ins) {
          dp[i][j] = sub;
          back[i][j] = 1;
        } else if (del <= ins) {
          dp[i][j] = del;
          back[i][j] = 2;
        } else {
          dp[i][j] = ins;
          back[i][j] = 3;
        }
      }
    }

    const ops = [];
    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      const b = back[i][j];
      if (i > 0 && j > 0 && b === 1) {
        const ref = refTokens[i - 1];
        const hyp = hypTokens[j - 1];
        ops.push({
          op: ref.norm === hyp.norm ? 'match' : 'sub',
          ref,
          hyp,
        });
        i--;
        j--;
      } else if (i > 0 && (j === 0 || b === 2)) {
        ops.push({ op: 'del', ref: refTokens[i - 1], hyp: null });
        i--;
      } else {
        ops.push({ op: 'ins', ref: null, hyp: hypTokens[j - 1] });
        j--;
      }
    }
    ops.reverse();
    return ops;
  }

  function isLikelyPrefixRestart(extraNorm, targetNorm) {
    if (!extraNorm || !targetNorm) return false;
    if (extraNorm === targetNorm) return true;
    if (extraNorm.length >= 2 && targetNorm.startsWith(extraNorm)) return true;
    if (extraNorm.length >= 3 && targetNorm.length >= 4 && charEditDistance(extraNorm, targetNorm.slice(0, extraNorm.length)) <= 1) {
      return true;
    }
    return false;
  }

  function suggestPatternsFromWords(trickyWords) {
    const picked = [];
    const seen = new Set();
    for (const w of trickyWords) {
      const norm = normalizeTrLower(w);
      if (norm.length < 5) continue;
      for (const rule of TR_PATTERN_RULES) {
        if (rule.re.test(norm) && !seen.has(rule.pattern)) {
          seen.add(rule.pattern);
          picked.push({ pattern: rule.pattern, example: w, status: 'practice' });
          break;
        }
      }
      if (picked.length >= 2) break;
    }
    if (!picked.length) {
      const longWord = trickyWords.find((w) => countTrSyllables(w) >= 4);
      if (longWord) {
        picked.push({
          pattern: '4+ syllable words',
          example: longWord,
          status: 'practice',
        });
      }
    }
    return picked;
  }

  /**
   * Gentle windowed dynamic leveler for quiet child voices recorded on a table mic.
   * Boosts speech windows well above the room noise floor toward ~-4 dBFS without
   * amplifying silence or clipping louder nearby parent speech.
   */
  function normalizeChildSpeechPcm(pcm, sampleRate = 16000) {
    const n = pcm.length;
    if (!n) {
      return {
        pcm: new Float32Array(0),
        stats: { durationSec: 0, rawPeakDb: -100, noiseFloorDb: -100, avgBoostDb: 0 },
      };
    }

    // 1. Measure raw peak and 50 ms frame RMS distribution to estimate room noise floor
    let rawPeak = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(pcm[i]);
      if (a > rawPeak) rawPeak = a;
    }

    const frameLen = Math.max(1, Math.floor(sampleRate * 0.05));
    const nFrames = Math.max(1, Math.floor(n / frameLen));
    const frameRms = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      let sum = 0;
      const start = f * frameLen;
      const end = Math.min(n, start + frameLen);
      for (let i = start; i < end; i++) sum += pcm[i] * pcm[i];
      frameRms[f] = Math.sqrt(sum / Math.max(1, end - start));
    }
    const sortedRms = Array.from(frameRms).sort((a, b) => a - b);
    const noiseFloor = sortedRms[Math.floor(nFrames * 0.15)] || 0;
    const speechThresh = Math.max(noiseFloor * 2.2, 0.0025);

    // 2. Compute smooth per-1s-window target gain (capped at 14x / +23 dB)
    const winLen = sampleRate; // 1.0 s blocks
    const nWins = Math.max(1, Math.ceil(n / winLen));
    const winGain = new Float32Array(nWins);
    const TARGET_PEAK = 0.65;
    const MAX_GAIN = 14.0;
    let boostSum = 0;
    let boostedWins = 0;

    for (let w = 0; w < nWins; w++) {
      const s = w * winLen;
      const e = Math.min(n, s + winLen);
      let pk = 0;
      let sum = 0;
      for (let i = s; i < e; i++) {
        const v = pcm[i];
        const a = Math.abs(v);
        if (a > pk) pk = a;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / Math.max(1, e - s));
      if (rms > speechThresh && pk > 0.003) {
        const g = Math.max(1.0, Math.min(MAX_GAIN, TARGET_PEAK / pk));
        winGain[w] = g;
        boostSum += g;
        boostedWins++;
      } else {
        winGain[w] = 1.0;
      }
    }

    // 3. Apply linearly interpolated gain across window centers + soft limiter above 0.95
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const pos = i / winLen - 0.5;
      const w0 = Math.max(0, Math.min(nWins - 1, Math.floor(pos)));
      const w1 = Math.max(0, Math.min(nWins - 1, w0 + 1));
      const frac = Math.max(0, Math.min(1, pos - w0));
      const g = winGain[w0] + (winGain[w1] - winGain[w0]) * frac;
      let y = pcm[i] * g;
      if (y > 0.95 || y < -0.95) y = Math.tanh(y);
      out[i] = y;
    }

    const toDb = (x) => (x > 1e-6 ? Math.round(20 * Math.log10(x)) : -100);
    const avgGain = boostedWins > 0 ? boostSum / boostedWins : 1.0;
    return {
      pcm: out,
      stats: {
        durationSec: n / sampleRate,
        rawPeakDb: toDb(rawPeak),
        noiseFloorDb: toDb(noiseFloor),
        avgBoostDb: Math.round(20 * Math.log10(avgGain)),
      },
    };
  }

  /**
   * Deterministic Turkish reading analysis from TinyASR timestamped words + optional printed passage.
   * Returns an object matching the PWA's renderAnalysisCard() & progress.py schema.
   */
  function analyzeTurkishTranscript({
    words,
    passageText = '',
    parentCues = null,
    fallbackSec = 0,
    audioDurationSec = 0,
  } = {}) {
    const hyp = normalizeAsrWords(words);
    const ref = tokenizePassage(passageText);

    const hasWords = hyp.length > 0;
    const speechStart = hasWords ? hyp[0].start : 0;
    const speechEnd = hasWords ? hyp[hyp.length - 1].end : 0;
    const rawSpanSec = hasWords
      ? Math.max(1, Math.round(hyp.length >= 2 ? speechEnd - speechStart : speechEnd))
      : 0;

    // Detect if TinyASR / Silero VAD missed a large part of the recording
    const totalDur = Math.max(Number(audioDurationSec) || 0, Number(fallbackSec) || 0);
    let coverageWarning = '';
    if (!hasWords && totalDur >= 2) {
      coverageWarning = `TinyASR detected 0 words in ${fmtClock(totalDur)} of audio. The voice may have been too quiet or filtered by the mic.`;
    } else if (hasWords && totalDur >= 20 && (speechStart >= 12 || rawSpanSec < totalDur * 0.4)) {
      coverageWarning = `TinyASR only captured ${hyp.length} word${hyp.length === 1 ? '' : 's'} between ${fmtClock(speechStart)} and ${fmtClock(speechEnd)} (out of ${fmtClock(totalDur)} recorded). Earlier or quieter words may have been missed by VAD.`;
    }

    const speechSpanSec =
      hasWords && !coverageWarning
        ? rawSpanSec
        : Math.max(1, Math.round(totalDur || rawSpanSec || 1));

    // 1. Inter-word pause & stretched-word detection
    const gaps = [];
    const hesitations = [];
    const trickyWordCandidates = [];
    let longestPause = { sec: 0, word: '', at: 0 };

    for (let i = 0; i < hyp.length; i++) {
      const cur = hyp[i];
      const wordDur = Math.max(0, cur.end - cur.start);
      if (i > 0) {
        const gap = Math.max(0, cur.start - hyp[i - 1].end);
        gaps.push(gap);
        if (gap > longestPause.sec) {
          longestPause = { sec: gap, word: cur.raw, at: cur.start };
        }
        if (gap >= 1.5) {
          hesitations.push(`${cur.raw} @ ${fmtClock(cur.start)} (${gap.toFixed(1)}s pause before)`);
          trickyWordCandidates.push(cur.raw);
        }
      }
      if (wordDur >= 1.6 && cur.norm.length >= 5) {
        const tag = `${cur.raw} @ ${fmtClock(cur.start)} (${wordDur.toFixed(1)}s stretched)`;
        if (!hesitations.some((h) => h.startsWith(`${cur.raw} @ ${fmtClock(cur.start)}`))) {
          hesitations.push(tag);
          trickyWordCandidates.push(cur.raw);
        }
      }
    }

    // 2. Alignment against printed passage (if provided)
    const verify_by_ear = [];
    const self_corrections = [];
    const alignedView = [];
    let matchedCount = 0;

    if (ref.length > 0 && hyp.length > 0) {
      const ops = alignTokens(ref, hyp);
      let lastTime = speechStart;

      for (let idx = 0; idx < ops.length; idx++) {
        const item = ops[idx];
        const next = ops[idx + 1];

        if (item.op === 'match') {
          matchedCount++;
          lastTime = item.hyp.start;
          alignedView.push({ status: 'ok', text: item.ref.raw, start: item.hyp.start });
        } else if (item.op === 'ins') {
          lastTime = item.hyp.start;
          // Check if this extra word is actually a restart / self-correction right before the matched target
          if (next && next.op === 'match' && isLikelyPrefixRestart(item.hyp.norm, next.ref.norm)) {
            self_corrections.push(
              `${next.ref.raw} @ ${fmtClock(item.hyp.start)} (restarted: "${item.hyp.raw}" → "${next.ref.raw}")`
            );
            trickyWordCandidates.push(next.ref.raw);
            alignedView.push({ status: 'self', text: item.hyp.raw, start: item.hyp.start });
          } else {
            verify_by_ear.push(`"${item.hyp.raw}" @ ${fmtClock(item.hyp.start)} — extra word heard`);
            alignedView.push({ status: 'extra', text: item.hyp.raw, start: item.hyp.start });
          }
        } else if (item.op === 'sub') {
          lastTime = item.hyp.start;
          const dist = charEditDistance(item.ref.norm, item.hyp.norm);
          const conf = dist === 1 && item.ref.norm.length >= 6 ? 'low' : 'medium';
          verify_by_ear.push(
            `${item.ref.raw} @ ${fmtClock(item.hyp.start)} — TinyASR heard "${item.hyp.raw}" (${conf} confidence)`
          );
          trickyWordCandidates.push(item.ref.raw);
          alignedView.push({
            status: 'diff',
            text: item.ref.raw,
            heard: item.hyp.raw,
            start: item.hyp.start,
          });
        } else if (item.op === 'del') {
          verify_by_ear.push(`${item.ref.raw} @ ${fmtClock(lastTime)} — possibly skipped`);
          trickyWordCandidates.push(item.ref.raw);
          alignedView.push({ status: 'miss', text: item.ref.raw, start: lastTime });
        }
      }
    }

    // 3. Pacing & prosody summary (honest, deterministic metrics)
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const medianGap = sortedGaps.length ? sortedGaps[Math.floor(sortedGaps.length / 2)] : 0;
    const pauseCount = gaps.filter((g) => g >= 1.5).length;
    const wordBasis = ref.length || hyp.length;
    const wpm = speechSpanSec > 0 && wordBasis > 0 ? (60 * wordBasis) / speechSpanSec : 0;

    let prosody;
    if (!hasWords) {
      prosody = 'No speech detected by Silero VAD / TinyASR. Check microphone level or listen to the recording.';
    } else {
      const rhythmDesc =
        medianGap >= 0.65
          ? 'deliberate word-by-word pacing'
          : medianGap >= 0.25
          ? 'steady phrasing with short word breaks'
          : 'connected, smooth phrasing';
      const pausePart =
        pauseCount > 0
          ? `${pauseCount} pause${pauseCount === 1 ? '' : 's'} ≥1.5s (longest ${longestPause.sec.toFixed(1)}s before "${longestPause.word}")`
          : 'no pauses ≥1.5s';
      prosody = `On-device timing (TinyASR): ${rhythmDesc} (median gap ${medianGap.toFixed(2)}s, ${pausePart}).`;
    }

    // 4. Parent-friendly notes summary
    let notes = '';
    if (!hasWords) {
      notes = 'TinyASR detected no Turkish speech in this recording.';
    } else if (ref.length > 0) {
      const matchPct = Math.round((100 * matchedCount) / ref.length);
      notes = `Offline TinyASR matched ${matchedCount}/${ref.length} passage words (${matchPct}%) in ${fmtClock(speechSpanSec)} (~${wpm.toFixed(1)} WPM).`;
      if (self_corrections.length) {
        notes += ` ${self_corrections.length} restart/self-correction${self_corrections.length === 1 ? '' : 's'} noted (positive decoding sign).`;
      }
      if (verify_by_ear.length) {
        notes += ` Tap the ${verify_by_ear.length} amber chip${verify_by_ear.length === 1 ? '' : 's'} to verify by ear.`;
      }
    } else {
      notes = `Offline TinyASR transcribed ${hyp.length} spoken words in ${fmtClock(speechSpanSec)} (~${wpm.toFixed(1)} WPM). Paste the printed passage above to enable word-by-word alignment.`;
    }

    // Include live parent prompt timestamps if any were tapped
    const adult_prompts =
      parentCues && Array.isArray(parentCues.prompt)
        ? parentCues.prompt.map((t) => `Parent prompt @ ${t}`)
        : [];

    const suggested_patterns = suggestPatternsFromWords(trickyWordCandidates);

    return {
      engine: 'tinyasr',
      printed_passage: passageText || '',
      transcript_words: hyp,
      transcript_text: (words || []).map((w) => w.text).join(' ').replace(/\s+([.,!?;:])/g, '$1').trim(),
      aligned_view: alignedView,
      speech_start: speechStart,
      speech_end: speechEnd,
      audio_duration_sec: totalDur,
      coverage_warning: coverageWarning,
      estimated_reading_seconds: speechSpanSec,
      title_read: 'unknown',
      hesitations,
      prosody,
      self_corrections,
      adult_prompts,
      verify_by_ear,
      notes,
      suggested_patterns,
    };
  }

  // Export pure utilities for Node unit tests
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      normalizeTrLower,
      normalizeTrCompare,
      tokenizePassage,
      normalizeAsrWords,
      alignTokens,
      normalizeChildSpeechPcm,
      analyzeTurkishTranscript,
      suggestPatternsFromWords,
      MODEL_FILES,
    };
    return;
  }

  // ---------- Browser Runtime (Cache Storage + Audio Resampling + Worker) ----------

  let worker = null;
  let workerReady = false;
  let initPromise = null;

  async function gunzipBuffer(buf) {
    const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
    if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
    if (typeof DecompressionStream !== 'function') {
      throw new Error('This browser lacks DecompressionStream("gzip"); update Safari/Chrome to run TinyASR offline.');
    }
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }

  async function isModelCached() {
    if (typeof caches === 'undefined') return false;
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const [m, v] = await Promise.all([
        cache.match(MODEL_FILES.model.cacheKey),
        cache.match(MODEL_FILES.vad.cacheKey),
      ]);
      return Boolean(m && v);
    } catch {
      return false;
    }
  }

  async function clearModelCache() {
    if (worker) {
      worker.terminate();
      worker = null;
      workerReady = false;
      initPromise = null;
    }
    if (typeof caches !== 'undefined') {
      await caches.delete(MODEL_CACHE_NAME);
    }
  }

  async function fetchWithFallbackAndCache(spec, onProgress) {
    let cache = null;
    if (typeof caches !== 'undefined') {
      try {
        cache = await caches.open(MODEL_CACHE_NAME);
        const hit = await cache.match(spec.cacheKey);
        if (hit) {
          const buf = await hit.arrayBuffer();
          if (onProgress) onProgress(buf.byteLength, buf.byteLength, true);
          return buf;
        }
      } catch {
        cache = null;
      }
    }

    let lastErr = null;
    for (const url of spec.urls) {
      try {
        const resp = await fetch(url, { mode: 'cors' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${new URL(url).host}`);
        const total = Number(resp.headers.get('content-length')) || spec.approxBytes;
        let buf;
        if (resp.body && resp.body.getReader) {
          const reader = resp.body.getReader();
          const chunks = [];
          let got = 0;
          if (onProgress) onProgress(0, total, false);
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            got += value.byteLength;
            if (onProgress) onProgress(got, Math.max(total, got), false);
          }
          buf = await new Blob(chunks).arrayBuffer();
        } else {
          buf = await resp.arrayBuffer();
          if (onProgress) onProgress(buf.byteLength, buf.byteLength, false);
        }

        if (cache) {
          try {
            await cache.put(
              spec.cacheKey,
              new Response(buf.slice(0), {
                headers: { 'Content-Type': 'application/gzip' },
              })
            );
          } catch {
            // Quota or private browsing: proceed with in-memory buffer
          }
        }
        return buf;
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(`Could not download ${spec.label}: ${lastErr ? lastErr.message : 'network error'}`);
  }

  async function loadWasmBinary(basePath) {
    const base = (basePath || './tinyasr/').replace(/\/?$/, '/');
    try {
      const r = await fetch(base + 'tinyasr-relaxed.wasm');
      if (r.ok) {
        const bytes = await r.arrayBuffer();
        if (WebAssembly.validate(bytes)) return bytes;
      }
    } catch {
      // Fallback to baseline SIMD128 build
    }
    const r2 = await fetch(base + 'tinyasr.wasm');
    if (!r2.ok) throw new Error(`Could not load ${base}tinyasr.wasm (HTTP ${r2.status})`);
    return r2.arrayBuffer();
  }

  async function ensureReady(onStatus, basePath = './tinyasr/') {
    if (worker && workerReady) return;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      try {
        const cached = await isModelCached();
        if (onStatus) {
          onStatus(
            cached
              ? { phase: 'loading', text: 'Loading cached Turkish voice model…', pct: 0.2 }
              : { phase: 'downloading', text: 'Downloading Turkish voice model (~33 MB, one-time)…', pct: 0 }
          );
        }

        const totalApprox = MODEL_FILES.model.approxBytes + MODEL_FILES.vad.approxBytes;
        let vadGot = 0;
        let modelGot = 0;
        const reportDl = (isCached) => {
          if (!onStatus || isCached) return;
          const got = vadGot + modelGot;
          const pct = Math.min(0.99, got / totalApprox);
          onStatus({
            phase: 'downloading',
            text: `Downloading Turkish model (one-time, stays offline): ${(got / 1e6).toFixed(1)} / ${(totalApprox / 1e6).toFixed(1)} MB`,
            pct,
          });
        };

        const [wasmBuf, vadGz, modelGz] = await Promise.all([
          loadWasmBinary(basePath),
          fetchWithFallbackAndCache(MODEL_FILES.vad, (got, _tot, hit) => {
            vadGot = got;
            reportDl(hit);
          }),
          fetchWithFallbackAndCache(MODEL_FILES.model, (got, _tot, hit) => {
            modelGot = got;
            reportDl(hit);
          }),
        ]);

        if (onStatus) {
          onStatus({ phase: 'loading', text: 'Unpacking & initializing Turkish WASM engine…', pct: 0.85 });
        }

        const [vadBuf, modelBuf] = await Promise.all([gunzipBuffer(vadGz), gunzipBuffer(modelGz)]);

        const workerUrl = (basePath || './tinyasr/').replace(/\/?$/, '/') + 'worker.js';
        const w = new Worker(workerUrl);

        await new Promise((resolve, reject) => {
          w.onerror = (ev) => reject(new Error(ev.message || 'TinyASR worker failed to start'));
          w.onmessage = (ev) => {
            const m = ev.data;
            if (m.type === 'ready') {
              resolve(m);
            } else if (m.type === 'error') {
              reject(new Error(m.text));
            }
          };
          w.postMessage({ type: 'init', wasm: wasmBuf, vad: vadBuf, model: modelBuf }, [wasmBuf, vadBuf, modelBuf]);
        });

        worker = w;
        workerReady = true;
      } catch (err) {
        if (worker) {
          worker.terminate();
          worker = null;
        }
        workerReady = false;
        initPromise = null;
        throw err;
      }
    })();

    return initPromise;
  }

  async function decodeBlobTo16kMono(blob) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AudioCtx || !OfflineCtx) {
      throw new Error('Web Audio API is unavailable in this browser.');
    }
    const rawBuf = await blob.arrayBuffer();
    const ctx = new AudioCtx();
    let decoded;
    try {
      decoded = await ctx.decodeAudioData(rawBuf.slice(0));
    } finally {
      ctx.close().catch(() => {});
    }
    const targetLen = Math.max(1, Math.ceil(decoded.duration * 16000));
    const offline = new OfflineCtx(1, targetLen, 16000);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  }

  async function transcribeBlob(blob, { onStatus, basePath = './tinyasr/', normalize = true, beam = 1 } = {}) {
    await ensureReady(onStatus, basePath);
    if (onStatus) {
      onStatus({ phase: 'decoding', text: 'Decoding & leveling audio to 16 kHz…', pct: 0.1 });
    }
    const rawPcm = await decodeBlobTo16kMono(blob);
    const normRes = normalize
      ? normalizeChildSpeechPcm(rawPcm, 16000)
      : { pcm: rawPcm, stats: { durationSec: rawPcm.length / 16000, rawPeakDb: 0, noiseFloorDb: -100, avgBoostDb: 0 } };
    const pcm = normRes.pcm;

    if (onStatus) {
      const boostNote = normRes.stats.avgBoostDb > 2 ? ` (+${normRes.stats.avgBoostDb} dB child-voice boost)` : '';
      onStatus({ phase: 'transcribing', text: `Transcribing Turkish on-device${boostNote}…`, pct: 0.15 });
    }
    return new Promise((resolve, reject) => {
      worker.onerror = (ev) => reject(new Error(ev.message || 'TinyASR worker crashed'));
      worker.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === 'progress') {
          if (onStatus) {
            onStatus({
              phase: 'transcribing',
              text: `Transcribing Turkish on-device… ${Math.round((m.done || 0) * 100)}%`,
              pct: m.done || 0,
            });
          }
        } else if (m.type === 'done') {
          resolve({ ...m, audioStats: normRes.stats });
        } else if (m.type === 'error') {
          reject(new Error(m.text));
        }
      };
      worker.postMessage({ type: 'transcribe', pcm, lang: 'tr', beam }, [pcm.buffer]);
    });
  }

  root.TinyASREngine = {
    isModelCached,
    clearModelCache,
    ensureReady,
    transcribeBlob,
    normalizeChildSpeechPcm,
    analyzeTurkishTranscript,
    normalizeTrLower,
    normalizeTrCompare,
    tokenizePassage,
    alignTokens,
  };
})(typeof window !== 'undefined' ? window : globalThis);
