//! The Gorget service (port of backend/src/check.ts): validate → real nonce + ledger sync →
//! simulate (in-process revm) → rules → approve if allowed. The caller runs one check at a time.
//! Any error inside the pipeline → BLOCK. Invalid input → BadRequest (nothing written).
use crate::agent::{AgentCosigner, CosignError};
use crate::approve::Approver;
use crate::config::Config;
use crate::eth::{self, checksum, R, BASE_SEPOLIA_CHAIN_ID};
use crate::intent::{self, IntentStore};
use crate::ledger::{Ledger, CATCHING_UP, CHUNKS_PER_TURN};
use crate::policy::{fmt_usd, parse_policy, Policy};
use crate::rules::{evaluate, Reason, RuleInput};
use alloy_primitives::{Address, Bytes, B256, U256};
use alloy_sol_types::{sol, SolCall};
use gorget_sim::rpc::Rpc;
use gorget_sim::safe::{safe_tx_hash, SafeTx, GUARD_SLOT, SLOT_NONCE};
use gorget_sim::simulate::Simulator;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::Write;
use std::time::Instant;

sol! {
    function safe() external view returns (address);
    function approver() external view returns (address);
    function maxTtl() external view returns (uint64);
    function removalReadyAt() external view returns (uint64);
}
// `cast keccak "RemovalScheduled(uint64)"`
const TOPIC_REMOVAL_SCHEDULED: &str = "0x5662d3beac6b3937ba85cc2a584e95966ebcfd30c274539aaf621ead650bb524";

pub struct BadRequest(pub String);

