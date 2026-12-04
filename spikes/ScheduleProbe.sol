// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IHederaScheduleService} from "@lattice/interfaces/external/hedera/IHederaScheduleService.sol";

/// @notice Two-callback HIP-1215 diagnostic, deliberately independent of vault and USDC setup.
contract ScheduleProbe {
    address private immutable operator;
    IHederaScheduleService private constant HSS = IHederaScheduleService(address(0x16b));
    bytes32 private constant SLOT = keccak256("rentless.spike.schedule");

    struct State {
        uint256 count;
        uint256 nextAt;
        address schedule;
    }
    event ProbeScheduled(address indexed schedule, uint256 at);
    event ProbeExecuted(uint256 count, uint256 timestamp);

    constructor(address _operator) {
        require(_operator != address(0));
        operator = _operator;
    }

    function state() private pure returns (State storage state_) {
        bytes32 slot = SLOT;
        assembly ("memory-safe") { state_.slot := slot }
    }

    function start() external payable {
        require(msg.sender == operator && state().nextAt == 0 && state().count == 0, "operator or existing run");
        book();
    }

    function book() private {
        require(address(this).balance >= 1e8, "fund at least one HBAR in tinybars");
        uint256 at = block.timestamp + 60;
        require(HSS.hasScheduleCapacity(at, 3_000_000), "slot busy");
        (int64 code, address schedule) =
            HSS.scheduleCall(address(this), at, 3_000_000, 0, abi.encodeCall(this.tick, ()));
        require(code == 22 && schedule != address(0), "schedule refused");
        state().nextAt = at;
        state().schedule = schedule;
        emit ProbeScheduled(schedule, at);
    }

    function tick() external {
        State storage s = state();
        require(
            msg.sender == address(this) && s.nextAt != 0 && block.timestamp >= s.nextAt, "expected scheduled self call"
        );
        ++s.count;
        emit ProbeExecuted(s.count, block.timestamp);
        s.nextAt = 0;
        s.schedule = address(0);
        if (s.count == 1) book();
    }

    function probeStatus() external view returns (uint256 executions_, uint256 nextTime_, address schedule_) {
        State storage s = state();
        return (s.count, s.nextAt, s.schedule);
    }

    function returnBudget() external {
        require(msg.sender == operator, "operator only");
        (bool ok,) = payable(operator).call{value: address(this).balance}("");
        require(ok, "return failed");
    }

    function exportSelectors() external pure returns (bytes memory selectors_) {
        return
            abi.encodePacked(
                this.start.selector, this.tick.selector, this.probeStatus.selector, this.returnBudget.selector
            );
    }
}
