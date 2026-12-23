use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::Router;
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::protocol::Message;
use tower::ServiceExt;

use viera_voice_server::config::{parse_bind_addr, ServerConfig};
use viera_voice_server::edge_tts::{
    build_edge_user_agent, build_speech_config_message, build_ssml_message, build_ws_url,
    escape_ssml_attr, escape_ssml_text, extract_voice_locale, format_speech_timestamp_unix,
    generate_sec_ms_gec, is_turn_end_message, is_valid_prosody_percent, is_valid_prosody_pitch,
    is_valid_voice_name, parse_binary_audio_frame, split_text_for_ssml, synthesize_with_fallback,
    EdgeSynthesizer, EdgeTtsClient, EdgeTtsError, TtsRequest,
};
use viera_voice_server::fish_proxy::{build_upstream_url, FishProxyClient};
use viera_voice_server::{build_router, AppState};

struct StubSynthesizer {
    calls: Arc<Mutex<Vec<TtsRequest>>>,
    fail_voice: Option<String>,
    audio: Bytes,
}

impl EdgeSynthesizer for StubSynthesizer {
    fn synthesize<'a>(
        &'a self,
        request: &'a TtsRequest,
    ) -> Pin<Box<dyn Future<Output = Result<Bytes, EdgeTtsError>> + Send + 'a>> {
        let calls = Arc::clone(&self.calls);
        let fail_voice = self.fail_voice.clone();
        let audio = self.audio.clone();
        Box::pin(async move {
            calls.lock().unwrap().push(request.clone());
            if fail_voice.as_deref() == Some(request.voice.as_str()) {
                return Err(EdgeTtsError::NoAudioReceived);
            }
            Ok(audio)
        })
    }
}

fn make_binary_frame(header_text: &str, payload: &[u8]) -> Vec<u8> {
    let header_bytes = header_text.as_bytes();
    let len = u16::try_from(header_bytes.len()).expect("header fits in u16");
    let mut frame = Vec::with_capacity(2 + header_bytes.len() + payload.len());
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(header_bytes);
    frame.extend_from_slice(payload);
    frame
}

#[test]
fn server_config_parses_hosts_and_rejects_invalid_env() {
    let default_cfg = ServerConfig::from_env_lookup(|_| None).unwrap();
    assert_eq!(default_cfg.bind_addr.to_string(), "127.0.0.1:5000");

    assert_eq!(parse_bind_addr("localhost", 5000).unwrap().to_string(), "127.0.0.1:5000");
    assert_eq!(parse_bind_addr("::1", 5000).unwrap().to_string(), "[::1]:5000");
    assert_eq!(parse_bind_addr("[::1]", 5001).unwrap().to_string(), "[::1]:5001");
    assert_eq!(parse_bind_addr("0.0.0.0", 8080).unwrap().to_string(), "0.0.0.0:8080");
    assert!(parse_bind_addr("not-a-host", 5000).is_err());

    let valid_env: HashMap<&str, &str> = HashMap::from([
        ("VIERA_VOICE_HOST", "::1"),
        ("VIERA_VOICE_PORT", "5100"),
        ("VIERA_VOICE_TIMEOUT_SECS", "45"),
        ("EDGE_TTS_FALLBACK_VOICE", ""),
        ("FISH_AUDIO_BASE_URL", "https://api.fish.audio/"),
        ("EDGE_TTS_WSS_URL", "wss://example.com/a, ws://127.0.0.1:9000/b"),
    ]);
    let parsed = ServerConfig::from_env_lookup(|k| valid_env.get(k).map(|v| (*v).to_string()))
        .unwrap();
    assert_eq!(parsed.bind_addr.to_string(), "[::1]:5100");
    assert_eq!(parsed.request_timeout, Duration::from_secs(45));
    assert!(parsed.fallback_voice.is_empty());
    assert_eq!(parsed.fish_audio_base_url, "https://api.fish.audio");
    assert_eq!(parsed.edge_wss_endpoints.len(), 2);

    // Invalid env vars must fail fast instead of silently falling back to defaults.
    for (key, val) in [
        ("VIERA_VOICE_HOST", "bad-hostname"),
        ("VIERA_VOICE_HOST", "   "),
        ("VIERA_VOICE_PORT", "99999"),
        ("VIERA_VOICE_TIMEOUT_SECS", "0"),
        ("VIERA_VOICE_TIMEOUT_SECS", "abc"),
        ("EDGE_TTS_WSS_URL", ",,,"),
        ("EDGE_TTS_WSS_URL", "https://not-ws.example.com"),
        ("FISH_AUDIO_BASE_URL", "ftp://api.fish.audio"),
    ] {
        let env_map = HashMap::from([(key, val)]);
        assert!(
            ServerConfig::from_env_lookup(|k| env_map.get(k).map(|v| (*v).to_string())).is_err(),
            "expected error for {key}={val}"
        );
    }
}