/// Step 41: results of the intent endpoints.
pub enum IntentError {
    Off,          // no INTENT_API_TOKEN configured → 503
    Unauthorized, // missing or wrong bearer token → 401
    Bad(String),  // invalid input → 400
    Failed(String), // could not save → 500
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub struct Gorget {
    cfg: Config,
    policy: Policy,
    rpc: Rpc,
    sim: Simulator,
    ledger: Ledger,
    approver: Approver,
    removal_alerts: Vec<Value>,
    watch_from: u64,
    agent: Option<AgentCosigner>,
    intents: IntentStore,
}

fn ms(a: Instant, b: Instant) -> f64 {
    ((b - a).as_secs_f64() * 10_000.0).round() / 10.0
}
fn view_addr(rpc: &Rpc, to: Address, data: Vec<u8>, decode: fn(&[u8]) -> Option<Address>) -> R<Address> {
    decode(&eth::call(rpc, to, &data, None)?).ok_or_else(|| "bad view result".to_string())
}

// ---------------------------------------------------------------- strict request validation (like the zod schema)

fn expect_keys(o: &Map<String, Value>, keys: &[&str], path: &str) -> Result<(), BadRequest> {
    for k in o.keys() {
        if !keys.contains(&k.as_str()) {
            return Err(BadRequest(format!("{path}: unrecognized key \"{k}\"")));
        }
    }
    for k in keys {
        if !o.contains_key(*k) {
            return Err(BadRequest(format!("{path}{k}: required")));
        }
    }
    Ok(())
}
fn v_addr(v: &Value, k: &str) -> Result<Address, BadRequest> {
    let s = v.as_str().filter(|s| s.len() == 42 && s.starts_with("0x") && s[2..].chars().all(|c| c.is_ascii_hexdigit()));
    s.and_then(|s| s.parse().ok()).ok_or_else(|| BadRequest(format!("{k}: must be a 20-byte hex address")))
}
fn v_uint(v: &Value, k: &str) -> Result<U256, BadRequest> {
    let s = v.as_str().filter(|s| !s.is_empty() && s.len() <= 78 && s.chars().all(|c| c.is_ascii_digit()));
    s.and_then(|s| U256::from_str_radix(s, 10).ok()).ok_or_else(|| BadRequest(format!("{k}: must be a non-negative integer string that fits in uint256")))
}
fn v_hex(v: &Value, k: &str) -> Result<Bytes, BadRequest> {
    let s = v.as_str().filter(|s| s.starts_with("0x") && s.len().is_multiple_of(2) && s.len() <= 2 + 2 * 128_000 && s[2..].chars().all(|c| c.is_ascii_hexdigit()));
    s.and_then(|s| s.parse().ok()).ok_or_else(|| BadRequest(format!("{k}: must be 0x-prefixed hex bytes")))
}

fn parse_request(body: &[u8]) -> Result<(Address, SafeTx), BadRequest> {
    let v: Value = serde_json::from_slice(body).map_err(|_| BadRequest("body: invalid JSON".into()))?;
    let o = v.as_object().ok_or_else(|| BadRequest("body: must be a JSON object".into()))?;
    expect_keys(o, &["safe", "tx"], "")?;
    let t = o["tx"].as_object().ok_or_else(|| BadRequest("tx: must be an object".into()))?;
    expect_keys(t, &["to", "value", "data", "operation", "safeTxGas", "baseGas", "gasPrice", "gasToken", "refundReceiver", "nonce"], "tx.")?;
    let operation = t["operation"].as_u64().filter(|n| *n <= 255).ok_or_else(|| BadRequest("tx.operation: must be an integer 0–255".into()))? as u8;
    let nonce = match &t["nonce"] {
        Value::Number(n) => n.as_u64().map(U256::from).ok_or_else(|| BadRequest("tx.nonce: must be a non-negative integer".into()))?,
        other => v_uint(other, "tx.nonce")?,
    };
    let tx = SafeTx {
        to: v_addr(&t["to"], "tx.to")?,
        value: v_uint(&t["value"], "tx.value")?,
        data: v_hex(&t["data"], "tx.data")?,
        operation,
        safe_tx_gas: v_uint(&t["safeTxGas"], "tx.safeTxGas")?,
        base_gas: v_uint(&t["baseGas"], "tx.baseGas")?,
        gas_price: v_uint(&t["gasPrice"], "tx.gasPrice")?,
        gas_token: v_addr(&t["gasToken"], "tx.gasToken")?,
        refund_receiver: v_addr(&t["refundReceiver"], "tx.refundReceiver")?,
        nonce,
    };
    Ok((v_addr(&o["safe"], "safe")?, tx))
}

fn balance_changes(sim: &Value, policy: &Policy) -> Vec<Value> {
    let mut m: Vec<((String, String), (bool, U256))> = vec![];
    let mut add = |token: String, a: &str, neg: bool, v: U256| {
        let key = (token, a.to_string());
        let entry = match m.iter_mut().find(|(k, _)| *k == key) {
            Some((_, e)) => e,
            None => { m.push((key, (false, U256::ZERO))); &mut m.last_mut().unwrap().1 }
        };
        // signed add on (negative?, magnitude)
        let (en, ev) = *entry;
        *entry = if en == neg { (en, ev.saturating_add(v)) } else if ev >= v { (en, ev - v) } else { (neg, v - ev) };
    };
    let dec = |x: &Value| x.as_str().and_then(|s| U256::from_str_radix(s, 10).ok()).unwrap_or_default();
    for t in sim["tokenTransfers"].as_array().into_iter().flatten() {
        let token = t["token"].as_str().unwrap_or("").to_string();
        let sym = token.parse::<Address>().ok().and_then(|a| policy.tokens.get(&a)).map(|i| i.symbol.clone()).unwrap_or(token);
        add(sym.clone(), t["from"].as_str().unwrap_or(""), true, dec(&t["value"]));
        add(sym, t["to"].as_str().unwrap_or(""), false, dec(&t["value"]));
    }
    let eth_in: Vec<&Value> = sim["ethIn"].as_array().into_iter().flatten().filter(|e| e["from"] != e["to"]).collect();
    for e in sim["ethOut"].as_array().into_iter().flatten().chain(eth_in) {
        add("ETH".into(), e["from"].as_str().unwrap_or(""), true, dec(&e["value"]));
        add("ETH".into(), e["to"].as_str().unwrap_or(""), false, dec(&e["value"]));
    }
    m.into_iter()
        .filter(|(_, (_, v))| !v.is_zero())
        .map(|((token, address), (neg, v))| json!({ "token": token, "address": address, "delta": if neg { format!("-{v}") } else { v.to_string() } }))
        .collect()
}

impl Gorget {
    /// Refuse to start unless the chain, guard, approver key, policy and ledger all check out.
    pub fn start(cfg: Config) -> R<Gorget> {
        let raw = std::fs::read_to_string(&cfg.policy_file).map_err(|e| format!("POLICY_FILE: cannot read ({e})"))?;
        let policy = parse_policy(&raw)?;
        let rpc = Rpc::new(&cfg.real_rpc_url);
        let id = eth::chain_id(&rpc)?;
        if id == 8453 {
            return Err("Refusing: REAL_RPC_URL is Base MAINNET (8453). Gorget's demo runs on Base Sepolia only.".into());
        }
        if id != BASE_SEPOLIA_CHAIN_ID {
            return Err(format!("Refusing: real chain id {id}, expected {BASE_SEPOLIA_CHAIN_ID}"));
        }
        let approver = Approver::new(&cfg.approver_key, cfg.guard)?;
        let g_safe = view_addr(&rpc, cfg.guard, safeCall {}.abi_encode(), |b| safeCall::abi_decode_returns(b).ok())?;
        let g_approver = view_addr(&rpc, cfg.guard, approverCall {}.abi_encode(), |b| approverCall::abi_decode_returns(b).ok())?;
        let max_ttl = maxTtlCall::abi_decode_returns(&eth::call(&rpc, cfg.guard, &maxTtlCall {}.abi_encode(), None)?).map_err(|e| e.to_string())?;
        if g_safe != cfg.safe {
            return Err("guard protects a different Safe".into());
        }
        if g_approver != approver.address {
            return Err("APPROVER_PRIVATE_KEY is not the guard's approver".into());
        }
        if policy.approval_ttl_seconds > max_ttl {
            return Err(format!("approvalTtlSeconds exceeds the guard's maxTtl ({max_ttl})"));
        }
        if cfg.eth_outflow_source == crate::config::EthOutflowSource::SafeEvent && !policy.eth_direct_payments_only {
            return Err("ETH_OUTFLOW_SOURCE=safe-event is only exact with policy ethDirectPaymentsOnly = true (rule R12)".into());
        }
        // Step 26: optional history cache, bound to this exact setup (see history_cache.rs).
        let binding = |kind: &str, agent: Option<(Address, Address)>| crate::history_cache::Binding {
            version: crate::history_cache::VERSION, kind: kind.into(), safe: cfg.safe, guard: cfg.guard,
            agent_wallet: agent.map(|a| a.0), token: agent.map(|a| a.1), start_block: cfg.ledger_start_block,
            policy_hash: alloy_primitives::keccak256(raw.as_bytes()),
        };
        let cache_for = |kind: &str, agent: Option<(Address, Address)>| {
            cfg.history_cache_dir.as_ref().map(|d| (crate::history_cache::path(d, kind), binding(kind, agent)))
        };
        let mut ledger = Ledger::new(cfg.safe, policy.clone(), cfg.ledger_start_block, cfg.log_range_blocks, cfg.eth_outflow_source);
        if let Some((file, b)) = cache_for("ledger", None) {
            ledger = ledger.with_cache(file, b);
        }
        ledger.init(&rpc)?;
        let watch_from = eth::block_number(&rpc)?;
        if policy.require_intent && cfg.intent_api_token.is_none() {
            return Err("policy requireIntent = true needs INTENT_API_TOKEN (otherwise no intent could ever be posted)".into());
        }
        let intents = IntentStore::load(&cfg.intents_file)?;
        let sim = Simulator::new(&cfg.real_rpc_url, cfg.guard);
        let agent = match (&cfg.agent_wallet, &cfg.cosigner_key) {
            (Some(wallet), Some(key)) => {
                let ap = policy.agent.as_ref().ok_or("AGENT_WALLET_ADDRESS is set but the policy has no `agent` section")?;
                let info = policy.tokens.get(&ap.token).cloned().ok_or("agent.token is not priced")?;
                Some(AgentCosigner::start(&rpc, key, *wallet, cfg.safe, ap, info, cfg.reservations_file.clone(), cfg.ledger_start_block, cfg.log_range_blocks, cache_for("agent", Some((*wallet, ap.token))))?)
            }
            _ => None,
        };
        Ok(Gorget { cfg, policy, rpc, sim, ledger, approver, removal_alerts: vec![], watch_from, agent, intents })
    }

