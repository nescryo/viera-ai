use std::collections::HashSet;
use std::fmt;
use std::time::Duration;

use axum::body::{Body, HttpBody, to_bytes};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use tracing::{debug, warn};
use url::Url;

/// Maximum incoming request body size accepted by the Fish Audio reverse proxy (10 MiB).
pub const MAX_PROXY_REQUEST_BODY_BYTES: usize = 10 * 1024 * 1024;

/// Hop-by-hop, transport, and browser-context headers that must not be forwarded upstream.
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
    "cookie",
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
    "set-cookie",
    "access-control-allow-origin",
    "access-control-allow-methods",
    "access-control-allow-headers",
    "access-control-expose-headers",
];

/// Initialization errors for [`FishProxyClient`].
#[derive(Debug)]
pub enum FishProxyInitError {
    InvalidBaseUrl(String),
    HttpClient(reqwest::Error),
}

impl fmt::Display for FishProxyInitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBaseUrl(msg) => write!(f, "invalid Fish Audio base URL: {msg}"),
            Self::HttpClient(err) => write!(f, "failed to initialize Fish Audio HTTP client: {err}"),
        }
    }
}

impl std::error::Error for FishProxyInitError {}

/// Reverse proxy client forwarding `/fish_audio_api/{*path}` to Fish Audio's HTTPS API.
/// Never logs request headers or user-supplied API keys.
#[derive(Clone)]
pub struct FishProxyClient {
    http: reqwest::Client,
    base_url: Url,
}

