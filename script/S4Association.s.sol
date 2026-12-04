// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRentless} from "../src/IRentless.sol";
import {IERC20} from "@lattice/interfaces/tokens/IERC20.sol";
import {IERC4626} from "@lattice/interfaces/tokens/IERC4626.sol";
import {Script} from "forge-std/Script.sol";

/// @notice Moves one micro-USDC into and out of an already deployed testnet Rentless vault.
contract S4Association is Script {
    function run(address _diamond, address _admin) external {
        require(block.chainid == 296, "Hedera testnet only");
        IERC4626 vault = IERC4626(_diamond);
        IERC20 token = IERC20(vault.asset());
        require(address(token) == address(uint160(429274)), "expected testnet USDC 0.0.429274");
        require(IRentless(_diamond).configuration().admin == _admin, "expected deployment administrator");
        require(token.balanceOf(_admin) >= 1 && vault.previewDeposit(1) != 0, "one micro-USDC deposit unavailable");
        vm.startBroadcast(_admin);
        IRentless(_diamond).associateAsset();
        require(token.approve(_diamond, 1), "asset approval failed");
        uint256 shares = vault.deposit(1, _admin);
        require(vault.redeem(shares, _admin, _admin) == 1, "micro-USDC did not round trip");
        vm.stopBroadcast();
    }
}
