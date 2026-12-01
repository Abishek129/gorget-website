//! Small read-only chain helpers on top of gorget-sim's JSON-RPC client.
use alloy_primitives::{Address, Bytes, B256, U256};
use gorget_sim::db::{hex_bytes, hex_u256};
use gorget_sim::rpc::Rpc;
use serde_json::{json, Value};

pub const BASE_SEPOLIA_CHAIN_ID: u64 = 84532;

pub type R<T> = Result<T, String>;

pub fn u256(v: &Value) -> R<U256> {
    hex_u256(v).map_err(|e| e.0)
}
pub fn u64v(v: &Value) -> R<u64> {
    u256(v)?.try_into().map_err(|_| format!("number too large: {v}"))
}
pub fn bytes(v: &Value) -> R<Bytes> {
    hex_bytes(v).map_err(|e| e.0)
}
pub fn b256(v: &Value) -> R<B256> {
    v.as_str().and_then(|s| s.parse().ok()).ok_or_else(|| format!("expected 32-byte hex, got {v}"))
}
pub fn addr(v: &Value) -> R<Address> {
    v.as_str().and_then(|s| s.parse().ok()).ok_or_else(|| format!("expected address, got {v}"))
}
pub fn tag(n: u64) -> String {
    format!("0x{n:x}")
}

pub fn chain_id(rpc: &Rpc) -> R<u64> {
    u64v(&rpc.call("eth_chainId", json!([])).map_err(|e| e.0)?)
}
pub fn block_number(rpc: &Rpc) -> R<u64> {
    u64v(&rpc.call("eth_blockNumber", json!([])).map_err(|e| e.0)?)
}
/// (number, timestamp) of a block ("latest" or a number).
pub fn block(rpc: &Rpc, which: Value) -> R<(u64, u64, Value)> {
    let b = rpc.call("eth_getBlockByNumber", json!([which, false])).map_err(|e| e.0)?;
    Ok((u64v(&b["number"])?, u64v(&b["timestamp"])?, b))
}
pub fn storage(rpc: &Rpc, a: Address, slot: U256) -> R<U256> {
    u256(&rpc.call("eth_getStorageAt", json!([format!("{a:#x}"), format!("{slot:#066x}"), "latest"])).map_err(|e| e.0)?)
}
pub fn balance(rpc: &Rpc, a: Address) -> R<U256> {
    u256(&rpc.call("eth_getBalance", json!([format!("{a:#x}"), "latest"])).map_err(|e| e.0)?)
}
/// eth_call at "latest" (or a block). Returns the raw output bytes.
pub fn call(rpc: &Rpc, to: Address, data: &[u8], at: Option<u64>) -> R<Bytes> {
    let at = at.map(|n| json!(tag(n))).unwrap_or(json!("latest"));
    bytes(&rpc.call("eth_call", json!([{ "to": format!("{to:#x}"), "data": format!("0x{}", alloy_primitives::hex::encode(data)) }, at])).map_err(|e| e.0)?)
}
pub fn checksum(a: Address) -> String {
    a.to_checksum(None)
}
