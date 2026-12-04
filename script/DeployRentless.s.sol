// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RentlessConfig} from "../src/IRentless.sol";
import {RentScheduleFacet} from "../src/RentScheduleFacet.sol";
import {RentlessFacet} from "../src/RentlessFacet.sol";
import {RentlessInit} from "../src/RentlessInit.sol";
import {RentlessOracleFacet} from "../src/RentlessOracleFacet.sol";
import {DiamondLoupeFacet} from "@diamond/facets/DiamondLoupeFacet.sol";
import {ERC165Facet} from "@diamond/facets/ERC165Facet.sol";
import {FacetCut} from "@diamond/libraries/DiamondLib.sol";
import {BaseDeploy} from "@lattice-script/base/BaseDeploy.s.sol";
import {Receive} from "@lattice/Receive.sol";
import {AccessControl} from "@lattice/access/AccessControl.sol";
import {CircuitBreaker} from "@lattice/security/CircuitBreaker.sol";
import {ERC1155} from "@lattice/tokens/ERC1155/ERC1155.sol";
import {ERC20} from "@lattice/tokens/ERC20/ERC20.sol";
import {ERC4626} from "@lattice/tokens/ERC4626/ERC4626.sol";

contract DeployRentless is BaseDeploy {
    error UnsupportedDeploymentChain(uint256 _chainId);

    function run() external returns (address diamond_) {
        RentlessConfig memory config;
        config.admin = vm.envAddress("RENTLESS_ADMIN");
        config.agent = vm.envAddress("RENTLESS_AGENT");
        config.publisher = vm.envAddress("RENTLESS_PUBLISHER");
        config.asset = vm.envAddress("RENTLESS_ASSET");
        config.provider = vm.envAddress("RENTLESS_PROVIDER");
        uint256 period = vm.envOr("RENT_PERIOD_SECONDS", uint256(1 days));
        require(period >= 60 && period <= 28 days, "rent period out of range");
        config.periodSeconds = uint32(period);
        config.yieldBps = 500;
        config.bufferBps = 12_000;
        config.topUpCapacityUsd6 = 5e6;
        config.maxFeedPriceUsd6 = 1e6;
        config.initialFeedPriceUsd6 = 10_000;
        config.minBookingTinybar = 1e8;
        vm.startBroadcast();
        diamond_ = assemble(config);
        vm.stopBroadcast();
    }

    function assemble(RentlessConfig memory _config) public returns (address diamond_) {
        if (block.chainid != 31337 && block.chainid != 296) revert UnsupportedDeploymentChain(block.chainid);
        FacetCut[] memory cuts = new FacetCut[](11);
        cuts[0] = _cut(_facet("ERC165Facet"));
        cuts[1] = _cut(_facet("DiamondLoupeFacet"));
        cuts[2] = _cut(_facet("Receive"));
        cuts[3] = _cut(_facet("AccessControl"));
        cuts[4] = _cut(_facet("CircuitBreaker"));
        bytes4[] memory overridden = new bytes4[](1);
        overridden[0] = ERC20.decimals.selector;
        cuts[5] = _cutExcept(_facet("ERC20"), overridden);
        cuts[6] = _cut(_facet("ERC4626"));
        cuts[7] = _cut(_facet("ERC1155"));
        cuts[8] = _cut(address(new RentlessOracleFacet()));
        cuts[9] = _cut(address(new RentlessFacet()));
        cuts[10] = _cut(address(new RentScheduleFacet()));
        (address init, bytes memory data) =
            _withImmutableIntrospection(address(new RentlessInit()), abi.encodeCall(RentlessInit.init, (_config)));
        diamond_ = _assemble(cuts, init, data);
    }
}