#[test]
fn sec_ms_gec_is_deterministic_within_5_min_window() {
    let token = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
    let t1 = generate_sec_ms_gec(1_700_000_100, token);
    let t2 = generate_sec_ms_gec(1_700_000_399, token);
    let t3 = generate_sec_ms_gec(1_700_000_400, token);

    assert_eq!(t1.len(), 64);
    assert!(t1.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));
    assert_eq!(t1, t2, "timestamps in the same 5-minute window must share a token");
    assert_ne!(t1, t3, "crossing a 5-minute boundary must rotate the token");
}

#[test]
fn ws_url_uses_expected_auth_query_param_per_endpoint() {
    let v2 = build_ws_url(
        "wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1",
        "TOKEN",
        "GEC",
        "1-143.0.3650.75",
        "conn1",
    )
    .unwrap();
    assert!(v2.as_str().contains("Ocp-Apim-Subscription-Key=TOKEN"));
    assert!(v2.as_str().contains("Sec-MS-GEC=GEC"));

    let v1 = build_ws_url(
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1",
        "TOKEN",
        "GEC",
        "1-143.0.3650.75",
        "conn1",
    )
    .unwrap();
    assert!(v1.as_str().contains("TrustedClientToken=TOKEN"));
}

#[test]
fn ssml_escaping_and_locale_extraction_work_safely() {
    let escaped = escape_ssml_text(
        "Hello <DeepSeek> & \"friends\" '\u{0000}\u{0007}\u{007F}\u{FFFE}\u{FFFF}こんにちは'",
    );
    assert_eq!(
        escaped,
        "Hello &lt;DeepSeek&gt; &amp; &quot;friends&quot; &apos;こんにちは&apos;"
    );
    assert_eq!(escape_ssml_attr("ja-JP\r\n\t-Nanami"), "ja-JP-Nanami");

    assert_eq!(extract_voice_locale("ja-JP-NanamiNeural"), "ja-JP");
    assert_eq!(extract_voice_locale("en-US-AnaNeural"), "en-US");
    assert_eq!(
        extract_voice_locale(
            "Microsoft Server Speech Text to Speech Voice (ja-JP, NanamiNeural)"
        ),
        "ja-JP"
    );
    assert_eq!(extract_voice_locale("invalid"), "en-US");

    let req = TtsRequest::new("A & B", "ja-JP-NanamiNeural");
    let ts = format_speech_timestamp_unix(1_797_984_000);
    assert_eq!(
        ts,
        "Wed Dec 23 2026 00:00:00 GMT+0000 (Coordinated Universal Time)"
    );
    assert_eq!(
        format_speech_timestamp_unix(0),
        "Thu Jan 01 1970 00:00:00 GMT+0000 (Coordinated Universal Time)"
    );
    assert_eq!(
        format_speech_timestamp_unix(1_709_210_096),
        "Thu Feb 29 2024 12:34:56 GMT+0000 (Coordinated Universal Time)"
    );

    let ssml = build_ssml_message("req123", &ts, &req);
    assert!(ssml.contains("Path:ssml\r\n\r\n"));
    assert!(ssml.contains("xml:lang='ja-JP'"));
    assert!(ssml.contains("<voice name='ja-JP-NanamiNeural'>"));
    assert!(ssml.contains(">A &amp; B<"));

    let cfg = build_speech_config_message(&ts);
    assert!(cfg.contains("Path:speech.config\r\n\r\n"));
    assert!(cfg.contains("audio-24khz-48kbitrate-mono-mp3"));
    assert!(cfg.contains("GMT+0000 (Coordinated Universal Time)"));
}

