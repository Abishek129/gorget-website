// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {GorgetGuard} from "../src/GorgetGuard.sol";

/// Deploys GorgetGuard for one Safe.
/// Usage: forge script script/DeployGorgetGuard.s.sol --sig "run(address,address,uint64,uint64)" \
///          <safe> <approver> <removalDelaySeconds> <maxTtlSeconds> --rpc-url local --broadcast --private-key <key>
contract DeployGorgetGuard is Script {
    function run(address safe, address approver, uint64 removalDelay, uint64 maxTtl)
        external
        returns (GorgetGuard guard)
    {
        require(block.chainid == 84532, "Base Sepolia (or its local fork) only");
        require(safe.code.length > 0, "safe has no code");
        require(removalDelay > 0 && maxTtl > 0, "delay and maxTtl must be > 0");
        vm.startBroadcast();
        guard = new GorgetGuard(safe, approver, removalDelay, maxTtl);
        vm.stopBroadcast();
        console.log("GorgetGuard deployed at", address(guard));
    }
}