    fn agent_wallet(&self) -> Option<Address> {
        self.cfg.agent_wallet
    }

    /// POST /agent/cosign. Err(Bad) → 400, Err(Unavailable) → 503 (agent path not configured).
    pub fn cosign(&mut self, body: &[u8]) -> Result<Value, CosignError> {
        let Some(agent) = self.agent.as_mut() else {
            return Err(CosignError::Unavailable("the agent path is not configured on this Gorget instance".into()));
        };
        let r = agent.cosign(&self.rpc, body);
        let entry = match &r {
            Ok(v) => json!({ "time": now_iso(), "kind": "agent", "decision": v["decision"], "reasons": v["reasons"],
                "digest": v.get("digest"), "reservation": v.get("reservation"), "latencyMs": v["latencyMs"] }),
            Err(CosignError::Bad(e)) => json!({ "time": now_iso(), "kind": "agent", "decision": "invalid", "error": e }),
            Err(CosignError::Unavailable(e)) => json!({ "time": now_iso(), "kind": "agent", "decision": "refuse", "error": e }),
        };
        self.write_log(&entry);
        r
    }

    pub fn describe(&self) -> String {
        format!("Safe {}, guard {}, approver {}", checksum(self.cfg.safe), checksum(self.cfg.guard), checksum(self.approver.address))
    }

