// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {S2Schedule} from "../script/S2Schedule.s.sol";
import {ScheduleProbe} from "../spikes/ScheduleProbe.sol";
import {MockScheduleService} from "./Rentless.t.sol";
import {Test} from "forge-std/Test.sol";

contract ScheduleProbeTest is Test {
    function testProbeFailsWithoutHBARAndStopsAfterTwoCallbacks() public {
        address operator = address(0xcafe);
        S2Schedule recipe = S2Schedule(deployCode("S2Schedule.s.sol:S2Schedule"));
        ScheduleProbe probe = ScheduleProbe(recipe.assemble(operator));
        MockScheduleService hss = MockScheduleService(address(0x16b));
        vm.etch(address(hss), address(new MockScheduleService()).code);
        hss.configure(false, 22);
        vm.prank(operator);
        vm.expectRevert();
        probe.start();
        vm.deal(operator, 1e8);
        vm.prank(operator);
        probe.start{value: 1e8}();
        vm.warp(hss.expiry());
        vm.prank(address(probe));
        probe.tick();
        vm.warp(hss.expiry());
        vm.prank(address(probe));
        probe.tick();
        (uint256 count, uint256 nextAt, address booked) = probe.probeStatus();
        assertEq(count, 2);
        assertEq(nextAt, 0);
        assertEq(booked, address(0));
        assertEq(hss.count(), 2);
        vm.prank(operator);
        probe.returnBudget();
        assertEq(operator.balance, 1e8);
    }
}
