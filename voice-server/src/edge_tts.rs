use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::HeaderValue;
use sha2::{Digest, Sha256};
use tokio::time::timeout;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::error::Error as WsError;
use tokio_tungstenite::tungstenite::protocol::Message;
use tracing::{debug, warn};
use url::Url;
use uuid::Uuid;

use crate::config::ServerConfig;

/// Offset in seconds between the Windows FILETIME epoch (1601-01-01) and Unix epoch (1970-01-01).
const WIN_EPOCH_SECS: i64 = 11_644_473_600;
/// 100-nanosecond ticks per second in Windows FILETIME.
const TICKS_PER_SEC: i128 = 10_000_000;
/// Token rounding window in seconds (5 minutes).
const GEC_WINDOW_SECS: i64 = 300;
/// Output audio format requested from Microsoft Edge TTS.
const OUTPUT_FORMAT: &str = "audio-24khz-48kbitrate-mono-mp3";
/// Browser User-Agent matching Edge Read Aloud.
const EDGE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
/// Origin header sent by the Edge Read Aloud extension.
const EDGE_ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";

/// Parameters for a single Edge TTS synthesis call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TtsRequest {
    pub text: String,
    pub voice: String,
    pub rate: String,
    pub pitch: String,
    pub volume: String,
}

impl TtsRequest {
    /// Creates a new synthesis request with neutral prosody defaults.
    pub fn new(text: impl Into<String>, voice: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            voice: voice.into(),
            rate: "+0%".to_string(),
            pitch: "+0Hz".to_string(),
            volume: "+0%".to_string(),
        }
    }
}

/// Errors produced by the Edge TTS synthesizer.
#[derive(Debug)]
pub enum EdgeTtsError {
    EmptyText,
    InvalidConfig(String),
    HandshakeRejected {
        endpoint: String,
        status: u16,
    },
    WebSocket(String),
    Timeout(Duration),
    NoAudioReceived,
}

impl fmt::Display for EdgeTtsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyText => write!(f, "synthesis text must not be empty"),
            Self::InvalidConfig(msg) => write!(f, "invalid Edge TTS configuration: {msg}"),
            Self::HandshakeRejected { endpoint, status } => {
                write!(f, "Edge TTS WebSocket handshake to {endpoint} rejected with HTTP {status}")
            }
            Self::WebSocket(msg) => write!(f, "Edge TTS WebSocket error: {msg}"),
            Self::Timeout(dur) => write!(f, "Edge TTS synthesis timed out after {}s", dur.as_secs()),
            Self::NoAudioReceived => write!(f, "Edge TTS completed without returning audio bytes"),
        }
    }
}

impl std::error::Error for EdgeTtsError {}

/// Abstraction over Edge TTS synthesis so HTTP handlers can be tested offline.
pub trait EdgeSynthesizer: Send + Sync {
    fn synthesize<'a>(
        &'a self,
        request: &'a TtsRequest,
    ) -> Pin<Box<dyn Future<Output = Result<Bytes, EdgeTtsError>> + Send + 'a>>;
}

/// Pure Rust WebSocket client for Microsoft Edge Read Aloud TTS.
pub struct EdgeTtsClient {
    endpoints: Vec<String>,
    trusted_token: String,
    sec_ms_gec_version: String,
    timeout_duration: Duration,
    clock_skew_secs: AtomicI64,
}

impl EdgeTtsClient {
    /// Constructs a client from the shared server configuration.
    pub fn from_config(config: &ServerConfig) -> Self {
        Self {
            endpoints: config.edge_wss_endpoints.clone(),
            trusted_token: config.edge_trusted_token.clone(),
            sec_ms_gec_version: config.edge_sec_ms_gec_version.clone(),
            timeout_duration: config.request_timeout,
            clock_skew_secs: AtomicI64::new(0),
        }
    }

    /// Synthesizes `request` by trying configured endpoints in order and adjusting
    /// clock skew once if a server responds with HTTP 403 + a `Date` header.
    pub async fn synthesize_audio(&self, request: &TtsRequest) -> Result<Bytes, EdgeTtsError> {
        if request.text.trim().is_empty() {
            return Err(EdgeTtsError::EmptyText);
        }
        if self.endpoints.is_empty() {
            return Err(EdgeTtsError::InvalidConfig(
                "no Edge TTS WebSocket endpoints configured".to_string(),
            ));
        }

        let mut last_err = EdgeTtsError::InvalidConfig("no attempts made".to_string());

        for endpoint in &self.endpoints {
            match self.try_endpoint_with_clock_retry(endpoint, request).await {
                Ok(audio) => return Ok(audio),
                Err(err) => {
                    warn!(endpoint = %endpoint, error = %err, "Edge TTS endpoint attempt failed");
                    last_err = err;
                }
            }
        }

        Err(last_err)
    }

