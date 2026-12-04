// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DeployAccessControl} from "@lattice-script/base/access/DeployAccessControl.s.sol";

/// @notice Keeps the canonical Lattice recipe behind a stable project artifact name.
contract S1Smoke is DeployAccessControl {
    error UnsupportedDeploymentChain(uint256 _chainId);

    constructor() {
        uint256 chainId = block.chainid;
        if (chainId != 31337 && chainId != 296) {
            revert UnsupportedDeploymentChain(chainId);
        }
    }
}
