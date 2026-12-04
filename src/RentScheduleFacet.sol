// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRentless} from "./IRentless.sol";
import {Machine, RentlessLib} from "./RentlessLib.sol";
import {AccessControlLib} from "@lattice/access/libraries/AccessControlLib.sol";
import {HederaResponseCodes} from "@lattice/interfaces/external/hedera/HederaResponseCodes.sol";
import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";
import {IHederaTokenService} from "@lattice/interfaces/external/hedera/IHederaTokenService.sol";

contract RentScheduleFacet {
    IHederaScheduleService private constant HSS = IHederaScheduleService(address(0x16b));
    uint256 private constant CALLBACK_GAS = 3_000_000;

    function associateAsset() external {
        AccessControlLib.checkRole(0x00);
        address token = RentlessLib.state().config.asset;
        int64 code = IHederaTokenService(address(0x167)).associateToken(address(this), token);
        if (code != HederaResponseCodes.SUCCESS && code != HederaResponseCodes.TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT) {
            revert IRentless.ServiceFailure(code);
        }
        emit IRentless.AssetAssociated(token, code);
    }

    function armRent(uint256 _machineId) external payable {
        RentlessLib.checkAgent();
        Machine storage m = RentlessLib.machine(_machineId);
        if (m.schedule != address(0)) {
            if (block.timestamp <= m.dueAt) revert IRentless.ScheduleExists();
            _pay(_machineId, m);
            return;
        }
        m.automation = true;
        _book(_machineId, m);
    }

    function withdrawBookingBudget(uint256 _tinybars) external {
        AccessControlLib.checkRole(0x00);
        if (_tinybars == 0 || _tinybars > address(this).balance) revert IRentless.InvalidAmount();
        (bool ok,) = payable(msg.sender).call{value: _tinybars}("");
        if (!ok) revert IRentless.BookingUnavailable();
        emit IRentless.BookingBudgetReturned(msg.sender, _tinybars);
    }

    function payRent(uint256 _machineId, uint64 _dueAt) external {
        Machine storage m = RentlessLib.machine(_machineId);
        if (_dueAt != m.dueAt || block.timestamp < _dueAt) revert IRentless.RentNotDue();
        _pay(_machineId, m);
    }

    function _pay(uint256 _machineId, Machine storage _machine) private {
        uint256 period = RentlessLib.state().config.periodSeconds;
        uint256 periodsDue = 1 + (block.timestamp - _machine.dueAt) / period;
        uint64 lastDue = uint64(uint256(_machine.dueAt) + (periodsDue - 1) * period);
        if (periodsDue > 1) emit IRentless.RentCaughtUp(_machineId, _machine.dueAt, lastDue, periodsDue);
        _machine.schedule = address(0);
        RentlessLib.settle(_machineId, _machine, periodsDue * period, false);
        RentlessLib.openPeriod(_machine, lastDue);
        if (_machine.automation) {
            // A failed next booking must not roll back the provider's settled invoice.
            try IRentless(address(this)).bookNext(_machineId) {}
            catch {
                emit IRentless.RentBookingDeferred(_machineId, _machine.dueAt);
            }
        }
    }

    function bookNext(uint256 _machineId) external {
        if (msg.sender != address(this)) revert IRentless.SelfCallRequired();
        _book(_machineId, RentlessLib.machine(_machineId));
    }

    function _book(uint256 _id, Machine storage _machine) private {
        if (address(this).balance < RentlessLib.state().config.minBookingTinybar) {
            revert IRentless.BookingUnavailable();
        }
        uint256 at = _machine.dueAt > block.timestamp + 4 ? _machine.dueAt : block.timestamp + 5;
        if (!HSS.hasScheduleCapacity(at, CALLBACK_GAS)) revert IRentless.BookingUnavailable();
        (int64 response, address schedule) = HSS.scheduleCall(
            address(this), at, CALLBACK_GAS, 0, abi.encodeCall(IRentless.payRent, (_id, _machine.dueAt))
        );
        if (response != HederaResponseCodes.SUCCESS || schedule == address(0)) {
            revert IRentless.ServiceFailure(response);
        }
        _machine.schedule = schedule;
        emit IRentless.RentScheduled(_id, schedule, _machine.dueAt, at);
    }

    function exportSelectors() external pure returns (bytes memory selectors_) {
        return abi.encodePacked(
            this.associateAsset.selector,
            this.armRent.selector,
            this.payRent.selector,
            this.bookNext.selector,
            this.withdrawBookingBudget.selector
        );
    }
}
