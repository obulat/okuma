(() => {
  'use strict';

  const STORAGE_ENTRIES = 'okuma_gunlugu_entries_v1';
  const STORAGE_SETTINGS = 'okuma_gunlugu_settings_v1';
  const VOWELS = new Set('âîûÂÎÛaeıioöuüAEIİOÖUÜ'.split(''));

  // ---------- Pure utilities (exported for unit tests) ----------

  function turkishStats(text) {
    if (!text) return { words: 0, syllables: 0 };
    const norm = String(text).normalize('NFC');
    const wordMatches = norm.match(/[\p{L}]+(?:['’][\p{L}]+)*/gu) || [];
    let syl = 0;
    for (const ch of norm) {
      if (VOWELS.has(ch)) syl++;
    }
    return { words: wordMatches.length, syllables: syl };
  }

  function istanbulToday() {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Istanbul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function addDays(isoDate, days) {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
  }

  function fmtClock(totalSec) {
    const s = Math.max(0, Math.floor(totalSec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function parseTimestampSeconds(text) {
    const m = String(text).match(/\b(\d{1,2}):(\d{2})\b/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function slugify(text) {
    return String(text || 'session')
      .normalize('NFC')
      .replace(/İ/g, 'i')
      .replace(/I/g, 'i')
      .toLowerCase()
      .replace(/[ç]/g, 'c')
      .replace(/[ğ]/g, 'g')
      .replace(/[ı]/g, 'i')
      .replace(/[ö]/g, 'o')
      .replace(/[ş]/g, 's')
      .replace(/[ü]/g, 'u')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'reading';
  }

  function normalizePatterns(raw, entryDate) {
    if (!raw || !raw.length) return [];
    return raw
      .map((item) => {
        const obj = typeof item === 'string' ? { pattern: item, status: 'practice' } : { ...item };
        const pattern = String(obj.pattern || '').trim();
        if (!pattern) return null;
        const status = ['new', 'practice', 'review', 'secure'].includes(obj.status)
          ? obj.status
          : 'practice';
        const out = { pattern, status };
        if (status !== 'secure') {
          out.review_dates =
            Array.isArray(obj.review_dates) && obj.review_dates.length
              ? obj.review_dates
              : [addDays(entryDate, 2), addDays(entryDate, 7)];
        }
        if (obj.example) out.example = String(obj.example).trim();
        return out;
      })
      .filter(Boolean);
  }

  function parseCommaList(str) {
    return String(str || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function cleanMdCell(v) {
    if (Array.isArray(v)) return v.map(cleanMdCell).join(', ');
    return String(v).replace(/\s+/g, ' ').trim().replace(/\|/g, '&#124;');
  }

  function parseDiaryRecords(mdText) {
    const records = [];
    const re = /^<!-- reading (.*) -->$/gm;
    let m;
    while ((m = re.exec(mdText)) !== null) {
      try {
        records.push(JSON.parse(m[1]));
      } catch {
        // Skip malformed comment line
      }
    }
    return records;
  }

  function renderDiaryMarkdown(records) {
    const rate = (n, sec) => ((60 * n) / sec).toFixed(2);
    const lines = [
      '# Turkish reading diary',
      '',
      'Logs both **untimed practice sessions** (what was practiced, skipped, and how it felt) and **timed/audio readings** (WPM = words/min, SPM = syllables/min; paired numbers show **body only / with title** when timing scope is uncertain).',
      '',
      '| Date | Title | Kind | Attempt | Title read | Time | Words | Syllables | WPM | SPM |',
      '|---|---|---|---|---|---:|---:|---:|---:|---:|',
    ];
    const notes = ['', '## Session notes', ''];
    const latestPatterns = new Map();
    const sorted = [...records].sort((a, b) =>
      `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`)
    );

    for (const r of sorted) {
      const sec = Number.isInteger(r.seconds) && r.seconds > 0 ? r.seconds : null;
      const kind = r.session_kind || (sec ? 'timed' : 'practice');
      const attempt = r.attempt || 'unknown';
      const scope = r.title_read || 'unknown';
      const w = r.words || 0;
      const h = r.syllables || 0;
      let row;
      let accuracy;

      if (sec && w > 0 && h > 0) {
        const ts = turkishStats(r.printed_title || r.title);
        const wEff = scope === 'yes' ? w + ts.words : w;
        const hEff = scope === 'yes' ? h + ts.syllables : h;
        const pair = (a, b) => (scope === 'unknown' ? `${a} / ${b}` : String(a));
        row = [
          r.date,
          r.title,
          kind,
          attempt,
          scope,
          fmtClock(sec),
          pair(wEff, w + ts.words),
          pair(hEff, h + ts.syllables),
          pair(rate(wEff, sec), rate(w + ts.words, sec)),
          pair(rate(hEff, sec), rate(h + ts.syllables, sec)),
        ];
        if (Number.isInteger(r.errors) && scope !== 'unknown' && r.errors >= 0 && r.errors <= wEff) {
          accuracy = `${((100 * (wEff - r.errors)) / wEff).toFixed(1)}% correct, ${rate(wEff - r.errors, sec)} correct words/min`;
        } else {
          accuracy = 'Unscored';
        }
      } else {
        row = [
          r.date,
          r.title,
          kind,
          attempt !== 'unknown' ? attempt : '—',
          '—',
          sec ? fmtClock(sec) : '—',
          w ? String(w) : '—',
          h ? String(h) : '—',
          '—',
          '—',
        ];
        accuracy = sec ? 'Timed session (uncounted text)' : 'Untimed session';
      }

      lines.push('| ' + row.map(cleanMdCell).join(' | ') + ' |');
      notes.push(`### ${cleanMdCell(r.title)} · ${r.date} · ${cleanMdCell(r.id)}`, '');
      notes.push(accuracy + (r.notes ? ' — ' + cleanMdCell(r.notes) : '.'), '');

      const fields = [
        ['did', 'What we practiced'],
        ['skipped', 'Skipped (already secure or stopped early)'],
        ['energy', 'Energy & engagement'],
        ['hesitations', 'Hesitation hotspots'],
        ['prosody', 'Phrasing & prosody'],
        ['errors', 'Words missed independently'],
        ['prompts', 'Prompted corrections'],
        ['self', 'Self-corrections'],
        ['verify_by_ear', 'Flagged to verify by ear'],
        ['comprehension', 'Comprehension'],
        ['practice', 'Next practice'],
        ['support', 'Reading support'],
      ];
      for (const [k, label] of fields) {
        if (r[k] !== undefined && r[k] !== null && r[k] !== '' && !(Array.isArray(r[k]) && !r[k].length)) {
          notes.push(`- **${label}:** ${cleanMdCell(r[k])}`);
        }
      }
      if (Array.isArray(r.patterns) && r.patterns.length) {
        const parts = r.patterns.map((p) => {
          latestPatterns.set(p.pattern, { date: r.date, ...p });
          const rev = (p.review_dates || []).join(', ');
          return `\`${p.pattern}\` (${p.status}${rev ? `; review ${rev}` : ''})`;
        });
        notes.push(`- **Patterns:** ${parts.join('; ')}`);
      }
      notes.push('');
    }

    const patSection = [];
    if (latestPatterns.size) {
      patSection.push(
        '',
        '## Tracked patterns & spaced review',
        '',
        '| Pattern | Status | Last seen | Next review dates | Example |',
        '|---|---|---|---|---|'
      );
      for (const [pat, info] of [...latestPatterns.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const revs = info.status === 'secure' ? '—' : (info.review_dates || []).join(', ') || '—';
        patSection.push(
          '| ' + [pat, info.status, info.date, revs, info.example || ''].map(cleanMdCell).join(' | ') + ' |'
        );
      }
    }

    const comments = sorted.map(
      (x) => '<!-- reading ' + JSON.stringify(x).replace(/-->/g, '--\\u003e') + ' -->'
    );
    return [...lines, ...patSection, ...notes, ...comments].join('\n') + '\n';
  }

  // Export for Node unit tests
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      turkishStats,
      addDays,
      fmtClock,
      parseTimestampSeconds,
      normalizePatterns,
      renderDiaryMarkdown,
      parseDiaryRecords,
    };
    return;
  }

  // ---------- Browser PWA State ----------

  const state = {
    mode: 'audio', // 'audio' | 'untimed'
    attempt: 'first',
    titleRead: 'no',
    energy: 'calm',
    clockVisible: false,
    recording: false,
    timerOnly: false,
    startedAt: 0,
    elapsedSec: 0,
    tickId: null,
    wakeLock: null,
    mediaRecorder: null,
    mediaStream: null,
    audioChunks: [],
    audioBlob: null,
    audioMime: 'audio/mp4',
    audioUrl: null,
    photoDataUrl: null,
    photoBase64: null,
    photoMime: null,
    cues: { prompt: [], self: [], tricky: [] },
    analysis: null,
    extractedText: '',
    entries: loadEntries(),
    settings: loadSettings(),
  };

  function loadEntries() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_ENTRIES) || '[]');
    } catch {
      return [];
    }
  }

  function saveEntries() {
    localStorage.setItem(STORAGE_ENTRIES, JSON.stringify(state.entries));
  }

  function loadSettings() {
    const defaults = {
      geminiKey: '',
      geminiModel: 'gemini-2.5-flash',
      autoDiscard: true,
      ghRepo: '',
      ghBranch: 'main',
      ghPath: 'Turkish_Reading_Diary.md',
      ghToken: '',
    };
    try {
      return { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_SETTINGS) || '{}') };
    } catch {
      return defaults;
    }
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(state.settings));
  }

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function setStatus(id, msg, kind = '') {
    const el = $(id);
    if (!msg) {
      el.classList.add('hidden');
      return;
    }
    el.textContent = msg;
    el.className = 'status-note' + (kind ? ' ' + kind : '');
  }

  // ---------- Navigation & Pill Groups ----------

  function switchView(name) {
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    if (name === 'journal') renderJournal();
    if (name === 'settings') populateSettingsForm();
  }

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  $('due-pill').addEventListener('click', () => switchView('journal'));

  function wirePills(groupId, onChange) {
    const grp = $(groupId);
    grp.querySelectorAll('.pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        grp.querySelectorAll('.pill').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        onChange(btn.dataset.val);
      });
    });
  }

  wirePills('grp-attempt', (v) => { state.attempt = v; });
  wirePills('grp-title-read', (v) => { state.titleRead = v; });
  wirePills('grp-energy', (v) => { state.energy = v; });

  function setSessionMode(mode) {
    state.mode = mode;
    $('mode-audio-btn').classList.toggle('active', mode === 'audio');
    $('mode-untimed-btn').classList.toggle('active', mode === 'untimed');
    $('mode-audio-btn').setAttribute('aria-selected', String(mode === 'audio'));
    $('mode-untimed-btn').setAttribute('aria-selected', String(mode === 'untimed'));
    $('audio-flow').classList.toggle('hidden', mode !== 'audio');
    $('untimed-flow').classList.toggle('hidden', mode !== 'untimed');
    $('field-title-read').classList.toggle('hidden', mode !== 'audio');
  }

  $('mode-audio-btn').addEventListener('click', () => setSessionMode('audio'));
  $('mode-untimed-btn').addEventListener('click', () => setSessionMode('untimed'));

  // ---------- Passage Text & Photo Capture ----------

  $('input-passage').addEventListener('input', () => {
    const s = turkishStats($('input-passage').value);
    const chip = $('text-counts');
    if (s.words > 0) {
      chip.textContent = `${s.words}w · ${s.syllables} syl`;
      chip.classList.remove('hidden');
    } else {
      chip.classList.add('hidden');
    }
  });

  async function downscalePhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          const maxDim = 1400;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const scale = maxDim / Math.max(width, height);
            width = Math.round(width * scale);
            height = Math.round(height * scale);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          canvas.getContext('2d').drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
          resolve({
            dataUrl,
            base64: dataUrl.split(',')[1],
            mime: 'image/jpeg',
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  $('input-photo').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const res = await downscalePhoto(file);
      state.photoDataUrl = res.dataUrl;
      state.photoBase64 = res.base64;
      state.photoMime = res.mime;
      $('photo-preview').src = res.dataUrl;
      $('photo-preview-wrap').classList.remove('hidden');
      $('btn-clear-photo').classList.remove('hidden');
      showToast('Page photo ready');
    } catch {
      showToast('Could not read photo');
    }
  });

  $('btn-clear-photo').addEventListener('click', () => {
    state.photoDataUrl = null;
    state.photoBase64 = null;
    state.photoMime = null;
    $('input-photo').value = '';
    $('photo-preview-wrap').classList.add('hidden');
    $('btn-clear-photo').classList.add('hidden');
  });

  // ---------- Hidden Stopwatch & Audio Recorder ----------

  function updateClockUI() {
    const btn = $('btn-toggle-clock');
    btn.setAttribute('aria-pressed', String(state.clockVisible));
    if (!state.recording && state.elapsedSec === 0) {
      $('clock-display').textContent = state.clockVisible ? '0:00' : 'Hidden';
    } else {
      $('clock-display').textContent = state.clockVisible ? fmtClock(state.elapsedSec) : 'Hidden';
    }
  }

  $('btn-toggle-clock').addEventListener('click', () => {
    state.clockVisible = !state.clockVisible;
    updateClockUI();
  });

  function pickAudioMime() {
    if (typeof MediaRecorder === 'undefined') return '';
    const prefs = [
      'audio/mp4;codecs=mp4a.40.2',
      'audio/mp4',
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
    ];
    for (const mime of prefs) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(mime)) return mime;
    }
    return '';
  }

  async function requestWakeLock() {
    try {
      if (navigator.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      // Optional enhancement
    }
  }

  function releaseWakeLock() {
    if (state.wakeLock) {
      state.wakeLock.release().catch(() => {});
      state.wakeLock = null;
    }
  }

  function resetCues() {
    state.cues = { prompt: [], self: [], tricky: [] };
    $('cnt-prompt').textContent = '0';
    $('cnt-self').textContent = '0';
    $('cnt-tricky').textContent = '0';
    $('cue-log').textContent = '';
  }

  function startSession(timerOnly) {
    state.timerOnly = timerOnly;
    state.recording = true;
    state.elapsedSec = 0;
    state.startedAt = performance.now();
    state.analysis = null;
    state.extractedText = '';
    resetCues();

    $('post-record').classList.add('hidden');
    $('analysis-card').classList.add('hidden');
    $('btn-start-audio').classList.add('hidden');
    $('time-only-row').classList.add('hidden');
    $('btn-stop').classList.remove('hidden');
    $('live-cues').classList.remove('hidden');
    $('rec-dot').classList.add('recording');
    $('rec-status-text').textContent = timerOnly
      ? 'Timing quietly… (no audio)'
      : 'Listening quietly…';

    requestWakeLock();
    clearInterval(state.tickId);
    state.tickId = setInterval(() => {
      state.elapsedSec = Math.max(1, Math.round((performance.now() - state.startedAt) / 1000));
      updateClockUI();
    }, 300);
    updateClockUI();
  }

  $('btn-start-audio').addEventListener('click', async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Microphone unavailable — switching to timer only');
      startSession(true);
      return;
    }
    try {
      // Request raw audio without browser noise suppression / echo cancellation,
      // which otherwise aggressively gates soft child voices between pauses.
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      state.mediaStream = stream;
      state.audioChunks = [];
      const mime = pickAudioMime();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      state.audioMime = rec.mimeType || mime || 'audio/mp4';
      state.mediaRecorder = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) state.audioChunks.push(ev.data);
      };
      rec.onstop = () => {
        const cleanMime = (state.audioMime || 'audio/mp4').split(';')[0];
        state.audioBlob = new Blob(state.audioChunks, { type: cleanMime });
        if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
        state.audioUrl = URL.createObjectURL(state.audioBlob);
        $('audio-player').src = state.audioUrl;
        $('audio-player-wrap').classList.remove('hidden');
        $('analyze-bar').classList.remove('hidden');
      };
      rec.start(500);
      startSession(false);
    } catch (err) {
      showToast('Mic blocked — tap "Time only" or allow mic');
    }
  });

  $('btn-start-timer-only').addEventListener('click', () => startSession(true));

  $('input-audio-file').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (state.recording) $('btn-stop').click();
    state.timerOnly = false;
    state.analysis = null;
    state.extractedText = '';
    resetCues();

    state.audioBlob = file;
    state.audioMime = file.type || 'audio/mp4';
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = URL.createObjectURL(file);
    const player = $('audio-player');
    player.src = state.audioUrl;
    player.addEventListener(
      'loadedmetadata',
      () => {
        if (Number.isFinite(player.duration) && player.duration > 0) {
          state.elapsedSec = Math.max(1, Math.round(player.duration));
          $('input-seconds').value = state.elapsedSec;
          $('rec-status-text').textContent = `Loaded audio (${fmtClock(state.elapsedSec)})`;
        }
      },
      { once: true }
    );
    $('audio-player-wrap').classList.remove('hidden');
    $('analyze-bar').classList.remove('hidden');
    $('analysis-card').classList.add('hidden');
    $('post-record').classList.remove('hidden');
    $('rec-status-text').textContent = `Loaded ${file.name}`;
    setStatus('analyze-status', '');
    $('input-audio-file').value = '';
    showToast('Audio file loaded — tap Transcribe');
  });

  $('btn-stop').addEventListener('click', () => {
    if (!state.recording) return;
    state.recording = false;
    clearInterval(state.tickId);
    state.elapsedSec = Math.max(1, Math.round((performance.now() - state.startedAt) / 1000));
    releaseWakeLock();

    if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
      state.mediaRecorder.stop();
    }
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
    }

    $('rec-dot').classList.remove('recording');
    $('rec-status-text').textContent = `Finished (${fmtClock(state.elapsedSec)})`;
    $('btn-stop').classList.add('hidden');
    $('btn-start-audio').classList.remove('hidden');
    $('time-only-row').classList.remove('hidden');
    $('live-cues').classList.add('hidden');

    $('input-seconds').value = state.elapsedSec;
    $('post-record').classList.remove('hidden');
    if (state.timerOnly) {
      $('audio-player-wrap').classList.add('hidden');
      $('analyze-bar').classList.add('hidden');
    }
    setStatus('analyze-status', '');
    updateClockUI();
  });

  document.querySelectorAll('.cue-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.recording) return;
      const cue = btn.dataset.cue;
      const t = fmtClock(Math.round((performance.now() - state.startedAt) / 1000));
      state.cues[cue].push(t);
      $('cnt-' + cue).textContent = String(state.cues[cue].length);
      const labels = { prompt: 'Prompt', self: 'Self-correct', tricky: 'Tricky' };
      const summary = Object.entries(state.cues)
        .filter(([, arr]) => arr.length)
        .map(([k, arr]) => `${labels[k]}: ${arr.join(', ')}`)
        .join(' · ');
      $('cue-log').textContent = summary;
    });
  });

  function discardAudio() {
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = null;
    state.audioBlob = null;
    state.audioChunks = [];
    $('audio-player').removeAttribute('src');
    $('audio-player-wrap').classList.add('hidden');
  }

  $('btn-discard-audio').addEventListener('click', () => {
    discardAudio();
    $('analyze-bar').classList.add('hidden');
    showToast('Audio discarded from memory');
  });

  $('btn-download-audio').addEventListener('click', () => {
    if (!state.audioBlob) return;
    const ext = state.audioBlob.type.includes('webm')
      ? 'webm'
      : state.audioBlob.type.includes('ogg')
      ? 'ogg'
      : 'm4a';
    const fname = `${istanbulToday()}-${slugify($('input-title').value)}.${ext}`;
    const a = document.createElement('a');
    a.href = state.audioUrl;
    a.download = fname;
    a.click();
  });

  $('btn-reset-session').addEventListener('click', () => {
    discardAudio();
    state.elapsedSec = 0;
    state.analysis = null;
    state.extractedText = '';
    resetCues();
    $('post-record').classList.add('hidden');
    $('analysis-card').classList.add('hidden');
    $('input-audio-notes').value = '';
    $('input-audio-patterns').value = '';
    $('rec-status-text').textContent = 'Ready — stopwatch stays hidden while reading';
    updateClockUI();
  });

  // ---------- On-Device TinyASR Offline Analysis (Default) ----------

  function seekAudioTo(sec, leadSec = 2) {
    const player = $('audio-player');
    if (sec === null || sec === undefined || !player.src) return;
    player.currentTime = Math.max(0, Number(sec) - leadSec);
    player.play().catch(() => {});
  }

  $('btn-analyze-local').addEventListener('click', async () => {
    if (!state.audioBlob) {
      showToast('Record audio first');
      return;
    }
    if (typeof window.TinyASREngine === 'undefined') {
      setStatus('analyze-status', 'TinyASR engine script did not load.', 'error');
      return;
    }
    const typedPassage = $('input-passage').value.trim();
    const progWrap = $('tinyasr-progress-wrap');
    const progBar = $('tinyasr-progress');
    const progLbl = $('tinyasr-progress-label');

    $('btn-analyze-local').disabled = true;
    $('btn-analyze').disabled = true;
    progWrap.classList.remove('hidden');
    progBar.value = 0;
    progLbl.textContent = 'Preparing on-device Turkish engine…';
    setStatus('analyze-status', '');

    try {
      const res = await window.TinyASREngine.transcribeBlob(state.audioBlob, {
        onStatus: (st) => {
          if (typeof st.pct === 'number') progBar.value = Math.max(0, Math.min(1, st.pct));
          if (st.text) progLbl.textContent = st.text;
        },
      });
      const analysis = window.TinyASREngine.analyzeTurkishTranscript({
        words: res.words,
        passageText: typedPassage,
        parentCues: state.cues,
        fallbackSec: Number($('input-seconds').value) || state.elapsedSec,
        audioDurationSec: res.durationSec || 0,
      });
      analysis.rtf = res.rtf;
      analysis.beam = res.beam;
      analysis.audioStats = res.audioStats || null;

      state.analysis = analysis;
      state.extractedText = typedPassage;
      if (analysis.estimated_reading_seconds > 0 && !analysis.coverage_warning) {
        $('input-seconds').value = analysis.estimated_reading_seconds;
      } else if (res.durationSec > 0 && !$('input-seconds').value) {
        $('input-seconds').value = Math.max(1, Math.round(res.durationSec));
      }
      if (analysis.notes && !$('input-audio-notes').value.trim()) {
        $('input-audio-notes').value = analysis.notes;
      }
      if (Array.isArray(analysis.suggested_patterns) && analysis.suggested_patterns.length) {
        $('input-audio-patterns').value = analysis.suggested_patterns.map((p) => p.pattern).join(', ');
      }
      renderAnalysisCard(analysis);
      refreshTinyAsrCacheUI();
      const speedTxt = res.rtf > 0 ? ` (${(1 / res.rtf).toFixed(1)}× realtime)` : '';
      setStatus(
        'analyze-status',
        `On-device TinyASR complete${speedTxt} — zero audio left your phone. Tap any word or timestamp chip to listen.`,
        analysis.coverage_warning ? '' : 'ok'
      );
    } catch (err) {
      setStatus('analyze-status', `TinyASR error: ${err.message || err}`, 'error');
    } finally {
      progWrap.classList.add('hidden');
      $('btn-analyze-local').disabled = false;
      $('btn-analyze').disabled = false;
    }
  });

  // ---------- Native Gemini Audio Analysis (Optional BYOK) ----------

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(blob);
    });
  }

  function buildGeminiPrompt(typedPassage) {
    const tapHints = [];
    if (state.cues.prompt.length) tapHints.push(`Parent tapped +Prompt at: ${state.cues.prompt.join(', ')}`);
    if (state.cues.self.length) tapHints.push(`Parent tapped +Self-correct at: ${state.cues.self.join(', ')}`);
    if (state.cues.tricky.length) tapHints.push(`Parent tapped +Tricky spot at: ${state.cues.tricky.join(', ')}`);

    return `You are a careful Turkish first-grade reading specialist listening to a child read Turkish aloud.
${typedPassage ? `EXACT PRINTED PASSAGE:\n---\n${typedPassage}\n---` : 'The printed Turkish page is provided in the attached photo. First read the exact Turkish story passage from the photo (ignore headers/page numbers) and include it in "printed_passage" solely for word/syllable counting.'}
${tapHints.length ? `\nLIVE PARENT TAP TIMESTAMPS:\n${tapHints.join('\n')}` : ''}

CRITICAL RULES:
1. Listen directly to the raw audio. Do NOT auto-correct the child's speech to match the text, and do NOT invent errors on quiet/unclear audio. Model uncertainty is never evidence of a child's error.
2. Focus on high-signal acoustic cues:
   - Exact elapsed reading duration from first passage word to last passage word.
   - Hesitation hotspots: words with >1.5s pause before starting or syllable-by-syllable decoding.
   - Phrasing & prosody (syllabic vs word-by-word vs smooth; punctuation intonation).
   - Self-corrections (positive, NOT errors) and audible adult prompts.
   - Suspected miscues: list conservatively under verify_by_ear with mm:ss timestamp so the parent can verify by ear.
3. Recommend 1-2 small Turkish morphological/reading patterns for tomorrow's short warm-up.

Return ONLY valid JSON (no markdown fences):
{
  "printed_passage": "<exact Turkish passage read from photo, or empty string if text was already supplied>",
  "estimated_reading_seconds": <positive int or null>,
  "title_read": "yes" | "no" | "unknown",
  "hesitations": ["word (brief acoustic reason)"],
  "prosody": "<1-2 concise sentences>",
  "self_corrections": ["word (what happened)"],
  "adult_prompts": ["word @ mm:ss"],
  "verify_by_ear": ["word @ mm:ss — heard X vs printed Y (low/medium/high confidence)"],
  "notes": "<2-3 warm, practical parent sentences>",
  "suggested_patterns": [{"pattern": "-yemiyordu", "example": "yürüyemiyordu", "status": "practice"}]
}`;
  }

  $('btn-analyze').addEventListener('click', async () => {
    if (!state.audioBlob) {
      showToast('Record audio first');
      return;
    }
    const key = state.settings.geminiKey.trim();
    if (!key) {
      setStatus('analyze-status', 'Gemini BYOK is optional — add a Gemini API key in Settings, or use the offline TinyASR button above.', 'error');
      return;
    }
    const typedPassage = $('input-passage').value.trim();
    if (!typedPassage && !state.photoBase64) {
      setStatus('analyze-status', 'Add a page photo or paste the passage text above for Gemini word-level analysis.', 'error');
      return;
    }

    $('btn-analyze').disabled = true;
    $('btn-analyze-local').disabled = true;
    setStatus('analyze-status', 'Listening to audio with Gemini…');
    try {
      const audioB64 = await blobToBase64(state.audioBlob);
      const parts = [{ text: buildGeminiPrompt(typedPassage) }];
      if (state.photoBase64) {
        parts.push({ inline_data: { mime_type: state.photoMime || 'image/jpeg', data: state.photoBase64 } });
      }
      parts.push({ inline_data: { mime_type: state.audioBlob.type || 'audio/mp4', data: audioB64 } });

      const model = state.settings.geminiModel || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Gemini HTTP ${resp.status}: ${errText.slice(0, 180)}`);
      }
      const data = await resp.json();
      let raw = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
      if (raw.startsWith('```')) {
        raw = raw.split('\n').slice(1).join('\n').replace(/```$/, '').trim();
      }
      const parsed = JSON.parse(raw);
      parsed.engine = 'gemini';
      state.analysis = parsed;
      state.extractedText = typedPassage || (parsed.printed_passage || '').trim();
      if (Number.isInteger(parsed.estimated_reading_seconds) && parsed.estimated_reading_seconds > 0) {
        $('input-seconds').value = parsed.estimated_reading_seconds;
      }
      if (parsed.notes && !$('input-audio-notes').value.trim()) {
        $('input-audio-notes').value = parsed.notes;
      }
      if (Array.isArray(parsed.suggested_patterns) && parsed.suggested_patterns.length) {
        $('input-audio-patterns').value = parsed.suggested_patterns.map((p) => p.pattern).join(', ');
      }
      renderAnalysisCard(parsed);
      setStatus('analyze-status', 'Gemini analysis complete — tap any yellow timestamp chip to jump the audio there.', 'ok');
    } catch (err) {
      setStatus('analyze-status', err.message || 'Analysis failed', 'error');
    } finally {
      $('btn-analyze').disabled = false;
      $('btn-analyze-local').disabled = false;
    }
  });

  function renderAnalysisCard(a) {
    const warnEl = $('analysis-warning');
    if (warnEl) {
      if (a.coverage_warning) {
        warnEl.textContent = '⚠️ ' + a.coverage_warning;
        warnEl.classList.remove('hidden');
      } else {
        warnEl.textContent = '';
        warnEl.classList.add('hidden');
      }
    }
    const sec = Number($('input-seconds').value) || a.estimated_reading_seconds || state.elapsedSec;
    const counts = turkishStats(state.extractedText || $('input-passage').value);
    const metrics = [];
    if (a.engine === 'tinyasr') metrics.push('🔒 TinyASR offline');
    else if (a.engine === 'gemini') metrics.push('✨ Gemini BYOK');
    if (a.audioStats && a.audioStats.avgBoostDb > 2) {
      metrics.push(`🔊 +${a.audioStats.avgBoostDb} dB leveled`);
    }
    if (sec > 0) metrics.push(`⏱ ${fmtClock(sec)}`);
    if (counts.words > 0) {
      metrics.push(`${counts.words} words · ${counts.syllables} syl`);
      if (sec > 0) {
        metrics.push(`${((60 * counts.words) / sec).toFixed(1)} WPM`);
        metrics.push(`${((60 * counts.syllables) / sec).toFixed(1)} SPM`);
      }
    } else if (Array.isArray(a.transcript_words) && a.transcript_words.length && sec > 0) {
      metrics.push(`${a.transcript_words.length} spoken words`);
      metrics.push(`~${((60 * a.transcript_words.length) / sec).toFixed(1)} WPM`);
    }
    $('analysis-metrics').innerHTML = metrics.map((m) => `<span class="metric-chip">${escapeHtml(m)}</span>`).join('');
    $('analysis-notes').textContent = a.notes || '';

    // Clickable word-by-word transcript or passage diff (TinyASR)
    const txEl = $('analysis-transcript');
    txEl.innerHTML = '';
    if (Array.isArray(a.aligned_view) && a.aligned_view.length) {
      const head = document.createElement('div');
      head.className = 'transcript-head';
      head.textContent = 'Passage alignment (tap any word to play from there)';
      txEl.appendChild(head);
      for (const item of a.aligned_view) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `t-word ${item.status}`;
        btn.textContent = item.status === 'diff' ? `${item.text} [${item.heard}]` : item.text;
        btn.title = `${fmtClock(item.start)}${item.heard ? ` — heard "${item.heard}"` : ''}`;
        btn.addEventListener('click', () => seekAudioTo(item.start, 0.35));
        txEl.appendChild(btn);
      }
      txEl.classList.remove('hidden');
    } else if (Array.isArray(a.transcript_words) && a.transcript_words.length) {
      const head = document.createElement('div');
      head.className = 'transcript-head';
      head.textContent = 'On-device Turkish transcript (tap any word to play)';
      txEl.appendChild(head);
      for (const w of a.transcript_words) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 't-word';
        btn.textContent = w.display || w.raw;
        btn.title = `${fmtClock(w.start)} – ${fmtClock(w.end)}`;
        btn.addEventListener('click', () => seekAudioTo(w.start, 0.35));
        txEl.appendChild(btn);
      }
      txEl.classList.remove('hidden');
    } else {
      txEl.classList.add('hidden');
    }

    const secEl = $('analysis-sections');
    secEl.innerHTML = '';

    const addSection = (title, items, cls, clickableSeek = false) => {
      if (!items || !items.length) return;
      const wrap = document.createElement('div');
      wrap.innerHTML = `<div class="tag-section-title">${title}</div>`;
      const list = document.createElement('div');
      list.className = 'chip-list';
      for (const item of items) {
        const label = typeof item === 'string' ? item : `${item.pattern}${item.example ? ` (${item.example})` : ''}`;
        const ts = clickableSeek ? parseTimestampSeconds(label) : null;
        const canSeek = clickableSeek && ts !== null;
        const chip = document.createElement(canSeek ? 'button' : 'span');
        if (canSeek) chip.type = 'button';
        chip.className = 'chip' + (cls ? ' ' + cls : '') + (canSeek ? ' seekable' : '');
        chip.textContent = label;
        if (canSeek) {
          chip.addEventListener('click', () => seekAudioTo(ts, 2));
        }
        list.appendChild(chip);
      }
      wrap.appendChild(list);
      secEl.appendChild(wrap);
    };

    if (a.prosody) {
      const p = document.createElement('div');
      p.innerHTML = `<div class="tag-section-title">Phrasing &amp; pacing</div><div style="font-size:13px">${escapeHtml(a.prosody)}</div>`;
      secEl.appendChild(p);
    }
    addSection('Hesitation hotspots (tap timestamp to listen)', a.hesitations, '', true);
    addSection('Self-corrections (positive)', a.self_corrections, 'pattern', true);
    addSection('Verify by ear (tap to jump audio)', a.verify_by_ear, 'warn', true);
    addSection('Suggested next warm-up', a.suggested_patterns, 'pattern');

    $('analysis-card').classList.remove('hidden');
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // ---------- Saving Sessions (Audio/Timed + Untimed) ----------

  function makeEntryId(today, title, suffix) {
    const base = `${today}-${slugify(title)}-${suffix}`;
    let id = base;
    let n = 2;
    while (state.entries.some((e) => e.id === id)) {
      id = `${base}-${n++}`;
    }
    return id;
  }

  $('btn-save-audio-session').addEventListener('click', () => {
    const title = $('input-title').value.trim();
    if (!title) {
      showToast('Enter a story or worksheet title');
      $('input-title').focus();
      return;
    }
    const today = istanbulToday();
    const sec = Math.max(1, parseInt($('input-seconds').value, 10) || state.elapsedSec || 1);
    const passageText = state.extractedText || $('input-passage').value.trim();
    const counts = turkishStats(passageText);
    const a = state.analysis || {};

    const patternInput = parseCommaList($('input-audio-patterns').value);
    const mergedPatterns = patternInput.length
      ? patternInput.map((p) => {
          const match = (a.suggested_patterns || []).find((x) => x.pattern === p);
          return match || { pattern: p, status: 'practice' };
        })
      : a.suggested_patterns || [];

    const rec = {
      id: makeEntryId(today, title, state.timerOnly ? 'timed' : 'audio'),
      date: today,
      title,
      session_kind: state.timerOnly ? 'timed' : 'audio',
      attempt: state.attempt,
      title_read: (a.title_read && a.title_read !== 'unknown') ? a.title_read : state.titleRead,
      seconds: sec,
    };
    if (counts.words > 0) {
      rec.words = counts.words;
      rec.syllables = counts.syllables;
    }
    const promptsTotal = Math.max(state.cues.prompt.length, (a.adult_prompts || []).length);
    const selfTotal = Math.max(state.cues.self.length, (a.self_corrections || []).length);
    if (promptsTotal > 0) rec.prompts = promptsTotal;
    if (selfTotal > 0) rec.self = selfTotal;
    if (a.hesitations && a.hesitations.length) rec.hesitations = a.hesitations;
    if (a.prosody) rec.prosody = a.prosody;
    if (a.verify_by_ear && a.verify_by_ear.length) rec.verify_by_ear = a.verify_by_ear;
    if (state.cues.tricky.length) {
      rec.hesitations = [...(rec.hesitations || []), `Parent-marked tricky @ ${state.cues.tricky.join(', ')}`];
    }
    const notesVal = $('input-audio-notes').value.trim();
    if (notesVal) rec.notes = notesVal;
    const normPats = normalizePatterns(mergedPatterns, today);
    if (normPats.length) rec.patterns = normPats;

    state.entries.unshift(rec);
    saveEntries();
    if (state.settings.autoDiscard) discardAudio();
    state.extractedText = '';
    state.analysis = null;
    $('post-record').classList.add('hidden');
    $('analysis-card').classList.add('hidden');
    $('input-audio-notes').value = '';
    $('input-audio-patterns').value = '';
    $('input-passage').value = '';
    $('text-counts').classList.add('hidden');
    $('btn-clear-photo').click();
    updateDuePill();
    showToast('Saved to Journal (passage & audio not stored)');
    switchView('journal');
  });

  $('btn-save-untimed').addEventListener('click', () => {
    const title = $('input-title').value.trim();
    if (!title) {
      showToast('Enter a story or worksheet title');
      $('input-title').focus();
      return;
    }
    const today = istanbulToday();
    const rec = {
      id: makeEntryId(today, title, 'practice'),
      date: today,
      title,
      session_kind: 'practice',
      attempt: state.attempt,
      energy: state.energy,
    };
    const did = $('u-did').value.trim();
    const skipped = $('u-skipped').value.trim();
    const hes = parseCommaList($('u-hesitations').value);
    const comp = $('u-comp').value.trim();
    const notes = $('u-notes').value.trim();
    const pats = normalizePatterns(parseCommaList($('u-patterns').value), today);

    if (did) rec.did = did;
    if (skipped) rec.skipped = skipped;
    if (hes.length) rec.hesitations = hes;
    if (comp) rec.comprehension = comp;
    if (notes) rec.notes = notes;
    if (pats.length) rec.patterns = pats;

    state.entries.unshift(rec);
    saveEntries();
    ['u-did', 'u-skipped', 'u-hesitations', 'u-comp', 'u-patterns', 'u-notes'].forEach((id) => {
      $(id).value = '';
    });
    updateDuePill();
    showToast('Practice session logged');
    switchView('journal');
  });

  // ---------- Journal, Spaced Reviews & Exports ----------

  function computePatternMap() {
    const map = new Map();
    const asc = [...state.entries].sort((a, b) => `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`));
    for (const e of asc) {
      for (const p of e.patterns || []) {
        map.set(p.pattern, { ...p, lastSeen: e.date });
      }
    }
    return map;
  }

  function updateDuePill() {
    const today = istanbulToday();
    const map = computePatternMap();
    let dueCount = 0;
    for (const info of map.values()) {
      if (info.status !== 'secure' && (info.review_dates || []).some((d) => d <= today)) {
        dueCount++;
      }
    }
    const pill = $('due-pill');
    if (dueCount > 0) {
      pill.textContent = `${dueCount} due`;
      pill.classList.remove('hidden');
    } else {
      pill.classList.add('hidden');
    }
  }

  function renderJournal() {
    const today = istanbulToday();
    const map = computePatternMap();
    const reviewList = $('review-list');
    const activePats = [...map.entries()].filter(([, v]) => v.status !== 'secure');
    $('review-summary').textContent = activePats.length ? `${activePats.length} active` : 'All clear';

    if (!activePats.length) {
      reviewList.innerHTML = '<div class="muted">No patterns scheduled for review yet.</div>';
    } else {
      reviewList.innerHTML = '';
      for (const [pat, info] of activePats) {
        const nextDates = info.review_dates || [];
        const isDue = nextDates.some((d) => d <= today);
        const row = document.createElement('div');
        row.className = 'review-row' + (isDue ? ' due' : '');
        row.innerHTML = `
          <div>
            <strong>${escapeHtml(pat)}</strong>
            <div class="muted">${isDue ? 'Due now' : 'Review'}: ${escapeHtml(nextDates.join(', '))}</div>
          </div>
          <button type="button" class="btn btn-soft" style="min-height:34px;padding:6px 10px;font-size:12px">Mark secure ✓</button>
        `;
        row.querySelector('button').addEventListener('click', () => {
          const rec = {
            id: makeEntryId(today, pat, 'secure'),
            date: today,
            title: `Review: ${pat}`,
            session_kind: 'practice',
            notes: `Marked ${pat} secure after independent readings.`,
            patterns: [{ pattern: pat, status: 'secure', example: info.example || '' }],
          };
          state.entries.unshift(rec);
          saveEntries();
          updateDuePill();
          renderJournal();
          showToast(`${pat} marked secure`);
        });
        reviewList.appendChild(row);
      }
    }

    const ghReady = Boolean(state.settings.ghRepo && state.settings.ghToken);
    $('btn-push-github').classList.toggle('hidden', !ghReady);

    const listEl = $('journal-list');
    if (!state.entries.length) {
      listEl.innerHTML = '<div class="card muted" style="text-align:center">No sessions logged yet. Start a reading or untimed practice on the Read tab.</div>';
      return;
    }
    listEl.innerHTML = '';
    for (const r of state.entries) {
      const card = document.createElement('article');
      card.className = 'entry-card';
      const badges = [`<span class="badge">${escapeHtml(r.session_kind || 'practice')}</span>`];
      if (r.seconds) badges.push(`<span class="badge">⏱ ${fmtClock(r.seconds)}</span>`);
      if (r.words && r.seconds) {
        badges.push(`<span class="badge green">${((60 * r.words) / r.seconds).toFixed(1)} WPM</span>`);
      }
      if (r.self) badges.push(`<span class="badge green">Self-corr: ${r.self}</span>`);
      if (r.prompts) badges.push(`<span class="badge">Prompts: ${r.prompts}</span>`);

      const lines = [];
      if (r.did) lines.push(`<strong>Practiced:</strong> ${escapeHtml(r.did)}`);
      if (r.skipped) lines.push(`<strong>Skipped:</strong> ${escapeHtml(r.skipped)}`);
      if (r.hesitations && r.hesitations.length) lines.push(`<strong>Hesitations:</strong> ${escapeHtml(r.hesitations.join(', '))}`);
      if (r.verify_by_ear && r.verify_by_ear.length) lines.push(`<strong>Verify by ear:</strong> ${escapeHtml(r.verify_by_ear.join('; '))}`);
      if (r.notes) lines.push(escapeHtml(r.notes));

      card.innerHTML = `
        <div class="entry-head">
          <div class="entry-title">${escapeHtml(r.title)}</div>
          <div class="entry-date">${escapeHtml(r.date)}</div>
        </div>
        <div class="entry-badges">${badges.join('')}</div>
        ${lines.map((l) => `<p class="entry-meta">${l}</p>`).join('')}
        <div class="entry-foot">
          <button type="button" class="tiny-btn" data-act="copy">Copy JSON</button>
          <button type="button" class="tiny-btn danger" data-act="del">Delete</button>
        </div>
      `;
      card.querySelector('[data-act="copy"]').addEventListener('click', () => {
        navigator.clipboard.writeText(JSON.stringify([r], null, 2));
        showToast('Entry JSON copied for progress.py');
      });
      card.querySelector('[data-act="del"]').addEventListener('click', () => {
        state.entries = state.entries.filter((x) => x.id !== r.id);
        saveEntries();
        updateDuePill();
        renderJournal();
      });
      listEl.appendChild(card);
    }
  }

  $('btn-copy-json').addEventListener('click', () => {
    navigator.clipboard.writeText(JSON.stringify(state.entries, null, 2));
    showToast(`Copied ${state.entries.length} entries as progress.py JSON`);
  });

  $('btn-copy-md').addEventListener('click', () => {
    navigator.clipboard.writeText(renderDiaryMarkdown(state.entries));
    showToast('Copied full Turkish_Reading_Diary.md');
  });

  // ---------- Private GitHub Repo Sync (Optional) ----------

  function utf8ToB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  function b64ToUtf8(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  async function ghGetDiary() {
    const { ghRepo, ghBranch, ghPath, ghToken } = state.settings;
    const url = `https://api.github.com/repos/${ghRepo}/contents/${encodeURIComponent(ghPath).replace(/%2F/g, '/')}?ref=${encodeURIComponent(ghBranch || 'main')}`;
    const resp = await fetch(url, {
      headers: {
        Authorization: `Bearer ${ghToken}`,
        Accept: 'application/vnd.github+json',
      },
    });
    if (resp.status === 404) return { sha: null, records: [] };
    if (!resp.ok) throw new Error(`GitHub HTTP ${resp.status}`);
    const data = await resp.json();
    const md = b64ToUtf8(data.content || '');
    return { sha: data.sha, records: parseDiaryRecords(md) };
  }

  function mergeRecords(localList, remoteList) {
    const byId = new Map();
    for (const r of remoteList) byId.set(r.id, r);
    for (const r of localList) byId.set(r.id, r);
    return [...byId.values()].sort((a, b) => `${b.date}|${b.id}`.localeCompare(`${a.date}|${a.id}`));
  }

  $('btn-push-github').addEventListener('click', async () => {
    setStatus('sync-status', 'Syncing with GitHub…');
    try {
      const remote = await ghGetDiary();
      const merged = mergeRecords(state.entries, remote.records);
      const md = renderDiaryMarkdown(merged);
      const { ghRepo, ghBranch, ghPath, ghToken } = state.settings;
      const url = `https://api.github.com/repos/${ghRepo}/contents/${encodeURIComponent(ghPath).replace(/%2F/g, '/')}`;
      const body = {
        message: `Update reading diary (${istanbulToday()})`,
        content: utf8ToB64(md),
        branch: ghBranch || 'main',
      };
      if (remote.sha) body.sha = remote.sha;
      const put = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (!put.ok) {
        const txt = await put.text();
        throw new Error(`GitHub push HTTP ${put.status}: ${txt.slice(0, 140)}`);
      }
      state.entries = merged;
      saveEntries();
      updateDuePill();
      renderJournal();
      setStatus('sync-status', `Synced ${merged.length} entries to ${ghRepo}/${ghPath}`, 'ok');
    } catch (err) {
      setStatus('sync-status', err.message || 'GitHub sync failed', 'error');
    }
  });

  // ---------- Settings ----------

  async function refreshTinyAsrCacheUI() {
    const badge = $('tinyasr-cache-badge');
    const dlBtn = $('btn-preload-tinyasr');
    if (!badge || typeof window.TinyASREngine === 'undefined') return;
    const cached = await window.TinyASREngine.isModelCached();
    if (cached) {
      badge.textContent = 'Cached offline (~33 MB)';
      badge.style.background = 'var(--root-green-soft)';
      badge.style.color = 'var(--root-green)';
      if (dlBtn) dlBtn.textContent = '✓ Turkish Model Cached (Ready Offline)';
    } else {
      badge.textContent = 'Not downloaded (~33 MB)';
      badge.style.background = 'var(--surface-soft)';
      badge.style.color = 'var(--ink)';
      if (dlBtn) dlBtn.textContent = '⬇ Download Turkish Model (~33 MB)';
    }
    refreshHeaderBadge(cached);
  }

  function populateSettingsForm() {
    $('set-gemini-key').value = state.settings.geminiKey || '';
    $('set-gemini-model').value = state.settings.geminiModel || 'gemini-2.5-flash';
    $('set-auto-discard').checked = state.settings.autoDiscard !== false;
    $('set-gh-repo').value = state.settings.ghRepo || '';
    $('set-gh-branch').value = state.settings.ghBranch || 'main';
    $('set-gh-path').value = state.settings.ghPath || 'Turkish_Reading_Diary.md';
    $('set-gh-token').value = state.settings.ghToken || '';
    refreshTinyAsrCacheUI();
  }

  function refreshHeaderBadge(tinyCached) {
    const bits = [tinyCached ? 'TinyASR ready offline' : 'TinyASR offline'];
    if (state.settings.geminiKey) bits.push('Gemini BYOK');
    if (state.settings.ghRepo && state.settings.ghToken) bits.push('GitHub sync');
    $('sync-badge').textContent = bits.join(' · ');
  }

  $('btn-preload-tinyasr').addEventListener('click', async () => {
    if (typeof window.TinyASREngine === 'undefined') return;
    const wrap = $('settings-dl-wrap');
    const bar = $('settings-dl-progress');
    const lbl = $('settings-dl-label');
    $('btn-preload-tinyasr').disabled = true;
    wrap.classList.remove('hidden');
    bar.value = 0;
    lbl.textContent = 'Starting download…';
    try {
      await window.TinyASREngine.ensureReady((st) => {
        if (typeof st.pct === 'number') bar.value = Math.max(0, Math.min(1, st.pct));
        if (st.text) lbl.textContent = st.text;
      });
      await refreshTinyAsrCacheUI();
      showToast('Turkish TinyASR model ready offline');
    } catch (err) {
      setStatus('settings-status', `Download failed: ${err.message || err}`, 'error');
    } finally {
      wrap.classList.add('hidden');
      $('btn-preload-tinyasr').disabled = false;
    }
  });

  $('btn-clear-tinyasr').addEventListener('click', async () => {
    if (typeof window.TinyASREngine === 'undefined') return;
    await window.TinyASREngine.clearModelCache();
    await refreshTinyAsrCacheUI();
    showToast('Cached TinyASR model cleared');
  });

  $('btn-save-settings').addEventListener('click', () => {
    state.settings = {
      geminiKey: $('set-gemini-key').value.trim(),
      geminiModel: $('set-gemini-model').value,
      autoDiscard: $('set-auto-discard').checked,
      ghRepo: $('set-gh-repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, ''),
      ghBranch: $('set-gh-branch').value.trim() || 'main',
      ghPath: $('set-gh-path').value.trim() || 'Turkish_Reading_Diary.md',
      ghToken: $('set-gh-token').value.trim(),
    };
    saveSettings();
    refreshTinyAsrCacheUI();
    setStatus('settings-status', 'Saved to this device only.', 'ok');
  });

  $('btn-pull-github').addEventListener('click', async () => {
    if (!state.settings.ghRepo || !state.settings.ghToken) {
      setStatus('settings-status', 'Save your repository and token first.', 'error');
      return;
    }
    setStatus('settings-status', 'Pulling diary from GitHub…');
    try {
      const remote = await ghGetDiary();
      state.entries = mergeRecords(state.entries, remote.records);
      saveEntries();
      updateDuePill();
      setStatus('settings-status', `Loaded ${remote.records.length} remote entries (${state.entries.length} total).`, 'ok');
    } catch (err) {
      setStatus('settings-status', err.message || 'Pull failed', 'error');
    }
  });

  $('btn-export-backup').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.entries, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `turkish-reading-diary-backup-${istanbulToday()}.json`;
    a.click();
  });

  $('btn-wipe-keys').addEventListener('click', () => {
    state.settings.geminiKey = '';
    state.settings.ghToken = '';
    saveSettings();
    populateSettingsForm();
    setStatus('settings-status', 'API keys cleared from this browser.', 'ok');
  });

  // ---------- Boot ----------

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  refreshTinyAsrCacheUI();
  updateDuePill();
  updateClockUI();
})();
