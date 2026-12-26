//! Chain state PINNED to one block, read lazily over JSON-RPC and cached in memory.
//! Implements revm's `DatabaseRef`, so per-request throw-away layers (`CacheDB<&RpcDb>`) can sit on
//! top of it. The pinned data is never modified: simulations write only into their own layer.

use crate::rpc::{Rpc, RpcError};
use alloy_primitives::{keccak256, Address, Bytes, B256, U256};
use revm::bytecode::Bytecode;
use revm::database_interface::{DBErrorMarker, DatabaseRef};
use revm::primitives::{StorageKey, StorageValue, KECCAK_EMPTY};
use revm::state::AccountInfo;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone)]
pub struct DbError(pub String);
impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}
impl std::error::Error for DbError {}
impl DBErrorMarker for DbError {}
impl From<RpcError> for DbError {
    fn from(e: RpcError) -> Self {
        DbError(e.to_string())
    }
}

pub fn hex_u256(v: &Value) -> Result<U256, DbError> {
    let s = v.as_str().ok_or_else(|| DbError(format!("expected hex string, got {v}")))?;
    U256::from_str_radix(s.trim_start_matches("0x"), 16).map_err(|e| DbError(format!("bad hex {s}: {e}")))
}
pub fn hex_bytes(v: &Value) -> Result<Bytes, DbError> {
    let s = v.as_str().ok_or_else(|| DbError(format!("expected hex string, got {v}")))?;
    let raw = s.trim_start_matches("0x");
    let mut out = Vec::with_capacity(raw.len() / 2);
    for i in (0..raw.len()).step_by(2) {
        out.push(u8::from_str_radix(&raw[i..i + 2], 16).map_err(|e| DbError(format!("bad hex: {e}")))?);
    }
    Ok(Bytes::from(out))
}

pub struct RpcDb {
    rpc: Rpc,
    pub block: u64,
    block_tag: String,
    accounts: RefCell<HashMap<Address, Option<AccountInfo>>>,
    storage: RefCell<HashMap<(Address, U256), U256>>,
    code: RefCell<HashMap<B256, Bytecode>>,
    hashes: RefCell<HashMap<u64, B256>>,
    /// Number of JSON-RPC requests made (for timing reports).
    pub requests: Cell<u64>,
    /// Step 32: code of addresses seen in earlier snapshots. Deployed code cannot change (EIP-6780: SELFDESTRUCT no
    /// longer removes code, except for a contract created in the same transaction, which never had persisted code),
    /// so only balance and nonce are re-read. Only non-empty code is remembered: an empty address may get code later.
    known_code: HashMap<Address, Bytecode>,
    /// Step 33: accounts and slots actually ASKED FOR (by the EVM or the simulator) since the last `take_used`,
    /// as opposed to merely prefetched. Only these feed the next warm list, so it stays the real working set.
    used_accounts: RefCell<HashSet<Address>>,
    used_slots: RefCell<HashSet<(Address, U256)>>,
}

impl RpcDb {
    pub fn new(url: &str, block: u64) -> Self {
        RpcDb {
            rpc: Rpc::new(url),
            block,
            block_tag: format!("0x{block:x}"),
            accounts: RefCell::new(HashMap::new()),
            storage: RefCell::new(HashMap::new()),
            code: RefCell::new(HashMap::new()),
            hashes: RefCell::new(HashMap::new()),
            requests: Cell::new(0),
            known_code: HashMap::new(),
            used_accounts: RefCell::new(HashSet::new()),
            used_slots: RefCell::new(HashSet::new()),
        }
    }

    /// Reuse code from earlier snapshots (see `known_code`).
    pub fn with_known_code(mut self, code: HashMap<Address, Bytecode>) -> Self {
        self.known_code = code;
        self
    }

    /// Non-empty code of every account loaded in this snapshot (to carry into the next one).
    pub fn loaded_code(&self) -> HashMap<Address, Bytecode> {
        self.accounts.borrow().iter()
            .filter_map(|(a, i)| i.as_ref().and_then(|i| i.code.clone()).filter(|c| !c.is_empty()).map(|c| (*a, c)))
            .collect()
    }

    /// The accounts and slots asked for since the last call (then cleared): one simulation's working set.
    pub fn take_used(&self) -> (HashSet<Address>, HashSet<(Address, U256)>) {
        (std::mem::take(&mut *self.used_accounts.borrow_mut()), std::mem::take(&mut *self.used_slots.borrow_mut()))
    }

    fn account_from(&self, address: Address, balance: &Value, nonce: &Value, code: Option<&Value>) -> Result<AccountInfo, DbError> {
        let balance = hex_u256(balance)?;
        let nonce: u64 = hex_u256(nonce)?.try_into().map_err(|_| DbError("nonce too large".into()))?;
        let bytecode = match code {
            Some(c) => {
                let code = hex_bytes(c)?;
                if code.is_empty() { Bytecode::default() } else { Bytecode::new_raw(code) }
            }
            None => self.known_code.get(&address).cloned().ok_or_else(|| DbError(format!("no known code for {address}")))?,
        };
        let code_hash = if bytecode.is_empty() { KECCAK_EMPTY } else { keccak256(bytecode.original_byte_slice()) };
        self.code.borrow_mut().insert(code_hash, bytecode.clone());
        let info = AccountInfo::new(balance, nonce, code_hash, bytecode);
        self.accounts.borrow_mut().insert(address, Some(info.clone()));
        Ok(info)
    }

