//! AI-agent co-signer (spec A16, option B): POST /agent/cosign.
//! The agent sends the FULL EIP-3009 TransferWithAuthorization typed data plus its own signature.
//! Gorget checks AR1–AR10, saves a reservation to disk, and only then returns its signature. The agent
//! wallet (GorgetAgentWallet) accepts agentSig ‖ gorgetSig (130 bytes) via ERC-1271.
//! Any error → refuse (no signature). Gorget NEVER signs a bare hash, a permit, or anything else.
use crate::eth::{self, tag, R, BASE_SEPOLIA_CHAIN_ID};
use crate::policy::{fmt_usd, token_to_micro_usd, url_under_origin, AgentPolicy, TokenInfo};
use base64::Engine;
use crate::rules::Reason;
use alloy_primitives::{keccak256, Address, Bytes, Signature, B256, U256};
use alloy_signer::SignerSync;
use alloy_signer_local::PrivateKeySigner;
use alloy_sol_types::{sol, SolCall, SolValue};
use gorget_sim::rpc::Rpc;
use gorget_sim::simulate::TOPIC_TRANSFER;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::io::Write;
use std::time::Instant;

sol! {
    function agentSigner() external view returns (address);
    function gorgetSigner() external view returns (address);
    function safe() external view returns (address);
    function name() external view returns (string);
    function version() external view returns (string);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function balanceOf(address) external view returns (uint256);
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
    function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature) external;
}

/// EIP-3009 type string (Circle FiatTokenV2). Its hash equals the token's TRANSFER_WITH_AUTHORIZATION_TYPEHASH
/// (checked on-chain and with `cast keccak`, STEPS.md Step 14).
const TRANSFER_TYPE: &str = "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)";
const DOMAIN_TYPE: &str = "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)";
/// `cast keccak "AuthorizationUsed(address,bytes32)"`
const TOPIC_AUTHORIZATION_USED: B256 = alloy_primitives::b256!("98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5");
const MAX_VALIDITY_SECONDS: u64 = 300; // AR5
const DAY: u64 = 86_400;
const HOUR: u64 = 3_600;
/// secp256k1 n / 2: signatures with a larger s are malleable (the wallet's OpenZeppelin ECDSA rejects them).
const HALF_N: U256 = alloy_primitives::uint!(0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0_U256);

