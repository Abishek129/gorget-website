//! Minimal blocking JSON-RPC client (ureq). Only plain, read-only `eth_*` calls are used.
//! Any error is returned (never ignored) so callers can fail closed.

use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// Most calls one JSON-RPC batch may carry. The public Base Sepolia RPC allows 25 calls per second and counts every
/// call inside a batch (measured 4 Dec 2026: "-32007 25/second request limit reached"), so larger sets are split.
pub const MAX_BATCH: usize = 20;

#[derive(Debug, Clone)]
pub struct RpcError(pub String);
impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "rpc: {}", self.0)
    }
}
impl std::error::Error for RpcError {}

pub struct Rpc {
    url: String,
    agent: ureq::Agent,
    /// HTTP round trips and individual JSON-RPC calls made (timing reports, Step 32).
    stats: Arc<(AtomicU64, AtomicU64)>,
}

impl Rpc {
    pub fn new(url: &str) -> Self {
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .http_status_as_error(false)
            .build();
        Rpc { url: url.to_string(), agent: config.into(), stats: Arc::new((AtomicU64::new(0), AtomicU64::new(0))) }
    }

    /// (HTTP round trips, JSON-RPC calls) made so far.
    pub fn stats(&self) -> (u64, u64) {
        (self.stats.0.load(Ordering::Relaxed), self.stats.1.load(Ordering::Relaxed))
    }

    /// Many calls, in batches of at most MAX_BATCH (one round trip each). Results in request order. Same rules as `batch`.
    pub fn batch_chunked(&self, calls: &[(&str, Value)], allow_null: bool) -> Result<Vec<Value>, RpcError> {
        let mut out = Vec::with_capacity(calls.len());
        for chunk in calls.chunks(MAX_BATCH) {
            out.extend(self.batch_inner(chunk, allow_null)?);
        }
        Ok(out)
    }

    /// One call.
    pub fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let mut out = self.batch(&[(method, params)])?;
        Ok(out.remove(0))
    }

    /// One call whose result may legitimately be `null` (e.g. a receipt that isn't mined yet).
    pub fn call_nullable(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let mut out = self.batch_inner(&[(method, params)], true)?;
        Ok(out.remove(0))
    }

    /// Several calls in ONE HTTP request (JSON-RPC batch). Results come back in request order.
    /// A `null` result is treated as an error (fail closed).
    pub fn batch(&self, calls: &[(&str, Value)]) -> Result<Vec<Value>, RpcError> {
        self.batch_inner(calls, false)
    }

    fn batch_inner(&self, calls: &[(&str, Value)], allow_null: bool) -> Result<Vec<Value>, RpcError> {
        // Public RPCs rate-limit. Retry ONLY on signs of throttling (HTTP 429/503, or a JSON-RPC error that
        // says so), with back-off: 0.25, 0.5, 1, 2, 4 s. Anything else, or still throttled → Err (fail closed).
        let mut delay = Duration::from_millis(250);
        for attempt in 0..=5 {
            match self.batch_once(calls, allow_null) {
                Err(Throttled(msg)) if attempt < 5 => {
                    let _ = msg;
                    std::thread::sleep(delay);
                    delay *= 2;
                }
                Err(Throttled(msg)) => return Err(RpcError(format!("rate-limited, gave up after retries: {msg}"))),
                Err(Fatal(e)) => return Err(e),
                Ok(v) => return Ok(v),
            }
        }
        unreachable!()
    }

    fn batch_once(&self, calls: &[(&str, Value)], allow_null: bool) -> Result<Vec<Value>, Failure> {
        let body: Vec<Value> = calls
            .iter()
            .enumerate()
            .map(|(i, (m, p))| json!({"jsonrpc": "2.0", "id": i, "method": m, "params": p}))
            .collect();
        self.stats.0.fetch_add(1, Ordering::Relaxed);
        self.stats.1.fetch_add(calls.len() as u64, Ordering::Relaxed);
        let mut resp = self
            .agent
            .post(&self.url)
            .send_json(Value::Array(body))
            .map_err(|e| Fatal(RpcError(format!("{} unreachable: {e}", self.url))))?;
        if resp.status() == 429 || resp.status() == 503 {
            return Err(Throttled(format!("HTTP {}", resp.status())));
        }
        if resp.status() != 200 {
            return Err(Fatal(RpcError(format!("HTTP {}", resp.status()))));
        }
        let v: Value = resp.body_mut().read_json().map_err(|e| Fatal(RpcError(format!("bad JSON: {e}"))))?;
        if v.get("error").is_some() && is_throttle(&v["error"]) {
            return Err(Throttled(v["error"].to_string()));
        }
        let arr = v.as_array().ok_or_else(|| Fatal(RpcError(format!("batch reply is not an array: {v}"))))?;
        let mut out = vec![Value::Null; calls.len()];
        let mut seen = vec![false; calls.len()];
        for item in arr {
            let id = item["id"].as_u64().ok_or_else(|| Fatal(RpcError("reply without id".into())))? as usize;
            if let Some(err) = item.get("error") {
                if is_throttle(err) {
                    return Err(Throttled(err.to_string()));
                }
                return Err(Fatal(RpcError(format!("{} failed: {err}", calls.get(id).map(|c| c.0).unwrap_or("?")))));
            }
            if id >= out.len() {
                return Err(Fatal(RpcError("reply id out of range".into())));
            }
            out[id] = item["result"].clone();
            seen[id] = true;
        }
        if seen.iter().any(|s| !s) {
            return Err(Fatal(RpcError("missing result in batch reply".into())));
        }
        if !allow_null && out.iter().any(|v| v.is_null()) {
            return Err(Fatal(RpcError("null result where a value was expected".into())));
        }
        Ok(out)
    }
}

enum Failure {
    Throttled(String),
    Fatal(RpcError),
}
use Failure::{Fatal, Throttled};

/// Does a JSON-RPC error object say "slow down"? (codes used by common providers, or the words.)
fn is_throttle(err: &Value) -> bool {
    let code = err["code"].as_i64().unwrap_or(0);
    let msg = err["message"].as_str().unwrap_or("").to_ascii_lowercase();
    matches!(code, -32005 | -32007 | -32016 | -32029 | 429)
        || msg.contains("rate limit") || msg.contains("request limit") || msg.contains("too many requests") || msg.contains("exceeded") && msg.contains("limit")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn throttle_detection() {
        assert!(is_throttle(&json!({"code": -32005, "message": "limit exceeded"})));
        assert!(is_throttle(&json!({"code": -32000, "message": "Too Many Requests"})));
        assert!(is_throttle(&json!({"code": 429, "message": "x"})));
        assert!(is_throttle(&json!({"code": -32007, "message": "25/second request limit reached"})), "public Base Sepolia RPC (Step 32)");
        assert!(!is_throttle(&json!({"code": -32000, "message": "execution reverted"})));
        assert!(!is_throttle(&json!({"code": -32602, "message": "eth_getLogs is limited to a 200 range"})), "a range error is not throttling");
    }
}