impl FishProxyClient {
    /// Creates a new Fish Audio reverse-proxy client targeting `base_url`.
    /// Validates `base_url` at startup, disables automatic redirects to prevent SSRF,
    /// and applies connect/read timeouts without truncating long streaming responses.
    pub fn new(
        base_url: impl Into<String>,
        timeout: Duration,
    ) -> Result<Self, FishProxyInitError> {
        let parsed_base = parse_and_validate_base_url(&base_url.into())
            .map_err(FishProxyInitError::InvalidBaseUrl)?;

        let http = reqwest::Client::builder()
            .connect_timeout(timeout)
            .read_timeout(timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(FishProxyInitError::HttpClient)?;

        Ok(Self {
            http,
            base_url: parsed_base,
        })
    }

    /// Forwards an incoming HTTP request to `{base_url}/{tail_path}` and streams
    /// the upstream response back to the browser.
    /// `tail_path` should be the raw (percent-encoded) path suffix after `/fish_audio_api/`.
    pub async fn forward(
        &self,
        method: Method,
        tail_path: &str,
        query: Option<&str>,
        incoming_headers: &HeaderMap,
        body: Body,
    ) -> Response {
        let target_url = match build_upstream_url_from_base(&self.base_url, tail_path, query) {
            Ok(url) => url,
            Err(msg) => {
                return (
                    StatusCode::BAD_REQUEST,
                    [(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"))],
                    msg,
                )
                    .into_response();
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
        let dynamic_stripped_req = parse_connection_header_tokens(incoming_headers);

        for (name, value) in incoming_headers {
            let name_str = name.as_str();
            if is_stripped_header(name_str, STRIPPED_REQUEST_HEADERS)
                || dynamic_stripped_req.contains(&name_str.to_ascii_lowercase())
            {
                continue;
            }
            if let Ok(req_name) = reqwest::header::HeaderName::from_bytes(name_str.as_bytes())
                && let Ok(req_val) = reqwest::header::HeaderValue::from_bytes(value.as_bytes())
            {
                upstream_req = upstream_req.header(req_name, req_val);
            }
        }

        // Avoid attaching a body (and forcing chunked encoding) on bodiless methods or empty bodies.
        let is_bodiless_method = matches!(method, Method::GET | Method::HEAD | Method::OPTIONS);
        let is_known_empty = body.size_hint().exact() == Some(0);
        if !is_bodiless_method && !is_known_empty {
            match to_bytes(body, MAX_PROXY_REQUEST_BODY_BYTES).await {
                Ok(bytes) => {
                    if !bytes.is_empty() {
                        upstream_req = upstream_req.body(bytes);
                    }
                }
                Err(_) => {
                    return (
                        StatusCode::PAYLOAD_TOO_LARGE,
                        [(
                            header::CONTENT_TYPE,
                            HeaderValue::from_static("text/plain; charset=utf-8"),
                        )],
                        "Proxy request body exceeds maximum allowed size",
                    )
                        .into_response();
                }
            }
        }

        let upstream_resp = match upstream_req.send().await {
            Ok(resp) => resp,
            Err(err) => {
                warn!(path = %tail_path, error = %err, "Fish Audio upstream request failed");
                return (
                    StatusCode::BAD_GATEWAY,
                    [(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"))],
                    "Fish Audio proxy upstream request failed",
                )
                    .into_response();
            }
        };

        let status = StatusCode::from_u16(upstream_resp.status().as_u16())
            .unwrap_or(StatusCode::BAD_GATEWAY);

        let dynamic_stripped_resp = parse_reqwest_connection_header_tokens(upstream_resp.headers());
        let mut response_headers = HeaderMap::new();
        for (name, value) in upstream_resp.headers() {
            let name_str = name.as_str();
            if is_stripped_header(name_str, STRIPPED_RESPONSE_HEADERS)
                || dynamic_stripped_resp.contains(&name_str.to_ascii_lowercase())
            {
                continue;
            }
            if let Ok(axum_name) = HeaderName::from_bytes(name_str.as_bytes())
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

/// Constructs a validated upstream URL for Fish Audio, rejecting path-traversal segments,
/// backslash/encoded traversal, query/fragment injection, or scheme/host mismatches.
pub fn build_upstream_url(
    base_url: &str,
    tail_path: &str,
    query: Option<&str>,
) -> Result<Url, String> {
    let base = parse_and_validate_base_url(base_url)?;
    build_upstream_url_from_base(&base, tail_path, query)
}

fn parse_and_validate_base_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let base = Url::parse(trimmed).map_err(|e| format!("Invalid upstream base URL: {e}"))?;
    if !matches!(base.scheme(), "http" | "https") || base.host_str().is_none() {
        return Err("Upstream base URL must use http:// or https:// with a host".to_string());
    }
    if base.query().is_some() || base.fragment().is_some() {
        return Err("Upstream base URL must not contain query parameters or fragments".to_string());
    }
    Ok(base)
}

fn build_upstream_url_from_base(
    base: &Url,
    tail_path: &str,
    query: Option<&str>,
) -> Result<Url, String> {
    if tail_path.starts_with("//") {
        return Err("Invalid proxy path".to_string());
    }
    let trimmed = tail_path.trim_start_matches('/');
    if trimmed.contains("://")
        || trimmed.contains('\\')
        || trimmed.contains('?')
        || trimmed.contains('#')
        || trimmed.bytes().any(|b| b < 0x20 || b == 0x7F)
    {
        return Err("Invalid proxy path".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("%5c")
        || lower.contains("%3f")
        || lower.contains("%23")
        || lower.contains("%00")
        || lower.contains("%0d")
        || lower.contains("%0a")
    {
        return Err("Invalid encoded characters in proxy path".to_string());
    }

    for segment in trimmed.split('/') {
        let normalized = segment.to_ascii_lowercase().replace("%2e", ".");
        if normalized == "." || normalized == ".." {
            return Err("Path traversal segments are not allowed".to_string());
        }
    }

    let base_prefix = base.path().trim_end_matches('/');
    let mut url = base.clone();
    let joined_path = if trimmed.is_empty() {
        if base_prefix.is_empty() {
            "/".to_string()
        } else {
            base_prefix.to_string()
        }
    } else if base_prefix.is_empty() {
        format!("/{trimmed}")
    } else {
        format!("{base_prefix}/{trimmed}")
    };
    url.set_path(&joined_path);

    if url.scheme() != base.scheme()
        || url.host_str().map(str::to_ascii_lowercase)
            != base.host_str().map(str::to_ascii_lowercase)
        || url.port_or_known_default() != base.port_or_known_default()
    {
        return Err("Proxy target origin mismatch".to_string());
    }

    if !base_prefix.is_empty() {
        let final_path = url.path();
        let within_prefix = final_path == base_prefix
            || final_path
                .strip_prefix(base_prefix)
                .is_some_and(|rest| rest.starts_with('/'));
        if !within_prefix {
            return Err("Proxy path escaped configured upstream base prefix".to_string());
        }
    }

    if let Some(q) = query
        && !q.is_empty()
    {
        url.set_query(Some(q));
    }

    Ok(url)
}

fn parse_connection_header_tokens(headers: &HeaderMap) -> HashSet<String> {
    let mut tokens = HashSet::new();
    for val in headers.get_all(header::CONNECTION) {
        if let Ok(s) = val.to_str() {
            for token in s.split(',') {
                let t = token.trim();
                if !t.is_empty() {
                    tokens.insert(t.to_ascii_lowercase());
                }
            }
        }
    }
    tokens
}

fn parse_reqwest_connection_header_tokens(
    headers: &reqwest::header::HeaderMap,
) -> HashSet<String> {
    let mut tokens = HashSet::new();
    for val in headers.get_all(reqwest::header::CONNECTION) {
        if let Ok(s) = val.to_str() {
            for token in s.split(',') {
                let t = token.trim();
                if !t.is_empty() {
                    tokens.insert(t.to_ascii_lowercase());
                }
            }
        }
    }
    tokens
}

fn is_stripped_header(name: &str, list: &[&str]) -> bool {
    list.iter().any(|h| name.eq_ignore_ascii_case(h))
}