pub enum CosignError {
    Bad(String),
    Unavailable(String),
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reservation {
    pub nonce: B256,
    pub to: Address,
    pub value: String, // token units, decimal
    pub valid_before: u64,
    pub resource: String,
    pub cosigned_at: u64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Store {
    reservations: Vec<Reservation>,
    /// Every nonce Gorget ever co-signed (AR6: never co-sign the same authorization twice).
    cosigned_nonces: Vec<B256>,
}

struct Executed {
    timestamp: u64,
    micro_usd: U256,
}

/// One executed agent payment, as saved in the history cache (Step 26).
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CachedPayment {
    tx_hash: B256,
    log_index: u64,
    timestamp: u64,
    micro_usd: U256,
}

pub struct AgentCosigner {
    signer: PrivateKeySigner,
    pub address: Address,
    pub wallet: Address,
    safe: Address,
    agent_signer: Address,
    token: Address,
    token_info: TokenInfo,
    token_name: String,
    token_version: String,
    domain_separator: B256,
    policy: AgentPolicy,
    store_path: String,
    reservations: Vec<Reservation>,
    cosigned: HashSet<B256>,
    used_nonces: HashSet<B256>,
    executed: Vec<(B256, u64, Executed)>, // (tx hash, log index, payment)
    start_block: u64,
    next_block: Option<u64>,
    latest_ts: u64,
    /// For fetching merchants' x402 402 responses: no redirects, short timeout (SSRF guard: only listed origins).
    http: ureq::Agent,
    /// Max blocks per eth_getLogs request.
    log_range: u64,
    /// Optional on-disk cache of the executed payments (Step 26); last block saved.
    cache: Option<(String, crate::history_cache::Binding)>,
    saved_block: Option<u64>,
}

/// From a base64 `PAYMENT-REQUIRED` header (x402 v2), the amount the merchant asks for an `exact`
/// payment on Base Sepolia in `token` to `pay_to`. Err if there is no such offer.
pub fn quoted_amount(header_b64: &str, token: Address, pay_to: Address) -> Result<U256, String> {
    let raw = base64::engine::general_purpose::STANDARD.decode(header_b64.trim()).map_err(|_| "PAYMENT-REQUIRED is not base64".to_string())?;
    let v: Value = serde_json::from_slice(&raw).map_err(|_| "PAYMENT-REQUIRED is not JSON".to_string())?;
    if v["x402Version"].as_u64() != Some(2) {
        return Err(format!("unsupported x402Version {}", v["x402Version"]));
    }
    let same = |field: &Value, a: Address| field.as_str().and_then(|s| s.parse::<Address>().ok()) == Some(a);
    for o in v["accepts"].as_array().ok_or("PAYMENT-REQUIRED has no `accepts`")? {
        if o["scheme"] == "exact" && o["network"] == "eip155:84532" && same(&o["asset"], token) && same(&o["payTo"], pay_to) {
            let amount = o["amount"].as_str().filter(|s| !s.is_empty() && s.len() <= 78 && s.chars().all(|c| c.is_ascii_digit()))
                .and_then(|s| U256::from_str_radix(s, 10).ok()).ok_or("offer has no valid `amount`")?;
            return Ok(amount);
        }
    }
    Err("the merchant's 402 offers no exact / eip155:84532 payment to this payTo in this token".into())
}

fn view<C: SolCall>(rpc: &Rpc, to: Address, c: C) -> R<C::Return> {
    C::abi_decode_returns(&eth::call(rpc, to, &c.abi_encode(), None)?).map_err(|e| format!("view call failed: {e}"))
}

pub fn domain_separator(name: &str, version: &str, chain_id: u64, verifying: Address) -> B256 {
    keccak256((keccak256(DOMAIN_TYPE), keccak256(name), keccak256(version), U256::from(chain_id), verifying).abi_encode())
}

pub fn transfer_digest(domain: B256, m: &Msg) -> B256 {
    let struct_hash = keccak256((keccak256(TRANSFER_TYPE), m.from, m.to, m.value, m.valid_after, m.valid_before, m.nonce).abi_encode());
    let mut buf = Vec::with_capacity(66);
    buf.extend_from_slice(&[0x19, 0x01]);
    buf.extend_from_slice(domain.as_slice());
    buf.extend_from_slice(struct_hash.as_slice());
    keccak256(buf)
}

pub struct Msg {
    pub from: Address,
    pub to: Address,
    pub value: U256,
    pub valid_after: U256,
    pub valid_before: U256,
    pub nonce: B256,
}

// ---------------------------------------------------------------- strict request parsing

fn exact_keys(o: &Map<String, Value>, keys: &[&str], optional: &[&str], path: &str) -> Result<(), CosignError> {
    for k in o.keys() {
        if !keys.contains(&k.as_str()) && !optional.contains(&k.as_str()) {
            return Err(CosignError::Bad(format!("{path}: unrecognized key \"{k}\"")));
        }
    }
    for k in keys {
        if !o.contains_key(*k) {
            return Err(CosignError::Bad(format!("{path}.{k}: required")));
        }
    }
    Ok(())
}
fn obj<'a>(v: &'a Value, path: &str) -> Result<&'a Map<String, Value>, CosignError> {
    v.as_object().ok_or_else(|| CosignError::Bad(format!("{path}: must be an object")))
}
fn p_addr(v: &Value, k: &str) -> Result<Address, CosignError> {
    v.as_str()
        .filter(|s| s.len() == 42 && s.starts_with("0x") && s[2..].chars().all(|c| c.is_ascii_hexdigit()))
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| CosignError::Bad(format!("{k}: must be a 20-byte hex address")))
}
fn p_uint(v: &Value, k: &str) -> Result<U256, CosignError> {
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Number(n) if n.as_u64().is_some() => n.to_string(),
        _ => String::new(),
    };
    Some(s)
        .filter(|s| !s.is_empty() && s.len() <= 78 && s.chars().all(|c| c.is_ascii_digit()))
        .and_then(|s| U256::from_str_radix(&s, 10).ok())
        .ok_or_else(|| CosignError::Bad(format!("{k}: must be a non-negative integer (decimal)")))
}
fn p_b256(v: &Value, k: &str) -> Result<B256, CosignError> {
    v.as_str()
        .filter(|s| s.len() == 66 && s.starts_with("0x") && s[2..].chars().all(|c| c.is_ascii_hexdigit()))
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| CosignError::Bad(format!("{k}: must be 32 bytes of hex")))
}

