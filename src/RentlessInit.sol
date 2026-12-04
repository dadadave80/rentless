// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRentless, RentlessConfig} from "./IRentless.sol";
import {AGENT_BREAKER, AGENT_ROLE, RentlessLib, TOP_UP} from "./RentlessLib.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {IERC20} from "@lattice/interfaces/tokens/IERC20.sol";
import {CircuitBreakerLib} from "@lattice/security/libraries/CircuitBreakerLib.sol";
import {RateLimiterLib} from "@lattice/security/libraries/RateLimiterLib.sol";
import {ERC1155Lib} from "@lattice/tokens/ERC1155/libraries/ERC1155Lib.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
import {ERC4626Lib} from "@lattice/tokens/ERC4626/libraries/ERC4626Lib.sol";

contract RentlessInit {
    function init(RentlessConfig calldata _config) external {
        RentlessLib.validateEconomics(_config.yieldBps, _config.bufferBps);
        if (
            _config.admin == address(0) || _config.agent == address(0) || _config.publisher == address(0)
                || _config.provider == address(0) || _config.provider == address(this) || _config.admin == _config.agent
                || _config.asset == address(this) || IERC20(_config.asset).decimals() != 6 || _config.periodSeconds < 60
                || _config.periodSeconds > 28 days || _config.minBookingTinybar == 0
                || _config.topUpCapacityUsd6 < 86400 || _config.initialFeedPriceUsd6 == 0
                || _config.initialFeedPriceUsd6 > _config.maxFeedPriceUsd6
        ) revert IRentless.InvalidConfiguration();
        AccessControlLib.__AccessControl_init(_config.admin);
        AccessControlLib._grantRole(AGENT_ROLE, _config.agent);
        ERC20Lib.__ERC20_init("Rentless Endowment Share", "rUSD");
        ERC4626Lib.__ERC4626_init(_config.asset, 6);
        ERC1155Lib.__ERC1155_init("");
        RateLimiterLib._configure(TOP_UP, _config.topUpCapacityUsd6, _config.topUpCapacityUsd6 / 86400);
        CircuitBreakerLib.__CircuitBreaker_init();
        CircuitBreakerLib._setThreshold(AGENT_BREAKER, uint256(_config.topUpCapacityUsd6) * 2, 1 days);
        RentlessLib.state().config = _config;
        RentlessLib.state().feedPrice = _config.initialFeedPriceUsd6;
    }
}
