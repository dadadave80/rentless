// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ERC20} from "@lattice/tokens/ERC20/ERC20.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {InitializableLib} from "@lattice/utils/libraries/InitializableLib.sol";

/// @notice Six-decimal simulated collateral for local runs and the explicitly labelled testnet fallback.
contract DemoUSD is ERC20 {
    error UnsupportedChain();

    constructor(address _recipient, uint256 _supply) {
        if (block.chainid != 296 && block.chainid != 31337) revert UnsupportedChain();
        bytes32 slot = InitializableLib.preInitializer();
        ERC20Lib.__ERC20_init("Rentless Simulated USD", "demoUSD");
        InitializableLib.postInitializer(slot);
        ERC20Lib._mint(_recipient, _supply);
    }

    function decimals() public pure override returns (uint8 decimals_) {
        return 6;
    }
}
