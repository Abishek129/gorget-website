// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.28;

import {BaseGuard} from "@safe-global/safe-contracts/base/GuardManager.sol";
import {Enum} from "@safe-global/safe-contracts/common/Enum.sol";

/// Minimal view of the Safe v1.4.1 functions this guard needs.
interface ISafeView {
    function nonce() external view returns (uint256);
    function getTransactionHash(
        address to, uint256 value, bytes calldata data, Enum.Operation operation,
        uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken,
        address refundReceiver, uint256 _nonce
    ) external view returns (bytes32);
}

/// @title GorgetGuard
/// @notice Safe Guard that only lets a transaction execute if the Gorget backend approved its exact
///         safeTxHash (single use, short expiry). Includes a slow, visible emergency exit so the owners
///         can remove the guard without Gorget. Spec section 6 + amendment A3.
contract GorgetGuard is BaseGuard {
    address public immutable safe;
    address public immutable approver;
    uint64 public immutable removalDelay; // emergency-exit wait (prototype 600 s, production 48 h)
    uint64 public immutable maxTtl;       // longest allowed approval lifetime (A3.5)

    mapping(bytes32 safeTxHash => uint64 expiry) public approvals;
    uint64 public removalReadyAt; // 0 = no removal scheduled

    event Approved(bytes32 indexed safeTxHash, uint64 expiry);
    event Revoked(bytes32 indexed safeTxHash);
    event ApprovalUsed(bytes32 indexed safeTxHash);
    event RemovalScheduled(uint64 readyAt);
    event RemovalCancelled();
    event RemovalExecuted();

    error NotApprover();
    error NotSafe();
    error NotApproved();
    error ApprovalExpired();
    error BadExpiry();
    error ZeroAddress();

    constructor(address _safe, address _approver, uint64 _removalDelay, uint64 _maxTtl) {
        if (_safe == address(0) || _approver == address(0)) revert ZeroAddress();
        safe = _safe;
        approver = _approver;
        removalDelay = _removalDelay;
        maxTtl = _maxTtl;
    }

    modifier onlySafe() {
        if (msg.sender != safe) revert NotSafe();
        _;
    }

    // ---------------------------------------------------------------- approvals (Gorget backend)

    function approve(bytes32 safeTxHash, uint64 expiry) external {
        if (msg.sender != approver) revert NotApprover();
        if (expiry <= block.timestamp || expiry > block.timestamp + maxTtl) revert BadExpiry();
        approvals[safeTxHash] = expiry;
        emit Approved(safeTxHash, expiry);
    }

    function revoke(bytes32 safeTxHash) external {
        if (msg.sender != approver) revert NotApprover();
        delete approvals[safeTxHash];
        emit Revoked(safeTxHash);
    }

    // ---------------------------------------------------------------- emergency exit (owners)

    function scheduleRemoval() external onlySafe {
        uint64 readyAt = uint64(block.timestamp) + removalDelay;
        removalReadyAt = readyAt;
        emit RemovalScheduled(readyAt);
    }

    function cancelRemoval() external onlySafe {
        removalReadyAt = 0;
        emit RemovalCancelled();
    }

    // ---------------------------------------------------------------- Safe hooks

    function checkTransaction(
        address to, uint256 value, bytes memory data, Enum.Operation operation,
        uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken,
        address payable refundReceiver, bytes memory, address
    ) external override onlySafe {
        // The two exit exceptions need no Gorget approval, so they must be plain calls with no ETH
        // and no gas refund (a refund could pay an attacker, spec A5).
        bool plain = operation == Enum.Operation.Call && value == 0 && safeTxGas == 0 && baseGas == 0
            && gasPrice == 0 && gasToken == address(0) && refundReceiver == address(0);

        if (plain) {
            bytes32 d = keccak256(data);
            // Exception A: schedule / cancel the timelocked removal.
            if (to == address(this)
                && (d == keccak256(abi.encodeCall(this.scheduleRemoval, ()))
                    || d == keccak256(abi.encodeCall(this.cancelRemoval, ())))) {
                return;
            }
            // Exception B: remove the guard after the delay. Reset the timer so it can't be reused (A3.1).
            if (to == safe && d == keccak256(abi.encodeWithSignature("setGuard(address)", address(0)))
                && removalReadyAt != 0 && block.timestamp >= removalReadyAt) {
                removalReadyAt = 0;
                emit RemovalExecuted();
                return;
            }
        }

        // Normal path: this exact transaction must have a live Gorget approval.
        // The Safe has already incremented its nonce before calling us, hence nonce() - 1.
        bytes32 h = ISafeView(safe).getTransactionHash(
            to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver,
            ISafeView(safe).nonce() - 1
        );
        uint64 expiry = approvals[h];
        if (expiry == 0) revert NotApproved();
        if (block.timestamp > expiry) revert ApprovalExpired();
        delete approvals[h]; // single use
        emit ApprovalUsed(h);
    }

    function checkAfterExecution(bytes32, bool) external override {}
}
