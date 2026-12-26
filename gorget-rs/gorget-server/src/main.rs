//! `gorget`: the Gorget HTTP server in Rust (spec 7.1; A18). Same API as the TS reference server:
//! POST /check, GET /health, GET /ledger. Reads its settings from environment variables and refuses
//! to start on any misconfiguration. Base Sepolia only.
mod agent;
mod approve;
mod check;
mod config;
mod eth;
mod history_cache;
mod intent;
mod ledger;
mod policy;
mod rules;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use check::{BadRequest, Gorget, IntentError};
use std::collections::HashMap;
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

// ---- Step 41: payment intents (R13). Off unless INTENT_API_TOKEN is set; every call needs the bearer token.
fn auth_of(h: &HeaderMap) -> Option<String> {
    h.get("authorization").and_then(|v| v.to_str().ok()).map(String::from)
}
fn intent_response(r: Option<Result<serde_json::Value, IntentError>>, created: bool) -> Response {
    match r {
        Some(Ok(v)) => (if created { StatusCode::CREATED } else { StatusCode::OK }, Json(v)).into_response(),
        Some(Err(IntentError::Off)) => (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": "intent endpoints are off (no INTENT_API_TOKEN configured)" }))).into_response(),
        Some(Err(IntentError::Unauthorized)) => (StatusCode::UNAUTHORIZED, Json(json!({ "error": "missing or wrong bearer token" }))).into_response(),
        Some(Err(IntentError::Bad(e))) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Some(Err(IntentError::Failed(e))) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("intent not saved: {e}") }))).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "internal error" }))).into_response(),
    }
}
async fn intent_handler(State(g): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    let auth = auth_of(&headers);
    intent_response(blocking(g, move |g| g.intent_json(auth.as_deref(), &body)).await, true)
}
async fn intent_csv_handler(State(g): State<Shared>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>, body: Bytes) -> Response {
    let auth = auth_of(&headers);
    intent_response(blocking(g, move |g| g.intent_csv(auth.as_deref(), &q, &body)).await, true)
}
async fn intents_handler(State(g): State<Shared>, headers: HeaderMap) -> Response {
    let auth = auth_of(&headers);
    intent_response(blocking(g, move |g| g.intents_list(auth.as_deref())).await, false)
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

    // Background keeper, every 2 s: the A3.3 removal watcher, plus (Step 28) the spending and agent histories, so
    // they never fall hours behind during a quiet period. Each turn holds the lock for a few log ranges at most;
    // while behind, turns follow each other quickly, with a short pause that lets requests in between.
    let w = shared.clone();
    std::thread::spawn(move || loop {
        let behind = w.lock().unwrap_or_else(|p| p.into_inner()).keep_up();
        std::thread::sleep(if behind { Duration::from_millis(100) } else { Duration::from_secs(2) });
    });

    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
    rt.block_on(async move {
        let app = Router::new()
            .route("/check", post(check_handler))
            .route("/health", get(health_handler))
            .route("/ledger", get(ledger_handler))
            .route("/agent/cosign", post(cosign_handler))
            .route("/intent", post(intent_handler))
            .route("/intent/csv", post(intent_csv_handler))
            .route("/intents", get(intents_handler))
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
