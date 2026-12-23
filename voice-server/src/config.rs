use std::env;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use url::Url;

/// Default bind host (loopback only; set `VIERA_VOICE_HOST=0.0.0.0` to expose on LAN).
pub const DEFAULT_BIND_HOST: &str = "127.0.0.1";
/// Default bind port matching `vits_server.py`.
pub const DEFAULT_BIND_PORT: u16 = 5000;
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
            bind_addr: SocketAddr::from(([127, 0, 0, 1], DEFAULT_BIND_PORT)),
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
    /// Loads server configuration from process environment variables with strict validation
    /// so misconfigured hosts, ports, or upstream URLs fail fast at startup.
    pub fn from_env() -> Result<Self, String> {
        Self::from_env_lookup(|key| env::var(key).ok())
    }

    /// Loads and validates server configuration using a custom lookup function.
    pub fn from_env_lookup<F>(mut get_env: F) -> Result<Self, String>
    where
        F: FnMut(&str) -> Option<String>,
    {
        let mut cfg = Self::default();

        let host = match get_env("VIERA_VOICE_HOST") {
            Some(v) => {
                let trimmed = v.trim().to_string();
                if trimmed.is_empty() {
                    return Err("VIERA_VOICE_HOST must not be empty".to_string());
                }
                trimmed
            }
            None => DEFAULT_BIND_HOST.to_string(),
        };

        let port = match get_env("VIERA_VOICE_PORT") {
            Some(v) => v
                .trim()
                .parse::<u16>()
                .map_err(|_| format!("invalid VIERA_VOICE_PORT '{v}': expected 0..=65535"))?,
            None => DEFAULT_BIND_PORT,
        };

        cfg.bind_addr = parse_bind_addr(&host, port)?;

        if let Some(v) = get_env("EDGE_TTS_VOICE") {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                return Err("EDGE_TTS_VOICE must not be empty".to_string());
            }
            cfg.primary_voice = trimmed.to_string();
        }

        if let Some(v) = get_env("EDGE_TTS_FALLBACK_VOICE") {
            // Allowing an explicitly empty string disables automatic fallback voice retries.
            cfg.fallback_voice = v.trim().to_string();
        }

        if let Some(v) = get_env("FISH_AUDIO_BASE_URL") {
            let trimmed = v.trim().trim_end_matches('/');
            validate_http_base_url(trimmed)?;
            cfg.fish_audio_base_url = trimmed.to_string();
        }

        if let Some(v) = get_env("EDGE_TTS_TRUSTED_TOKEN") {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                return Err("EDGE_TTS_TRUSTED_TOKEN must not be empty".to_string());
            }
            cfg.edge_trusted_token = trimmed.to_string();
        }

        if let Some(v) = get_env("EDGE_TTS_SEC_MS_GEC_VERSION") {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                return Err("EDGE_TTS_SEC_MS_GEC_VERSION must not be empty".to_string());
            }
            cfg.edge_sec_ms_gec_version = trimmed.to_string();
        }

        if let Some(v) = get_env("EDGE_TTS_WSS_URL") {
            let endpoints: Vec<String> = v
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect();
            if endpoints.is_empty() {
                return Err(
                    "EDGE_TTS_WSS_URL must contain at least one ws:// or wss:// endpoint"
                        .to_string(),
                );
            }
            for endpoint in &endpoints {
                validate_ws_endpoint(endpoint)?;
            }
            cfg.edge_wss_endpoints = endpoints;
        }

        if let Some(v) = get_env("VIERA_VOICE_TIMEOUT_SECS") {
            let secs = v.trim().parse::<u64>().map_err(|_| {
                format!("invalid VIERA_VOICE_TIMEOUT_SECS '{v}': expected positive integer")
            })?;
            if secs == 0 {
                return Err("VIERA_VOICE_TIMEOUT_SECS must be greater than 0".to_string());
            }
            cfg.request_timeout = Duration::from_secs(secs);
        }

        Ok(cfg)
    }
}

/// Parses a bind host and port into a `SocketAddr`, supporting IPv4, IPv6 (with or without
/// surrounding brackets), and the `localhost` alias.
pub fn parse_bind_addr(host: &str, port: u16) -> Result<SocketAddr, String> {
    let trimmed = host.trim();
    if trimmed.eq_ignore_ascii_case("localhost") {
        return Ok(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port));
    }
    let unbracketed = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    let ip = unbracketed.parse::<IpAddr>().map_err(|_| {
        format!("invalid VIERA_VOICE_HOST '{host}': expected an IP address or 'localhost'")
    })?;
    Ok(SocketAddr::new(ip, port))
}

fn validate_http_base_url(raw: &str) -> Result<(), String> {
    if raw.is_empty() {
        return Err("FISH_AUDIO_BASE_URL must not be empty".to_string());
    }
    let parsed = Url::parse(raw)
        .map_err(|e| format!("invalid FISH_AUDIO_BASE_URL '{raw}': {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(format!(
            "invalid FISH_AUDIO_BASE_URL '{raw}': must use http:// or https:// with a host"
        ));
    }
    Ok(())
}

fn validate_ws_endpoint(raw: &str) -> Result<(), String> {
    let parsed = Url::parse(raw)
        .map_err(|e| format!("invalid EDGE_TTS_WSS_URL entry '{raw}': {e}"))?;
    if !matches!(parsed.scheme(), "ws" | "wss") || parsed.host_str().is_none() {
        return Err(format!(
            "invalid EDGE_TTS_WSS_URL entry '{raw}': must use ws:// or wss:// with a host"
        ));
    }
    Ok(())
}