    async fn try_endpoint_with_clock_retry(
        &self,
        endpoint: &str,
        request: &TtsRequest,
    ) -> Result<Bytes, EdgeTtsError> {
        let initial_token = self.current_sec_ms_gec();

        match self
            .synthesize_on_endpoint(endpoint, request, &initial_token)
            .await
        {
            Ok(audio) => Ok(audio),
            Err(AttemptError::HttpRejected { status, server_date }) => {
                if status == 403
                    && let Some(date_str) = server_date
                    && self.apply_server_date_skew(&date_str)
                {
                    let updated_token = self.current_sec_ms_gec();
                    if updated_token != initial_token {
                        debug!(
                            endpoint = %endpoint,
                            "Retrying Edge TTS handshake after clock skew adjustment"
                        );
                        return self
                            .synthesize_on_endpoint(endpoint, request, &updated_token)
                            .await
                            .map_err(|e| e.into_public(endpoint));
                    }
                }
                Err(EdgeTtsError::HandshakeRejected {
                    endpoint: endpoint.to_string(),
                    status,
                })
            }
            Err(other) => Err(other.into_public(endpoint)),
        }
    }

    async fn synthesize_on_endpoint(
        &self,
        endpoint: &str,
        request: &TtsRequest,
        sec_ms_gec: &str,
    ) -> Result<Bytes, AttemptError> {
        let connection_id = generate_request_id();
        let ws_url = build_ws_url(
            endpoint,
            &self.trusted_token,
            sec_ms_gec,
            &self.sec_ms_gec_version,
            &connection_id,
        )
        .map_err(AttemptError::InvalidConfig)?;

        let mut ws_request = ws_url
            .as_str()
            .into_client_request()
            .map_err(|e| AttemptError::InvalidConfig(e.to_string()))?;

        let headers = ws_request.headers_mut();
        headers.insert("Pragma", HeaderValue::from_static("no-cache"));
        headers.insert("Cache-Control", HeaderValue::from_static("no-cache"));
        headers.insert("Origin", HeaderValue::from_static(EDGE_ORIGIN));
        headers.insert("User-Agent", HeaderValue::from_static(EDGE_USER_AGENT));
        headers.insert(
            "Accept-Encoding",
            HeaderValue::from_static("gzip, deflate, br"),
        );
        headers.insert("Accept-Language", HeaderValue::from_static("en-US,en;q=0.9"));

        let cookie_val = format!("muid={};", generate_muid());
        if let Ok(header_val) = HeaderValue::from_str(&cookie_val) {
            headers.insert("Cookie", header_val);
        }

        let fut = async move {
            let (mut ws_stream, _response) = connect_async(ws_request).await.map_err(|err| {
                if let WsError::Http(resp) = &err {
                    let status = resp.status().as_u16();
                    let server_date = resp
                        .headers()
                        .get("date")
                        .and_then(|v| v.to_str().ok())
                        .map(ToString::to_string);
                    return AttemptError::HttpRejected {
                        status,
                        server_date,
                    };
                }
                AttemptError::WebSocket(err.to_string())
            })?;

            let timestamp = format_speech_timestamp(SystemTime::now());
            let config_msg = build_speech_config_message(&timestamp);
            ws_stream
                .send(Message::Text(config_msg.into()))
                .await
                .map_err(|e| AttemptError::WebSocket(e.to_string()))?;

            let request_id = generate_request_id();
            let ssml_msg = build_ssml_message(&request_id, &timestamp, request);
            ws_stream
                .send(Message::Text(ssml_msg.into()))
                .await
                .map_err(|e| AttemptError::WebSocket(e.to_string()))?;

            let mut audio_buf: Vec<u8> = Vec::new();

            while let Some(frame_result) = ws_stream.next().await {
                let frame = frame_result.map_err(|e| AttemptError::WebSocket(e.to_string()))?;
                match frame {
                    Message::Binary(data) => {
                        if let Some(chunk) = parse_binary_audio_frame(&data) {
                            audio_buf.extend_from_slice(chunk);
                        }
                    }
                    Message::Text(text) => {
                        if is_turn_end_message(&text) {
                            break;
                        }
                    }
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {}
                }
            }

            let _ = ws_stream.close(None).await;

            if audio_buf.is_empty() {
                return Err(AttemptError::NoAudioReceived);
            }
            Ok(Bytes::from(audio_buf))
        };

        timeout(self.timeout_duration, fut)
            .await
            .map_err(|_| AttemptError::Timeout(self.timeout_duration))?
    }

