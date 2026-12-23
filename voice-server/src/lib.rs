pub mod config;
pub mod edge_tts;
pub mod fish_proxy;
pub mod routes;

pub use config::ServerConfig;
pub use edge_tts::{EdgeSynthesizer, EdgeTtsClient, EdgeTtsError, TtsRequest};
pub use fish_proxy::{FishProxyClient, FishProxyInitError};
pub use routes::{AppState, build_router};
