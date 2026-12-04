// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRentless, RentlessConfig} from "./IRentless.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {IERC4626} from "@lattice/interfaces/tokens/IERC4626.sol";
import {CircuitBreakerLib} from "@lattice/security/libraries/CircuitBreakerLib.sol";
import {ERC20Lib} from "@lattice/tokens/ERC20/libraries/ERC20Lib.sol";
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
    uint32 rentRoundingCredit;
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
        uint256 rent = _accrueRent(_machine, _elapsed);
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
        if (rent != 0) _disburse(_id, _machine, rent, subsidized, _closing);
    }

    function _accrueRent(Machine storage _machine, uint256 _elapsed) private returns (uint256 rent_) {
        // Carry the fraction prepaid by a previous ceiling, in micro-USD times seconds.
        uint256 accrued = uint256(_machine.billedAnnualUsd6) * _elapsed;
        uint256 credit = _machine.rentRoundingCredit;
        if (accrued <= credit) {
            _machine.rentRoundingCredit = uint32(credit - accrued);
            return 0;
        }
        accrued -= credit;
        rent_ = Math.ceilDiv(accrued, 365 days);
        _machine.rentRoundingCredit = uint32(rent_ * 365 days - accrued);
    }

    function _disburse(uint256 _id, Machine storage _machine, uint256 _rent, uint256 _subsidized, bool _closing)
        private
    {
        RentlessState storage s = state();
        uint256 reserveDebit = _subsidized == 0 ? 0 : ERC4626Lib.previewWithdraw(_subsidized);
        address provider = s.config.provider;
        uint256 shares;
        try IERC4626(address(this)).withdraw(_rent, provider, address(this)) returns (uint256 burned_) {
            shares = burned_;
            emit IRentless.RentPaid(_id, provider, _rent, _subsidized, _machine.dueAt);
        } catch (bytes memory reason) {
            if (!_closing || bytes4(reason) != IERC4626.SafeERC20FailedOperation.selector) {
                assembly ("memory-safe") {
                    revert(add(reason, 0x20), mload(reason))
                }
            }
            // A provider unable to receive the asset can redeem these shares to an eligible account.
            shares = ERC4626Lib.previewWithdraw(_rent);
            ERC20Lib._transfer(address(this), provider, shares);
            emit IRentless.RentCreditedInShares(_id, provider, _rent, _subsidized, shares);
        }
        s.reserveShares -= reserveDebit;
        _machine.shares -= shares - reserveDebit;
    }
}