    /// A3.3: shout when someone schedules the guard's removal.
    /// Returns true if it is still behind the chain.
    pub fn watch_removals(&mut self) -> bool {
        let r = (|| -> R<bool> {
            let latest = eth::block_number(&self.rpc)?;
            if latest < self.watch_from {
                return Ok(false);
            }
            // Step 28: at most CHUNKS_PER_TURN ranges per call, progress kept per range (the keeper calls again).
            let mut logs: Vec<Value> = vec![];
            let mut from = self.watch_from;
            let mut chunks = 0u64;
            while from <= latest && chunks < CHUNKS_PER_TURN {
                chunks += 1;
                let to = (from + self.cfg.log_range_blocks - 1).min(latest);
                let chunk = self.rpc.call("eth_getLogs", json!([{
                    "address": format!("{:#x}", self.cfg.guard), "fromBlock": eth::tag(from), "toBlock": eth::tag(to),
                    "topics": [TOPIC_REMOVAL_SCHEDULED],
                }])).map_err(|e| e.0)?;
                logs.extend(chunk.as_array().cloned().unwrap_or_default());
                from = to + 1;
            }
            for l in logs.iter() {
                let a = json!({
                    "readyAt": eth::u256(&l["data"])?.to_string(),
                    "block": eth::u64v(&l["blockNumber"])?.to_string(),
                    "txHash": l["transactionHash"].clone(),
                });
                eprintln!("\n🚨 GUARD REMOVAL SCHEDULED for Safe {}: allowed from timestamp {} (tx {}). If this wasn't you, the owners must cancelRemoval() now.\n",
                    checksum(self.cfg.safe), a["readyAt"].as_str().unwrap_or("?"), a["txHash"].as_str().unwrap_or("?"));
                self.removal_alerts.push(a);
            }
            self.watch_from = from;
            Ok(from <= latest)
        })();
        match r {
            Ok(behind) => behind,
            Err(e) => {
                eprintln!("removal watcher error: {e}");
                false
            }
        }
    }

