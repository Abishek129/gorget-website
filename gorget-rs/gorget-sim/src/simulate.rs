//! The in-process simulator (spec A1, A4, A6, A8), a port of backend/src/simulate.ts.
//! Runs a proposed Safe transaction in revm on chain state pinned to a recent block and reports
//! exactly what it did. It makes NO decision. Nothing is ever sent to a chain.
//!
//! Per call (no Safe setting is overridden):
//!   1. freshness: re-pin when the Safe nonce changed or the pin is > `max_lag` blocks old (A8)
//!   2. a throw-away layer (`CacheDB<&RpcDb>`) on top of the pinned state
//!   3. baseline from storage; local safeTxHash must equal the Safe's own
//!   4. the guard's approver approves h; `threshold − 1` owners call approveHash(h)
//!   5. one owner executes with v=1 signatures sorted by owner address (A14), traced by our inspector
//!   6. analyse only that execution; the layer is dropped afterwards
//!
//! Anything unexpected → `ok: false` (callers must BLOCK).

use crate::db::{hex_u256, DbError, RpcDb};
use crate::rpc::Rpc;
use crate::safe::*;
use crate::tracer::CallTracer;
use alloy_primitives::{keccak256, Address, Bytes, B256, U256};
use alloy_sol_types::{sol, SolCall, SolError};
use revm::context::{BlockEnv, Context, TxEnv};
use revm::database::CacheDB;
use revm::database_interface::{DatabaseCommit, DatabaseRef};
use revm::primitives::hardfork::SpecId;
use revm::primitives::TxKind;
use revm::state::EvmState;
use revm::{ExecuteEvm, InspectEvm, MainBuilder, MainContext};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::time::Instant;

sol! {
    function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) external payable returns (bool);
    function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) external view returns (bytes32);
    function approveHash(bytes32 hashToApprove) external;
    function approve(bytes32 safeTxHash, uint64 expiry) external;
    function approver() external view returns (address);
    function maxTtl() external view returns (uint64);
}

// Event topics, from `cast keccak "<signature>"` (spec A2); re-checked in the unit tests.
pub const TOPIC_TRANSFER: B256 = alloy_primitives::b256!("ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef");
pub const TOPIC_APPROVAL: B256 = alloy_primitives::b256!("8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925");
pub const TOPIC_APPROVAL_FOR_ALL: B256 = alloy_primitives::b256!("17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31");
pub const TOPIC_EXECUTION_SUCCESS: B256 = alloy_primitives::b256!("442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e");
pub const TOPIC_EXECUTION_FAILURE: B256 = alloy_primitives::b256!("23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23");

// EIP-7825 (Osaka) transaction gas cap; Anvil runs Bpo1 (Osaka EVM). A Safe tx needing more fails → block.
const EXEC_GAS: u64 = 16_777_216;
const SETUP_GAS: u64 = 200_000;
const GUARD_ERRORS: [&str; 5] = ["NotApprover", "NotSafe", "NotApproved", "ApprovalExpired", "BadExpiry"];

type Layer<'a> = CacheDB<&'a RpcDb>;

struct Pin {
    db: RpcDb,
    block: u64,
    timestamp: u64,
    /// The pinned block's real base fee: the lowest gas price an executing tx could actually pay.
    base_fee: U256,
}

pub struct Simulator {
    url: String,
    guard: Address,
    real: Rpc,
    pin: Option<Pin>,
    pub max_lag_blocks: u64,
}

#[derive(Clone)]
struct Config {
    singleton: Address,
    owner_count: U256,
    threshold: U256,
    nonce: U256,
    guard: Address,
    fallback_handler: Address,
}
impl Config {
    fn json(&self) -> Value {
        json!({
            "singleton": cs(self.singleton), "ownerCount": self.owner_count.to_string(), "threshold": self.threshold.to_string(),
            "nonce": self.nonce.to_string(), "guard": cs(self.guard), "fallbackHandler": cs(self.fallback_handler),
        })
    }
}

