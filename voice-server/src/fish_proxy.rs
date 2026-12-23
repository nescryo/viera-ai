use std::time::Duration;

use axum::body::Body;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::TryStreamExt;
use tracing::{debug, warn};
use url::Url;

/// Hop-by-hop and transport headers that must not be forwarded across a reverse proxy.
const STRIPPED_REQUEST_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
    "origin",
    "referer",
];

const STRIPPED_RESPONSE_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "access-control-allow-origin",
    "access-control-allow-methods",
    "access-control-allow-headers",
    "access-control-expose-headers",
];

/// Reverse proxy client forwarding `/fish_audio_api/{*path}` to Fish Audio's HTTPS API.
/// Never logs request headers or user-supplied API keys.
#[derive(Clone)]
pub struct FishProxyClient {
    http: reqwest::Client,
    base_url: String,
}

impl FishProxyClient {
    /// Creates a new Fish Audio reverse-proxy client targeting `base_url`.
    pub fn new(base_url: impl Into<String>, timeout: Duration) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder().timeout(timeout).build()?;
        Ok(Self {
            http,
            base_url: base_url.into().trim_end_matches('/').to_string(),
        })
    }

    /// Forwards an incoming HTTP request to `{base_url}/{tail_path}` and streams
    /// the upstream response back to the browser.
    pub async fn forward(
        &self,
        method: Method,
        tail_path: &str,
        query: Option<&str>,
        incoming_headers: &HeaderMap,
        body: Body,
    ) -> Response {
        let target_url = match build_upstream_url(&self.base_url, tail_path, query) {
            Ok(url) => url,
            Err(msg) => {
                return (StatusCode::BAD_REQUEST, msg).into_response();
            }
        };

        debug!(method = %method, path = %tail_path, "Proxying request to Fish Audio upstream");

        let reqwest_method = match reqwest::Method::from_bytes(method.as_str().as_bytes()) {
            Ok(m) => m,
            Err(_) => {
                return (StatusCode::METHOD_NOT_ALLOWED, "Unsupported HTTP method").into_response();
            }
        };

        let mut upstream_req = self.http.request(reqwest_method, target_url);

        for (name, value) in incoming_headers {
            if is_stripped_header(name.as_str(), STRIPPED_REQUEST_HEADERS) {
                continue;
            }
            if let Ok(req_name) = reqwest::header::HeaderName::from_bytes(name.as_str().as_bytes())
                && let Ok(req_val) = reqwest::header::HeaderValue::from_bytes(value.as_bytes())
            {
                upstream_req = upstream_req.header(req_name, req_val);
            }
        }

        // Stream request body directly without buffering unless empty.
        let body_stream = body
            .into_data_stream()
            .map_err(|err| std::io::Error::other(err.to_string()));
        upstream_req = upstream_req.body(reqwest::Body::wrap_stream(body_stream));

        let upstream_resp = match upstream_req.send().await {
            Ok(resp) => resp,
            Err(err) => {
                warn!(path = %tail_path, error = %err, "Fish Audio upstream request failed");
                return (
                    StatusCode::BAD_GATEWAY,
                    format!("Fish Audio proxy upstream error: {err}"),
                )
                    .into_response();
            }
        };

        let status = StatusCode::from_u16(upstream_resp.status().as_u16())
            .unwrap_or(StatusCode::BAD_GATEWAY);

        let mut response_headers = HeaderMap::new();
        for (name, value) in upstream_resp.headers() {
            if is_stripped_header(name.as_str(), STRIPPED_RESPONSE_HEADERS) {
                continue;
            }
            if let Ok(axum_name) = HeaderName::from_bytes(name.as_str().as_bytes())
                && let Ok(axum_val) = HeaderValue::from_bytes(value.as_bytes())
            {
                response_headers.append(axum_name, axum_val);
            }
        }

        let stream = upstream_resp.bytes_stream();
        let mut resp = Response::new(Body::from_stream(stream));
        *resp.status_mut() = status;
        *resp.headers_mut() = response_headers;
        resp
    }
}

/// Constructs a validated upstream URL for Fish Audio, rejecting path-traversal segments
/// or scheme injection attempts.
pub fn build_upstream_url(
    base_url: &str,
    tail_path: &str,
    query: Option<&str>,
) -> Result<Url, String> {
    let trimmed = tail_path.trim_start_matches('/');
    if trimmed.contains("://") || trimmed.starts_with("//") {
        return Err("Invalid proxy path".to_string());
    }
    if trimmed.split('/').any(|segment| segment == "..") {
        return Err("Path traversal segments are not allowed".to_string());
    }

    let base = Url::parse(base_url).map_err(|e| format!("Invalid upstream base URL: {e}"))?;
    let base_host = base.host_str().map(str::to_ascii_lowercase);

    let full = if trimmed.is_empty() {
        base_url.trim_end_matches('/').to_string()
    } else {
        format!("{}/{}", base_url.trim_end_matches('/'), trimmed)
    };

    let mut url = Url::parse(&full).map_err(|e| format!("Invalid target proxy URL: {e}"))?;
    if url.host_str().map(str::to_ascii_lowercase) != base_host {
        return Err("Proxy target host mismatch".to_string());
    }
    if let Some(q) = query
        && !q.is_empty()
    {
        url.set_query(Some(q));
    }

    Ok(url)
}

fn is_stripped_header(name: &str, list: &[&str]) -> bool {
    list.iter().any(|h| name.eq_ignore_ascii_case(h))
}
