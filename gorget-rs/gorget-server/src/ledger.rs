//! Spending history (spec A7), port of backend/src/ledger.ts. Rebuilt from the REAL chain:
//! ExecutionSuccess AND ExecutionFailure events; actual outflow per execution (tokens from receipt
//! logs, ETH from a call trace of the real tx). Anything that can't be priced → Err → callers block.
//! Time is chain time (block timestamps).
use crate::config::EthOutflowSource;
use crate::eth::{self, tag, R};
use crate::history_cache::{self, Binding, Cache};
use crate::policy::{token_to_micro_usd, wei_to_micro_usd, Policy};
use crate::rules::LedgerSummary;
use alloy_primitives::{Address, B256, U256};
use gorget_sim::rpc::Rpc;
use gorget_sim::simulate::{TOPIC_EXECUTION_FAILURE, TOPIC_EXECUTION_SUCCESS, TOPIC_TRANSFER};
use serde_json::{json, Value};
use std::collections::HashMap;

alloy_sol_types::sol! {
    /// SafeL2 v1.4.1 (`SafeL2.sol` lines 13–27); none of its fields are indexed.
    event SafeMultiSigTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures, bytes additionalInfo);
}
/// `cast keccak "SafeMultiSigTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes,bytes)"`
const TOPIC_SAFE_MULTISIG_TX: B256 = alloy_primitives::b256!("66753cd2356569ee081232e3be8909b950e0a76c1f8460c3a5e3c2be32b11bed");

const DAY: u64 = 86_400;
const HOUR: u64 = 3_600;

/// Step 28: log ranges read per turn while holding Gorget's lock (public RPC: ~0.3 s each → a few seconds).
pub const CHUNKS_PER_TURN: u64 = 10;
pub const CATCHING_UP: &str = "catching up on history";
pub fn catching_up(blocks_left: u64) -> String {
    format!("{CATCHING_UP}: {blocks_left} blocks to go; blocked until up to date")
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub safe_tx_hash: B256,
    pub tx_hash: B256,
    pub block: u64,
    pub timestamp: u64,
    pub success: bool,
    pub outflow_micro_usd: U256,
}

pub struct Ledger {
    safe: Address,
    policy: Policy,
    start_block: u64,
    chunk: u64,
    eth_source: EthOutflowSource,
    entries: HashMap<B256, Entry>,
    next_block: Option<u64>,
    latest_timestamp: u64,
    pub last_synced_block: Option<u64>,
    /// Optional on-disk cache (Step 26): file + what it must belong to; last block saved.
    cache: Option<(String, Binding)>,
    saved_block: Option<u64>,
}

fn topic_addr(t: &Value) -> R<Address> {
    Ok(Address::from_word(eth::b256(t)?))
}

impl Ledger {
    /// `start_block`: at or before the Safe's deployment (LEDGER_START_BLOCK); proven in `init`.
    pub fn new(safe: Address, policy: Policy, start_block: u64, chunk: u64, eth_source: EthOutflowSource) -> Self {
        Ledger { safe, policy, start_block, chunk: chunk.max(1), eth_source, entries: HashMap::new(), next_block: None, latest_timestamp: 0, last_synced_block: None, cache: None, saved_block: None }
    }

    /// Use (and keep up to date) an on-disk cache of the 24 h history. See history_cache.rs.
    pub fn with_cache(mut self, file: String, binding: Binding) -> Self {
        self.cache = Some((file, binding));
        self
    }

    /// Prove start_block is not after the Safe's deployment, then do the first sync. Err → refuse to start.
    pub fn init(&mut self, rpc: &Rpc) -> R<()> {
        if self.start_block > 0 {
            let code = rpc
                .call("eth_getCode", json!([format!("{:#x}", self.safe), tag(self.start_block - 1)]))
                .map_err(|e| e.0)?;
            if code.as_str().map(|c| c != "0x").unwrap_or(true) {
                return Err(format!("LEDGER_START_BLOCK {} is after the Safe was deployed", self.start_block));
            }
        }
        if let Some((file, binding)) = self.cache.clone() {
            let (latest, ts, _) = eth::block(rpc, json!("latest"))?;
            let window = self.first_block_of_window(rpc, latest, ts)?;
            match history_cache::load::<Entry>(&file, &binding, rpc, latest, window) {
                Ok(c) => {
                    eprintln!("ledger: resuming from saved history (read up to block {}, {} entries); reading only newer blocks", c.synced_block, c.entries.len());
                    for e in c.entries {
                        self.entries.insert(e.tx_hash, e);
                    }
                    self.next_block = Some(c.synced_block + 1);
                }
                Err(why) => {
                    eprintln!("ledger: saved history not used ({why}); reading the full 24 h");
                    self.next_block = Some(window);
                }
            }
        }
        self.sync(rpc)
    }

