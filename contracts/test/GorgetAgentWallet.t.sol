// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Enum} from "@safe-global/safe-contracts/common/Enum.sol";
import {SafeTestBase} from "./helpers/SafeTestBase.sol";
import {GorgetAgentWallet} from "../src/GorgetAgentWallet.sol";
import {GorgetGuard} from "../src/GorgetGuard.sol";

/// Circle USDC (FiatTokenV2) functions used here. Selectors checked in its Base Sepolia
/// implementation 0xd74c…c5b5 (STEPS.md Step 14).
interface ICircleUSDC {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function nonces(address) external view returns (uint256);
    function transferWithAuthorization(
        address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes memory signature
    ) external;
    function permit(address owner, address spender, uint256 value, uint256 deadline, bytes memory signature) external;
}

/// Spec A16 / Phase 5, on a Base Sepolia fork with REAL Circle USDC.
contract GorgetAgentWalletTest is SafeTestBase {
    ICircleUSDC constant USDC = ICircleUSDC(0x036CbD53842c5426634e7929541eC2318f3dCF7e);
    bytes32 constant TRANSFER_TYPEHASH =
        keccak256("TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)");
    bytes32 constant PERMIT_TYPEHASH = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
    uint256 constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    GorgetAgentWallet wallet;
    address agent; uint256 agentKey;
    address gorget; uint256 gorgetKey;
    address merchant = makeAddr("merchant");
    address attacker = makeAddr("attacker");

    function setUp() public {
        _forkAndDeploySafe();
        (agent, agentKey) = makeAddrAndKey("agent");
        (gorget, gorgetKey) = makeAddrAndKey("gorget");
        wallet = new GorgetAgentWallet(agent, gorget, address(safe));
        deal(address(USDC), address(wallet), 100e6); // 100 test USDC
    }

    // ---------------------------------------------------------------- helpers

    function transferDigest(address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce)
        internal view returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(TRANSFER_TYPEHASH, address(wallet), to, value, validAfter, validBefore, nonce));
        return keccak256(abi.encodePacked("\x19\x01", USDC.DOMAIN_SEPARATOR(), structHash));
    }
    function sig(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }
    function both(bytes32 digest) internal view returns (bytes memory) {
        return abi.encodePacked(sig(agentKey, digest), sig(gorgetKey, digest));
    }
    function pay(uint256 value, bytes32 nonce, bytes memory signature) internal {
        USDC.transferWithAuthorization(address(wallet), merchant, value, 0, block.timestamp + 300, nonce, signature);
    }
    function digestFor(uint256 value, bytes32 nonce) internal view returns (bytes32) {
        return transferDigest(merchant, value, 0, block.timestamp + 300, nonce);
    }

    // ---------------------------------------------------------------- 1. the happy path

    function test_01_bothSignatures_merchantPaid() public {
        bytes32 n = keccak256("pay-1");
        pay(1e6, n, both(digestFor(1e6, n)));
        assertEq(USDC.balanceOf(merchant), 1e6);
        assertEq(USDC.balanceOf(address(wallet)), 99e6);
        assertEq(wallet.isValidSignature(digestFor(1e6, n), both(digestFor(1e6, n))), bytes4(0x1626ba7e));
    }

    // ---------------------------------------------------------------- 2–6. one key or a broken signature is never enough

    function test_02_agentAlone_refused() public {
        bytes32 n = keccak256("pay-2");
        bytes32 d = digestFor(1e6, n);
        vm.expectRevert(bytes("FiatTokenV2: invalid signature"));
        pay(1e6, n, abi.encodePacked(sig(agentKey, d), sig(agentKey, d)));
        (, uint256 randomKey) = makeAddrAndKey("random");
        vm.expectRevert(bytes("FiatTokenV2: invalid signature"));
        pay(1e6, n, abi.encodePacked(sig(agentKey, d), sig(randomKey, d)));
    }

    function test_03_gorgetAlone_refused() public {
        bytes32 n = keccak256("pay-3");
        bytes32 d = digestFor(1e6, n);
        vm.expectRevert(bytes("FiatTokenV2: invalid signature"));
        pay(1e6, n, abi.encodePacked(sig(gorgetKey, d), sig(gorgetKey, d)));
    }

    function test_04_ordinary65ByteSignature_refused() public {
        bytes32 n = keccak256("pay-4");
        bytes32 d = digestFor(1e6, n);
        vm.expectRevert(bytes("FiatTokenV2: invalid signature"));
        pay(1e6, n, sig(agentKey, d));
        vm.expectRevert(bytes("FiatTokenV2: invalid signature"));
        pay(1e6, n, sig(gorgetKey, d));
    }

    function test_05_halvesInWrongOrder_refused() public {
        bytes32 n = keccak256("pay-5");
        bytes32 d = digestFor(1e6, n);
        vm.expectRevert(bytes("FiatTokenV2: invalid signature"));
        pay(1e6, n, abi.encodePacked(sig(gorgetKey, d), sig(agentKey, d)));
    }

    function test_06_malleableHighS_refused() public {
        bytes32 n = keccak256("pay-6");
        bytes32 d = digestFor(1e6, n);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(gorgetKey, d);
        // Same signer under raw ecrecover, but s > n/2: OpenZeppelin ECDSA rejects it.
        bytes memory flipped = abi.encodePacked(r, bytes32(SECP256K1_N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        assertEq(ecrecover(d, v == 27 ? 28 : 27, r, bytes32(SECP256K1_N - uint256(s))), gorget, "raw ecrecover still accepts it");
        vm.expectRevert(bytes("FiatTokenV2: invalid signature"));
        pay(1e6, n, abi.encodePacked(sig(agentKey, d), flipped));
    }

    // ---------------------------------------------------------------- 7–8. USDC's own replay and expiry protection still apply

    function test_07_replay_refused() public {
        bytes32 n = keccak256("pay-7");
        bytes memory s2 = both(digestFor(1e6, n));
        pay(1e6, n, s2);
        vm.expectRevert(bytes("FiatTokenV2: authorization is used or canceled"));
        pay(1e6, n, s2);
        assertEq(USDC.balanceOf(merchant), 1e6, "paid exactly once");
    }

    function test_08_expired_refused() public {
        bytes32 n = keccak256("pay-8");
        uint256 validBefore = block.timestamp + 300;
        bytes memory s2 = both(transferDigest(merchant, 1e6, 0, validBefore, n));
        vm.warp(validBefore + 1);
        vm.expectRevert(bytes("FiatTokenV2: authorization is expired"));
        USDC.transferWithAuthorization(address(wallet), merchant, 1e6, 0, validBefore, n, s2);
    }

    // ---------------------------------------------------------------- 9. recovery: only the Safe, only to the Safe

    function test_09_withdrawToSafe_onlySafe() public {
        vm.prank(attacker);
        vm.expectRevert(GorgetAgentWallet.NotSafe.selector);
        wallet.withdrawToSafe(address(USDC), 1e6);
        vm.prank(agent);
        vm.expectRevert(GorgetAgentWallet.NotSafe.selector);
        wallet.withdrawToSafe(address(USDC), 1e6);
        vm.prank(gorget);
        vm.expectRevert(GorgetAgentWallet.NotSafe.selector);
        wallet.withdrawToSafe(address(USDC), 1e6);
    }

    function test_09b_withdrawToSafe_throughRealSafeAndGuard() public {
        GorgetGuard guard = new GorgetGuard(address(safe), gorget, 600, 3600);
        assertTrue(exec(address(safe), 0, setGuardData(address(guard)), Enum.Operation.Call));
        bytes memory data = abi.encodeCall(GorgetAgentWallet.withdrawToSafe, (address(USDC), 40e6));
        // Without Gorget's approval the Safe can't even do this (the guard applies).
        execReverts(address(wallet), 0, data, Enum.Operation.Call, GorgetGuard.NotApproved.selector);
        // With approval: 2 owners sign, guard allows, funds arrive at the Safe.
        bytes32 h = hashOf(address(wallet), 0, data, Enum.Operation.Call, safe.nonce());
        vm.prank(gorget);
        guard.approve(h, uint64(block.timestamp) + 300);
        assertTrue(exec(address(wallet), 0, data, Enum.Operation.Call));
        assertEq(USDC.balanceOf(address(safe)), 40e6);
        assertEq(USDC.balanceOf(address(wallet)), 60e6);
    }

    // ---------------------------------------------------------------- 10. nothing else

    function test_10_rejectsEthAndUnknownCalls() public {
        vm.deal(attacker, 1 ether);
        vm.prank(attacker);
        (bool sent,) = address(wallet).call{value: 1 ether}("");
        assertFalse(sent, "no receive(): ETH is refused");
        vm.prank(attacker);
        (bool ok,) = address(wallet).call(abi.encodeWithSignature("execute(address,uint256,bytes)", attacker, 0, ""));
        assertFalse(ok, "no execute()");
        vm.prank(attacker);
        (ok,) = address(wallet).call(abi.encodeWithSignature("approve(address,uint256)", attacker, type(uint256).max));
        assertFalse(ok, "no approve()");
    }

    // ---------------------------------------------------------------- 11. honest limit: the wallet can't tell WHAT it validates

    function test_11_permitWithBothSignatures_isAccepted_soGorgetMustNeverCosignIt() public {
        uint256 deadline = block.timestamp + 300;
        bytes32 structHash = keccak256(abi.encode(PERMIT_TYPEHASH, address(wallet), attacker, 100e6, USDC.nonces(address(wallet)), deadline));
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", USDC.DOMAIN_SEPARATOR(), structHash));
        // Agent alone (e.g. prompt-injected) can't do it…
        vm.expectRevert(bytes("EIP2612: invalid signature"));
        USDC.permit(address(wallet), attacker, 100e6, deadline, abi.encodePacked(sig(agentKey, d), sig(agentKey, d)));
        // …but if Gorget ALSO signed a permit digest, the wallet would accept it. Rule AR1 (Gorget only ever
        // co-signs TransferWithAuthorization for an allowed token, never permit) is what prevents attack A5.
        USDC.permit(address(wallet), attacker, 100e6, deadline, both(d));
        assertEq(USDC.allowance(address(wallet), attacker), 100e6);
    }

    // ---------------------------------------------------------------- 12. constructor

    function test_12_constructorRejectsBadSigners() public {
        vm.expectRevert(GorgetAgentWallet.BadSigners.selector);
        new GorgetAgentWallet(address(0), gorget, address(safe));
        vm.expectRevert(GorgetAgentWallet.BadSigners.selector);
        new GorgetAgentWallet(agent, address(0), address(safe));
        vm.expectRevert(GorgetAgentWallet.BadSigners.selector);
        new GorgetAgentWallet(agent, gorget, address(0));
        vm.expectRevert(GorgetAgentWallet.BadSigners.selector);
        new GorgetAgentWallet(agent, agent, address(safe));
    }

    // ---------------------------------------------------------------- 13. fuzz

    function testFuzz_13_randomSignaturesNeverValid(bytes32 hash, bytes32 r1, bytes32 s1, uint8 v1, bytes32 r2, bytes32 s2, uint8 v2) public view {
        bytes memory junk = abi.encodePacked(r1, s1, v1, r2, s2, v2);
        assertEq(junk.length, 130);
        assertEq(wallet.isValidSignature(hash, junk), bytes4(0xffffffff));
    }

    function testFuzz_13b_anyOtherLengthNeverValid(bytes32 hash, bytes calldata junk) public view {
        vm.assume(junk.length != 130);
        assertEq(wallet.isValidSignature(hash, junk), bytes4(0xffffffff));
    }
}