#[test]
fn edge_user_agent_chunking_and_param_validators() {
    assert!(build_edge_user_agent("1-150.0.1234.56").contains("Chrome/150.0.0.0"));
    assert!(build_edge_user_agent("1-150.0.1234.56").contains("Edg/150.0.0.0"));
    assert!(build_edge_user_agent("invalid").contains("Edg/143.0.0.0"));

    // Split long multi-byte Japanese text and XML-escaped chars cleanly without exceeding budget.
    let long_jp = "こんにちは、世界！".repeat(40);
    let chunks = split_text_for_ssml(&long_jp, 120);
    assert!(chunks.len() > 1);
    for chunk in &chunks {
        assert!(escape_ssml_text(chunk).len() <= 120);
    }
    assert_eq!(chunks.concat(), long_jp);

    let xml_heavy = "&<>\"'".repeat(10);
    let xml_chunks = split_text_for_ssml(&xml_heavy, 30);
    assert!(xml_chunks.len() > 1);
    for chunk in &xml_chunks {
        assert!(escape_ssml_text(chunk).len() <= 30);
    }

    assert!(is_valid_voice_name("ja-JP-NanamiNeural"));
    assert!(is_valid_voice_name(
        "Microsoft Server Speech Text to Speech Voice (ja-JP, NanamiNeural)"
    ));
    assert!(!is_valid_voice_name("ja-JP<script>"));
    assert!(!is_valid_voice_name("bad\nvoice"));

    assert!(is_valid_prosody_percent("+0%"));
    assert!(is_valid_prosody_percent("-25%"));
    assert!(!is_valid_prosody_percent("fast"));
    assert!(!is_valid_prosody_percent("+1000%"));

    assert!(is_valid_prosody_pitch("+0Hz"));
    assert!(is_valid_prosody_pitch("-15Hz"));
    assert!(is_valid_prosody_pitch("+10%"));
    assert!(!is_valid_prosody_pitch("+0hz"));
    assert!(!is_valid_prosody_pitch("high"));
}

#[test]
fn binary_audio_frame_and_turn_end_parsing() {
    let audio_frame = make_binary_frame(
        "X-RequestId:abc\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n",
        b"\xFF\xFB\x90\x00",
    );
    assert_eq!(parse_binary_audio_frame(&audio_frame), Some(&b"\xFF\xFB\x90\x00"[..]));

    let meta_frame = make_binary_frame("X-RequestId:abc\r\nPath:audio.metadata\r\n", b"{}");
    assert_eq!(parse_binary_audio_frame(&meta_frame), None);
    assert_eq!(parse_binary_audio_frame(&[0x00]), None);
    assert_eq!(parse_binary_audio_frame(&[0xFF, 0xFF, 0x01]), None);

    assert!(is_turn_end_message("X-RequestId:abc\r\nPath:turn.end\r\n\r\n"));
    assert!(!is_turn_end_message("X-RequestId:abc\r\nPath:turn.start\r\n\r\n"));
}

