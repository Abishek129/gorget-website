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
use std::collections::HashMap;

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
        }
    }
}

impl DatabaseRef for RpcDb {
    type Error = DbError;

    fn basic_ref(&self, address: Address) -> Result<Option<AccountInfo>, DbError> {
        if let Some(a) = self.accounts.borrow().get(&address) {
            return Ok(a.clone());
        }
        let a = format!("{address:#x}");
        self.requests.set(self.requests.get() + 1);
        let r = self.rpc.batch(&[
            ("eth_getBalance", json!([a, self.block_tag])),
            ("eth_getTransactionCount", json!([a, self.block_tag])),
            ("eth_getCode", json!([a, self.block_tag])),
        ])?;
        let balance = hex_u256(&r[0])?;
        let nonce: u64 = hex_u256(&r[1])?.try_into().map_err(|_| DbError("nonce too large".into()))?;
        let code = hex_bytes(&r[2])?;
        let (code_hash, bytecode) = if code.is_empty() {
            (KECCAK_EMPTY, Bytecode::default())
        } else {
            (keccak256(&code), Bytecode::new_raw(code))
        };
        self.code.borrow_mut().insert(code_hash, bytecode.clone());
        let info = AccountInfo::new(balance, nonce, code_hash, bytecode);
        self.accounts.borrow_mut().insert(address, Some(info.clone()));
        Ok(Some(info))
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
