// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ScheduleProbe} from "../spikes/ScheduleProbe.sol";
import {FacetCut} from "@diamond/libraries/DiamondLib.sol";
import {BaseDeploy} from "@lattice-script/base/BaseDeploy.s.sol";

contract S2Schedule is BaseDeploy {
    function run(address _operator) external returns (address diamond_) {
        require(block.chainid == 296, "Hedera testnet only");
        vm.startBroadcast(_operator);
        diamond_ = assemble(_operator);
        vm.stopBroadcast();
    }

    function assemble(address _operator) public returns (address diamond_) {
        require(block.chainid == 296 || block.chainid == 31337, "testnet or local only");
        FacetCut[] memory cuts = new FacetCut[](2);
        cuts[0] = _cut(_facet("DiamondLoupeFacet"));
        cuts[1] = _cut(address(new ScheduleProbe(_operator)));
        diamond_ = _assemble(cuts, address(0), "");
    }
}
