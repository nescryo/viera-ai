use std::sync::Arc;

use tokio::net::TcpListener;
use tracing::info;
use tracing_subscriber::EnvFilter;
use viera_voice_server::{
    AppState, EdgeTtsClient, FishProxyClient, ServerConfig, build_router,
};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Ensure a single rustls CryptoProvider is installed before TLS sockets open.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let env_filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("viera_voice_server=info"));
    tracing_subscriber::fmt().with_env_filter(env_filter).init();

    let config = ServerConfig::from_env().map_err(std::io::Error::other)?;
    let synthesizer = Arc::new(EdgeTtsClient::from_config(&config));
    let fish_proxy = FishProxyClient::new(&config.fish_audio_base_url, config.request_timeout)?;

    let state = AppState {
        synthesizer,
        fish_proxy,
        primary_voice: config.primary_voice.clone(),
        fallback_voice: config.fallback_voice.clone(),
    };

    let app = build_router(state);
    let listener = TcpListener::bind(config.bind_addr).await?;
    let local_addr = listener.local_addr()?;

    info!("=====================================================");
    info!("Viera Rust Voice Server Running!");
    info!("TTS URL:        http://{}/tts", local_addr);
    info!("Health URL:     http://{}/health", local_addr);
    info!("Fish Proxy URL: http://{}/fish_audio_api/v1/tts", local_addr);
    info!("Primary Voice:  {}", config.primary_voice);
    info!("Fallback Voice: {}", config.fallback_voice);
    info!("=====================================================");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    info!("Viera Rust Voice Server stopped cleanly.");
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
