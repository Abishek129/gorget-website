// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title GorgetAgentWallet
/// @notice The wallet an AI agent pays x402 / EIP-3009 payments from (spec A16, option B).
///         A signature is valid only if BOTH the agent key and the Gorget key signed the same hash
///         (ERC-1271, 2-of-2). The only other function returns funds to the owning Safe.
/// @dev Circle USDC (FiatTokenV2) calls isValidSignature read-only (STATICCALL) for contract
///      senders of transferWithAuthorization(..., bytes). Verified on a Base Sepolia fork (STEPS.md
///      Step 14). Limits are enforced off-chain by Gorget; the hard on-chain limit is this balance.
contract GorgetAgentWallet {
    using SafeERC20 for IERC20;

    bytes4 internal constant MAGIC = 0x1626ba7e; // IERC1271.isValidSignature.selector
    bytes4 internal constant INVALID = 0xffffffff;

    address public immutable agentSigner;
    address public immutable gorgetSigner;
    address public immutable safe;

    event WithdrawnToSafe(address indexed token, uint256 amount);

    error NotSafe();
    error BadSigners();

    constructor(address _agentSigner, address _gorgetSigner, address _safe) {
        if (_agentSigner == address(0) || _gorgetSigner == address(0) || _safe == address(0) || _agentSigner == _gorgetSigner) {
            revert BadSigners();
        }
        agentSigner = _agentSigner;
        gorgetSigner = _gorgetSigner;
        safe = _safe;
    }

    /// @notice ERC-1271. `sig` = agentSig (65 bytes) ‖ gorgetSig (65 bytes). Never reverts.
    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        if (sig.length != 130) return INVALID;
        (address a, ECDSA.RecoverError ea,) = ECDSA.tryRecoverCalldata(hash, sig[0:65]);
        (address g, ECDSA.RecoverError eg,) = ECDSA.tryRecoverCalldata(hash, sig[65:130]);
        bool ok = ea == ECDSA.RecoverError.NoError && eg == ECDSA.RecoverError.NoError
            && a == agentSigner && g == gorgetSigner;
        return ok ? MAGIC : INVALID;
    }

    /// @notice Recovery: the Safe (through its guard) pulls tokens back. Funds can only go to the Safe.
    function withdrawToSafe(address token, uint256 amount) external {
        if (msg.sender != safe) revert NotSafe();
        IERC20(token).safeTransfer(safe, amount);
        emit WithdrawnToSafe(token, amount);
    }
}