    /// Step 32: read many accounts and storage slots AT THIS SNAPSHOT'S BLOCK in as few round trips as possible
    /// (batches of MAX_BATCH). The values are exactly what the one-by-one reads would return; anything not prefetched
    /// is still read on demand. Already-loaded entries are skipped. Any error → Err (the caller blocks).
    pub fn prefetch(&self, accounts: &[Address], slots: &[(Address, U256)]) -> Result<(), DbError> {
        let accounts: Vec<Address> = {
            let have = self.accounts.borrow();
            let mut v: Vec<Address> = accounts.iter().copied().filter(|a| !have.contains_key(a)).collect();
            v.sort(); v.dedup(); v
        };
        let slots: Vec<(Address, U256)> = {
            let have = self.storage.borrow();
            let mut v: Vec<(Address, U256)> = slots.iter().copied().filter(|k| !have.contains_key(k)).collect();
            v.sort(); v.dedup(); v
        };
        let mut calls: Vec<(&str, Value)> = vec![];
        for a in &accounts {
            let s = format!("{a:#x}");
            calls.push(("eth_getBalance", json!([s, self.block_tag])));
            calls.push(("eth_getTransactionCount", json!([s, self.block_tag])));
            if !self.known_code.contains_key(a) {
                calls.push(("eth_getCode", json!([s, self.block_tag])));
            }
        }
        for (a, k) in &slots {
            calls.push(("eth_getStorageAt", json!([format!("{a:#x}"), format!("{k:#066x}"), self.block_tag])));
        }
        if calls.is_empty() {
            return Ok(());
        }
        let before = self.rpc.stats().0;
        let r = self.rpc.batch_chunked(&calls, false)?;
        self.requests.set(self.requests.get() + (self.rpc.stats().0 - before));
        let mut i = 0;
        for a in &accounts {
            let code = if self.known_code.contains_key(a) { None } else { Some(&r[i + 2]) };
            self.account_from(*a, &r[i], &r[i + 1], code)?;
            i += if code.is_some() { 3 } else { 2 };
        }
        for k in &slots {
            self.storage.borrow_mut().insert(*k, hex_u256(&r[i])?);
            i += 1;
        }
        Ok(())
    }
}

impl DatabaseRef for RpcDb {
    type Error = DbError;

    fn basic_ref(&self, address: Address) -> Result<Option<AccountInfo>, DbError> {
        self.used_accounts.borrow_mut().insert(address);
        if let Some(a) = self.accounts.borrow().get(&address) {
            return Ok(a.clone());
        }
        let a = format!("{address:#x}");
        self.requests.set(self.requests.get() + 1);
        let known = self.known_code.contains_key(&address);
        let mut calls = vec![("eth_getBalance", json!([a, self.block_tag])), ("eth_getTransactionCount", json!([a, self.block_tag]))];
        if !known {
            calls.push(("eth_getCode", json!([a, self.block_tag])));
        }
        let r = self.rpc.batch(&calls)?;
        Ok(Some(self.account_from(address, &r[0], &r[1], if known { None } else { Some(&r[2]) })?))
    }

    fn code_by_hash_ref(&self, code_hash: B256) -> Result<Bytecode, DbError> {
        if code_hash == KECCAK_EMPTY {
            return Ok(Bytecode::default());
        }
        self.code
            .borrow()
            .get(&code_hash)
            .cloned()
            .ok_or_else(|| DbError(format!("code {code_hash} requested before its account was loaded")))
    }

    fn storage_ref(&self, address: Address, index: StorageKey) -> Result<StorageValue, DbError> {
        self.used_slots.borrow_mut().insert((address, index));
        if let Some(v) = self.storage.borrow().get(&(address, index)) {
            return Ok(*v);
        }
        self.requests.set(self.requests.get() + 1);
        let v = hex_u256(&self.rpc.call(
            "eth_getStorageAt",
            json!([format!("{address:#x}"), format!("{:#066x}", index), self.block_tag]),
        )?)?;
        self.storage.borrow_mut().insert((address, index), v);
        Ok(v)
    }

    fn block_hash_ref(&self, number: u64) -> Result<B256, DbError> {
        if let Some(h) = self.hashes.borrow().get(&number) {
            return Ok(*h);
        }
        self.requests.set(self.requests.get() + 1);
        let b = self.rpc.call("eth_getBlockByNumber", json!([format!("0x{number:x}"), false]))?;
        let h: B256 = b["hash"]
            .as_str()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| DbError(format!("no hash for block {number}")))?;
        self.hashes.borrow_mut().insert(number, h);
        Ok(h)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::simulate::Simulator;

    #[test]
    fn prefetch_failure_is_an_error_and_the_simulation_fails_closed() {
        // Nothing listens on port 1: every request fails.
        let db = RpcDb::new("http://127.0.0.1:1", 1);
        assert!(db.prefetch(&[Address::repeat_byte(1)], &[(Address::repeat_byte(1), U256::from(5))]).is_err());
        let mut sim = Simulator::new("http://127.0.0.1:1", Address::repeat_byte(2));
        let tx = crate::safe::SafeTx {
            to: Address::repeat_byte(3), value: U256::ZERO, data: Bytes::new(), operation: 0, safe_tx_gas: U256::ZERO,
            base_gas: U256::ZERO, gas_price: U256::ZERO, gas_token: Address::ZERO, refund_receiver: Address::ZERO, nonce: U256::ZERO,
        };
        let r = sim.simulate(Address::repeat_byte(4), &tx);
        assert_eq!(r["ok"], json!(false), "an unreachable chain never yields a usable simulation (→ R1 block)");
    }
}