    fn current_sec_ms_gec(&self) -> String {
        let unix_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let skew = self.clock_skew_secs.load(Ordering::Relaxed);
        generate_sec_ms_gec(unix_secs + skew, &self.trusted_token)
    }

    fn apply_server_date_skew(&self, date_header: &str) -> bool {
        let Ok(server_time) = httpdate::parse_http_date(date_header) else {
            return false;
        };
        let Ok(server_unix) = server_time.duration_since(UNIX_EPOCH) else {
            return false;
        };
        let Ok(local_unix) = SystemTime::now().duration_since(UNIX_EPOCH) else {
            return false;
        };
        let skew = server_unix.as_secs() as i64 - local_unix.as_secs() as i64;
        self.clock_skew_secs.store(skew, Ordering::Relaxed);
        true
    }
}

impl EdgeSynthesizer for EdgeTtsClient {
    fn synthesize<'a>(
        &'a self,
        request: &'a TtsRequest,
    ) -> Pin<Box<dyn Future<Output = Result<Bytes, EdgeTtsError>> + Send + 'a>> {
        Box::pin(async move { self.synthesize_audio(request).await })
    }
}

enum AttemptError {
    InvalidConfig(String),
    HttpRejected {
        status: u16,
        server_date: Option<String>,
    },
    WebSocket(String),
    Timeout(Duration),
    NoAudioReceived,
}

impl AttemptError {
    fn into_public(self, endpoint: &str) -> EdgeTtsError {
        match self {
            Self::InvalidConfig(msg) => EdgeTtsError::InvalidConfig(msg),
            Self::HttpRejected { status, .. } => EdgeTtsError::HandshakeRejected {
                endpoint: endpoint.to_string(),
                status,
            },
            Self::WebSocket(msg) => EdgeTtsError::WebSocket(msg),
            Self::Timeout(dur) => EdgeTtsError::Timeout(dur),
            Self::NoAudioReceived => EdgeTtsError::NoAudioReceived,
        }
    }
}

/// Synthesizes with `primary_request`, falling back to `fallback_voice` when
/// configured and distinct (matching `vits_server.py`'s Nanami -> Ana fallback).
pub async fn synthesize_with_fallback(
    synthesizer: &dyn EdgeSynthesizer,
    primary_request: &TtsRequest,
    fallback_voice: Option<&str>,
) -> Result<Bytes, EdgeTtsError> {
    match synthesizer.synthesize(primary_request).await {
        Ok(audio) => Ok(audio),
        Err(primary_err) => {
            let Some(fallback) = fallback_voice else {
                return Err(primary_err);
            };
            if fallback.is_empty() || fallback == primary_request.voice {
                return Err(primary_err);
            }
            warn!(
                primary_voice = %primary_request.voice,
                fallback_voice = %fallback,
                error = %primary_err,
                "Primary voice synthesis failed, trying fallback voice"
            );
            let mut fallback_req = primary_request.clone();
            fallback_req.voice = fallback.to_string();
            synthesizer.synthesize(&fallback_req).await
        }
    }
}

/// Generates the 64-character uppercase hex `Sec-MS-GEC` security token from a
/// UTC Unix timestamp (already adjusted for any clock skew) and trusted token.
pub fn generate_sec_ms_gec(unix_secs: i64, trusted_token: &str) -> String {
    let win_secs = unix_secs + WIN_EPOCH_SECS;
    let rounded_secs = win_secs - win_secs.rem_euclid(GEC_WINDOW_SECS);
    let ticks: i128 = i128::from(rounded_secs) * TICKS_PER_SEC;

    let payload = format!("{ticks}{trusted_token}");
    let digest = Sha256::digest(payload.as_bytes());
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02X}");
    }
    hex
}