#[test]
fn fish_proxy_url_builder_blocks_traversal_and_preserves_query() {
    let ok = build_upstream_url("https://api.fish.audio", "v1/tts", Some("format=mp3")).unwrap();
    assert_eq!(ok.as_str(), "https://api.fish.audio/v1/tts?format=mp3");

    let with_prefix =
        build_upstream_url("https://proxy.example/fish", "v1/tts", None).unwrap();
    assert_eq!(with_prefix.as_str(), "https://proxy.example/fish/v1/tts");

    for bad_path in [
        "../secret",
        "v1/../secret",
        "v1/%2e%2e/secret",
        "v1/.%2e/secret",
        "v1/./secret",
        "v1\\..\\secret",
        "v1/%5c../secret",
        "v1/tts?injected=1",
        "v1/tts%3Finjected=1",
        "v1/tts#frag",
        "v1/tts%23frag",
        "http://evil.example/x",
        "//evil.example/x",
    ] {
        assert!(
            build_upstream_url("https://api.fish.audio/prefix", bad_path, None).is_err(),
            "expected error for proxy tail path: {bad_path}"
        );
    }

    assert!(FishProxyClient::new("ftp://api.fish.audio", Duration::from_secs(2)).is_err());
    assert!(FishProxyClient::new("https://api.fish.audio?bad=1", Duration::from_secs(2)).is_err());
}

#[tokio::test]
async fn edge_tts_client_streams_audio_over_local_mock_websocket() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server_task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = accept_async(stream).await.unwrap();

        let msg1 = ws.next().await.unwrap().unwrap();
        let msg2 = ws.next().await.unwrap().unwrap();
        let text1 = msg1.into_text().unwrap();
        let text2 = msg2.into_text().unwrap();

        assert!(text1.contains("Path:speech.config"));
        assert!(text2.contains("Path:ssml"));
        assert!(text2.contains("こんにちは"));

        let f1 = make_binary_frame("X-RequestId:1\r\nPath:audio\r\n", b"MP3_PART_1_");
        let f2 = make_binary_frame("X-RequestId:1\r\nPath:audio\r\n", b"MP3_PART_2");
        ws.send(Message::Binary(f1.into())).await.unwrap();
        ws.send(Message::Binary(f2.into())).await.unwrap();
        ws.send(Message::Text("X-RequestId:1\r\nPath:turn.end\r\n\r\n".into()))
            .await
            .unwrap();
    });

    let cfg = ServerConfig {
        edge_wss_endpoints: vec![format!("ws://{addr}/edge/v1")],
        request_timeout: Duration::from_secs(5),
        ..ServerConfig::default()
    };
    let client = EdgeTtsClient::from_config(&cfg);
    let audio = client
        .synthesize_audio(&TtsRequest::new("こんにちは", "ja-JP-NanamiNeural"))
        .await
        .unwrap();

    server_task.await.unwrap();
    assert_eq!(audio, Bytes::from_static(b"MP3_PART_1_MP3_PART_2"));
}