/// The exact EIP-712 field lists Gorget accepts (if the agent sends `types`, they must match).
fn canonical_types() -> Value {
    json!({
        "EIP712Domain": [
            {"name": "name", "type": "string"}, {"name": "version", "type": "string"},
            {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}
        ],
        "TransferWithAuthorization": [
            {"name": "from", "type": "address"}, {"name": "to", "type": "address"}, {"name": "value", "type": "uint256"},
            {"name": "validAfter", "type": "uint256"}, {"name": "validBefore", "type": "uint256"}, {"name": "nonce", "type": "bytes32"}
        ]
    })
}

fn reason(rule: &str, message: String) -> Reason {
    Reason { rule: rule.into(), message }
}

impl AgentCosigner {
    /// Refuse to start unless the wallet's settings, the token's EIP-712 domain and the saved
    /// reservations all check out.
    #[allow(clippy::too_many_arguments)] // each argument is a distinct, explicit setting
    pub fn start(rpc: &Rpc, cosigner_key: &str, wallet: Address, safe: Address, policy: &AgentPolicy, token_info: TokenInfo, store_path: String, start_block: u64, log_range: u64, cache: Option<(String, crate::history_cache::Binding)>) -> R<Self> {
        let signer: PrivateKeySigner = cosigner_key.parse().map_err(|_| "GORGET_COSIGNER_PRIVATE_KEY: not a valid private key".to_string())?;
        let address = signer.address();
        let w_gorget = view(rpc, wallet, gorgetSignerCall {})?;
        let w_agent = view(rpc, wallet, agentSignerCall {})?;
        let w_safe = view(rpc, wallet, safeCall {})?;
        if w_gorget != address {
            return Err("GORGET_COSIGNER_PRIVATE_KEY is not the agent wallet's gorgetSigner".into());
        }
        if w_safe != safe {
            return Err("the agent wallet belongs to a different Safe".into());
        }
        let token = policy.token;
        let token_name = view(rpc, token, nameCall {})?;
        let token_version = view(rpc, token, versionCall {})?;
        let onchain = view(rpc, token, DOMAIN_SEPARATORCall {})?;
        let computed = domain_separator(&token_name, &token_version, BASE_SEPOLIA_CHAIN_ID, token);
        if onchain != computed {
            return Err(format!("token {} EIP-712 domain mismatch (on-chain {onchain} ≠ computed {computed})", token.to_checksum(None)));
        }
        let store: Store = match std::fs::read_to_string(&store_path) {
            Ok(raw) => serde_json::from_str(&raw).map_err(|e| format!("AGENT_RESERVATIONS_FILE is unreadable ({e}); refusing to start rather than forget reservations"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Store::default(),
            Err(e) => return Err(format!("AGENT_RESERVATIONS_FILE: {e}")),
        };
        let mut a = AgentCosigner {
            signer, address, wallet, safe, agent_signer: w_agent, token, token_info, token_name, token_version,
            domain_separator: onchain, policy: policy.clone(), store_path,
            cosigned: store.cosigned_nonces.iter().copied().collect(), reservations: store.reservations,
            used_nonces: HashSet::new(), executed: vec![], start_block, next_block: None, latest_ts: 0,
            http: ureq::Agent::config_builder()
                .timeout_global(Some(std::time::Duration::from_secs(5)))
                .max_redirects(0)
                .http_status_as_error(false)
                .build()
                .into(),
            log_range: log_range.max(1),
            cache,
            saved_block: None,
        };
        a.resume_from_cache(rpc)?;
        a.sync(rpc)?;
        Ok(a)
    }

    fn persist(&self) -> R<()> {
        let mut nonces: Vec<B256> = self.cosigned.iter().copied().collect();
        nonces.sort();
        let store = Store { reservations: self.reservations.clone(), cosigned_nonces: nonces };
        let body = serde_json::to_string_pretty(&store).map_err(|e| e.to_string())?;
        let path = std::path::Path::new(&self.store_path);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let tmp = format!("{}.tmp", self.store_path);
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?; // on disk before the signature leaves this process
        drop(f);
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())
    }

    /// Step 26: start from the saved history if it belongs to this setup and the chain still agrees; otherwise
    /// read the full 24 h (as without a cache). Used nonces are not cached: after a restart a reservation used just
    /// before stays counted until it expires (≤ 5 min), which errs on the side of counting more.
    fn resume_from_cache(&mut self, rpc: &Rpc) -> R<()> {
        let Some((file, binding)) = self.cache.clone() else { return Ok(()) };
        let (latest, ts, _) = eth::block(rpc, json!("latest"))?;
        let window = crate::history_cache::window_start(rpc, self.start_block, latest, ts)?;
        match crate::history_cache::load::<CachedPayment>(&file, &binding, rpc, latest, window) {
            Ok(c) => {
                eprintln!("agent: resuming from saved history (read up to block {}, {} payments); reading only newer blocks", c.synced_block, c.entries.len());
                self.executed = c.entries.into_iter().map(|p| (p.tx_hash, p.log_index, Executed { timestamp: p.timestamp, micro_usd: p.micro_usd })).collect();
                self.next_block = Some(c.synced_block + 1);
            }
            Err(why) => {
                eprintln!("agent: saved history not used ({why}); reading the full 24 h");
                self.next_block = Some(window);
            }
        }
        Ok(())
    }

    /// Save after a complete sync. A failure is only logged: the cache is a speed-up, never a source of truth.
    fn save_cache(&mut self, latest: u64, ts: u64, latest_block: &Value) {
        let Some((file, binding)) = &self.cache else { return };
        if self.saved_block == Some(latest) {
            return;
        }
        let r = eth::b256(&latest_block["hash"]).and_then(|hash| {
            let entries: Vec<CachedPayment> = self.executed.iter()
                .map(|(h, i, e)| CachedPayment { tx_hash: *h, log_index: *i, timestamp: e.timestamp, micro_usd: e.micro_usd }).collect();
            crate::history_cache::save(file, &crate::history_cache::Cache { binding: binding.clone(), synced_block: latest, synced_block_hash: hash, synced_timestamp: ts, entries })
        });
        match r {
            Ok(()) => self.saved_block = Some(latest),
            Err(e) => eprintln!("agent: could not save history cache ({e}); continuing without it"),
        }
    }

    /// Read the wallet's executed payments (USDC Transfer from the wallet, not to the Safe) and used
    /// authorizations from the chain, and retire reservations that were used or expired.
    pub fn sync(&mut self, rpc: &Rpc) -> R<()> {
        self.sync_bounded(rpc, u64::MAX)
    }

    /// Bounded version (Step 28), same contract as `Ledger::sync_bounded`: at most `max_chunks` log ranges; if
    /// more is left, progress is kept and Err("catching up …") is returned (callers refuse = fail closed).
    pub fn sync_bounded(&mut self, rpc: &Rpc, max_chunks: u64) -> R<()> {
        let (latest, ts, latest_block) = eth::block(rpc, json!("latest"))?;
        self.latest_ts = ts;
        if self.next_block.is_none() {
            let cutoff = ts.saturating_sub(DAY);
            let (mut lo, mut hi) = (self.start_block, latest);
            while lo < hi {
                let mid = lo + (hi - lo) / 2;
                let (_, t, _) = eth::block(rpc, json!(tag(mid)))?;
                if t >= cutoff { hi = mid } else { lo = mid + 1 }
            }
            self.next_block = Some(lo);
        }
        let wallet_topic = format!("{:#x}", B256::left_padding_from(self.wallet.as_slice()));
        let mut from = self.next_block.unwrap_or(latest + 1);
        let mut chunks = 0u64;
        while from <= latest {
            if chunks == max_chunks {
                return Err(crate::ledger::catching_up(latest + 1 - from));
            }
            chunks += 1;
            let to = (from + self.log_range - 1).min(latest);
            let logs = rpc.call("eth_getLogs", json!([{
                "address": format!("{:#x}", self.token), "fromBlock": tag(from), "toBlock": tag(to),
                "topics": [[format!("{TOPIC_TRANSFER:#x}"), format!("{TOPIC_AUTHORIZATION_USED:#x}")], wallet_topic],
            }])).map_err(|e| e.0)?;
            for l in logs.as_array().ok_or("eth_getLogs: not an array")? {
                let topics = l["topics"].as_array().ok_or("log without topics")?;
                let t0 = eth::b256(topics.first().ok_or("log without topics")?)?;
                if t0 == TOPIC_AUTHORIZATION_USED {
                    self.used_nonces.insert(eth::b256(topics.get(2).ok_or("AuthorizationUsed without nonce")?)?);
                } else if t0 == TOPIC_TRANSFER && topics.len() == 3 {
                    let to_addr = Address::from_word(eth::b256(&topics[2])?);
                    if to_addr == self.safe {
                        continue; // recovery to the Safe is not agent spending
                    }
                    let key = (eth::b256(&l["transactionHash"])?, eth::u64v(&l["logIndex"])?);
                    if self.executed.iter().any(|(h, i, _)| (*h, *i) == key) {
                        continue;
                    }
                    let (_, t, _) = eth::block(rpc, l["blockNumber"].clone())?;
                    let value = eth::u256(&l["data"])?;
                    self.executed.push((key.0, key.1, Executed { timestamp: t, micro_usd: token_to_micro_usd(value, &self.token_info) }));
                }
            }
            from = to + 1;
            self.next_block = Some(from);
        }
        let now = self.latest_ts;
        self.executed.retain(|(_, _, e)| e.timestamp + DAY > now);
        self.save_cache(latest, ts, &latest_block);
        let before = self.reservations.len();
        let used = &self.used_nonces;
        // USDC accepts an authorization only while block.timestamp < validBefore.
        self.reservations.retain(|r| !used.contains(&r.nonce) && now < r.valid_before);
        if self.reservations.len() != before {
            self.persist()?;
        }
        Ok(())
    }

    fn reserved_units(&self) -> U256 {
        self.reservations.iter().map(|r| U256::from_str_radix(&r.value, 10).unwrap_or(U256::MAX)).fold(U256::ZERO, |a, b| a.saturating_add(b))
    }

    /// GET the resource (already checked to be under an allowed origin) and read its x402 v2 quote.
    fn live_quote(&self, url: &str, pay_to: Address) -> Result<U256, String> {
        let resp = self.http.get(url).call().map_err(|e| format!("price check: {url} unreachable ({e})"))?;
        if resp.status() != 402 {
            return Err(format!("price check: {url} answered HTTP {}, expected 402 Payment Required", resp.status()));
        }
        let header = resp.headers().get("payment-required").and_then(|h| h.to_str().ok())
            .ok_or_else(|| format!("price check: {url} sent no PAYMENT-REQUIRED header"))?;
        quoted_amount(header, self.token, pay_to).map_err(|e| format!("price check: {e}"))
    }

    pub fn summary(&self) -> Value {
        let now = self.latest_ts;
        let spent: U256 = self.executed.iter().map(|(_, _, e)| e.micro_usd).fold(U256::ZERO, |a, b| a.saturating_add(b));
        let hour = self.executed.iter().filter(|(_, _, e)| e.timestamp + HOUR > now).count();
        json!({
            "wallet": self.wallet.to_checksum(None), "cosigner": self.address.to_checksum(None),
            "agentSigner": self.agent_signer.to_checksum(None),
            "executed24hUsd": fmt_usd(spent), "executedLastHour": hour,
            "liveReservations": self.reservations.len(), "reservedUsd": fmt_usd(token_to_micro_usd(self.reserved_units(), &self.token_info)),
            "dailyCapUsd": fmt_usd(self.policy.daily_cap_micro_usd), "maxPaymentsPerHour": self.policy.max_payments_per_hour,
        })
    }

    /// Ok(decision) for every well-formed request; Err(Bad) for malformed input (nothing signed).
    pub fn cosign(&mut self, rpc: &Rpc, body: &[u8]) -> Result<Value, CosignError> {
        let t0 = Instant::now();
        let v: Value = serde_json::from_slice(body).map_err(|_| CosignError::Bad("body: invalid JSON".into()))?;
        let o = obj(&v, "body")?;
        exact_keys(o, &["typedData", "agentSignature", "resource"], &[], "body")?;
        let td = obj(&o["typedData"], "typedData")?;
        exact_keys(td, &["domain", "primaryType", "message"], &["types"], "typedData")?;
        let resource = o["resource"].as_str().filter(|s| !s.is_empty() && s.len() <= 512)
            .ok_or_else(|| CosignError::Bad("resource: 1–512 character string".into()))?.to_string();
        let agent_sig_hex = o["agentSignature"].as_str().unwrap_or("");
        let agent_sig: Bytes = agent_sig_hex.parse().map_err(|_| CosignError::Bad("agentSignature: hex bytes".into()))?;
        if agent_sig.len() != 65 {
            return Err(CosignError::Bad("agentSignature: must be 65 bytes".into()));
        }
        let refuse = |reasons: Vec<Reason>, t0: Instant| json!({
            "decision": "refuse", "reasons": reasons, "latencyMs": { "total": (t0.elapsed().as_secs_f64() * 10_000.0).round() / 10.0 },
        });

        // AR1: exactly TransferWithAuthorization for the allowed token. Checked BEFORE reading the message.
        let primary = td["primaryType"].as_str().unwrap_or("");
        if primary != "TransferWithAuthorization" {
            return Ok(refuse(vec![reason("AR1", format!("primaryType \"{primary}\": Gorget only ever co-signs TransferWithAuthorization (never permit, receiveWithAuthorization or a bare hash)"))], t0));
        }
        if let Some(types) = td.get("types") {
            // Optional. If sent, TransferWithAuthorization must be the exact EIP-3009 list; EIP712Domain (often
            // omitted, e.g. by the official x402 client) must be exact if present; nothing else is allowed.
            let canon = canonical_types();
            let ok = types.as_object().map(|t| {
                t.get("TransferWithAuthorization") == Some(&canon["TransferWithAuthorization"])
                    && t.get("EIP712Domain").map(|d| *d == canon["EIP712Domain"]).unwrap_or(true)
                    && t.keys().all(|k| k == "TransferWithAuthorization" || k == "EIP712Domain")
            }).unwrap_or(false);
            if !ok {
                return Ok(refuse(vec![reason("AR1", "typed-data `types` differ from the exact EIP-3009 definition".into())], t0));
            }
        }
        let dom = obj(&td["domain"], "typedData.domain")?;
        exact_keys(dom, &["name", "version", "chainId", "verifyingContract"], &[], "typedData.domain")?;
        let mut r: Vec<Reason> = vec![];
        let d_chain = p_uint(&dom["chainId"], "typedData.domain.chainId")?;
        let d_contract = p_addr(&dom["verifyingContract"], "typedData.domain.verifyingContract")?;
        if dom["name"].as_str() != Some(self.token_name.as_str()) || dom["version"].as_str() != Some(self.token_version.as_str())
            || d_chain != U256::from(BASE_SEPOLIA_CHAIN_ID) || d_contract != self.token
        {
            return Ok(refuse(vec![reason("AR1", format!(
                "domain must be {{name: \"{}\", version: \"{}\", chainId: {BASE_SEPOLIA_CHAIN_ID}, verifyingContract: {}}}",
                self.token_name, self.token_version, self.token.to_checksum(None)))], t0));
        }
        let msg_o = obj(&td["message"], "typedData.message")?;
        exact_keys(msg_o, &["from", "to", "value", "validAfter", "validBefore", "nonce"], &[], "typedData.message")?;
        let m = Msg {
            from: p_addr(&msg_o["from"], "message.from")?,
            to: p_addr(&msg_o["to"], "message.to")?,
            value: p_uint(&msg_o["value"], "message.value")?,
            valid_after: p_uint(&msg_o["validAfter"], "message.validAfter")?,
            valid_before: p_uint(&msg_o["validBefore"], "message.validBefore")?,
            nonce: p_b256(&msg_o["nonce"], "message.nonce")?,
        };
        // Gorget computes the digest ITSELF from the typed data (never trusts a hash from the agent).
        let digest = transfer_digest(self.domain_separator, &m);

        // Fresh view of spending and reservations (fail closed if unavailable).
        let history_ok = match self.sync_bounded(rpc, crate::ledger::CHUNKS_PER_TURN) {
            Ok(()) => true,
            Err(e) => { r.push(reason("AR7", format!("spending history unavailable: {e}"))); false }
        };
        let now = self.latest_ts;

        // AR2: from our wallet, signed by its agent key (low-s, like the wallet's OpenZeppelin ECDSA).
        if m.from != self.wallet {
            r.push(reason("AR2", format!("from {} is not the agent wallet {}", m.from.to_checksum(None), self.wallet.to_checksum(None))));
        }
        match Signature::try_from(agent_sig.as_ref()) {
            Ok(sig) if sig.s() > HALF_N => r.push(reason("AR2", "agent signature is malleable (high s)".into())),
            Ok(sig) => match sig.recover_address_from_prehash(&digest) {
                Ok(a) if a == self.agent_signer => {}
                Ok(a) => r.push(reason("AR2", format!("agent signature is from {}, not the wallet's agent key", a.to_checksum(None)))),
                Err(_) => r.push(reason("AR2", "agent signature does not recover".into())),
            },
            Err(_) => r.push(reason("AR2", "agent signature is malformed".into())),
        }
        // AR3: merchant allowlist.
        if !self.policy.allowed_merchants.contains(&m.to) {
            r.push(reason("AR3", format!("merchant {} is not on the allowlist", m.to.to_checksum(None))));
        }
        // AR4: the price comes from Gorget, never from the agent. If the resource is under one of this merchant's
        // listed origins, Gorget fetches the merchant's own x402 402 response itself (live quote); otherwise it
        // uses the policy's price list. Any other URL is never fetched (SSRF guard).
        let origin_ok = self.policy.origins.get(&m.to).map(|os| os.iter().any(|o| url_under_origin(&resource, o))).unwrap_or(false);
        let price: Result<(U256, &str), String> = if origin_ok {
            self.live_quote(&resource, m.to).map(|p| (p, "the merchant's own 402 quote"))
        } else {
            match self.policy.prices.get(&(m.to, resource.clone())) {
                Some(p) => Ok((*p, "the listed price")),
                None => Err(format!("no listed price for \"{resource}\" at {}, and it is not under this merchant's allowed origins (not fetched)", m.to.to_checksum(None))),
            }
        };
        match price {
            Err(e) => r.push(reason("AR4", e)),
            Ok((p, src)) if p != m.value => r.push(reason("AR4", format!("value {} ≠ {src} {p} for \"{resource}\"", m.value))),
            _ => {}
        }
        let usd = token_to_micro_usd(m.value, &self.token_info);
        if usd > self.policy.max_per_payment_micro_usd {
            r.push(reason("AR4", format!("payment {} exceeds the per-payment cap {}", fmt_usd(usd), fmt_usd(self.policy.max_per_payment_micro_usd))));
        }
        // AR5: short validity window, already valid.
        let n = U256::from(now);
        if m.valid_after > n {
            r.push(reason("AR5", "validAfter is in the future".into()));
        }
        if m.valid_before <= n {
            r.push(reason("AR5", "validBefore has already passed".into()));
        } else if m.valid_before - n > U256::from(MAX_VALIDITY_SECONDS) {
            r.push(reason("AR5", format!("validity window {} s exceeds {MAX_VALIDITY_SECONDS} s", m.valid_before - n)));
        }
        // AR6: nonce never used on-chain and never co-signed before.
        if self.cosigned.contains(&m.nonce) || self.used_nonces.contains(&m.nonce) {
            r.push(reason("AR6", "this authorization nonce was already co-signed or used".into()));
        } else {
            match view(rpc, self.token, authorizationStateCall { authorizer: m.from, nonce: m.nonce }) {
                Ok(false) => {}
                Ok(true) => r.push(reason("AR6", "this authorization nonce is already used on-chain".into())),
                Err(e) => r.push(reason("AR6", format!("could not read authorizationState: {e}"))),
            }
        }
        // AR7 / AR8: executed + reserved.
        if history_ok {
            let spent: U256 = self.executed.iter().map(|(_, _, e)| e.micro_usd).fold(U256::ZERO, |a, b| a.saturating_add(b));
            let reserved = token_to_micro_usd(self.reserved_units(), &self.token_info);
            let total = spent.saturating_add(reserved).saturating_add(usd);
            if total > self.policy.daily_cap_micro_usd {
                r.push(reason("AR7", format!("executed {} + reserved {} + this {} exceeds the agent daily cap {}",
                    fmt_usd(spent), fmt_usd(reserved), fmt_usd(usd), fmt_usd(self.policy.daily_cap_micro_usd))));
            }
            let hour = self.executed.iter().filter(|(_, _, e)| e.timestamp + HOUR > now).count() as u64 + self.reservations.len() as u64;
            if hour >= self.policy.max_payments_per_hour {
                r.push(reason("AR8", format!("{hour} payments executed or reserved in the last hour; limit is {}", self.policy.max_payments_per_hour)));
            }
        }
        // AR9: the wallet can cover this plus every live reservation.
        match view(rpc, self.token, balanceOfCall(self.wallet)) {
            Ok(bal) => {
                let need = m.value.saturating_add(self.reserved_units());
                if bal < need {
                    r.push(reason("AR9", format!("wallet balance {bal} < this + reserved = {need} (token units)")));
                }
            }
            Err(e) => r.push(reason("AR9", format!("could not read the wallet balance: {e}"))),
        }
        if !r.is_empty() {
            return Ok(refuse(r, t0));
        }

        // AR10: dry-run the real transferWithAuthorization with both signatures (nothing is sent).
        let gorget_sig = self.signer.sign_hash_sync(&digest).map_err(|e| CosignError::Unavailable(format!("signing failed: {e}")))?;
        let gorget_bytes = gorget_sig.as_bytes();
        let mut combined = agent_sig.to_vec();
        combined.extend_from_slice(&gorget_bytes);
        let call = transferWithAuthorizationCall {
            from: m.from, to: m.to, value: m.value, validAfter: m.valid_after, validBefore: m.valid_before, nonce: m.nonce,
            signature: Bytes::from(combined.clone()),
        };
        if let Err(e) = eth::call(rpc, self.token, &call.abi_encode(), None) {
            return Ok(refuse(vec![reason("AR10", format!("dry run of transferWithAuthorization failed: {}", e.lines().next().unwrap_or("")))], t0));
        }

        // Reserve FIRST (on disk), then release the signature.
        let res = Reservation {
            nonce: m.nonce, to: m.to, value: m.value.to_string(), valid_before: m.valid_before.try_into().unwrap_or(u64::MAX),
            resource, cosigned_at: now,
        };
        self.reservations.push(res.clone());
        self.cosigned.insert(m.nonce);
        if let Err(e) = self.persist() {
            self.reservations.retain(|x| x.nonce != m.nonce);
            self.cosigned.remove(&m.nonce);
            return Ok(refuse(vec![reason("AR7", format!("could not save the reservation ({e}); not co-signing"))], t0));
        }
        Ok(json!({
            "decision": "cosign",
            "reasons": [],
            "digest": format!("{digest:#x}"),
            "gorgetSignature": format!("0x{}", alloy_primitives::hex::encode(gorget_bytes)),
            "signature": format!("0x{}", alloy_primitives::hex::encode(&combined)),
            "reservation": res,
            "latencyMs": { "total": (t0.elapsed().as_secs_f64() * 10_000.0).round() / 10.0 },
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::{address, b256};

    #[test]
    fn typehash_and_topic_match_cast_keccak() {
        assert_eq!(keccak256(TRANSFER_TYPE), b256!("7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267"));
        assert_eq!(keccak256("AuthorizationUsed(address,bytes32)"), TOPIC_AUTHORIZATION_USED);
    }

    #[test]
    fn x402_quote_parsing() {
        let token = address!("036CbD53842c5426634e7929541eC2318f3dCF7e");
        let merchant = address!("4444444444444444444444444444444444444444");
        let pr = |accepts: Value, version: u64| base64::engine::general_purpose::STANDARD.encode(json!({ "x402Version": version, "resource": { "url": "http://x/forecast" }, "accepts": accepts }).to_string());
        let offer = |net: &str, pay: Address, amount: &str| json!({ "scheme": "exact", "network": net, "amount": amount, "asset": token.to_checksum(None), "payTo": pay.to_checksum(None), "maxTimeoutSeconds": 120, "extra": { "name": "USDC", "version": "2" } });
        assert_eq!(quoted_amount(&pr(json!([offer("eip155:84532", merchant, "1000000")]), 2), token, merchant).unwrap(), U256::from(1_000_000));
        assert!(quoted_amount(&pr(json!([offer("eip155:8453", merchant, "1")]), 2), token, merchant).is_err(), "mainnet offer ignored");
        assert!(quoted_amount(&pr(json!([offer("eip155:84532", Address::ZERO, "1")]), 2), token, merchant).is_err(), "other payTo");
        assert!(quoted_amount(&pr(json!([offer("eip155:84532", merchant, "1")]), 1), token, merchant).is_err(), "v1 not accepted here");
        assert!(quoted_amount("%%%", token, merchant).is_err());
    }

    #[test]
    fn half_n_is_secp256k1_order_over_two() {
        let n = alloy_primitives::uint!(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141_U256);
        assert_eq!(HALF_N, n / U256::from(2));
    }

    #[test]
    fn gorget_signature_recovers_and_is_65_bytes_with_v_27_or_28() {
        let signer: PrivateKeySigner = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d".parse().unwrap();
        let m = Msg { from: address!("1111111111111111111111111111111111111111"), to: address!("2222222222222222222222222222222222222222"),
            value: U256::from(1_000_000), valid_after: U256::ZERO, valid_before: U256::from(100), nonce: B256::repeat_byte(7) };
        let d = transfer_digest(domain_separator("USDC", "2", 84532, address!("036CbD53842c5426634e7929541eC2318f3dCF7e")), &m);
        let s = signer.sign_hash_sync(&d).unwrap();
        let b = s.as_bytes();
        assert_eq!(b.len(), 65);
        assert!(b[64] == 27 || b[64] == 28, "v must be 27/28 for OpenZeppelin ECDSA");
        assert!(s.s() <= HALF_N, "alloy produces low-s signatures");
        assert_eq!(Signature::try_from(&b[..]).unwrap().recover_address_from_prehash(&d).unwrap(), signer.address());
    }
}
