# Viera Voice Server (Rust)

Pure Rust drop-in replacement for [`vits_server.py`](../vits_server.py) with no Python or `edge-tts` CLI dependency, plus a streaming reverse proxy for Fish Audio.

## Features

- **Pure Rust Edge TTS (`GET /tts`)**: Connects directly to Microsoft Edge Read Aloud over WebSocket (`tokio-tungstenite` + `rustls`), splits long text into UTF-8-safe SSML chunks, buffers MP3 audio in memory (up to 16 MiB, no temp files), supports `Sec-MS-GEC` with automatic clock-skew retry, and falls back from `ja-JP-NanamiNeural` to `en-US-AnaNeural` on voice-level failures.
- **Drop-in compatibility**: Listens on `http://127.0.0.1:5000` by default (set `VIERA_VOICE_HOST=0.0.0.0` to expose on LAN) and matches Viera's existing `GET /tts?text=...&character=...` contract and `GET /` response.
- **Fish Audio Reverse Proxy (`ANY /fish_audio_api/*`)**: Mirrors the Vite dev proxy in `vite.config.ts`, forwarding requests to `https://api.fish.audio/*` with CORS enabled, redirects disabled, cookies/hop-by-hop headers stripped, a 10 MiB request body cap, and streaming responses without logging user API keys. Note: Viera's frontend currently targets relative `/fish_audio_api/v1/tts` via Vite unless routed to this server.

## Prerequisites

- **Rust 1.85+** (crate uses Rust edition 2024)
- **CMake and a C compiler** (required to build `aws-lc-sys` from source)

## Quick start

```bash
cd voice-server
cargo run --release
```

Run tests and lints:

```bash
cd voice-server
cargo test
cargo clippy --all-targets -- -D warnings
```

## Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /` | Health banner (`Viera Local VITS Voice Server Online!`) |
| `GET /health` | JSON status with active default and fallback voices |
| `GET /tts?text=...&character=...` | Synthesizes MP3 audio (`audio/mpeg`, max 32 KiB text). Optional validated query params: `voice`, `rate` (e.g. `+0%`), `pitch` (e.g. `+0Hz`), `volume` (e.g. `+0%`) |
| `ANY /fish_audio_api/{*path}` | Reverse-proxies requests to `https://api.fish.audio/{path}` (max 10 MiB request body, no automatic redirects) |

## Environment variables

Invalid values fail fast on startup rather than silently falling back to defaults.

| Variable | Default | Purpose |
| --- | --- | --- |
| `VIERA_VOICE_HOST` | `127.0.0.1` | Bind IP (`127.0.0.1`, `0.0.0.0`, `::1`, or `localhost`) |
| `VIERA_VOICE_PORT` | `5000` | Bind port (`0..=65535`) |
| `VIERA_VOICE_TIMEOUT_SECS` | `30` | Upstream TTS timeout and Fish proxy connect/read timeout in seconds (`> 0`) |
| `EDGE_TTS_VOICE` | `ja-JP-NanamiNeural` | Default primary Edge TTS voice |
| `EDGE_TTS_FALLBACK_VOICE` | `en-US-AnaNeural` | Secondary voice used if primary returns no audio (set to `""` to disable) |
| `EDGE_TTS_WSS_URL` | `wss://api.msedgeservices.com/...`, `wss://speech.platform.bing.com/...` | Comma-separated `ws://` / `wss://` Edge TTS endpoints tried in order |
| `EDGE_TTS_TRUSTED_TOKEN` | Built-in Edge Read Aloud token | Override trusted client token if Microsoft rotates it |
| `EDGE_TTS_SEC_MS_GEC_VERSION` | `1-143.0.3650.75` | Override `Sec-MS-GEC-Version` query param (also updates `User-Agent` major version) |
| `FISH_AUDIO_BASE_URL` | `https://api.fish.audio` | Upstream `http://` / `https://` Fish Audio API base URL |
| `RUST_LOG` | `viera_voice_server=info` | Tracing log filter |
