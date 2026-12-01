// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {GorgetAgentWallet} from "../src/GorgetAgentWallet.sol";

/// Deploys GorgetAgentWallet (2-of-2: agent + Gorget; recovery only to the Safe).
/// Usage: forge script script/DeployAgentWallet.s.sol --sig "run(address,address,address)" \
///          <agentSigner> <gorgetSigner> <safe> --rpc-url local --broadcast --private-key <key>
contract DeployAgentWallet is Script {
    function run(address agentSigner, address gorgetSigner, address safe) external returns (GorgetAgentWallet wallet) {
        require(block.chainid == 84532, "Base Sepolia (or its local fork) only");
        require(safe.code.length > 0, "safe has no code");
        vm.startBroadcast();
        wallet = new GorgetAgentWallet(agentSigner, gorgetSigner, safe);
        vm.stopBroadcast();
        console.log("GorgetAgentWallet deployed at", address(wallet));
    }
}
