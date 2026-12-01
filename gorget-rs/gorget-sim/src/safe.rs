//! Safe v1.4.1 constants, EIP-712 safeTxHash, storage-slot maths and labels.
//! Same values as backend/src/safe.ts (checked against the v1.4.1 source and `cast keccak`).

use alloy_primitives::{address, b256, keccak256, Address, Bytes, B256, U256};
use alloy_sol_types::SolValue;
use std::collections::HashMap;

pub const CHAIN_ID: u64 = 84532; // Base Sepolia only
pub const SAFE_L2: Address = address!("29fcB43b46531BcA003ddC8FCB67FFE91900C762");
pub const SENTINEL: Address = address!("0000000000000000000000000000000000000001");

// SafeStorage.sol v1.4.1 layout (spec A15).
pub const SLOT_SINGLETON: u64 = 0;
pub const SLOT_MODULES: u64 = 1;
pub const SLOT_OWNERS: u64 = 2;
pub const SLOT_OWNER_COUNT: u64 = 3;
pub const SLOT_THRESHOLD: u64 = 4;
pub const SLOT_NONCE: u64 = 5;
pub const NAMED_SLOTS: [(&str, u64); 9] = [
    ("singleton", 0), ("modules", 1), ("owners", 2), ("ownerCount", 3), ("threshold", 4), ("nonce", 5),
    ("deprecatedDomainSeparator", 6), ("signedMessages", 7), ("approvedHashes", 8),
];
pub const GUARD_SLOT: B256 = b256!("4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8");
pub const FALLBACK_HANDLER_SLOT: B256 = b256!("6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5");

// GorgetGuard layout (`forge inspect GorgetGuard storageLayout`).
pub const GUARD_APPROVALS_SLOT: u64 = 0;
pub const GUARD_REMOVAL_READY_AT_SLOT: u64 = 1;

// Safe.sol v1.4.1 lines 48–57.
pub const DOMAIN_SEPARATOR_TYPEHASH: B256 = b256!("47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218");
pub const SAFE_TX_TYPEHASH: B256 = b256!("bb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8");

#[derive(Debug, Clone)]
pub struct SafeTx {
    pub to: Address,
    pub value: U256,
    pub data: Bytes,
    pub operation: u8,
    pub safe_tx_gas: U256,
    pub base_gas: U256,
    pub gas_price: U256,
    pub gas_token: Address,
    pub refund_receiver: Address,
    pub nonce: U256,
}

/// EIP-712 safeTxHash exactly as Safe v1.4.1 computes it.
pub fn safe_tx_hash(safe: Address, tx: &SafeTx) -> B256 {
    let domain = keccak256((DOMAIN_SEPARATOR_TYPEHASH, U256::from(CHAIN_ID), safe).abi_encode());
    let struct_hash = keccak256(
        (
            SAFE_TX_TYPEHASH, tx.to, tx.value, keccak256(&tx.data), U256::from(tx.operation), tx.safe_tx_gas,
            tx.base_gas, tx.gas_price, tx.gas_token, tx.refund_receiver, tx.nonce,
        )
            .abi_encode(),
    );
    let mut buf = Vec::with_capacity(66);
    buf.extend_from_slice(&[0x19, 0x01]);
    buf.extend_from_slice(domain.as_slice());
    buf.extend_from_slice(struct_hash.as_slice());
    keccak256(buf)
}

/// Slot of `mapping(address => …)` entry: keccak256(abi.encode(key, base)).
pub fn mapping_slot_address(key: Address, base: u64) -> U256 {
    U256::from_be_bytes(keccak256((key, U256::from(base)).abi_encode()).0)
}
/// Slot of `mapping(bytes32 => …)` entry.
pub fn mapping_slot_b256(key: B256, base: u64) -> U256 {
    U256::from_be_bytes(keccak256((key, U256::from(base)).abi_encode()).0)
}

pub fn word_to_address(w: U256) -> Address {
    Address::from_word(B256::from(w.to_be_bytes::<32>()))
}

/// Human-readable names for known Safe slots (same strings as the TS simulator).
pub fn safe_slot_labels(owners: &[Address], modules: &[Address]) -> HashMap<U256, String> {
    let mut m = HashMap::new();
    for (name, n) in NAMED_SLOTS {
        m.insert(U256::from(n), name.to_string());
    }
    m.insert(U256::from_be_bytes(GUARD_SLOT.0), "guard".into());
    m.insert(U256::from_be_bytes(FALLBACK_HANDLER_SLOT.0), "fallbackHandler".into());
    for o in std::iter::once(&SENTINEL).chain(owners) {
        m.insert(mapping_slot_address(*o, SLOT_OWNERS), format!("owners[{}]", o.to_checksum(None)));
    }
    for o in std::iter::once(&SENTINEL).chain(modules) {
        m.insert(mapping_slot_address(*o, SLOT_MODULES), format!("modules[{}]", o.to_checksum(None)));
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typehashes_match_their_type_strings() {
        assert_eq!(keccak256("EIP712Domain(uint256 chainId,address verifyingContract)"), DOMAIN_SEPARATOR_TYPEHASH);
        assert_eq!(
            keccak256("SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"),
            SAFE_TX_TYPEHASH
        );
    }

    #[test]
    fn hashed_slots_match_their_labels() {
        assert_eq!(keccak256("guard_manager.guard.address"), GUARD_SLOT);
        assert_eq!(keccak256("fallback_manager.handler.address"), FALLBACK_HANDLER_SLOT);
    }

    #[test]
    fn safe_tx_hash_matches_safe_contract() {
        // Reference value from viem's hashTypedData, the same local computation that Phase 3 proved
        // equal to the Safe contract's getTransactionHash and Protocol Kit (STEPS.md Step 6).
        // 100 mUSDC to the designer, nonce 3, Safe 0x399c…3Db8.
        let tx = SafeTx {
            to: address!("361A783634ee3617E2DCe3A39aE4B7bBcFa2e29F"),
            value: U256::ZERO,
            data: "0xa9059cbb00000000000000000000000014dc79964da2c08b23698b3d3cc7ca32193d99550000000000000000000000000000000000000000000000000000000005f5e100".parse().unwrap(),
            operation: 0,
            safe_tx_gas: U256::ZERO, base_gas: U256::ZERO, gas_price: U256::ZERO,
            gas_token: Address::ZERO, refund_receiver: Address::ZERO,
            nonce: U256::from(3),
        };
        let h = safe_tx_hash(address!("399c61b017A871181d8B6C418c93a8bB361E3Db8"), &tx);
        assert_eq!(h, b256!("3227e990622ed35c33b3dac5cbbcd68e4c78559700e29e58a9fef8221a921915"));
    }

    #[test]
    fn mapping_slot_of_sentinel_owner() {
        // owners[SENTINEL] lives at keccak256(abi.encode(0x…01, 2)).
        let mut enc = [0u8; 64];
        enc[31] = 1;
        enc[63] = 2;
        assert_eq!(mapping_slot_address(SENTINEL, SLOT_OWNERS), U256::from_be_bytes(keccak256(enc).0));
    }
}