fn cs(a: Address) -> String {
    a.to_checksum(None)
}
fn word(v: U256) -> String {
    format!("{v:#066x}")
}
fn ms(t: Instant) -> f64 {
    (t.elapsed().as_secs_f64() * 10_000.0).round() / 10.0
}

struct Timer {
    start: Instant,
    last: Instant,
    marks: Vec<(&'static str, f64)>,
}
impl Timer {
    fn new() -> Self {
        let n = Instant::now();
        Timer { start: n, last: n, marks: vec![] }
    }
    fn mark(&mut self, name: &'static str) {
        self.marks.push((name, ms(self.last)));
        self.last = Instant::now();
    }
    fn json(&self) -> Value {
        let mut m = serde_json::Map::new();
        for (k, v) in &self.marks {
            m.insert(k.to_string(), json!(v));
        }
        m.insert("total".into(), json!(ms(self.start)));
        Value::Object(m)
    }
}

fn read_config(db: &Layer, safe: Address) -> Result<Config, DbError> {
    let s = |slot: U256| db.storage_ref(safe, slot);
    Ok(Config {
        singleton: word_to_address(s(U256::from(SLOT_SINGLETON))?),
        owner_count: s(U256::from(SLOT_OWNER_COUNT))?,
        threshold: s(U256::from(SLOT_THRESHOLD))?,
        nonce: s(U256::from(SLOT_NONCE))?,
        guard: word_to_address(s(U256::from_be_bytes(GUARD_SLOT.0))?),
        fallback_handler: word_to_address(s(U256::from_be_bytes(FALLBACK_HANDLER_SLOT.0))?),
    })
}

/// Walk a Safe linked list (owners: slot 2, modules: slot 1) from the sentinel. Fails closed.
fn read_linked_list(db: &Layer, safe: Address, base: u64) -> Result<Vec<Address>, String> {
    let mut out = vec![];
    let mut cur = SENTINEL;
    for i in 0..=50 {
        let next = word_to_address(db.storage_ref(safe, mapping_slot_address(cur, base)).map_err(|e| e.0)?);
        if next == SENTINEL {
            return Ok(out);
        }
        if next == Address::ZERO {
            if i == 0 {
                return Ok(out);
            }
            return Err(format!("broken linked list at slot {base}: {} points to 0", cs(cur)));
        }
        if out.contains(&next) {
            return Err(format!("loop in linked list at slot {base}"));
        }
        out.push(next);
        cur = next;
    }
    Err(format!("linked list at slot {base} longer than 50"))
}

fn decode_revert(out: &Bytes) -> String {
    if out.len() >= 4 {
        let sel = &out[..4];
        if sel == [0x08, 0xc3, 0x79, 0xa0] {
            if let Ok(r) = alloy_sol_types::Revert::abi_decode(out) {
                return r.reason;
            }
        }
        if sel == [0x4e, 0x48, 0x7b, 0x71] {
            if let Ok(p) = alloy_sol_types::Panic::abi_decode(out) {
                return format!("Panic({})", p.code);
            }
        }
        for name in GUARD_ERRORS {
            if keccak256(format!("{name}()"))[..4] == *sel {
                return name.to_string();
            }
        }
        return format!("revert 0x{}", alloy_primitives::hex::encode(sel));
    }
    "execution reverted".into()
}

impl Simulator {
    pub fn new(url: &str, guard: Address) -> Self {
        Simulator { url: url.to_string(), guard, real: Rpc::new(url), pin: None, max_lag_blocks: 25 }
    }

    /// Block the state is pinned to (0 before the first simulation).
    pub fn pinned_block(&self) -> u64 {
        self.pin.as_ref().map(|p| p.block).unwrap_or(0)
    }

    /// Force a re-pin before the next simulation.
    pub fn mark_stale(&mut self) {
        self.pin = None;
    }