#[tokio::test]
async fn routes_support_root_health_tts_fallback_and_cors() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let state = AppState {
        synthesizer: Arc::new(StubSynthesizer {
            calls: Arc::clone(&calls),
            fail_voice: Some("ja-JP-NanamiNeural".to_string()),
            audio: Bytes::from_static(b"FAKE_MP3_DATA"),
        }),
        fish_proxy: FishProxyClient::new("http://127.0.0.1:1", Duration::from_secs(2)).unwrap(),
        primary_voice: "ja-JP-NanamiNeural".to_string(),
        fallback_voice: "en-US-AnaNeural".to_string(),
    };
    let app = build_router(state);

    // 1. Root route matches vits_server.py
    let root_resp = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(root_resp.status(), StatusCode::OK);
    assert_eq!(
        root_resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN),
        Some(&HeaderValue::from_static("*"))
    );
    let root_body = axum::body::to_bytes(root_resp.into_body(), 1024).await.unwrap();
    assert_eq!(&root_body[..], b"Viera Local VITS Voice Server Online!");

    // 2. Health endpoint
    let health_resp = app
        .clone()
        .oneshot(Request::builder().uri("/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(health_resp.status(), StatusCode::OK);

    // 3. Empty text rejected with 400
    let bad_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/tts?text=%20%20")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

    // 4. Primary voice fails -> automatic fallback to en-US-AnaNeural
    let tts_resp = app
        .oneshot(
            Request::builder()
                .uri("/tts?text=Hello%20Viera&character=DeepSeek-chan")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(tts_resp.status(), StatusCode::OK);
    assert_eq!(
        tts_resp.headers().get(header::CONTENT_TYPE),
        Some(&HeaderValue::from_static("audio/mpeg"))
    );
    assert_eq!(
        tts_resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN),
        Some(&HeaderValue::from_static("*"))
    );
    let body = axum::body::to_bytes(tts_resp.into_body(), 1024).await.unwrap();
    assert_eq!(&body[..], b"FAKE_MP3_DATA");

    let recorded = calls.lock().unwrap();
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0].voice, "ja-JP-NanamiNeural");
    assert_eq!(recorded[1].voice, "en-US-AnaNeural");
}

#[tokio::test]
async fn fish_audio_proxy_forwards_headers_and_streams_audio() {
    #[derive(Clone)]
    struct UpstreamCapture {
        captured: Arc<Mutex<Option<(String, String, String)>>>,
    }

    let captured = Arc::new(Mutex::new(None));
    let upstream_app = Router::new()
        .route(
            "/v1/tts",
            post(
                |State(cap): State<UpstreamCapture>, headers: HeaderMap, body: Bytes| async move {
                    let auth = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let model = headers
                        .get("model")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let body_str = String::from_utf8_lossy(&body).to_string();
                    *cap.captured.lock().unwrap() = Some((auth, model, body_str));

                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, HeaderValue::from_static("audio/mpeg"))],
                        Bytes::from_static(b"FISH_AUDIO_BYTES"),
                    )
                        .into_response()
                },
            ),
        )
        .with_state(UpstreamCapture {
            captured: Arc::clone(&captured),
        });

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, upstream_app).await.unwrap();
    });

    let state = AppState {
        synthesizer: Arc::new(StubSynthesizer {
            calls: Arc::new(Mutex::new(Vec::new())),
            fail_voice: None,
            audio: Bytes::new(),
        }),
        fish_proxy: FishProxyClient::new(
            format!("http://{upstream_addr}"),
            Duration::from_secs(5),
        )
        .unwrap(),
        primary_voice: "ja-JP-NanamiNeural".to_string(),
        fallback_voice: "en-US-AnaNeural".to_string(),
    };
    let app = build_router(state);

    let req = Request::builder()
        .method(Method::POST)
        .uri("/fish_audio_api/v1/tts")
        .header(header::AUTHORIZATION, "Bearer test-token")
        .header("model", "speech-1.6")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"text":"hello","format":"mp3"}"#))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers().get(header::CONTENT_TYPE),
        Some(&HeaderValue::from_static("audio/mpeg"))
    );
    assert_eq!(
        resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN),
        Some(&HeaderValue::from_static("*"))
    );

    let body = axum::body::to_bytes(resp.into_body(), 1024).await.unwrap();
    assert_eq!(&body[..], b"FISH_AUDIO_BYTES");

    let (auth, model, sent_body) = captured.lock().unwrap().clone().expect("upstream hit");
    assert_eq!(auth, "Bearer test-token");
    assert_eq!(model, "speech-1.6");
    assert_eq!(sent_body, r#"{"text":"hello","format":"mp3"}"#);
}

