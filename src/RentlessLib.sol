// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRentless, RentlessConfig} from "./IRentless.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {IERC4626} from "@lattice/interfaces/tokens/IERC4626.sol";
import {CircuitBreakerLib} from "@lattice/security/libraries/CircuitBreakerLib.sol";
import {ERC4626Lib} from "@lattice/tokens/ERC4626/libraries/ERC4626Lib.sol";
import {Math} from "@lattice/utils/libraries/math/Math.sol";

bytes32 constant RENTLESS_SLOT = 0x11fcf2fd489fc5c216faeca13659f720a4db54e26f379658dee8a8e199d20900;
bytes32 constant AGENT_ROLE = keccak256("RENTLESS_AGENT");
bytes32 constant TOP_UP = keccak256("RENTLESS_TOP_UP");
bytes32 constant AGENT_BREAKER = keccak256("RENTLESS_AGENT_BREAKER");
uint256 constant MAX_FIXING_AGE = 36 hours;

struct Fixing {
    uint128 annualUsd6;
    uint64 observedAt;
}

struct Machine {
    bytes32 machineType;
    uint256 shares;
    uint256 periodYieldUsd6;
    uint128 billedAnnualUsd6;
    uint64 dueAt;
    address schedule;
    bool automation;
}

/// @custom:storage-location erc7201:rentless.storage.Endowment
struct RentlessState {
    RentlessConfig config;
    uint256 machineCount;
    uint256 feedPrice;
    uint256 reserveShares;
    mapping(bytes32 => Fixing) fixings;
    mapping(uint256 => Machine) machines;
}

library RentlessLib {
    function state() internal pure returns (RentlessState storage store_) {
        assembly ("memory-safe") { store_.slot := RENTLESS_SLOT }
    }

    function machine(uint256 _id) internal view returns (Machine storage machine_) {
        machine_ = state().machines[_id];
        if (machine_.machineType == 0) revert IRentless.MachineMissing(_id);
    }

    function freshPrice(bytes32 _sku) internal view returns (uint128 annualUsd6_) {
        Fixing storage fixing = state().fixings[_sku];
        if (fixing.annualUsd6 == 0 || block.timestamp > uint256(fixing.observedAt) + MAX_FIXING_AGE) {
            revert IRentless.FixingUnavailable(_sku);
        }
        return fixing.annualUsd6;
    }

    function checkAgent() internal view {
        AccessControlLib.checkRole(AGENT_ROLE);
        CircuitBreakerLib.checkNotTripped(AGENT_BREAKER);
    }

    function validateEconomics(uint16 _yieldBps, uint16 _bufferBps) internal pure {
        if (_yieldBps == 0 || _yieldBps > 10_000 || _bufferBps < 10_000 || _bufferBps > 30_000) {
            revert IRentless.InvalidConfiguration();
        }
    }

    function quote(bytes32 _sku) internal view returns (uint256 principal_) {
        RentlessConfig storage c = state().config;
        return Math.ceilDiv(uint256(freshPrice(_sku)) * c.bufferBps, c.yieldBps);
    }

    function health(uint256 _value, uint256 _annual) internal view returns (uint256 healthWad_) {
        return Math.mulDiv(_value, uint256(state().config.yieldBps) * 1e14, _annual);
    }

    function deposit(uint256 _assets) internal returns (uint256 shares_) {
        if (_assets == 0) revert IRentless.InvalidAmount();
        shares_ = ERC4626Lib.deposit(_assets, address(this));
        if (shares_ == 0 || ERC4626Lib.convertToAssets(shares_) + 1 < _assets) revert IRentless.InvalidAmount();
    }

    function openPeriod(Machine storage _machine, uint64 _start) internal {
        RentlessConfig storage c = state().config;
        _machine.dueAt = _start + c.periodSeconds;
        _machine.billedAnnualUsd6 = state().fixings[_machine.machineType].annualUsd6;
        _machine.periodYieldUsd6 = Math.mulDiv(
            ERC4626Lib.convertToAssets(_machine.shares), uint256(c.yieldBps) * c.periodSeconds, 10_000 * 365 days
        );
    }

    // Rent terms and the simulated yield entitlement are fixed at period start. Each paid unit is backed by assets.
    function settle(uint256 _id, Machine storage _machine, uint256 _elapsed, bool _closing) internal {
        RentlessState storage s = state();
        uint256 rent = Math.ceilDiv(uint256(_machine.billedAnnualUsd6) * _elapsed, 365 days);
        if (rent == 0) return;
        uint256 subsidized = Math.min(
            rent,
            Math.min(
                ERC4626Lib.convertToAssets(s.reserveShares),
                Math.mulDiv(_machine.periodYieldUsd6, _elapsed, s.config.periodSeconds)
            )
        );
        uint256 principal = rent - subsidized;
        uint256 available = ERC4626Lib.convertToAssets(_machine.shares);
        if (principal > available) {
            if (!_closing) revert IRentless.RentUnfunded(rent, available + subsidized);
            emit IRentless.RentShortfall(_id, principal - available);
            principal = available;
            rent = principal + subsidized;
        }
        IERC4626 vault = IERC4626(address(this));
        if (subsidized != 0) s.reserveShares -= vault.withdraw(subsidized, s.config.provider, address(this));
        if (principal != 0) _machine.shares -= vault.withdraw(principal, s.config.provider, address(this));
        emit IRentless.RentPaid(_id, s.config.provider, rent, subsidized, _machine.dueAt);
    }
}
