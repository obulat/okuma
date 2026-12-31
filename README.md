# Okuma Günlüğü — Mobile Reading Journal PWA (with On-Device TinyASR)

A calm, offline-first mobile Progressive Web App built for GitHub Pages to accompany the `turkish-reading-worksheets` and `turkish-reading-journal` skills.

## Key Features
- **100% On-Device Turkish Speech Recognition (Default — TinyASR):**
  - Powered by Telegram's open-source **TinyASR** (Apache-2.0) running in single-threaded WebAssembly (`tinyasr/tinyasr-relaxed.wasm` + `tinyasr/tinyasr.wasm` fallback) inside a dedicated Web Worker.
  - Downloads the quantized `tr-az.tzf.gz` pack (~31.3 MB, pinned to Turkish `tr`) + `silero_vad.onnx.gz` (~1.9 MB) **once** from Hugging Face (with `dkaraush.github.io` fallback) and stores them in browser Cache Storage (`tinyasr-models-v1`) for offline use.
  - **Zero audio leaves your phone**, zero API key needed.
  - Computes exact speech-start-to-speech-end duration, `≥1.5s` inter-word pause hotspots, Turkish case-aware (`İ/i`, `I/ı`) passage-to-transcript alignment, prefix-restart self-correction detection, clickable word-by-word playback, and conservative `verify_by_ear` chips.
- **Hidden Stopwatch & Silent Parent Taps:** Keeps elapsed time hidden (`👁 Hidden`) so the child never feels raced; tap `+ Prompt`, `+ Self-correct`, or `+ Tricky spot` silently with timestamps.
- **Optional Gemini BYOK:** Secondary button for snapping a page photo (OCR) or cloud acoustic prosody/adult-whisper analysis if you add your own Gemini API key in Settings.
- **Untimed Practice + Spaced Review Queue:** Logs untimed worksheet sessions, tracks 2-day and 7-day pattern reviews, exports `progress.py`-compatible JSON/Markdown, and optionally syncs with a private GitHub repository.

## Deploy to GitHub Pages
1. Push the contents of this folder to a GitHub repository (e.g. `okuma-gunlugu`).
2. In GitHub repo **Settings → Pages**, deploy from the `main` branch (`/ (root)`).
3. Open `https://<username>.github.io/<repo>/` on iPhone Safari or Android Chrome and tap **Add to Home Screen**.
4. Open **Settings → Download Turkish Model (~33 MB)** once over Wi-Fi (or let it download automatically on your first recording).

## Third-Party Licenses
- **TinyASR** (`tinyasr/tinyasr.wasm`, `tinyasr/tinyasr-relaxed.wasm`, `tr-az.tzf.gz`): Copyright Telegram Messenger / Dmytro Karaush — licensed under **Apache License 2.0** (see `tinyasr/LICENSE-APACHE-2.0.txt`).
- **Silero VAD** (`silero_vad.onnx.gz`): licensed under the **MIT License**.
