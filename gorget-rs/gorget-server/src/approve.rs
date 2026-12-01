//! Writes Gorget approvals to the GorgetGuard on the REAL chain (spec 7.5): builds an EIP-1559 tx,
//! signs it locally with the approver key (never sent anywhere), submits the raw tx, waits for the
//! receipt, and re-reads the stored expiry. Any failure → Err (the caller then BLOCKS).
use crate::eth::{self, R, BASE_SEPOLIA_CHAIN_ID};
use alloy_consensus::{SignableTransaction, TxEip1559, TxEnvelope};
use alloy_eips::eip2718::Encodable2718;
use alloy_primitives::{Address, Bytes, TxKind, B256, U256};
use alloy_signer::SignerSync;
use alloy_signer_local::PrivateKeySigner;
use alloy_sol_types::{sol, SolCall};
use gorget_sim::rpc::Rpc;
use serde_json::json;
use std::time::{Duration, Instant};

sol! {
    function approve(bytes32 safeTxHash, uint64 expiry) external;
    function approvals(bytes32) external view returns (uint64);
}

pub struct Approver {
    signer: PrivateKeySigner,
    pub address: Address,
    guard: Address,
}

impl Approver {
    /// `key_hex`: 0x + 64 hex chars. The key stays inside this struct.
    pub fn new(key_hex: &str, guard: Address) -> R<Self> {
        let signer: PrivateKeySigner = key_hex.parse().map_err(|_| "APPROVER_PRIVATE_KEY: not a valid private key".to_string())?;
        let address = signer.address();
        Ok(Approver { signer, address, guard })
    }

    /// Send guard.approve(h, expiry) and wait until it is mined. Returns (tx hash, ms until confirmed).
    pub fn approve(&self, rpc: &Rpc, h: B256, expiry: u64) -> R<(B256, f64)> {
        let chain_id = eth::chain_id(rpc)?;
        if chain_id != BASE_SEPOLIA_CHAIN_ID {
            return Err(format!("refusing to approve on chain {chain_id}"));
        }
        let start = Instant::now();
        let data = approveCall { safeTxHash: h, expiry }.abi_encode();
        let from = format!("{:#x}", self.address);
        let to = format!("{:#x}", self.guard);
        let data_hex = format!("0x{}", alloy_primitives::hex::encode(&data));
        let r = rpc
            .batch(&[
                ("eth_getTransactionCount", json!([from, "pending"])),
                ("eth_getBlockByNumber", json!(["latest", false])),
                ("eth_maxPriorityFeePerGas", json!([])),
                ("eth_estimateGas", json!([{ "from": from, "to": to, "data": data_hex }])),
            ])
            .map_err(|e| e.0)?;
        let nonce = eth::u64v(&r[0])?;
        let base_fee: u128 = if r[1]["baseFeePerGas"].is_null() { 0 } else { eth::u256(&r[1]["baseFeePerGas"])?.to::<u128>() };
        let tip: u128 = eth::u256(&r[2])?.to::<u128>();
        let gas: u64 = eth::u64v(&r[3])?;
        let tx = TxEip1559 {
            chain_id,
            nonce,
            gas_limit: gas + gas / 5, // 20 % headroom over the estimate
            max_fee_per_gas: base_fee * 2 + tip,
            max_priority_fee_per_gas: tip,
            to: TxKind::Call(self.guard),
            value: U256::ZERO,
            input: Bytes::from(data),
            access_list: Default::default(),
        };
        let sig = self.signer.sign_hash_sync(&tx.signature_hash()).map_err(|e| format!("signing failed: {e}"))?;
        let raw = TxEnvelope::from(tx.into_signed(sig)).encoded_2718();
        let hash = eth::b256(&rpc.call("eth_sendRawTransaction", json!([format!("0x{}", alloy_primitives::hex::encode(raw))])).map_err(|e| e.0)?)?;

        // Wait for the receipt (30 s), then confirm the guard really stored this expiry.
        let deadline = Instant::now() + Duration::from_secs(30);
        let receipt = loop {
            let r = rpc.call_nullable("eth_getTransactionReceipt", json!([format!("{hash:#x}")])).map_err(|e| e.0)?;
            if !r.is_null() {
                break r;
            }
            if Instant::now() > deadline {
                return Err(format!("approval tx {hash:#x} not mined within 30 s"));
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        if receipt["status"].as_str() != Some("0x1") {
            return Err(format!("approval tx {hash:#x} reverted"));
        }
        let block = eth::u64v(&receipt["blockNumber"])?;
        let out = eth::call(rpc, self.guard, &approvalsCall(h).abi_encode(), Some(block))?;
        let stored = approvalsCall::abi_decode_returns(&out).map_err(|e| e.to_string())?;
        if stored != expiry {
            return Err("approval not stored as expected".into());
        }
        Ok((hash, (start.elapsed().as_secs_f64() * 10_000.0).round() / 10.0))
    }
}