#[tokio::test]
async fn fish_audio_proxy_blocks_redirects_strips_cookies_and_avoids_chunked_get() {
    use axum::routing::get;

    let seen_headers: Arc<Mutex<Option<HeaderMap>>> = Arc::new(Mutex::new(None));
    let seen_for_handler = Arc::clone(&seen_headers);

    let upstream_app = Router::new()
        .route(
            "/v1/models",
            get(move |headers: HeaderMap| {
                let seen = Arc::clone(&seen_for_handler);
                async move {
                    *seen.lock().unwrap() = Some(headers);
                    (
                        StatusCode::OK,
                        [
                            (header::CONTENT_TYPE, HeaderValue::from_static("application/json")),
                            (header::SET_COOKIE, HeaderValue::from_static("sid=secret")),
                            (header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("https://evil.example")),
                            (header::CONNECTION, HeaderValue::from_static("x-hop-secret")),
                            (
                                axum::http::HeaderName::from_static("x-hop-secret"),
                                HeaderValue::from_static("drop-me"),
                            ),
                        ],
                        r#"{"items":[]}"#,
                    )
                        .into_response()
                }
            }),
        )
        .route(
            "/v1/redirect",
            get(|| async {
                (
                    StatusCode::FOUND,
                    [(header::LOCATION, HeaderValue::from_static("http://169.254.169.254/latest/meta-data/"))],
                    "",
                )
                    .into_response()
            }),
        );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, upstream_app).await.unwrap();
    });

    let state = AppState {
        synthesizer: Arc::new(StubSynthesizer {
            calls: Arc::new(Mutex::new(Vec::new())),
            fail_voice: None,
            audio: Bytes::new(),
        }),
        fish_proxy: FishProxyClient::new(
            format!("http://{upstream_addr}"),
            Duration::from_secs(5),
        )
        .unwrap(),
        primary_voice: "ja-JP-NanamiNeural".to_string(),
        fallback_voice: "en-US-AnaNeural".to_string(),
    };
    let app = build_router(state);

    // 1. GET must not send Transfer-Encoding: chunked, Cookie, or Connection-listed headers.
    let req = Request::builder()
        .method(Method::GET)
        .uri("/fish_audio_api/v1/models?page=1")
        .header(header::COOKIE, "local_session=abc")
        .header(header::CONNECTION, "x-client-hop")
        .header("x-client-hop", "should-be-stripped")
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers().get(header::SET_COOKIE).is_none());
    assert!(resp.headers().get("x-hop-secret").is_none());
    assert_eq!(
        resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN),
        Some(&HeaderValue::from_static("*"))
    );

    let captured = seen_headers.lock().unwrap().clone().expect("upstream hit");
    assert!(captured.get(header::COOKIE).is_none());
    assert!(captured.get("x-client-hop").is_none());
    assert!(captured.get(header::TRANSFER_ENCODING).is_none());

    // 2. Upstream 302 must be returned as-is instead of followed by the proxy.
    let redir_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/fish_audio_api/v1/redirect")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(redir_resp.status(), StatusCode::FOUND);

    // 3. Raw encoded traversal / query injection in URI must be rejected with 400.
    let bad_resp = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/fish_audio_api/v1/%2e%2e/secret")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn edge_tts_client_retries_403_with_server_date_skew_and_sends_dynamic_ua() {
    use tokio_tungstenite::accept_hdr_async;
    use tokio_tungstenite::tungstenite::handshake::server::{Request as WsReq, Response as WsResp};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let seen_tokens: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_ua: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let tokens_clone = Arc::clone(&seen_tokens);
    let ua_clone = Arc::clone(&seen_ua);

    let server_task = tokio::spawn(async move {
        // First connection: reject with HTTP 403 and a skewed Date header (year 2030).
        let (stream1, _) = listener.accept().await.unwrap();
        let t1 = Arc::clone(&tokens_clone);
        let u1 = Arc::clone(&ua_clone);
        let _ = accept_hdr_async(stream1, move |req: &WsReq, _resp: WsResp| {
            let query = req.uri().query().unwrap_or("");
            for pair in query.split('&') {
                if let Some(tok) = pair.strip_prefix("Sec-MS-GEC=") {
                    t1.lock().unwrap().push(tok.to_string());
                }
            }
            if let Some(ua) = req.headers().get("user-agent").and_then(|v| v.to_str().ok()) {
                *u1.lock().unwrap() = Some(ua.to_string());
            }
            let err_resp = axum::http::Response::builder()
                .status(StatusCode::FORBIDDEN)
                .header("Date", "Tue, 01 Jan 2030 00:00:00 GMT")
                .body(Some("clock skewed".to_string()))
                .unwrap();
            Err(err_resp)
        })
        .await;

        // Second connection: accept and verify rotated Sec-MS-GEC + skew-adjusted X-Timestamp.
        let (stream2, _) = listener.accept().await.unwrap();
        let t2 = Arc::clone(&tokens_clone);
        let mut ws = accept_hdr_async(stream2, move |req: &WsReq, resp: WsResp| {
            let query = req.uri().query().unwrap_or("");
            for pair in query.split('&') {
                if let Some(tok) = pair.strip_prefix("Sec-MS-GEC=") {
                    t2.lock().unwrap().push(tok.to_string());
                }
            }
            Ok(resp)
        })
        .await
        .unwrap();

        let cfg_msg = ws.next().await.unwrap().unwrap().into_text().unwrap();
        let _ssml_msg = ws.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(
            cfg_msg.contains("2030"),
            "expected skew-adjusted X-Timestamp in 2030, got: {cfg_msg}"
        );
        assert!(cfg_msg.contains("GMT+0000 (Coordinated Universal Time)"));

        let f = make_binary_frame("X-RequestId:1\r\nPath:audio\r\n", b"RETRY_OK_MP3");
        ws.send(Message::Binary(f.into())).await.unwrap();
        ws.send(Message::Text("X-RequestId:1\r\nPath:turn.end\r\n\r\n".into()))
            .await
            .unwrap();
    });

    let cfg = ServerConfig {
        edge_wss_endpoints: vec![format!("ws://{addr}/edge/v1")],
        edge_sec_ms_gec_version: "1-150.0.1000.1".to_string(),
        request_timeout: Duration::from_secs(5),
        ..ServerConfig::default()
    };
    let client = EdgeTtsClient::from_config(&cfg);
    let audio = client
        .synthesize_audio(&TtsRequest::new("Skew test", "ja-JP-NanamiNeural"))
        .await
        .unwrap();

    server_task.await.unwrap();
    assert_eq!(audio, Bytes::from_static(b"RETRY_OK_MP3"));

    let tokens = seen_tokens.lock().unwrap();
    assert_eq!(tokens.len(), 2);
    assert_ne!(tokens[0], tokens[1], "Sec-MS-GEC must rotate after 403 Date skew");
    assert!(
        seen_ua
            .lock()
            .unwrap()
            .as_deref()
            .is_some_and(|ua| ua.contains("Edg/150.0.0.0"))
    );
}

