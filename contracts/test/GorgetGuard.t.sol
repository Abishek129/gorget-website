// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Enum} from "@safe-global/safe-contracts/common/Enum.sol";
import {SafeTestBase, ISafe} from "./helpers/SafeTestBase.sol";
import {GorgetGuard} from "../src/GorgetGuard.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Spec 6.4 + A3.6. Every test runs against a real Safe v1.4.1 on a Base Sepolia fork.
contract GorgetGuardTest is SafeTestBase {
    uint64 constant DELAY = 600;   // prototype emergency-exit delay
    uint64 constant MAX_TTL = 3600;
    uint64 constant TTL = 300;     // what the backend uses (policy approvalTtlSeconds)

    GorgetGuard guard;
    MockUSDC usdc;
    address approver = makeAddr("gorget-approver");
    address designer = makeAddr("designer");
    address attacker = makeAddr("attacker");

    Enum.Operation constant CALL = Enum.Operation.Call;
    Enum.Operation constant DELEGATECALL = Enum.Operation.DelegateCall;

    function setUp() public {
        _forkAndDeploySafe();
        usdc = new MockUSDC(address(this));
        usdc.mint(address(safe), 1_000_000e6);
        guard = new GorgetGuard(address(safe), approver, DELAY, MAX_TTL);
        // Attach the guard (no guard yet, so only the 2 owner signatures are needed).
        assertTrue(exec(address(safe), 0, setGuardData(address(guard)), CALL));
        assertEq(guardOf(), address(guard), "guard attached");
    }

    // ---------------------------------------------------------------- helpers

    function payData(address to, uint256 amount) internal pure returns (bytes memory) {
        return abi.encodeCall(IERC20.transfer, (to, amount));
    }

    function approveNow(address to, uint256 value, bytes memory data, Enum.Operation op) internal returns (bytes32 h) {
        h = hashOf(to, value, data, op, safe.nonce());
        vm.prank(approver);
        guard.approve(h, uint64(block.timestamp) + TTL);
    }

    function schedule() internal {
        assertTrue(exec(address(guard), 0, abi.encodeCall(GorgetGuard.scheduleRemoval, ()), CALL));
    }

    // ---------------------------------------------------------------- 1. happy path

    function test_01_approvedPaymentExecutes_andApprovalIsConsumed() public {
        bytes memory d = payData(designer, 8_000e6);
        bytes32 h = approveNow(address(usdc), 0, d, CALL);
        assertGt(guard.approvals(h), 0);
        assertTrue(exec(address(usdc), 0, d, CALL));
        assertEq(usdc.balanceOf(designer), 8_000e6);
        assertEq(guard.approvals(h), 0, "approval deleted after use");
    }

    // ---------------------------------------------------------------- 2. no approval

    function test_02_noApprovalReverts() public {
        execReverts(address(usdc), 0, payData(designer, 8_000e6), CALL, GorgetGuard.NotApproved.selector);
    }

    // ---------------------------------------------------------------- 3. approval for another tx

    function test_03_approvalForDifferentTxReverts() public {
        bytes memory d = payData(designer, 8_000e6);
        approveNow(address(usdc), 0, d, CALL);

        execReverts(address(usdc), 0, payData(attacker, 8_000e6), CALL, GorgetGuard.NotApproved.selector); // different recipient
        execReverts(address(usdc), 0, payData(designer, 8_001e6), CALL, GorgetGuard.NotApproved.selector); // different amount
        execReverts(address(attacker), 0, d, CALL, GorgetGuard.NotApproved.selector); // different target
        execReverts(address(usdc), 1, d, CALL, GorgetGuard.NotApproved.selector); // different value
        execReverts(address(usdc), 0, d, DELEGATECALL, GorgetGuard.NotApproved.selector); // same fields, but as DELEGATECALL
    }

    function test_03b_approvalForFutureNonceReverts() public {
        bytes memory d = payData(designer, 8_000e6);
        bytes32 hNext = hashOf(address(usdc), 0, d, CALL, safe.nonce() + 1);
        vm.prank(approver);
        guard.approve(hNext, uint64(block.timestamp) + TTL);
        execReverts(address(usdc), 0, d, CALL, GorgetGuard.NotApproved.selector);
    }

    function test_03c_approvalDoesNotCoverGasRefundVariant() public {
        // Approved with all gas fields 0; owners then submit the same tx with a refund to the attacker.
        bytes memory d = payData(designer, 8_000e6);
        approveNow(address(usdc), 0, d, CALL);
        uint256 n = safe.nonce();
        bytes32 h = safe.getTransactionHash(address(usdc), 0, d, CALL, 0, 0, 1, address(0), attacker, n);
        bytes memory sigs = sign2(h);
        vm.expectRevert(GorgetGuard.NotApproved.selector);
        safe.execTransaction(address(usdc), 0, d, CALL, 0, 0, 1, address(0), payable(attacker), sigs);
    }

    // ---------------------------------------------------------------- 4. expiry

    function test_04_expiredApprovalReverts() public {
        bytes memory d = payData(designer, 8_000e6);
        approveNow(address(usdc), 0, d, CALL);
        vm.warp(block.timestamp + TTL + 1);
        execReverts(address(usdc), 0, d, CALL, GorgetGuard.ApprovalExpired.selector);
    }

    function test_04b_approvalValidAtExactExpiry() public {
        bytes memory d = payData(designer, 8_000e6);
        approveNow(address(usdc), 0, d, CALL);
        vm.warp(block.timestamp + TTL);
        assertTrue(exec(address(usdc), 0, d, CALL));
    }

    // ---------------------------------------------------------------- 5. replay

    function test_05_cannotReExecute() public {
        bytes memory d = payData(designer, 8_000e6);
        approveNow(address(usdc), 0, d, CALL);
        uint256 n = safe.nonce();
        bytes memory sigs = sign2(hashOf(address(usdc), 0, d, CALL, n));
        assertTrue(safe.execTransaction(address(usdc), 0, d, CALL, 0, 0, 0, address(0), payable(address(0)), sigs));

        // Same bytes again: the nonce moved on, so the old signatures no longer match (Safe GS026).
        vm.expectRevert(bytes("GS026"));
        safe.execTransaction(address(usdc), 0, d, CALL, 0, 0, 0, address(0), payable(address(0)), sigs);
        // Owners re-sign for the new nonce: new hash, no approval.
        execReverts(address(usdc), 0, d, CALL, GorgetGuard.NotApproved.selector);
        assertEq(usdc.balanceOf(designer), 8_000e6, "paid exactly once");
    }

    // ---------------------------------------------------------------- 6. who may approve, and for how long

    function test_06_onlyApproverCanApproveOrRevoke() public {
        vm.prank(attacker);
        vm.expectRevert(GorgetGuard.NotApprover.selector);
        guard.approve(bytes32(uint256(1)), uint64(block.timestamp) + TTL);
        vm.prank(address(safe)); // not even the Safe itself
        vm.expectRevert(GorgetGuard.NotApprover.selector);
        guard.approve(bytes32(uint256(1)), uint64(block.timestamp) + TTL);
        vm.prank(attacker);
        vm.expectRevert(GorgetGuard.NotApprover.selector);
        guard.revoke(bytes32(uint256(1)));
    }

    function test_06b_badExpiryRejected() public {
        vm.startPrank(approver);
        vm.expectRevert(GorgetGuard.BadExpiry.selector);
        guard.approve(bytes32(uint256(1)), uint64(block.timestamp));          // now
        vm.expectRevert(GorgetGuard.BadExpiry.selector);
        guard.approve(bytes32(uint256(1)), uint64(block.timestamp) - 1);      // past
        vm.expectRevert(GorgetGuard.BadExpiry.selector);
        guard.approve(bytes32(uint256(1)), uint64(block.timestamp) + MAX_TTL + 1); // too long
        guard.approve(bytes32(uint256(1)), uint64(block.timestamp) + MAX_TTL);     // max is fine
        vm.stopPrank();
    }

    function test_06c_revokedApprovalReverts() public {
        bytes memory d = payData(designer, 8_000e6);
        bytes32 h = approveNow(address(usdc), 0, d, CALL);
        vm.prank(approver);
        guard.revoke(h);
        execReverts(address(usdc), 0, d, CALL, GorgetGuard.NotApproved.selector);
    }

    // ---------------------------------------------------------------- 7–11. emergency exit

    function test_07_setGuardZeroWithoutScheduleReverts() public {
        execReverts(address(safe), 0, setGuardData(address(0)), CALL, GorgetGuard.NotApproved.selector);
        assertEq(guardOf(), address(guard));
    }

    function test_08_exitOnlyAfterDelay_andTimerResets() public {
        schedule();
        assertEq(guard.removalReadyAt(), block.timestamp + DELAY);

        vm.warp(block.timestamp + DELAY - 1);
        execReverts(address(safe), 0, setGuardData(address(0)), CALL, GorgetGuard.NotApproved.selector);

        vm.warp(block.timestamp + 1);
        assertTrue(exec(address(safe), 0, setGuardData(address(0)), CALL));
        assertEq(guardOf(), address(0), "guard removed");
        assertEq(guard.removalReadyAt(), 0, "timer reset (A3.1)");
    }

    function test_09_staleTimerCannotBeReused() public {
        schedule();
        vm.warp(block.timestamp + DELAY);
        assertTrue(exec(address(safe), 0, setGuardData(address(0)), CALL));
        // Re-attach the same guard later (no guard set, so no approval needed).
        vm.warp(block.timestamp + 30 days);
        assertTrue(exec(address(safe), 0, setGuardData(address(guard)), CALL));
        // Instant removal must NOT work: a fresh schedule + wait is needed.
        execReverts(address(safe), 0, setGuardData(address(0)), CALL, GorgetGuard.NotApproved.selector);
        assertEq(guardOf(), address(guard));
    }

    function test_10_setGuardToOtherGuardReverts() public {
        GorgetGuard other = new GorgetGuard(address(safe), attacker, 0, MAX_TTL);
        execReverts(address(safe), 0, setGuardData(address(other)), CALL, GorgetGuard.NotApproved.selector);
        // Also not after a scheduled removal: exception B only covers setGuard(0).
        schedule();
        vm.warp(block.timestamp + DELAY);
        execReverts(address(safe), 0, setGuardData(address(other)), CALL, GorgetGuard.NotApproved.selector);
        assertEq(guardOf(), address(guard));
    }

    function test_11_cancelRemovalStopsExit() public {
        schedule();
        assertTrue(exec(address(guard), 0, abi.encodeCall(GorgetGuard.cancelRemoval, ()), CALL));
        assertEq(guard.removalReadyAt(), 0);
        vm.warp(block.timestamp + DELAY + 1);
        execReverts(address(safe), 0, setGuardData(address(0)), CALL, GorgetGuard.NotApproved.selector);
    }

    function test_11b_exitExceptionsRefuseRefundsAndDelegatecall() public {
        bytes memory sched = abi.encodeCall(GorgetGuard.scheduleRemoval, ());
        // With a gas refund to the attacker → no longer a "plain" exception → needs approval.
        uint256 n = safe.nonce();
        bytes32 h = safe.getTransactionHash(address(guard), 0, sched, CALL, 0, 0, 1, address(0), attacker, n);
        bytes memory sigs = sign2(h);
        vm.expectRevert(GorgetGuard.NotApproved.selector);
        safe.execTransaction(address(guard), 0, sched, CALL, 0, 0, 1, address(0), payable(attacker), sigs);
        // As a DELEGATECALL → needs approval.
        execReverts(address(guard), 0, sched, DELEGATECALL, GorgetGuard.NotApproved.selector);
        // With ETH attached → needs approval.
        vm.deal(address(safe), 1 ether);
        execReverts(address(guard), 1, sched, CALL, GorgetGuard.NotApproved.selector);
        assertEq(guard.removalReadyAt(), 0);
    }

    // ---------------------------------------------------------------- 12. hidden schedule (A3.2)

    function test_12_scheduleHiddenInMultiSendReverts() public {
        bytes memory batch = abi.encodePacked(
            msEntry(address(usdc), 0, payData(designer, 1_000e6)),
            msEntry(address(guard), 0, abi.encodeCall(GorgetGuard.scheduleRemoval, ()))
        );
        bytes memory d = abi.encodeWithSignature("multiSend(bytes)", batch);
        execReverts(MULTISEND_CALL_ONLY, 0, d, DELEGATECALL, GorgetGuard.NotApproved.selector);
        assertEq(guard.removalReadyAt(), 0, "timer not started");
    }

    function test_12b_legitMultiSendWithApprovalExecutes() public {
        bytes memory batch = abi.encodePacked(
            msEntry(address(usdc), 0, payData(designer, 1_000e6)),
            msEntry(address(usdc), 0, payData(makeAddr("payroll"), 2_000e6))
        );
        bytes memory d = abi.encodeWithSignature("multiSend(bytes)", batch);
        approveNow(MULTISEND_CALL_ONLY, 0, d, DELEGATECALL);
        assertTrue(exec(MULTISEND_CALL_ONLY, 0, d, DELEGATECALL));
        assertEq(usdc.balanceOf(designer), 1_000e6);
        assertEq(usdc.balanceOf(makeAddr("payroll")), 2_000e6);
    }

    // ---------------------------------------------------------------- 13. access control

    function test_13_onlySafeCanCallGuardHooks() public {
        vm.startPrank(attacker);
        vm.expectRevert(GorgetGuard.NotSafe.selector);
        guard.scheduleRemoval();
        vm.expectRevert(GorgetGuard.NotSafe.selector);
        guard.cancelRemoval();
        vm.expectRevert(GorgetGuard.NotSafe.selector);
        guard.checkTransaction(address(safe), 0, setGuardData(address(0)), CALL, 0, 0, 0,
            address(0), payable(address(0)), "", attacker);
        vm.stopPrank();
    }

    function test_13b_constructorRejectsZeroAddresses() public {
        vm.expectRevert(GorgetGuard.ZeroAddress.selector);
        new GorgetGuard(address(0), approver, DELAY, MAX_TTL);
        vm.expectRevert(GorgetGuard.ZeroAddress.selector);
        new GorgetGuard(address(safe), address(0), DELAY, MAX_TTL);
    }

    // ---------------------------------------------------------------- 14. ERC-165

    function test_14_supportsInterface() public view {
        assertTrue(guard.supportsInterface(0xe6d7a83a), "Guard interface (Safe v1.4.1)");
        assertTrue(guard.supportsInterface(0x01ffc9a7), "IERC165");
        assertFalse(guard.supportsInterface(0xffffffff));
        assertFalse(guard.supportsInterface(0x12345678));
    }

    // ---------------------------------------------------------------- 15. fuzz

    function testFuzz_15_randomTxWithoutApprovalReverts(address to, uint96 value, bytes calldata data, bool dc)
        public
    {
        // Exclude the two calls that exception A deliberately allows without approval.
        bytes32 dh = keccak256(data);
        vm.assume(!(to == address(guard) && value == 0 && !dc
            && (dh == keccak256(abi.encodeCall(GorgetGuard.scheduleRemoval, ()))
                || dh == keccak256(abi.encodeCall(GorgetGuard.cancelRemoval, ())))));
        vm.deal(address(safe), type(uint96).max);
        execReverts(to, value, data, dc ? DELEGATECALL : CALL, GorgetGuard.NotApproved.selector);
    }
}
