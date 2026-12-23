use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tower_http::cors::{Any, CorsLayer};
use tracing::{error, info};

use crate::edge_tts::{
    EdgeSynthesizer, MAX_TTS_TEXT_BYTES, TtsRequest, is_valid_prosody_percent,
    is_valid_prosody_pitch, is_valid_voice_name, synthesize_with_fallback,
};
use crate::fish_proxy::FishProxyClient;

/// Shared state injected into all Axum route handlers.
#[derive(Clone)]
pub struct AppState {
    pub synthesizer: Arc<dyn EdgeSynthesizer>,
    pub fish_proxy: FishProxyClient,
    pub primary_voice: String,
    pub fallback_voice: String,
}

#[derive(Debug, Deserialize)]
pub struct TtsQuery {
    pub text: Option<String>,
    pub character: Option<String>,
    pub voice: Option<String>,
    pub rate: Option<String>,
    pub pitch: Option<String>,
    pub volume: Option<String>,
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    primary_voice: String,
    fallback_voice: String,
}

/// Builds the full Axum router with CORS enabled for browser requests.
pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/", get(root_handler))
        .route("/health", get(health_handler))
        .route("/tts", get(tts_handler))
        .route("/fish_audio_api/{*path}", any(fish_proxy_handler))
        .layer(cors)
        .with_state(state)
}

async fn root_handler() -> &'static str {
    "Viera Local VITS Voice Server Online!"
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "viera-voice-server",
        primary_voice: state.primary_voice.clone(),
        fallback_voice: state.fallback_voice.clone(),
    })
}

fn plain_text_error(status: StatusCode, msg: &'static str) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"))],
        msg,
    )
        .into_response()
}

async fn tts_handler(
    State(state): State<AppState>,
    Query(query): Query<TtsQuery>,
) -> Response {
    let text = match query.text {
        Some(t) => t,
        None => "Hello".to_string(),
    };

    if text.trim().is_empty() {
        return plain_text_error(
            StatusCode::BAD_REQUEST,
            "Query parameter 'text' must not be empty",
        );
    }

    if text.len() > MAX_TTS_TEXT_BYTES {
        return plain_text_error(
            StatusCode::BAD_REQUEST,
            "Query parameter 'text' exceeds maximum allowed length",
        );
    }

    let character = query
        .character
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Firefly");

    let selected_voice = query
        .voice
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&state.primary_voice);

    if !is_valid_voice_name(selected_voice) {
        return plain_text_error(StatusCode::BAD_REQUEST, "Invalid query parameter 'voice'");
    }

    let mut request = TtsRequest::new(text, selected_voice);
    if let Some(rate) = query.rate.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !is_valid_prosody_percent(rate) {
            return plain_text_error(
                StatusCode::BAD_REQUEST,
                "Invalid query parameter 'rate' (expected e.g. +0% or -15%)",
            );
        }
        request.rate = rate.to_string();
    }
    if let Some(pitch) = query.pitch.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !is_valid_prosody_pitch(pitch) {
            return plain_text_error(
                StatusCode::BAD_REQUEST,
                "Invalid query parameter 'pitch' (expected e.g. +0Hz or -10Hz)",
            );
        }
        request.pitch = pitch.to_string();
    }
    if let Some(volume) = query.volume.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !is_valid_prosody_percent(volume) {
            return plain_text_error(
                StatusCode::BAD_REQUEST,
                "Invalid query parameter 'volume' (expected e.g. +0% or -20%)",
            );
        }
        request.volume = volume.to_string();
    }

    info!(
        character = ?character,
        voice = ?request.voice,
        text_len = request.text.len(),
        "Synthesizing Edge TTS audio"
    );

    let fallback = Some(state.fallback_voice.as_str());
    match synthesize_with_fallback(state.synthesizer.as_ref(), &request, fallback).await {
        Ok(audio_bytes) => {
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("audio/mpeg"));
            if let Ok(len_val) = HeaderValue::from_str(&audio_bytes.len().to_string()) {
                headers.insert(header::CONTENT_LENGTH, len_val);
            }
            (StatusCode::OK, headers, audio_bytes).into_response()
        }
        Err(err) => {
            error!(error = %err, "Failed to synthesize Edge TTS audio");
            plain_text_error(StatusCode::BAD_GATEWAY, "Failed to generate audio")
        }
    }
}

async fn fish_proxy_handler(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let raw_tail = uri
        .path()
        .strip_prefix("/fish_audio_api/")
        .or_else(|| uri.path().strip_prefix("/fish_audio_api"))
        .unwrap_or("");
    state
        .fish_proxy
        .forward(method, raw_tail, uri.query(), &headers, body)
        .await
}