#[tokio::test]
async fn edge_tts_client_fails_over_between_endpoints_and_enforces_timeout() {
    // 1. Primary endpoint fails (closed port), secondary mock WS succeeds.
    let bad_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = bad_listener.local_addr().unwrap();
    drop(bad_listener);

    let good_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let good_addr = good_listener.local_addr().unwrap();
    let good_task = tokio::spawn(async move {
        let (stream, _) = good_listener.accept().await.unwrap();
        let mut ws = accept_async(stream).await.unwrap();
        let _ = ws.next().await;
        let _ = ws.next().await;
        let f = make_binary_frame("X-RequestId:2\r\nPath:audio\r\n", b"FAILOVER_MP3");
        ws.send(Message::Binary(f.into())).await.unwrap();
        ws.send(Message::Text("X-RequestId:2\r\nPath:turn.end\r\n\r\n".into()))
            .await
            .unwrap();
    });

    let cfg = ServerConfig {
        edge_wss_endpoints: vec![
            format!("ws://{dead_addr}/dead"),
            format!("ws://{good_addr}/live"),
        ],
        request_timeout: Duration::from_secs(5),
        ..ServerConfig::default()
    };
    let client = EdgeTtsClient::from_config(&cfg);
    let audio = client
        .synthesize_audio(&TtsRequest::new("Failover", "ja-JP-NanamiNeural"))
        .await
        .unwrap();
    good_task.await.unwrap();
    assert_eq!(audio, Bytes::from_static(b"FAILOVER_MP3"));

    // 2. Stalled WebSocket triggers Timeout error.
    let stall_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let stall_addr = stall_listener.local_addr().unwrap();
    let stall_task = tokio::spawn(async move {
        let (stream, _) = stall_listener.accept().await.unwrap();
        let mut ws = accept_async(stream).await.unwrap();
        let _ = ws.next().await;
        let _ = ws.next().await;
        tokio::time::sleep(Duration::from_secs(2)).await;
    });

    let timeout_cfg = ServerConfig {
        edge_wss_endpoints: vec![format!("ws://{stall_addr}/stall")],
        request_timeout: Duration::from_millis(120),
        ..ServerConfig::default()
    };
    let timeout_client = EdgeTtsClient::from_config(&timeout_cfg);
    let err = timeout_client
        .synthesize_audio(&TtsRequest::new("Slow", "ja-JP-NanamiNeural"))
        .await
        .unwrap_err();
    assert!(matches!(err, EdgeTtsError::Timeout(_)));
    stall_task.abort();
}