    /// Step 28: the background keeper (main.rs) calls this every 2 s, so the history is always current and the
    /// first request after a quiet night doesn't have to read hours of blocks. Each call holds the lock for at
    /// most a few log ranges per part. Returns true if any part is still behind (the keeper then calls again soon).
    pub fn keep_up(&mut self) -> bool {
        let mut behind = self.watch_removals();
        for r in [
            self.ledger.sync_bounded(&self.rpc, CHUNKS_PER_TURN),
            match self.agent.as_mut() { Some(a) => a.sync_bounded(&self.rpc, CHUNKS_PER_TURN), None => Ok(()) },
        ] {
            match r {
                Ok(()) => {}
                Err(e) if e.starts_with(CATCHING_UP) => behind = true,
                Err(e) => eprintln!("history keeper: {e}"),
            }
        }
        behind
    }

    /// Ok(response) for every valid request (allow OR block). Err only for invalid input.
    pub fn check(&mut self, body: &[u8]) -> Result<Value, BadRequest> {
        match self.run_check(body) {
            Err(BadRequest(e)) => {
                self.write_log(&json!({ "time": now_iso(), "decision": "invalid", "error": e }));
                Err(BadRequest(e))
            }
            ok => ok,
        }
    }

    fn run_check(&mut self, body: &[u8]) -> Result<Value, BadRequest> {
        let t0 = Instant::now();
        let (safe, tx) = parse_request(body)?;
        if safe != self.cfg.safe {
            return Err(BadRequest(format!("this Gorget instance protects {} only", checksum(self.cfg.safe))));
        }
        if tx.operation > 1 {
            return Err(BadRequest(format!("invalid operation {}", tx.operation)));
        }
        let h = safe_tx_hash(safe, &tx);
        let t1 = Instant::now();

        // Step 32: the real-chain nonce and the spending history are read on a second thread WHILE the simulation runs
        // (they don't depend on each other). Both results are still required: a failure → None → R0 / R8 / R9 block.
        let (rpc, ledger_ref, sim_ref) = (&self.rpc, &mut self.ledger, &mut self.sim);
        let ((real_nonce, ledger, ledger_error), sim) = std::thread::scope(|s| {
            let side = s.spawn(move || {
                let real_nonce = eth::storage(rpc, safe, U256::from(SLOT_NONCE)).ok();
                // Step 28: bounded, so a long gap never holds the lock for minutes; still behind → R8/R9 block (fail closed).
                match ledger_ref.sync_bounded(rpc, CHUNKS_PER_TURN) {
                    Ok(()) => (real_nonce, Some(ledger_ref.summary()), None),
                    Err(e) => { eprintln!("ledger sync: {e}"); (real_nonce, None, Some(e)) }
                }
            });
            let sim = sim_ref.simulate(safe, &tx);
            let side = side.join().unwrap_or((None, None, Some("history thread failed".to_string())));
            (side, sim)
        });
        let ledger_error: Option<String> = ledger_error;
        let t2 = Instant::now();
        let d = evaluate(&RuleInput { safe, guard: self.cfg.guard, tx: &tx, real_nonce, sim: &sim, policy: &self.policy, ledger, agent_wallet: self.agent_wallet() });
        let t3 = Instant::now();

        let mut allow = d.allow;
        let mut reasons: Vec<Reason> = d.reasons.clone();
        if let Some(e) = &ledger_error {
            for r in reasons.iter_mut().filter(|r| (r.rule == "R8" || r.rule == "R9") && r.message == "spending history unavailable") {
                r.message = format!("spending history unavailable: {e}");
            }
        }
        // R13 (Step 41): with requireIntent, a tx that moves value out must exactly match one open intent. The matched
        // intent is marked used and saved BEFORE the approval is written, and released if that write fails, so a crash
        // can never let one intent approve two txs.
        let mut matched: Option<(usize, String)> = None;
        if self.policy.require_intent && sim["ok"].as_bool() == Some(true) {
            let now = unix_now();
            match intent::outflows(&sim, safe) {
                Err(e) => { allow = false; reasons.push(Reason { rule: "R13".into(), message: e }); }
                Ok(out) if out.is_empty() => {} // moves nothing: R4/R5/R11 cover config changes
                Ok(out) => match intent::find_match(&self.intents.intents, safe, &out, now) {
                    Err(e) => { allow = false; reasons.push(Reason { rule: "R13".into(), message: e }); }
                    Ok(i) if allow => match self.intents.mark_used(i, &format!("{h:#x}"), now) {
                        Ok(()) => matched = Some((i, self.intents.intents[i].id.clone())),
                        Err(e) => { allow = false; reasons.push(Reason { rule: "R13".into(), message: format!("could not save the intent as used: {e}") }); }
                    },
                    Ok(_) => {} // matches, but another rule blocks: the intent stays open
                },
            }
        }
        let (mut approval_tx, mut expires_at, mut approval_ms) = (Value::Null, Value::Null, Value::Null);
        if allow {
            let r = (|| -> R<(B256, u64, f64)> {
                let (_, now, _) = eth::block(&self.rpc, json!("latest"))?;
                let expiry = now + self.policy.approval_ttl_seconds;
                let (hash, ms) = self.approver.approve(&self.rpc, h, expiry)?;
                Ok((hash, expiry, ms))
            })();
            match r {
                Ok((hash, expiry, ms)) => { approval_tx = json!(format!("{hash:#x}")); expires_at = json!(expiry); approval_ms = json!(ms); }
                Err(e) => {
                    allow = false;
                    reasons.push(Reason { rule: "APPROVAL".into(), message: format!("could not write the approval on-chain: {}", e.lines().next().unwrap_or("")) });
                    if let Some((i, _)) = matched.take() {
                        if let Err(e) = self.intents.release(i) {
                            eprintln!("could not release intent after a failed approval: {e}");
                        }
                    }
                }
            }
        }
        let t4 = Instant::now();

        let ok = sim["ok"].as_bool() == Some(true);
        let res = json!({
            "decision": if allow { "allow" } else { "block" },
            "reasons": reasons,
            "safeTxHash": format!("{h:#x}"),
            "approvalTx": approval_tx,
            "expiresAt": expires_at,
            "intent": matched.as_ref().map(|(_, id)| id.clone()),
            "simulation": {
                "ok": ok,
                "error": if ok { Value::Null } else { sim["error"].clone() },
                "reverted": if ok { json!(sim["executed"].as_bool() != Some(true)) } else { json!(true) },
                "revertReason": if ok { sim["revertReason"].clone() } else { Value::Null },
                "outflowUsd": d.outflow_micro_usd.map(fmt_usd),
                "balanceChanges": if ok { balance_changes(&sim, &self.policy) } else { vec![] },
                "configChanges": d.config_changes,
                "storageChanges": if ok { sim["storageChanges"].clone() } else { json!([]) },
                "approvals": if ok { sim["approvals"].as_array().into_iter().flatten().map(|a| json!({
                    "token": a["token"], "spender": a["spender"],
                    "value": if a["kind"] == "approvalForAll" { json!(format!("all:{}", a["approved"])) } else { a["value"].clone() },
                    "kind": a["kind"].clone(),
                })).collect::<Vec<_>>() } else { vec![] },
                "forkBlock": if ok { sim["forkBlock"].clone() } else { Value::Null },
            },
            "latencyMs": {
                "decode": ms(t0, t1), "simulate": ms(t1, t2), "rules": ms(t2, t3), "decision": ms(t0, t3),
                "approvalConfirmed": approval_ms, "total": ms(t0, t4), "simulateSteps": sim["timingsMs"].clone(),
            },
        });
        let tx_log = json!({
            "to": checksum(tx.to), "value": tx.value.to_string(), "data": format!("{}", tx.data), "operation": tx.operation,
            "safeTxGas": tx.safe_tx_gas.to_string(), "baseGas": tx.base_gas.to_string(), "gasPrice": tx.gas_price.to_string(),
            "gasToken": checksum(tx.gas_token), "refundReceiver": checksum(tx.refund_receiver), "nonce": tx.nonce.to_string(),
        });
        self.write_log(&json!({
            "time": now_iso(), "safe": checksum(safe), "tx": tx_log, "decision": res["decision"], "reasons": res["reasons"],
            "safeTxHash": res["safeTxHash"], "approvalTx": res["approvalTx"], "latencyMs": res["latencyMs"],
        }));
        Ok(res)
    }