    /// Never panics or returns Err: every failure becomes `{"ok": false, "error": …}`.
    pub fn simulate(&mut self, safe: Address, tx: &SafeTx) -> Value {
        let mut t = Timer::new();
        let r = self.run(safe, tx, &mut t);
        let timings = t.json();
        match r {
            Ok(mut v) => {
                v["timingsMs"] = timings;
                v
            }
            Err(e) => json!({ "ok": false, "error": e, "timingsMs": timings }),
        }
    }

    fn ensure_fresh(&mut self, safe: Address) -> Result<bool, String> {
        let r = self
            .real
            .batch(&[
                ("eth_blockNumber", json!([])),
                ("eth_getStorageAt", json!([format!("{safe:#x}"), format!("{:#066x}", SLOT_NONCE), "latest"])),
            ])
            .map_err(|e| e.0)?;
        let latest: u64 = hex_u256(&r[0]).map_err(|e| e.0)?.try_into().map_err(|_| "block number too large")?;
        let real_nonce = hex_u256(&r[1]).map_err(|e| e.0)?;
        if let Some(p) = &self.pin {
            let pinned_nonce = p.db.storage_ref(safe, U256::from(SLOT_NONCE)).map_err(|e| e.0)?;
            if pinned_nonce == real_nonce && latest.saturating_sub(p.block) <= self.max_lag_blocks {
                return Ok(false);
            }
        }
        let b = self.real.call("eth_getBlockByNumber", json!([format!("0x{latest:x}"), false])).map_err(|e| e.0)?;
        let timestamp: u64 = hex_u256(&b["timestamp"]).map_err(|e| e.0)?.try_into().map_err(|_| "bad timestamp")?;
        let base_fee = if b["baseFeePerGas"].is_null() { U256::ZERO } else { hex_u256(&b["baseFeePerGas"]).map_err(|e| e.0)? };
        let db = RpcDb::new(&self.url, latest);
        let pinned_nonce = db.storage_ref(safe, U256::from(SLOT_NONCE)).map_err(|e| e.0)?;
        if pinned_nonce != real_nonce {
            return Err(format!("fork reset failed: sim nonce {pinned_nonce} ≠ real nonce {real_nonce}"));
        }
        self.pin = Some(Pin { db, block: latest, timestamp, base_fee });
        Ok(true)
    }