/// Builds the full Edge TTS WebSocket URL with appropriate auth query parameter
/// (`Ocp-Apim-Subscription-Key` for `api.msedgeservices.com`, `TrustedClientToken` otherwise).
pub fn build_ws_url(
    endpoint: &str,
    trusted_token: &str,
    sec_ms_gec: &str,
    sec_ms_gec_version: &str,
    connection_id: &str,
) -> Result<Url, String> {
    let mut url = Url::parse(endpoint).map_err(|e| format!("invalid endpoint URL: {e}"))?;
    let key_param = if url
        .host_str()
        .is_some_and(|h| h.eq_ignore_ascii_case("api.msedgeservices.com"))
    {
        "Ocp-Apim-Subscription-Key"
    } else {
        "TrustedClientToken"
    };

    url.query_pairs_mut()
        .append_pair(key_param, trusted_token)
        .append_pair("ConnectionId", connection_id)
        .append_pair("Sec-MS-GEC", sec_ms_gec)
        .append_pair("Sec-MS-GEC-Version", sec_ms_gec_version);

    Ok(url)
}

/// Escapes XML special characters and strips invalid XML 1.0 control characters.
pub fn escape_ssml_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Drop ASCII control characters invalid in XML 1.0 (keep tab, LF, CR).
            '\u{0000}'..='\u{0008}' | '\u{000B}' | '\u{000C}' | '\u{000E}'..='\u{001F}' => {}
            _ => out.push(ch),
        }
    }
    out
}

/// Derives `xml:lang` (e.g. `ja-JP`) from a Microsoft neural voice name (e.g. `ja-JP-NanamiNeural`).
pub fn extract_voice_locale(voice: &str) -> &str {
    let mut parts = voice.split('-');
    if let (Some(lang), Some(region)) = (parts.next(), parts.next())
        && !lang.is_empty()
        && !region.is_empty()
    {
        let prefix_len = lang.len() + 1 + region.len();
        return &voice[..prefix_len];
    }
    "en-US"
}

/// Builds the `Path:speech.config` frame sent first over the Edge TTS WebSocket.
pub fn build_speech_config_message(timestamp: &str) -> String {
    format!(
        "X-Timestamp:{timestamp}\r\n\
         Content-Type:application/json; charset=utf-8\r\n\
         Path:speech.config\r\n\r\n\
         {{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"{OUTPUT_FORMAT}\"}}}}}}}}\r\n"
    )
}

/// Builds the `Path:ssml` synthesis frame for the Edge TTS WebSocket.
pub fn build_ssml_message(request_id: &str, timestamp: &str, req: &TtsRequest) -> String {
    let locale = escape_ssml_text(extract_voice_locale(&req.voice));
    let voice = escape_ssml_text(&req.voice);
    let pitch = escape_ssml_text(&req.pitch);
    let rate = escape_ssml_text(&req.rate);
    let volume = escape_ssml_text(&req.volume);
    let text = escape_ssml_text(&req.text);

    format!(
        "X-RequestId:{request_id}\r\n\
         Content-Type:application/ssml+xml\r\n\
         X-Timestamp:{timestamp}\r\n\
         Path:ssml\r\n\r\n\
         <speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='{locale}'>\
         <voice name='{voice}'>\
         <prosody pitch='{pitch}' rate='{rate}' volume='{volume}'>{text}</prosody>\
         </voice></speak>"
    )
}

/// Extracts raw MP3 bytes from a binary WebSocket frame when its header contains `Path:audio`.
/// Binary frames begin with a 2-byte big-endian unsigned integer specifying header byte length.
pub fn parse_binary_audio_frame(frame: &[u8]) -> Option<&[u8]> {
    if frame.len() < 2 {
        return None;
    }
    let header_len = usize::from(u16::from_be_bytes([frame[0], frame[1]]));
    let body_start = 2usize.checked_add(header_len)?;
    if body_start > frame.len() {
        return None;
    }
    let header_str = std::str::from_utf8(&frame[2..body_start]).ok()?;
    let is_audio = header_str
        .lines()
        .any(|line| line.trim().eq_ignore_ascii_case("Path:audio"));
    if !is_audio {
        return None;
    }
    let audio = &frame[body_start..];
    if audio.is_empty() {
        return None;
    }
    Some(audio)
}

/// Returns true when a text control message signals `Path:turn.end`.
pub fn is_turn_end_message(text: &str) -> bool {
    let header_section = text.split("\r\n\r\n").next().unwrap_or(text);
    header_section
        .lines()
        .any(|line| line.trim().eq_ignore_ascii_case("Path:turn.end"))
}

fn generate_request_id() -> String {
    Uuid::new_v4().simple().to_string()
}

fn generate_muid() -> String {
    Uuid::new_v4().simple().to_string().to_ascii_uppercase()
}

fn format_speech_timestamp(now: SystemTime) -> String {
    httpdate::fmt_http_date(now)
}
