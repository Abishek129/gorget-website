//! `gorget`: the Gorget HTTP server in Rust (spec 7.1; A18). Same API as the TS reference server:
//! POST /check, GET /health, GET /ledger. Reads its settings from environment variables and refuses
//! to start on any misconfiguration. Base Sepolia only.
mod agent;
mod approve;
mod check;
mod config;
mod eth;
mod ledger;
mod policy;
mod rules;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use check::{BadRequest, Gorget};
use serde_json::json;
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Shared = Arc<Mutex<Gorget>>;

/// Run blocking work on a worker thread. One Mutex = one check at a time (spending figures and the
/// approver's nonce can't race). A panic inside becomes a 500 with decision "block".
async fn blocking<T: Send + 'static>(g: Shared, f: impl FnOnce(&mut Gorget) -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(move || {
        let mut guard = g.lock().unwrap_or_else(|p| p.into_inner());
        f(&mut guard)
    })
    .await
    .ok()
}

async fn check_handler(State(g): State<Shared>, body: Bytes) -> Response {
    match blocking(g, move |g| g.check(&body)).await {
        Some(Ok(v)) => Json(v).into_response(),
        Some(Err(BadRequest(e))) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "decision": "block", "reasons": [{ "rule": "R1", "message": "internal error" }] }))).into_response(),
    }
}
async fn cosign_handler(State(g): State<Shared>, body: Bytes) -> Response {
    use agent::CosignError;
    match blocking(g, move |g| g.cosign(&body)).await {
        Some(Ok(v)) => Json(v).into_response(),
        Some(Err(CosignError::Bad(e))) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Some(Err(CosignError::Unavailable(e))) => (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "decision": "refuse", "error": e }))).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "decision": "refuse", "error": "internal error" }))).into_response(),
    }
}
async fn health_handler(State(g): State<Shared>) -> Response {
    match blocking(g, |g| g.health()).await {
        Some(v) => Json(v).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "status": "degraded", "error": "internal error" }))).into_response(),
    }
}
async fn ledger_handler(State(g): State<Shared>) -> Response {
    match blocking(g, |g| g.ledger_view()).await {
        Some(Ok(v)) => Json(v).into_response(),
        Some(Err(e)) => (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": format!("spending history unavailable: {e}") }))).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "internal error" }))).into_response(),
    }
}

fn main() {
    let cfg = match config::Config::from_env(&check::env_map()) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Gorget refused to start: {e}");
            std::process::exit(1);
        }
    };
    let (host, port) = (cfg.host.clone(), cfg.port);
    let g = match Gorget::start(cfg) {
        Ok(g) => g,
        Err(e) => {
            eprintln!("Gorget refused to start: {e}");
            std::process::exit(1);
        }
    };
    let about = g.describe();
    let shared: Shared = Arc::new(Mutex::new(g));

    // A3.3 watcher: every 2 s, look for RemovalScheduled events.
    let w = shared.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        w.lock().unwrap_or_else(|p| p.into_inner()).watch_removals();
    });

    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
    rt.block_on(async move {
        let app = Router::new()
            .route("/check", post(check_handler))
            .route("/health", get(health_handler))
            .route("/ledger", get(ledger_handler))
            .route("/agent/cosign", post(cosign_handler))
            .with_state(shared);
        let listener = match tokio::net::TcpListener::bind((host.as_str(), port)).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("Gorget refused to start: cannot listen on {host}:{port} ({e})");
                std::process::exit(1);
            }
        };
        println!("Gorget (Rust) listening on http://{host}:{port}  ({about})");
        if let Err(e) = axum::serve(listener, app).await {
            eprintln!("server error: {e}");
            std::process::exit(1);
        }
    });
}