    fn run(&mut self, safe: Address, tx: &SafeTx, t: &mut Timer) -> Result<Value, String> {
        let fork_was_reset = self.ensure_fresh(safe)?;
        t.mark("freshness");
        let guard_cfg = self.guard;
        let pin = self.pin.as_ref().ok_or("no pinned state")?;
        let requests_at_start = pin.db.requests.get();
        let mut layer: Layer = CacheDB::new(&pin.db);
        let block = BlockEnv {
            number: U256::from(pin.block + 1),
            timestamp: U256::from(pin.timestamp + 1),
            gas_limit: 100_000_000,
            basefee: 0,
            prevrandao: Some(B256::ZERO),
            ..Default::default()
        };
        let now = pin.timestamp + 1;
        let base_fee = pin.base_fee;

        // --- baseline, straight from storage (A6)
        let info = layer.basic_ref(safe).map_err(|e| e.0)?.ok_or("Safe has no code on the fork")?;
        if info.code.as_ref().map(|c| c.is_empty()).unwrap_or(true) {
            return Err("Safe has no code on the fork".into());
        }
        let before = read_config(&layer, safe).map_err(|e| e.0)?;
        if before.guard != guard_cfg && before.guard != Address::ZERO {
            return Err(format!("unexpected guard on Safe: {}", cs(before.guard)));
        }
        if tx.nonce != before.nonce {
            return Err(format!("tx nonce {} ≠ Safe nonce {}", tx.nonce, before.nonce));
        }
        let owners = read_linked_list(&layer, safe, SLOT_OWNERS)?;
        let modules = read_linked_list(&layer, safe, SLOT_MODULES)?;
        if U256::from(owners.len()) != before.owner_count {
            return Err("owner list length ≠ ownerCount".into());
        }
        let threshold: usize = before.threshold.try_into().map_err(|_| "bad threshold")?;
        if threshold < 1 || threshold > owners.len() {
            return Err(format!("bad threshold {threshold}"));
        }
        if tx.operation > 1 {
            return Err(format!("invalid operation {}", tx.operation));
        }
        let h = safe_tx_hash(safe, tx);
        let h_chain_out = view(&mut layer, &block, Address::ZERO, safe, getTransactionHashCall {
            to: tx.to, value: tx.value, data: tx.data.clone(), operation: tx.operation, safeTxGas: tx.safe_tx_gas,
            baseGas: tx.base_gas, gasPrice: tx.gas_price, gasToken: tx.gas_token, refundReceiver: tx.refund_receiver, _nonce: tx.nonce,
        }.abi_encode())?;
        let h_chain = getTransactionHashCall::abi_decode_returns(&h_chain_out).map_err(|e| e.to_string())?;
        if h_chain != h {
            return Err(format!("safeTxHash mismatch: local {h} ≠ Safe {h_chain}"));
        }
        let safe_eth_before = info.balance;
        t.mark("baseline");

        // --- approvals on the throw-away layer only (the real guard runs during the simulation)
        if before.guard != Address::ZERO {
            let g = before.guard;
            let approver_addr = approverCall::abi_decode_returns(&view(&mut layer, &block, Address::ZERO, g, approverCall {}.abi_encode())?)
                .map_err(|e| e.to_string())?;
            let max_ttl = maxTtlCall::abi_decode_returns(&view(&mut layer, &block, Address::ZERO, g, maxTtlCall {}.abi_encode())?)
                .map_err(|e| e.to_string())?;
            let ttl = max_ttl.min(60);
            let ok = commit_tx(&mut layer, &block, approver_addr, g, approveCall { safeTxHash: h, expiry: now + ttl }.abi_encode())?;
            if !ok {
                return Err("sim: guard.approve failed".into());
            }
        }
        let mut sorted = owners.clone();
        sorted.sort();
        let signers: Vec<Address> = sorted.into_iter().take(threshold).collect();
        let executor = signers[0];
        for s in &signers[1..] {
            if !commit_tx(&mut layer, &block, *s, safe, approveHashCall { hashToApprove: h }.abi_encode())? {
                return Err(format!("sim: approveHash by {} failed", cs(*s)));
            }
        }
        let mut sigs = Vec::with_capacity(65 * signers.len());
        for s in &signers {
            sigs.extend_from_slice(B256::left_padding_from(s.as_slice()).as_slice());
            sigs.extend_from_slice(&[0u8; 32]);
            sigs.push(1);
        }
        t.mark("setup");

        // --- execute, traced by our inspector
        let exec_data = execTransactionCall {
            to: tx.to, value: tx.value, data: tx.data.clone(), operation: tx.operation, safeTxGas: tx.safe_tx_gas,
            baseGas: tx.base_gas, gasPrice: tx.gas_price, gasToken: tx.gas_token, refundReceiver: tx.refund_receiver,
            signatures: Bytes::from(sigs),
        }.abi_encode();
        let mut tracer = CallTracer::default();
        let (result, state): (_, EvmState) = {
            let mut evm = Context::mainnet()
                .with_db(&mut layer)
                .modify_cfg_chained(|c| {
                    c.spec = SpecId::OSAKA;
                    c.chain_id = CHAIN_ID;
                    c.disable_nonce_check = true;
                    c.disable_balance_check = true; // the executor's own gas money is irrelevant to the Safe
                })
                .with_block(block.clone())
                .build_mainnet_with_inspector(&mut tracer);
            // Safe.sol handlePayment pays ETH refunds at min(gasPrice, tx.gasprice). A real executing tx pays at
            // least the block's base fee, and the submitter may choose more, so the worst case for the Safe is
            // tx.gasprice = max(Safe tx gasPrice, base fee). Same rule as the TS simulator.
            let mut env = tx_env(executor, safe, exec_data, EXEC_GAS);
            let gp = if tx.gas_price > base_fee { tx.gas_price } else { base_fee };
            env.gas_price = if gp > U256::from(u128::MAX) { u128::MAX } else { gp.to::<u128>() };
            let r = evm.inspect_tx(env).map_err(|e| format!("evm: {e:?}"))?;
            (r.result, r.state)
        };
        t.mark("execute");

        // --- analyse
        let mut unsupported: Vec<String> = vec![];
        if !tracer.balanced() {
            unsupported.push("call trace incomplete".into());
        }
        let (mut eth_out, mut eth_in) = (vec![], vec![]);
        let (mut traced_out, mut traced_in) = (U256::ZERO, U256::ZERO);
        for (i, f) in tracer.frames.iter().enumerate() {
            if f.value.is_zero() || f.kind == "DELEGATECALL" || f.kind == "STATICCALL" || tracer.effectively_reverted(i) {
                continue;
            }
            if f.kind == "CALLCODE" {
                unsupported.push("CALLCODE with value".into());
            }
            let m = json!({ "from": cs(f.from), "to": cs(f.to), "value": f.value.to_string(), "callType": f.kind });
            if f.from == safe {
                eth_out.push(m.clone());
                traced_out += f.value;
            }
            if f.to == safe {
                eth_in.push(m);
                traced_in += f.value;
            }
        }

        let success = result.is_success();
        let logs: &[alloy_primitives::Log] = if success { result.logs() } else { &[] };
        let (mut transfers, mut approvals) = (vec![], vec![]);
        let (mut executed, mut inner_failed) = (false, false);
        let topic_addr = |t: &B256| Address::from_word(*t);
        for log in logs {
            let topics = log.data.topics();
            let token = log.address;
            let Some(t0) = topics.first() else { continue };
            let data = &log.data.data;
            if *t0 == TOPIC_TRANSFER {
                if topics.len() == 3 {
                    transfers.push(json!({ "token": cs(token), "from": cs(topic_addr(&topics[1])), "to": cs(topic_addr(&topics[2])), "value": U256::from_be_slice(data).to_string(), "standard": "erc20" }));
                } else if topics.len() == 4 {
                    transfers.push(json!({ "token": cs(token), "from": cs(topic_addr(&topics[1])), "to": cs(topic_addr(&topics[2])), "value": U256::from_be_bytes(topics[3].0).to_string(), "standard": "erc721" }));
                } else {
                    unsupported.push(format!("unrecognised Transfer log from {}", cs(token)));
                }
            } else if *t0 == TOPIC_APPROVAL {
                if topics.len() < 2 || topic_addr(&topics[1]) != safe {
                    continue;
                }
                let value = match topics.len() {
                    4 => Some(U256::from_be_bytes(topics[3].0)),
                    3 => Some(U256::from_be_slice(data)),
                    _ => None,
                };
                match value {
                    Some(v) => approvals.push(json!({ "kind": "approval", "token": cs(token), "owner": cs(safe), "spender": cs(topic_addr(&topics[2])), "value": v.to_string() })),
                    None => unsupported.push(format!("unrecognised Approval log from {}", cs(token))),
                }
            } else if *t0 == TOPIC_APPROVAL_FOR_ALL {
                if topics.len() >= 3 && topic_addr(&topics[1]) == safe {
                    approvals.push(json!({ "kind": "approvalForAll", "token": cs(token), "owner": cs(safe), "spender": cs(topic_addr(&topics[2])), "approved": !U256::from_be_slice(data).is_zero() }));
                }
            } else if token == safe && *t0 == TOPIC_EXECUTION_SUCCESS && topics.get(1) == Some(&h) {
                executed = true;
            } else if token == safe && *t0 == TOPIC_EXECUTION_FAILURE && topics.get(1) == Some(&h) {
                inner_failed = true;
            }
        }
        executed = executed && success;
        let revert_reason: Value = if !success {
            json!(result.output().map(decode_revert).unwrap_or_else(|| "execution halted".into()))
        } else if inner_failed {
            json!("inner call failed (ExecutionFailure)")
        } else if !executed {
            json!("no ExecutionSuccess event")
        } else {
            Value::Null
        };

        // Storage diff straight from revm's state changes for this execution only.
        let gas_used = result.gas().tx_gas_used();
        let mut code_changes: BTreeSet<Address> = BTreeSet::new();
        let mut changes: Vec<(Address, U256, U256, U256)> = vec![];
        for (addr, acct) in state.iter() {
            if acct.is_created() || acct.is_selfdestructed() {
                code_changes.insert(*addr);
            }
            for (slot, s) in acct.storage.iter() {
                if s.is_changed() {
                    changes.push((*addr, *slot, s.original_value, s.present_value));
                }
            }
        }
        layer.commit(state);
        let after = read_config(&layer, safe).map_err(|e| e.0)?;
        let owners_after = read_linked_list(&layer, safe, SLOT_OWNERS).unwrap_or_default();
        let modules_after = read_linked_list(&layer, safe, SLOT_MODULES).unwrap_or_default();
        let mut all_owners = owners.clone();
        all_owners.extend(owners_after.iter().filter(|o| !owners.contains(o)));
        let mut all_modules = modules.clone();
        all_modules.extend(modules_after.iter().filter(|m| !modules.contains(m)));
        let labels = safe_slot_labels(&all_owners, &all_modules);
        let approval_slot = mapping_slot_b256(h, GUARD_APPROVALS_SLOT);
        changes.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)));
        let storage_changes: Vec<Value> = changes
            .iter()
            .map(|(addr, slot, b, a)| {
                let label = if *addr == safe {
                    labels.get(slot).cloned()
                } else if *addr == before.guard && before.guard != Address::ZERO {
                    if *slot == approval_slot {
                        Some("approvals[thisTx]".to_string())
                    } else if *slot == U256::from(GUARD_REMOVAL_READY_AT_SLOT) {
                        Some("removalReadyAt".to_string())
                    } else {
                        None
                    }
                } else {
                    None
                };
                json!({ "address": cs(*addr), "slot": word(*slot), "before": word(*b), "after": word(*a), "label": label })
            })
            .collect();

        let safe_eth_after = layer.basic_ref(safe).map_err(|e| e.0)?.map(|i| i.balance).unwrap_or_default();
        let delta_neg = safe_eth_after < safe_eth_before;
        let delta_abs = if delta_neg { safe_eth_before - safe_eth_after } else { safe_eth_after - safe_eth_before };
        let traced_neg = traced_out > traced_in;
        let traced_abs = if traced_neg { traced_out - traced_in } else { traced_in - traced_out };
        let signed = |neg: bool, v: U256| if neg && !v.is_zero() { format!("-{v}") } else { v.to_string() };
        if (delta_neg, delta_abs) != (traced_neg, traced_abs) && !(delta_abs.is_zero() && traced_abs.is_zero()) {
            unsupported.push(format!("Safe ETH change {} ≠ traced transfers {}", signed(delta_neg, delta_abs), signed(traced_neg, traced_abs)));
        }
        t.mark("analyse");

        Ok(json!({
            "ok": true,
            "safeTxHash": format!("{h}"),
            "forkBlock": pin.block.to_string(),
            "forkWasReset": fork_was_reset,
            "executed": executed,
            "revertReason": revert_reason,
            "ethOut": eth_out,
            "ethIn": eth_in,
            "safeEthDelta": signed(delta_neg, delta_abs),
            "tokenTransfers": transfers,
            "approvals": approvals,
            "storageChanges": storage_changes,
            "codeChanges": code_changes.iter().map(|a| cs(*a)).collect::<Vec<_>>(),
            "configBefore": before.json(),
            "configAfter": after.json(),
            "owners": owners.iter().map(|a| cs(*a)).collect::<Vec<_>>(),
            "modules": modules.iter().map(|a| cs(*a)).collect::<Vec<_>>(),
            "unsupported": unsupported,
            "gasUsed": gas_used.to_string(),
            "rpcRequests": pin.db.requests.get() - requests_at_start, // state reads that had to go to the network
        }))
    }
}

