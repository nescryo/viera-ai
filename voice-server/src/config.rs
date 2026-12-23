use std::env;
use std::net::SocketAddr;
use std::time::Duration;

/// Default primary voice matching `vits_server.py`.
pub const DEFAULT_PRIMARY_VOICE: &str = "ja-JP-NanamiNeural";
/// Default fallback voice matching `vits_server.py`.
pub const DEFAULT_FALLBACK_VOICE: &str = "en-US-AnaNeural";
/// Default Fish Audio upstream base URL matching `vite.config.ts`.
pub const DEFAULT_FISH_AUDIO_BASE_URL: &str = "https://api.fish.audio";
/// Default Edge TTS client token used by Microsoft Edge Read Aloud.
pub const DEFAULT_EDGE_TRUSTED_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
/// Default Sec-MS-GEC-Version sent during Edge TTS handshakes.
pub const DEFAULT_SEC_MS_GEC_VERSION: &str = "1-143.0.3650.75";
/// Default primary Edge TTS WebSocket endpoint (v2 `api.msedgeservices.com`).
pub const DEFAULT_EDGE_WSS_PRIMARY_URL: &str =
    "wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1";
/// Default legacy fallback Edge TTS WebSocket endpoint (`speech.platform.bing.com`).
pub const DEFAULT_EDGE_WSS_FALLBACK_URL: &str =
    "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";

/// Runtime configuration for the Viera voice server.
#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub bind_addr: SocketAddr,
    pub primary_voice: String,
    pub fallback_voice: String,
    pub fish_audio_base_url: String,
    pub edge_trusted_token: String,
    pub edge_sec_ms_gec_version: String,
    pub edge_wss_endpoints: Vec<String>,
    pub request_timeout: Duration,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            bind_addr: SocketAddr::from(([0, 0, 0, 0], 5000)),
            primary_voice: DEFAULT_PRIMARY_VOICE.to_string(),
            fallback_voice: DEFAULT_FALLBACK_VOICE.to_string(),
            fish_audio_base_url: DEFAULT_FISH_AUDIO_BASE_URL.to_string(),
            edge_trusted_token: DEFAULT_EDGE_TRUSTED_TOKEN.to_string(),
            edge_sec_ms_gec_version: DEFAULT_SEC_MS_GEC_VERSION.to_string(),
            edge_wss_endpoints: vec![
                DEFAULT_EDGE_WSS_PRIMARY_URL.to_string(),
                DEFAULT_EDGE_WSS_FALLBACK_URL.to_string(),
            ],
            request_timeout: Duration::from_secs(30),
        }
    }
}

impl ServerConfig {
    /// Loads server configuration from environment variables with sensible defaults
    /// compatible with Viera's existing `http://localhost:5000/tts` client.
    pub fn from_env() -> Self {
        let mut cfg = Self::default();

        let host = env::var("VIERA_VOICE_HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = env::var("VIERA_VOICE_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(5000);
        if let Ok(addr) = format!("{host}:{port}").parse::<SocketAddr>() {
            cfg.bind_addr = addr;
        }

        if let Ok(v) = env::var("EDGE_TTS_VOICE")
            && !v.trim().is_empty()
        {
            cfg.primary_voice = v.trim().to_string();
        }
        if let Ok(v) = env::var("EDGE_TTS_FALLBACK_VOICE")
            && !v.trim().is_empty()
        {
            cfg.fallback_voice = v.trim().to_string();
        }
        if let Ok(v) = env::var("FISH_AUDIO_BASE_URL")
            && !v.trim().is_empty()
        {
            cfg.fish_audio_base_url = v.trim().trim_end_matches('/').to_string();
        }
        if let Ok(v) = env::var("EDGE_TTS_TRUSTED_TOKEN")
            && !v.trim().is_empty()
        {
            cfg.edge_trusted_token = v.trim().to_string();
        }
        if let Ok(v) = env::var("EDGE_TTS_SEC_MS_GEC_VERSION")
            && !v.trim().is_empty()
        {
            cfg.edge_sec_ms_gec_version = v.trim().to_string();
        }
        if let Ok(v) = env::var("EDGE_TTS_WSS_URL")
            && !v.trim().is_empty()
        {
            cfg.edge_wss_endpoints = v
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect();
        }
        if let Ok(secs) = env::var("VIERA_VOICE_TIMEOUT_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .ok_or(())
            && secs > 0
        {
            cfg.request_timeout = Duration::from_secs(secs);
        }

        cfg
    }
}