    /// Bring the history up to the latest block. Err on any problem.
    pub fn sync(&mut self, rpc: &Rpc) -> R<()> {
        self.sync_bounded(rpc, u64::MAX)
    }

    /// Like `sync`, but reads at most `max_chunks` log ranges (Step 28), so the caller holds Gorget's lock for
    /// seconds, never minutes. If more is left: progress is kept and Err("catching up …") is returned, so a
    /// decision made now fails closed; the background keeper (main.rs) continues where this stopped.
    pub fn sync_bounded(&mut self, rpc: &Rpc, max_chunks: u64) -> R<()> {
        let (latest, ts, latest_block) = eth::block(rpc, json!("latest"))?;
        self.latest_timestamp = ts;
        if self.next_block.is_none() {
            self.next_block = Some(self.first_block_of_window(rpc, latest, ts)?);
        }
        let mut from = self.next_block.unwrap_or(latest + 1);
        let mut chunks = 0u64;
        while from <= latest {
            if chunks == max_chunks {
                return Err(catching_up(latest + 1 - from));
            }
            chunks += 1;
            let to = (from + self.chunk - 1).min(latest);
            let logs = rpc
                .call("eth_getLogs", json!([{
                    "address": format!("{:#x}", self.safe), "fromBlock": tag(from), "toBlock": tag(to),
                    "topics": [[format!("{TOPIC_EXECUTION_SUCCESS:#x}"), format!("{TOPIC_EXECUTION_FAILURE:#x}")]],
                }]))
                .map_err(|e| e.0)?;
            for log in logs.as_array().ok_or("eth_getLogs: not an array")? {
                self.record(rpc, log)?;
            }
            from = to + 1;
            self.next_block = Some(from);
        }
        self.last_synced_block = Some(latest);
        let now = self.latest_timestamp;
        self.entries.retain(|_, e| e.timestamp + DAY >= now);
        self.save_cache(latest, ts, &latest_block);
        Ok(())
    }

    /// Save after a complete sync. A failure is only logged: the cache is a speed-up, never a source of truth.
    fn save_cache(&mut self, latest: u64, ts: u64, latest_block: &Value) {
        let Some((file, binding)) = &self.cache else { return };
        if self.saved_block == Some(latest) {
            return;
        }
        let r = eth::b256(&latest_block["hash"]).and_then(|hash| {
            let mut entries: Vec<Entry> = self.entries.values().cloned().collect();
            entries.sort_by_key(|e| e.block);
            history_cache::save(file, &Cache { binding: binding.clone(), synced_block: latest, synced_block_hash: hash, synced_timestamp: ts, entries })
        });
        match r {
            Ok(()) => self.saved_block = Some(latest),
            Err(e) => eprintln!("ledger: could not save history cache ({e}); continuing without it"),
        }
    }

    pub fn summary(&self) -> LedgerSummary {
        let (mut spent, mut count) = (U256::ZERO, 0u64);
        for e in self.entries.values() {
            if e.timestamp + DAY > self.latest_timestamp {
                spent = spent.saturating_add(e.outflow_micro_usd);
            }
            if e.timestamp + HOUR > self.latest_timestamp {
                count += 1;
            }
        }
        LedgerSummary { spent_24h_micro_usd: spent, tx_count_last_hour: count }
    }

    pub fn recent(&self) -> Vec<Entry> {
        let mut v: Vec<Entry> = self.entries.values().cloned().collect();
        v.sort_by(|a, b| b.block.cmp(&a.block));
        v
    }