fn tx_env(caller: Address, to: Address, data: Vec<u8>, gas: u64) -> TxEnv {
    TxEnv {
        caller,
        gas_limit: gas,
        gas_price: 0,
        kind: TxKind::Call(to),
        value: U256::ZERO,
        data: Bytes::from(data),
        nonce: 0,
        chain_id: Some(CHAIN_ID),
        ..Default::default()
    }
}

/// Read-only call on the layer (like eth_call): executes, returns output, commits nothing.
fn view(layer: &mut Layer, block: &BlockEnv, from: Address, to: Address, data: Vec<u8>) -> Result<Bytes, String> {
    let mut evm = Context::mainnet()
        .with_db(&mut *layer)
        .modify_cfg_chained(|c| {
            c.spec = SpecId::OSAKA;
            c.chain_id = CHAIN_ID;
            c.disable_nonce_check = true;
        })
        .with_block(block.clone())
        .build_mainnet();
    let r = evm.transact(tx_env(from, to, data, 5_000_000)).map_err(|e| format!("evm: {e:?}"))?;
    if !r.result.is_success() {
        return Err(format!("view call to {} failed", cs(to)));
    }
    Ok(r.result.output().cloned().unwrap_or_default())
}

/// Execute a setup transaction on the layer and keep its effects. Returns success.
fn commit_tx(layer: &mut Layer, block: &BlockEnv, from: Address, to: Address, data: Vec<u8>) -> Result<bool, String> {
    let (ok, state) = {
        let mut evm = Context::mainnet()
            .with_db(&mut *layer)
            .modify_cfg_chained(|c| {
                c.spec = SpecId::OSAKA;
                c.chain_id = CHAIN_ID;
                c.disable_nonce_check = true;
            })
            .with_block(block.clone())
            .build_mainnet();
        let r = evm.transact(tx_env(from, to, data, SETUP_GAS)).map_err(|e| format!("evm: {e:?}"))?;
        (r.result.is_success(), r.state)
    };
    if ok {
        layer.commit(state);
    }
    Ok(ok)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn topics_match_cast_keccak() {
        assert_eq!(keccak256("Transfer(address,address,uint256)"), TOPIC_TRANSFER);
        assert_eq!(keccak256("Approval(address,address,uint256)"), TOPIC_APPROVAL);
        assert_eq!(keccak256("ApprovalForAll(address,address,bool)"), TOPIC_APPROVAL_FOR_ALL);
        assert_eq!(keccak256("ExecutionSuccess(bytes32,uint256)"), TOPIC_EXECUTION_SUCCESS);
        assert_eq!(keccak256("ExecutionFailure(bytes32,uint256)"), TOPIC_EXECUTION_FAILURE);
    }
    #[test]
    fn revert_decoding() {
        let gs013 = alloy_sol_types::Revert::from("GS013").abi_encode();
        assert_eq!(decode_revert(&Bytes::from(gs013)), "GS013");
        let not_approved = keccak256("NotApproved()")[..4].to_vec();
        assert_eq!(decode_revert(&Bytes::from(not_approved)), "NotApproved");
        assert_eq!(decode_revert(&Bytes::from(vec![1, 2, 3, 4])), "revert 0x01020304");
    }
}