    fn intent_auth(&self, auth: Option<&str>) -> Result<(), IntentError> {
        match &self.cfg.intent_api_token {
            None => Err(IntentError::Off),
            Some(t) if intent::token_ok(auth, t) => Ok(()),
            Some(_) => Err(IntentError::Unauthorized),
        }
    }
    fn intent_store(&mut self, n: Result<intent::NewIntent, String>) -> Result<Value, IntentError> {
        let n = n.map_err(IntentError::Bad)?;
        if n.safe != self.cfg.safe {
            return Err(IntentError::Bad(format!("this Gorget instance protects {} only", checksum(self.cfg.safe))));
        }
        let now = unix_now();
        let v = self.intents.add(n, now).map_err(IntentError::Failed)?.to_json(now);
        self.write_log(&json!({ "time": now_iso(), "kind": "intent", "intent": v["id"], "reference": v["reference"], "transfers": v["transfers"].as_array().map(|a| a.len()) }));
        Ok(v)
    }
    /// POST /intent (JSON).
    pub fn intent_json(&mut self, auth: Option<&str>, body: &[u8]) -> Result<Value, IntentError> {
        self.intent_auth(auth)?;
        self.intent_store(intent::parse_json(body))
    }
    /// POST /intent/csv?safe=&reference=&expiresInSeconds=
    pub fn intent_csv(&mut self, auth: Option<&str>, q: &HashMap<String, String>, body: &[u8]) -> Result<Value, IntentError> {
        self.intent_auth(auth)?;
        let text = std::str::from_utf8(body).map_err(|_| IntentError::Bad("CSV: not UTF-8 text".into()))?;
        self.intent_store(intent::parse_csv(text, q.get("safe").map(String::as_str), q.get("reference").map(String::as_str), q.get("expiresInSeconds").map(String::as_str)))
    }
    /// GET /intents: open, expired and used intents for this Safe (newest first).
    pub fn intents_list(&self, auth: Option<&str>) -> Result<Value, IntentError> {
        self.intent_auth(auth)?;
        let now = unix_now();
        let mut list: Vec<Value> = self.intents.intents.iter().filter(|i| i.safe == self.cfg.safe).map(|i| i.to_json(now)).collect();
        list.reverse();
        Ok(json!({ "safe": checksum(self.cfg.safe), "requireIntent": self.policy.require_intent, "intents": list }))
    }

