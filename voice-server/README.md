# Viera Voice Server (Rust)

Pure Rust drop-in replacement for [`vits_server.py`](../vits_server.py) with no Python or `edge-tts` CLI dependency, plus a streaming reverse proxy for Fish Audio.

## Features

- **Pure Rust Edge TTS (`GET /tts`)**: Connects directly to Microsoft Edge Read Aloud over WebSocket (`tokio-tungstenite` + `rustls`), streams MP3 chunks in memory (no temp files), supports `Sec-MS-GEC` with automatic clock-skew retry, and falls back from `ja-JP-NanamiNeural` to `en-US-AnaNeural`.
- **Drop-in compatibility**: Listens on `http://0.0.0.0:5000` by default and matches Viera's existing `GET /tts?text=...&character=...` contract and `GET /` response.
- **Fish Audio Reverse Proxy (`ANY /fish_audio_api/*`)**: Mirrors the Vite dev proxy in `vite.config.ts`, forwarding requests to `https://api.fish.audio/*` with CORS enabled and streaming responses without logging user API keys.

## Quick start

```bash
cd voice-server
cargo run --release
```

Run tests:

```bash
cd voice-server
cargo test
```

## Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /` | Health banner (`Viera Local VITS Voice Server Online!`) |
| `GET /health` | JSON status with active default and fallback voices |
| `GET /tts?text=...&character=...` | Synthesizes MP3 audio (`audio/mpeg`). Optional query params: `voice`, `rate`, `pitch`, `volume` |
| `ANY /fish_audio_api/{*path}` | Reverse-proxies requests to `https://api.fish.audio/{path}` |

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `VIERA_VOICE_HOST` | `0.0.0.0` | Bind host |
| `VIERA_VOICE_PORT` | `5000` | Bind port |
| `VIERA_VOICE_TIMEOUT_SECS` | `30` | Upstream TTS/proxy timeout in seconds |
| `EDGE_TTS_VOICE` | `ja-JP-NanamiNeural` | Default primary Edge TTS voice |
| `EDGE_TTS_FALLBACK_VOICE` | `en-US-AnaNeural` | Secondary voice used if primary fails |
| `EDGE_TTS_WSS_URL` | `wss://api.msedgeservices.com/...`, `wss://speech.platform.bing.com/...` | Comma-separated Edge TTS WebSocket endpoints tried in order |
| `EDGE_TTS_TRUSTED_TOKEN` | Built-in Edge Read Aloud token | Override trusted client token if Microsoft rotates it |
| `EDGE_TTS_SEC_MS_GEC_VERSION` | `1-143.0.3650.75` | Override `Sec-MS-GEC-Version` query param |
| `FISH_AUDIO_BASE_URL` | `https://api.fish.audio` | Upstream Fish Audio API base URL |
| `RUST_LOG` | `viera_voice_server=info` | Tracing log filter |
