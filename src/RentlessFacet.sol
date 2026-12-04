// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRentless, RentlessConfig} from "./IRentless.sol";
import {AGENT_BREAKER, Machine, RentlessLib, RentlessState, TOP_UP} from "./RentlessLib.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {IERC4626} from "@lattice/interfaces/tokens/IERC4626.sol";
import {CircuitBreakerLib} from "@lattice/security/libraries/CircuitBreakerLib.sol";
import {RateLimiterLib} from "@lattice/security/libraries/RateLimiterLib.sol";
import {ERC1155Lib} from "@lattice/tokens/ERC1155/libraries/ERC1155Lib.sol";
import {ERC4626Lib} from "@lattice/tokens/ERC4626/libraries/ERC4626Lib.sol";

contract RentlessFacet {
    function configuration() external view returns (RentlessConfig memory config_) {
        return RentlessLib.state().config;
    }

    function setEconomics(uint16 _yieldBps, uint16 _bufferBps) external {
        AccessControlLib.checkRole(0x00);
        RentlessLib.validateEconomics(_yieldBps, _bufferBps);
        RentlessConfig storage c = RentlessLib.state().config;
        c.yieldBps = _yieldBps;
        c.bufferBps = _bufferBps;
        emit IRentless.EconomicsChanged(_yieldBps, _bufferBps);
    }

    function quote(bytes32 _machineType) external view returns (uint256 principalUsd6_) {
        return RentlessLib.quote(_machineType);
    }

    function feedPrice() external view returns (uint256 priceUsd6_) {
        return RentlessLib.state().feedPrice;
    }

    function machineCount() external view returns (uint256 count_) {
        return RentlessLib.state().machineCount;
    }

    function availableTopUp() external view returns (uint256 assetsUsd6_) {
        return RateLimiterLib.getAvailable(TOP_UP);
    }

    function position(uint256 _machineId)
        external
        view
        returns (bytes32 machineType_, uint256 valueUsd6_, uint256 healthWad_, uint64 dueAt_, address schedule_)
    {
        Machine storage m = RentlessLib.machine(_machineId);
        valueUsd6_ = ERC4626Lib.convertToAssets(m.shares);
        healthWad_ = RentlessLib.health(valueUsd6_, RentlessLib.state().fixings[m.machineType].annualUsd6);
        return (m.machineType, valueUsd6_, healthWad_, m.dueAt, m.schedule);
    }

    function endow(bytes32 _machineType, uint256 _maxPrincipalUsd6) external returns (uint256 machineId_) {
        uint256 principal = RentlessLib.quote(_machineType);
        if (principal > _maxPrincipalUsd6) revert IRentless.PrincipalLimit(principal, _maxPrincipalUsd6);
        RentlessState storage s = RentlessLib.state();
        uint256 shares = RentlessLib.deposit(principal);
        machineId_ = ++s.machineCount;
        Machine storage m = s.machines[machineId_];
        m.machineType = _machineType;
        m.shares = shares;
        RentlessLib.openPeriod(m, uint64(block.timestamp));
        emit IRentless.MachineEndowed(machineId_, _machineType, msg.sender, principal);
        ERC1155Lib._mint(msg.sender, machineId_, 1, "");
    }

    function topUp(uint256 _machineId, uint256 _assets) external {
        RentlessLib.checkAgent();
        Machine storage m = RentlessLib.machine(_machineId);
        RateLimiterLib._consume(TOP_UP, _assets);
        CircuitBreakerLib._recordObservation(AGENT_BREAKER, _assets);
        m.shares += RentlessLib.deposit(_assets);
        emit IRentless.EndowmentIncreased(_machineId, msg.sender, _assets);
    }

    function setFeedPrice(uint256 _priceUsd6) external {
        RentlessLib.checkAgent();
        RentlessState storage s = RentlessLib.state();
        if (_priceUsd6 == 0 || _priceUsd6 > s.config.maxFeedPriceUsd6) revert IRentless.InvalidAmount();
        s.feedPrice = _priceUsd6;
        emit IRentless.FeedPriceChanged(_priceUsd6);
    }

    function migrate(uint256 _machineId, bytes32 _cheaperType) external {
        RentlessLib.checkAgent();
        Machine storage m = RentlessLib.machine(_machineId);
        if (RentlessLib.freshPrice(_cheaperType) >= RentlessLib.freshPrice(m.machineType)) {
            revert IRentless.ExpensiveMigration();
        }
        m.machineType = _cheaperType;
        emit IRentless.MachineMigrated(_machineId, _cheaperType);
    }

    function windDown(uint256 _machineId, address _holder) external {
        Machine storage m = RentlessLib.machine(_machineId);
        if (msg.sender != _holder) {
            RentlessLib.checkAgent();
            if (
                RentlessLib.health(ERC4626Lib.convertToAssets(m.shares), RentlessLib.freshPrice(m.machineType))
                    >= 0.5e18
            ) {
                revert IRentless.WindDownDenied();
            }
        }
        if (ERC1155Lib.balanceOf(_holder, _machineId) != 1) revert IRentless.WindDownDenied();
        ERC1155Lib._burn(_holder, _machineId, 1);
        uint256 period = RentlessLib.state().config.periodSeconds;
        uint256 elapsed = block.timestamp - (m.dueAt - period);
        RentlessLib.settle(_machineId, m, elapsed, true);
        uint256 shares = m.shares;
        delete RentlessLib.state().machines[_machineId];
        uint256 assets = shares == 0 ? 0 : IERC4626(address(this)).redeem(shares, _holder, address(this));
        emit IRentless.MachineClosed(_machineId, _holder, assets);
    }

    function fundSimulationReserve(uint256 _assets) external {
        RentlessLib.state().reserveShares += RentlessLib.deposit(_assets);
        emit IRentless.SimulationReserveFunded(msg.sender, _assets);
    }

    function simulationReserve() external view returns (uint256 assetsUsd6_) {
        return ERC4626Lib.convertToAssets(RentlessLib.state().reserveShares);
    }

    function withdrawSimulationReserve(uint256 _assets) external {
        AccessControlLib.checkRole(0x00);
        RentlessState storage s = RentlessLib.state();
        if (_assets == 0 || _assets > ERC4626Lib.convertToAssets(s.reserveShares)) revert IRentless.InvalidAmount();
        s.reserveShares -= IERC4626(address(this)).withdraw(_assets, msg.sender, address(this));
        emit IRentless.SimulationReserveReturned(msg.sender, _assets);
    }

    function exportSelectors() external pure returns (bytes memory selectors_) {
        return bytes.concat(
            abi.encodePacked(
                this.configuration.selector,
                this.setEconomics.selector,
                this.quote.selector,
                this.feedPrice.selector,
                this.machineCount.selector,
                this.availableTopUp.selector,
                this.position.selector,
                this.endow.selector
            ),
            abi.encodePacked(
                this.topUp.selector,
                this.setFeedPrice.selector,
                this.migrate.selector,
                this.windDown.selector,
                this.fundSimulationReserve.selector,
                this.simulationReserve.selector,
                this.withdrawSimulationReserve.selector
            )
        );
    }
}