    fn write_log(&self, entry: &Value) {
        let path = std::path::Path::new(&self.cfg.check_log);
        let r = (|| -> std::io::Result<()> {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
            writeln!(f, "{entry}")
        })();
        if let Err(e) = r {
            eprintln!("could not write check log: {e}");
        }
    }

    pub fn health(&mut self) -> Value {
        // Show the agent's CURRENT state: retire used / expired reservations first.
        let agent_sync = match self.agent.as_mut() {
            Some(a) => a.sync_bounded(&self.rpc, CHUNKS_PER_TURN).err(),
            None => None,
        };
        let ledger_sync = self.ledger.sync_bounded(&self.rpc, CHUNKS_PER_TURN).err();
        let mut out = json!({ "safe": checksum(self.cfg.safe), "guard": checksum(self.cfg.guard), "approver": checksum(self.approver.address) });
        let r = (|| -> R<Value> {
            let guard_now = Address::from_word(B256::from(eth::storage(&self.rpc, self.cfg.safe, U256::from_be_bytes(GUARD_SLOT.0))?.to_be_bytes::<32>()));
            let nonce = eth::storage(&self.rpc, self.cfg.safe, U256::from(SLOT_NONCE))?;
            let bal = eth::balance(&self.rpc, self.approver.address)?;
            let ready = removalReadyAtCall::abi_decode_returns(&eth::call(&self.rpc, self.cfg.guard, &removalReadyAtCall {}.abi_encode(), None)?).map_err(|e| e.to_string())?;
            Ok(json!({
                "status": "ok",
                "realChainBlock": eth::block_number(&self.rpc)?.to_string(),
                "simulator": "in-process (revm)",
                "forkBlock": self.sim.pinned_block().to_string(),
                "guardAttached": guard_now == self.cfg.guard,
                "safeNonce": nonce.to_string(),
                "approverBalanceWei": bal.to_string(),
                "removalScheduled": if ready == 0 { Value::Null } else { json!({ "readyAt": ready.to_string() }) },
                "removalAlerts": self.removal_alerts,
                "ledgerSyncedBlock": self.ledger.last_synced_block.map(|b| b.to_string()),
                "agent": self.agent.as_ref().map(|a| {
                    let mut v = a.summary();
                    if let Some(e) = &agent_sync { v["syncError"] = json!(e); }
                    v
                }),
            }))
        })();
        // Step 28: while the history is catching up, nothing can be approved → report it (not "ok").
        let catching_up = [&ledger_sync, &agent_sync].into_iter().flatten().find(|e| e.starts_with(CATCHING_UP)).cloned();
        let r = match (r, catching_up) {
            (Ok(_), Some(e)) => Err(e),
            (r, _) => r,
        };
        let extra = r.unwrap_or_else(|e| json!({ "status": "degraded", "error": e, "note": "all transactions are blocked while degraded" }));
        for (k, v) in extra.as_object().into_iter().flatten() {
            out[k] = v.clone();
        }
        out
    }

