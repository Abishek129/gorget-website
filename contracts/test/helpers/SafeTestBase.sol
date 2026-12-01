// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Enum} from "@safe-global/safe-contracts/common/Enum.sol";

/// The Safe v1.4.1 functions the tests call (checked against lib/safe-smart-account, tag v1.4.1).
interface ISafe {
    function setup(
        address[] calldata owners, uint256 threshold, address to, bytes calldata data,
        address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver
    ) external;
    function execTransaction(
        address to, uint256 value, bytes calldata data, Enum.Operation operation,
        uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken,
        address payable refundReceiver, bytes memory signatures
    ) external payable returns (bool);
    function getTransactionHash(
        address to, uint256 value, bytes calldata data, Enum.Operation operation,
        uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken,
        address refundReceiver, uint256 nonce
    ) external view returns (bytes32);
    function nonce() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function getStorageAt(uint256 offset, uint256 length) external view returns (bytes memory);
    function setGuard(address guard) external;
}

interface ISafeProxyFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external returns (address proxy);
}

/// Deploys a REAL 2-of-3 Safe (official SafeProxyFactory + SafeL2 v1.4.1) on a Base Sepolia fork,
/// and signs/executes Safe transactions with real owner keys.
abstract contract SafeTestBase is Test {
    // Safe v1.4.1 on Base Sepolia (safe-deployments commit 7dcfd95, code hashes verified in Phase 0).
    address constant SAFE_L2 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address constant PROXY_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address constant MULTISEND_CALL_ONLY = 0x9641d764fc13c8B624c04430C7356C1C7C8102e2;
    address constant FALLBACK_HANDLER = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;
    bytes32 constant GUARD_STORAGE_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8;

    ISafe internal safe;
    address internal priya; uint256 internal priyaKey;
    address internal arjun; uint256 internal arjunKey;
    address internal meera; uint256 internal meeraKey;

    function _forkAndDeploySafe() internal {
        vm.createSelectFork(vm.envString("BASE_SEPOLIA_RPC_URL"), vm.envUint("FORK_BLOCK_NUMBER"));
        require(block.chainid == 84532, "not Base Sepolia");
        require(SAFE_L2.code.length > 0 && PROXY_FACTORY.code.length > 0, "Safe contracts missing on fork");

        (priya, priyaKey) = makeAddrAndKey("priya");
        (arjun, arjunKey) = makeAddrAndKey("arjun");
        (meera, meeraKey) = makeAddrAndKey("meera");
        address[] memory owners = new address[](3);
        owners[0] = priya; owners[1] = arjun; owners[2] = meera;

        bytes memory init = abi.encodeCall(
            ISafe.setup, (owners, 2, address(0), "", FALLBACK_HANDLER, address(0), 0, payable(address(0)))
        );
        safe = ISafe(ISafeProxyFactory(PROXY_FACTORY).createProxyWithNonce(SAFE_L2, init, 0));
        assertEq(address(uint160(uint256(vm.load(address(safe), 0)))), SAFE_L2, "slot 0 = SafeL2");
        assertEq(safe.getThreshold(), 2);
    }

    function guardOf() internal view returns (address) {
        return address(uint160(uint256(vm.load(address(safe), GUARD_STORAGE_SLOT))));
    }

    /// safeTxHash the way the backend computes it: all gas/refund fields 0, current nonce.
    function hashOf(address to, uint256 value, bytes memory data, Enum.Operation op, uint256 n)
        internal view returns (bytes32)
    {
        return safe.getTransactionHash(to, value, data, op, 0, 0, 0, address(0), address(0), n);
    }

    /// Two owner signatures (Priya + Arjun), sorted by signer address as Safe requires (GS026).
    function sign2(bytes32 h) internal view returns (bytes memory) {
        (uint256 ka, uint256 kb) = priya < arjun ? (priyaKey, arjunKey) : (arjunKey, priyaKey);
        (uint8 v1, bytes32 r1, bytes32 s1) = vm.sign(ka, h);
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(kb, h);
        return abi.encodePacked(r1, s1, v1, r2, s2, v2);
    }

    /// Sign with 2 owners at the current nonce and execute (no gas refund fields).
    function exec(address to, uint256 value, bytes memory data, Enum.Operation op) internal returns (bool) {
        bytes memory sigs = sign2(hashOf(to, value, data, op, safe.nonce()));
        return safe.execTransaction(to, value, data, op, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    /// Sign first, THEN expect the revert, so the expectation applies to execTransaction itself
    /// (vm.expectRevert only watches the very next call, and signing makes view calls).
    function execReverts(address to, uint256 value, bytes memory data, Enum.Operation op, bytes4 err) internal {
        bytes memory sigs = sign2(hashOf(to, value, data, op, safe.nonce()));
        vm.expectRevert(err);
        safe.execTransaction(to, value, data, op, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    function setGuardData(address g) internal pure returns (bytes memory) {
        return abi.encodeCall(ISafe.setGuard, (g));
    }

    /// One CALL entry in MultiSendCallOnly's packed format: op(1) | to(20) | value(32) | len(32) | data.
    function msEntry(address to, uint256 value, bytes memory data) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0), to, value, data.length, data);
    }
}
