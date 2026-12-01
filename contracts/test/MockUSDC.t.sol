// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

contract MockUSDCTest is Test {
    MockUSDC usdc;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function setUp() public {
        usdc = new MockUSDC(owner);
    }

    function test_metadata() public view {
        assertEq(usdc.decimals(), 6);
        assertEq(usdc.symbol(), "mUSDC");
        assertEq(usdc.name(), "Mock USD Coin");
    }

    function test_ownerCanMint() public {
        vm.prank(owner);
        usdc.mint(alice, 1_000_000e6); // 1,000,000 USDC
        assertEq(usdc.balanceOf(alice), 1_000_000e6);
        assertEq(usdc.totalSupply(), 1_000_000e6);
    }

    function test_nonOwnerCannotMint() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        usdc.mint(alice, 1);
    }

    function testFuzz_transferMovesExactAmount(uint256 amount) public {
        amount = bound(amount, 0, 1_000_000e6);
        vm.prank(owner);
        usdc.mint(owner, 1_000_000e6);
        vm.prank(owner);
        usdc.transfer(alice, amount);
        assertEq(usdc.balanceOf(alice), amount);
        assertEq(usdc.balanceOf(owner), 1_000_000e6 - amount);
    }
}