    pub fn ledger_view(&mut self) -> R<Value> {
        self.ledger.sync_bounded(&self.rpc, CHUNKS_PER_TURN)?;
        let s = self.ledger.summary();
        Ok(json!({
            "spent24hUsd": fmt_usd(s.spent_24h_micro_usd), "dailyCapUsd": fmt_usd(self.policy.daily_cap_micro_usd),
            "txCountLastHour": s.tx_count_last_hour, "maxTxPerHour": self.policy.max_tx_per_hour,
            "executions": self.ledger.recent().iter().map(|e| json!({
                "safeTxHash": format!("{:#x}", e.safe_tx_hash), "txHash": format!("{:#x}", e.tx_hash), "block": e.block.to_string(),
                "timestamp": e.timestamp, "success": e.success, "outflowUsd": fmt_usd(e.outflow_micro_usd),
            })).collect::<Vec<_>>(),
        }))
    }
}

/// UTC timestamp like 2026-11-28T14:15:20.847Z, without extra crates.
fn now_iso() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let (secs, millis) = (d.as_secs() as i64, d.subsec_millis());
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // civil-from-days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

pub fn env_map() -> HashMap<String, String> {
    std::env::vars().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn request_validation_is_strict() {
        let good = r#"{"safe":"0x399c61b017A871181d8B6C418c93a8bB361E3Db8","tx":{"to":"0x361A783634ee3617E2DCe3A39aE4B7bBcFa2e29F","value":"0","data":"0x","operation":0,"safeTxGas":"0","baseGas":"0","gasPrice":"0","gasToken":"0x0000000000000000000000000000000000000000","refundReceiver":"0x0000000000000000000000000000000000000000","nonce":3}}"#;
        assert!(parse_request(good.as_bytes()).is_ok());
        assert!(parse_request(b"{not json").is_err());
        assert!(parse_request(good.replace("\"nonce\":3", "\"nonce\":3,\"x\":1").as_bytes()).is_err(), "unknown key");
        assert!(parse_request(good.replace(",\"nonce\":3", "").as_bytes()).is_err(), "missing nonce");
        assert!(parse_request(good.replace("\"value\":\"0\"", "\"value\":\"-1\"").as_bytes()).is_err());
        assert!(parse_request(good.replace("\"data\":\"0x\"", "\"data\":\"0xabc\"").as_bytes()).is_err(), "odd hex");
        assert!(parse_request(good.replace("\"operation\":0", "\"operation\":256").as_bytes()).is_err());
    }
    #[test]
    fn iso_time_format() {
        let s = now_iso();
        assert_eq!(s.len(), 24);
        assert!(s.starts_with("20") && s.ends_with('Z'));
    }
}
