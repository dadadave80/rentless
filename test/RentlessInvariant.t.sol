// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DemoUSD} from "../src/DemoUSD.sol";
import {IRentless} from "../src/IRentless.sol";
import {RentlessFixture} from "./Rentless.t.sol";
import {IERC4626} from "@lattice/interfaces/tokens/IERC4626.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {Vm} from "forge-std/Vm.sol";

contract AccountingHandler is StdCheats {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    IRentless private immutable app;
    DemoUSD private immutable token;
    address private immutable agent;
    address private immutable owner;
    uint256 public paid;

    constructor(IRentless _app, DemoUSD _token, address _agent, address _owner) {
        app = _app;
        token = _token;
        agent = _agent;
        owner = _owner;
    }

    function fundReserve(uint32 _assets) external {
        uint256 amount = uint256(_assets) % 2e6 + 1;
        VM.prank(owner);
        app.fundSimulationReserve(amount);
    }

    function increase(uint32 _assets, bool _second) external {
        uint256 available = app.availableTopUp();
        if (available == 0) return;
        uint256 amount = uint256(_assets) % available + 1;
        if (token.balanceOf(agent) < amount) return;
        VM.prank(agent);
        app.topUp(_second ? 2 : 1, amount);
    }

    function advanceAndPay(bool _second) external {
        uint256 id = _second ? 2 : 1;
        (,,, uint64 at,) = app.position(id);
        if (block.timestamp < at) VM.warp(at);
        app.payRent(id, at);
        ++paid;
    }

    function depositOutside(uint32 _assets) external {
        VM.prank(owner);
        IERC4626(address(app)).deposit(uint256(_assets) % 1e6 + 1, owner);
    }
}

contract AccountingInvariant is RentlessFixture {
    AccountingHandler internal handler;

    function setUp() public override {
        super.setUp();
        endow(SMALL);
        endow(LARGE);
        handler = new AccountingHandler(app, usd, AGENT, HOLDER);
        targetContract(address(handler));
    }

    function invariantMachineReserveAndOutsideClaimsRemainBacked() public view {
        IERC4626 vault = IERC4626(address(app));
        uint256 positionsAndReserve = assets(1) + assets(2) + app.simulationReserve();
        assertLe(positionsAndReserve, vault.convertToAssets(vault.balanceOf(address(app))));
        assertLe(positionsAndReserve + vault.convertToAssets(vault.balanceOf(HOLDER)), usd.balanceOf(address(app)));
        assertEq(vault.totalAssets(), usd.balanceOf(address(app)));
        assertEq(vault.totalSupply(), vault.balanceOf(address(app)) + vault.balanceOf(HOLDER));
    }

    function invariantOnlyProviderAndDisclosedWalletsHoldAssets() public view {
        assertEq(
            usd.totalSupply(),
            usd.balanceOf(address(app)) + usd.balanceOf(PROVIDER) + usd.balanceOf(AGENT) + usd.balanceOf(HOLDER)
        );
    }
}
