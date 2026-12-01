// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

/// Deploys MockUSDC with the broadcaster as owner.
/// Usage: forge script script/DeployMockUSDC.s.sol --rpc-url local --broadcast --private-key <key>
contract DeployMockUSDC is Script {
    function run() external returns (MockUSDC usdc) {
        require(block.chainid == 84532, "Base Sepolia (or its local fork) only");
        vm.startBroadcast();
        usdc = new MockUSDC(msg.sender);
        vm.stopBroadcast();
        console.log("MockUSDC deployed at", address(usdc));
    }
}