    /// First block of the last 24 h, never before start_block. Reads block HEADERS only.
    fn first_block_of_window(&self, rpc: &Rpc, latest: u64, now: u64) -> R<u64> {
        let cutoff = now.saturating_sub(DAY);
        let (mut lo, mut hi) = (self.start_block, latest);
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let (_, ts, _) = eth::block(rpc, json!(tag(mid)))?;
            if ts >= cutoff { hi = mid } else { lo = mid + 1 }
        }
        Ok(lo)
    }

    fn record(&mut self, rpc: &Rpc, log: &Value) -> R<()> {
        let tx_hash = eth::b256(&log["transactionHash"])?;
        if self.entries.contains_key(&tx_hash) {
            return Err(format!("more than one Safe execution in tx {tx_hash:#x} (not supported)"));
        }
        let topics = log["topics"].as_array().ok_or("log without topics")?;
        let success = eth::b256(topics.first().ok_or("log without topics")?)? == TOPIC_EXECUTION_SUCCESS;
        let safe_tx_hash = eth::b256(topics.get(1).ok_or("Safe event without txHash")?)?;
        let h = format!("{tx_hash:#x}");
        let (receipt, trace) = match self.eth_source {
            EthOutflowSource::Trace => {
                let r = rpc
                    .batch(&[
                        ("eth_getTransactionReceipt", json!([h])),
                        ("debug_traceTransaction", json!([h, { "tracer": "callTracer" }])),
                    ])
                    .map_err(|e| e.0)?;
                (r[0].clone(), Some(r[1].clone()))
            }
            EthOutflowSource::SafeEvent => (rpc.call("eth_getTransactionReceipt", json!([h])).map_err(|e| e.0)?, None),
        };
        let receipt = &receipt;
        let receipt_logs = receipt["logs"].as_array().ok_or("receipt without logs")?;
        let safe_execs = receipt_logs
            .iter()
            .filter(|l| {
                eth::addr(&l["address"]).ok() == Some(self.safe)
                    && l["topics"].get(0).and_then(|t| eth::b256(t).ok()).map(|t| t == TOPIC_EXECUTION_SUCCESS || t == TOPIC_EXECUTION_FAILURE).unwrap_or(false)
            })
            .count();
        if safe_execs != 1 {
            return Err(format!("more than one Safe execution in tx {h} (not supported)"));
        }
        let mut outflow = U256::ZERO;
        for l in receipt_logs {
            let t = l["topics"].as_array().ok_or("log without topics")?;
            if t.first().and_then(|x| eth::b256(x).ok()) != Some(TOPIC_TRANSFER) || t.len() < 3 {
                continue;
            }
            let (from, to) = (topic_addr(&t[1])?, topic_addr(&t[2])?);
            if from != self.safe || to == self.safe {
                continue;
            }
            let token = eth::addr(&l["address"])?;
            let info = match (t.len(), self.policy.tokens.get(&token)) {
                (3, Some(i)) => i,
                _ => return Err(format!("unpriceable outflow of {} in tx {h}", token.to_checksum(None))),
            };
            outflow = outflow.saturating_add(token_to_micro_usd(eth::u256(&l["data"])?, info));
        }
        outflow = outflow.saturating_add(match &trace {
            Some(t) => self.eth_out(t, false)?,
            None => self.eth_out_from_safe_event(receipt_logs, &h)?,
        });
        let block = eth::u64v(&log["blockNumber"])?;
        let (_, timestamp, _) = eth::block(rpc, json!(tag(block)))?;
        self.entries.insert(tx_hash, Entry { safe_tx_hash, tx_hash, block, timestamp, success, outflow_micro_usd: outflow });
        Ok(())
    }

    /// ETH leaving the Safe, read from SafeL2's own SafeMultiSigTransaction event (no trace needed). Exact ONLY
    /// together with policy rule R12 (ETH only as the top-level value of a plain CALL), which startup enforces.
    fn eth_out_from_safe_event(&self, logs: &[Value], h: &str) -> R<U256> {
        use alloy_sol_types::SolEvent;
        let mine: Vec<&Value> = logs.iter().filter(|l| {
            eth::addr(&l["address"]).ok() == Some(self.safe)
                && l["topics"].get(0).and_then(|t| eth::b256(t).ok()) == Some(TOPIC_SAFE_MULTISIG_TX)
        }).collect();
        if mine.len() != 1 {
            return Err(format!("expected one SafeMultiSigTransaction event in tx {h}, found {}", mine.len()));
        }
        let data = eth::bytes(&mine[0]["data"])?;
        let ev = SafeMultiSigTransaction::abi_decode_data(&data).map_err(|e| format!("bad SafeMultiSigTransaction event in tx {h}: {e}"))?;
        let (to, value, operation) = (ev.0, ev.1, ev.3);
        if operation == 0 && to != self.safe && !value.is_zero() {
            Ok(wei_to_micro_usd(value, &self.policy))
        } else {
            Ok(U256::ZERO)
        }
    }

    /// ETH leaving the Safe in a callTracer tree (reverted frames and their children don't count).
    fn eth_out(&self, f: &Value, reverted: bool) -> R<U256> {
        let rev = reverted || f.get("error").is_some();
        let kind = f["type"].as_str().unwrap_or("").to_uppercase();
        let value = if f["value"].is_null() { U256::ZERO } else { eth::u256(&f["value"])? };
        let mut sum = U256::ZERO;
        if !rev && !value.is_zero() && kind != "DELEGATECALL" && kind != "STATICCALL" {
            let from = eth::addr(&f["from"])?;
            let to = if f["to"].is_null() { Address::ZERO } else { eth::addr(&f["to"])? };
            if from == self.safe && to != self.safe {
                sum = wei_to_micro_usd(value, &self.policy);
            }
        }
        if let Some(calls) = f["calls"].as_array() {
            for c in calls {
                sum = sum.saturating_add(self.eth_out(c, rev)?);
            }
        }
        Ok(sum)
    }
}