#[tokio::test]
async fn fallback_voice_skips_transport_errors_and_routes_validate_query_params() {
    struct TimeoutSynth {
        calls: Arc<Mutex<usize>>,
    }
    impl EdgeSynthesizer for TimeoutSynth {
        fn synthesize<'a>(
            &'a self,
            _request: &'a TtsRequest,
        ) -> Pin<Box<dyn Future<Output = Result<Bytes, EdgeTtsError>> + Send + 'a>> {
            let calls = Arc::clone(&self.calls);
            Box::pin(async move {
                *calls.lock().unwrap() += 1;
                Err(EdgeTtsError::Timeout(Duration::from_secs(1)))
            })
        }
    }

    let calls = Arc::new(Mutex::new(0usize));
    let synth = TimeoutSynth {
        calls: Arc::clone(&calls),
    };
    let req = TtsRequest::new("Hi", "ja-JP-NanamiNeural");
    let err = synthesize_with_fallback(&synth, &req, Some("en-US-AnaNeural"))
        .await
        .unwrap_err();
    assert!(matches!(err, EdgeTtsError::Timeout(_)));
    assert_eq!(
        *calls.lock().unwrap(),
        1,
        "Timeout must not trigger a redundant fallback voice attempt"
    );

    // Invalid prosody / voice query params must be rejected with 400 before calling synthesizer.
    let route_calls = Arc::new(Mutex::new(Vec::new()));
    let state = AppState {
        synthesizer: Arc::new(StubSynthesizer {
            calls: Arc::clone(&route_calls),
            fail_voice: None,
            audio: Bytes::from_static(b"OK"),
        }),
        fish_proxy: FishProxyClient::new("http://127.0.0.1:1", Duration::from_secs(2)).unwrap(),
        primary_voice: "ja-JP-NanamiNeural".to_string(),
        fallback_voice: "en-US-AnaNeural".to_string(),
    };
    let app = build_router(state);

    for bad_uri in [
        "/tts?text=Hello&rate=fast",
        "/tts?text=Hello&pitch=superhigh",
        "/tts?text=Hello&volume=loud",
        "/tts?text=Hello&voice=bad%3Cvoice%3E",
    ] {
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(bad_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri: {bad_uri}");
    }
    assert!(route_calls.lock().unwrap().is_empty());
}
