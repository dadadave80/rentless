// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DeployRentless} from "../script/DeployRentless.s.sol";
import {DemoUSD} from "../src/DemoUSD.sol";
import {IRentless, RentlessConfig} from "../src/IRentless.sol";
import {AGENT_BREAKER, RENTLESS_SLOT, TOP_UP} from "../src/RentlessLib.sol";
import {IAccessControl} from "@lattice/interfaces/access/IAccessControl.sol";
import {ICircuitBreaker} from "@lattice/interfaces/security/ICircuitBreaker.sol";
import {IRateLimiter} from "@lattice/interfaces/security/IRateLimiter.sol";
import {IERC1155} from "@lattice/interfaces/tokens/IERC1155.sol";
import {IERC20} from "@lattice/interfaces/tokens/IERC20.sol";
import {IERC4626} from "@lattice/interfaces/tokens/IERC4626.sol";
import {Test} from "forge-std/Test.sol";

contract MockScheduleService {
    bool public busy;
    int64 public response;
    bytes public callback;
    uint256 public expiry;
    uint256 public count;

    function configure(bool _busy, int64 _response) external {
        busy = _busy;
        response = _response;
    }

    function hasScheduleCapacity(uint256 _at, uint256 _gas) external view returns (bool capacity_) {
        return !busy && _at > block.timestamp && _gas > 0;
    }

    function scheduleCall(address _target, uint256 _expiry, uint256 _gas, uint64 _value, bytes calldata _callback)
        external
        returns (int64 code_, address schedule_)
    {
        require(_target == msg.sender && _gas > 0 && _value == 0);
        expiry = _expiry;
        callback = _callback;
        return (response, address(uint160(++count)));
    }
}

contract MockTokenService {
    address public associated;

    function associateToken(address _account, address _token) external returns (int64 code_) {
        require(msg.sender == _account);
        if (associated == _token) return 194;
        associated = _token;
        return 22;
    }
}

abstract contract RentlessFixture is Test {
    IRentless internal app;
    DemoUSD internal usd;
    DeployRentless internal recipe;
    MockScheduleService internal constant HSS = MockScheduleService(address(0x16b));
    bytes32 internal constant SMALL = keccak256("sku-small");
    bytes32 internal constant LARGE = keccak256("sku-large");
    uint256 internal constant SIGNER = 50;
    address internal constant ADMIN = address(0xadd);
    address internal constant AGENT = address(0xa6e);
    address internal constant HOLDER = address(0xdead);
    address internal constant PROVIDER = address(0xfee);
    uint64 internal constant PERIOD = 1 days;
    uint128 internal constant ANNUAL = 60e6;
    uint256 internal constant PRINCIPAL = 1_440e6;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        usd = new DemoUSD(HOLDER, 1_000_000e6);
        recipe = DeployRentless(deployCode("DeployRentless.s.sol:DeployRentless"));
        app = IRentless(
            recipe.assemble(
                RentlessConfig(
                    ADMIN,
                    AGENT,
                    vm.addr(SIGNER),
                    address(usd),
                    PROVIDER,
                    uint32(PERIOD),
                    500,
                    12_000,
                    5e6,
                    1e6,
                    10_000,
                    1e8
                )
            )
        );
        vm.prank(HOLDER);
        usd.transfer(AGENT, 1_000e6);
        vm.prank(HOLDER);
        usd.approve(address(app), type(uint256).max);
        vm.prank(AGENT);
        usd.approve(address(app), type(uint256).max);
        vm.etch(address(HSS), address(new MockScheduleService()).code);
        HSS.configure(false, 22);
        vm.etch(address(0x167), address(new MockTokenService()).code);
        publish(SMALL, ANNUAL);
        publish(LARGE, ANNUAL * 2);
    }

    function sig(bytes32 _sku, uint128 _annual, uint64 _time, address _domain, uint256 _key)
        internal
        view
        returns (bytes memory sig_)
    {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Rentless"),
                keccak256("1"),
                block.chainid,
                _domain
            )
        );
        bytes32 message = keccak256(
            abi.encode(
                keccak256("Fixing(bytes32 machineType,uint128 annualUsd6,uint64 observedAt)"), _sku, _annual, _time
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_key, keccak256(abi.encodePacked(hex"1901", domain, message)));
        return abi.encodePacked(r, s, v);
    }

    function publish(bytes32 _sku, uint128 _annual) internal {
        uint64 at = uint64(block.timestamp);
        app.publishFixing(_sku, _annual, at, sig(_sku, _annual, at, address(app), SIGNER));
    }

    function endow(bytes32 _sku) internal returns (uint256 id_) {
        uint256 maximum = app.quote(_sku);
        vm.prank(HOLDER);
        return app.endow(_sku, maximum);
    }

    function due(uint256 _id) internal view returns (uint64 dueAt_) {
        (,,, dueAt_,) = app.position(_id);
    }

    function assets(uint256 _id) internal view returns (uint256 value_) {
        (, value_,,,) = app.position(_id);
    }
}

contract RentlessTest is RentlessFixture {
    function testOracleDomainMonotonicityAndExpiry() public {
        assertEq(app.publisher(), vm.addr(SIGNER));
        (uint128 annual, uint64 time) = app.latestFixing(SMALL);
        assertEq(annual, ANNUAL);
        assertEq(time, block.timestamp);
        vm.expectRevert(IRentless.InvalidFixing.selector);
        app.publishFixing(SMALL, annual, time, "");
        vm.expectRevert(IRentless.InvalidFixing.selector);
        app.publishFixing(SMALL, annual, time + 1, "");
        vm.warp(time + 1);
        bytes memory wrongDomain = sig(SMALL, annual, time + 1, address(this), SIGNER);
        vm.expectRevert(IRentless.UnauthorizedPublisher.selector);
        app.publishFixing(SMALL, annual, time + 1, wrongDomain);
        bytes memory wrongKey = sig(SMALL, annual, time + 1, address(app), SIGNER + 1);
        vm.expectRevert(IRentless.UnauthorizedPublisher.selector);
        app.publishFixing(SMALL, annual, time + 1, wrongKey);
        vm.warp(time + 36 hours + 1);
        vm.expectRevert(abi.encodeWithSelector(IRentless.FixingUnavailable.selector, SMALL));
        app.quote(SMALL);
        vm.expectRevert(IRentless.InvalidFixing.selector);
        app.publishFixing(keccak256("new"), annual, time, "");
    }

    function testEndowAtBufferedHealthAndCap() public {
        assertEq(app.configuration().asset, address(usd));
        assertEq(app.quote(SMALL), PRINCIPAL);
        vm.prank(HOLDER);
        vm.expectRevert(abi.encodeWithSelector(IRentless.PrincipalLimit.selector, PRINCIPAL, PRINCIPAL - 1));
        app.endow(SMALL, PRINCIPAL - 1);
        uint256 id = endow(SMALL);
        (bytes32 sku, uint256 value, uint256 health, uint64 dueAt, address schedule) = app.position(id);
        assertEq(sku, SMALL);
        assertEq(value, PRINCIPAL);
        assertEq(health, 1.2e18);
        assertEq(dueAt, block.timestamp + PERIOD);
        assertEq(schedule, address(0));
        assertEq(app.machineCount(), 1);
        assertEq(IERC1155(address(app)).balanceOf(HOLDER, id), 1);
        assertEq(IERC4626(address(app)).asset(), address(usd));
        assertEq(IERC20(address(app)).decimals(), 12);
    }

    function testFuzzPrincipalCoversBufferedCost(uint128 _annual) public {
        _annual = uint128(bound(_annual, 1, type(uint128).max));
        vm.warp(block.timestamp + 1);
        publish(SMALL, _annual);
        assertEq(app.quote(SMALL), uint256(_annual) * 24);
    }

    function testEconomicsRepricesHealthAndMintButLocksRunningRentPeriod() public {
        uint256 id = endow(SMALL);
        vm.prank(HOLDER);
        app.fundSimulationReserve(1e6);
        vm.prank(AGENT);
        vm.expectRevert();
        app.setEconomics(100, 15_000);
        vm.startPrank(ADMIN);
        vm.expectRevert(IRentless.InvalidConfiguration.selector);
        app.setEconomics(0, 15_000);
        vm.expectRevert(IRentless.InvalidConfiguration.selector);
        app.setEconomics(10_001, 15_000);
        vm.expectRevert(IRentless.InvalidConfiguration.selector);
        app.setEconomics(100, 9_999);
        vm.expectRevert(IRentless.InvalidConfiguration.selector);
        app.setEconomics(100, 30_001);
        vm.expectEmit(address(app));
        emit IRentless.EconomicsChanged(100, 15_000);
        app.setEconomics(100, 15_000);
        vm.stopPrank();
        (,, uint256 health,,) = app.position(id);
        assertEq(health, 0.24e18);
        assertEq(app.quote(SMALL), 9_000e6);
        assertEq(app.configuration().yieldBps, 100);
        assertEq(app.configuration().bufferBps, 15_000);
        uint64 firstDue = due(id);
        vm.warp(firstDue);
        app.payRent(id, firstDue);
        assertEq(assets(id), PRINCIPAL);
        uint64 secondDue = due(id);
        vm.warp(secondDue);
        app.payRent(id, secondDue);
        assertLt(assets(id), PRINCIPAL);
    }

    function testMovementAndHolderPayout() public {
        uint256 id = endow(LARGE);
        uint256 before = usd.balanceOf(HOLDER);
        vm.prank(AGENT);
        app.migrate(id, SMALL);
        vm.prank(AGENT);
        vm.expectRevert(IRentless.ExpensiveMigration.selector);
        app.migrate(id, LARGE);
        vm.prank(AGENT);
        vm.expectRevert(IRentless.WindDownDenied.selector);
        app.windDown(id, HOLDER);
        address next = address(0xbeef);
        vm.prank(HOLDER);
        IERC1155(address(app)).safeTransferFrom(HOLDER, next, id, 1, "");
        vm.prank(HOLDER);
        vm.expectRevert(IRentless.WindDownDenied.selector);
        app.windDown(id, HOLDER);
        vm.prank(next);
        app.windDown(id, next);
        assertEq(usd.balanceOf(next), 2 * PRINCIPAL);
        assertEq(usd.balanceOf(HOLDER), before);
        vm.expectRevert(abi.encodeWithSelector(IRentless.MachineMissing.selector, id));
        app.position(id);
    }

    function testBudgetReducesRevenueWalletAndIncreasesHealth() public {
        uint256 id = endow(SMALL);
        vm.warp(block.timestamp + 1);
        publish(SMALL, 75e6);
        (,, uint256 before,,) = app.position(id);
        uint256 budget = app.availableTopUp();
        vm.prank(AGENT);
        vm.expectRevert(abi.encodeWithSelector(IRateLimiter.RateLimitExceeded.selector, TOP_UP, budget + 1, budget));
        app.topUp(id, budget + 1);
        assertEq(assets(id), PRINCIPAL);
        uint256 walletBefore = usd.balanceOf(AGENT);
        vm.prank(AGENT);
        app.topUp(id, budget);
        (,, uint256 afterHealth,,) = app.position(id);
        assertGt(afterHealth, before);
        assertEq(usd.balanceOf(AGENT), walletBefore - budget);
        assertEq(app.availableTopUp(), 0);
        vm.prank(AGENT);
        vm.expectRevert();
        app.topUp(id, 1);
        vm.prank(HOLDER);
        vm.expectRevert();
        app.topUp(id, 1);
        vm.warp(block.timestamp + 1 days);
        assertEq(app.availableTopUp(), (budget / 86400) * 86400);
    }

    function testFuzzBoundsOnFeedPrice(uint128 _amount) public {
        vm.prank(HOLDER);
        vm.expectRevert();
        app.setFeedPrice(_amount);
        vm.prank(AGENT);
        if (_amount == 0 || _amount > 1e6) {
            vm.expectRevert(IRentless.InvalidAmount.selector);
            app.setFeedPrice(_amount);
            assertEq(app.feedPrice(), 10_000);
        } else {
            app.setFeedPrice(_amount);
            assertEq(app.feedPrice(), _amount);
        }
    }

    function testCircuitBreakerPausesAgentAndAdminRestoresIt() public {
        vm.prank(ADMIN);
        ICircuitBreaker(address(app)).recordObservation(AGENT_BREAKER, 10e6);
        vm.prank(AGENT);
        vm.expectRevert();
        app.setFeedPrice(1);
        vm.prank(ADMIN);
        ICircuitBreaker(address(app)).reset(AGENT_BREAKER);
        vm.prank(AGENT);
        app.setFeedPrice(1);
        assertEq(app.feedPrice(), 1);
    }

    function testFundedRentRebooksTwiceWithoutAgentAndFallsBackToPrincipal() public {
        uint256 id = endow(SMALL);
        vm.prank(HOLDER);
        app.fundSimulationReserve(1e6);
        uint256 reserve = app.simulationReserve();
        uint256 bill = (uint256(ANNUAL) * PERIOD + 365 days - 1) / 365 days;
        vm.deal(AGENT, 1e8);
        vm.prank(AGENT);
        app.armRent{value: 1e8}(id);
        vm.prank(AGENT);
        vm.expectRevert(IRentless.ScheduleExists.selector);
        app.armRent(id);
        for (uint256 i; i < 2; ++i) {
            uint64 deadline = due(id);
            bytes memory callback = HSS.callback();
            assertEq(callback, abi.encodeCall(IRentless.payRent, (id, deadline)));
            vm.warp(HSS.expiry());
            vm.prank(address(app));
            (bool ok,) = address(app).call(callback);
            assertTrue(ok);
            assertEq(assets(id), PRINCIPAL);
            assertEq(HSS.count(), i + 2);
            assertEq(usd.balanceOf(PROVIDER), (i + 1) * bill);
            assertEq(app.simulationReserve(), reserve - (i + 1) * bill);
            vm.expectRevert(IRentless.RentNotDue.selector);
            app.payRent(id, deadline);
        }
        uint256 rest = app.simulationReserve();
        vm.prank(ADMIN);
        app.withdrawSimulationReserve(rest);
        uint64 at = due(id);
        vm.warp(at);
        HSS.configure(true, 22);
        app.payRent(id, at);
        (,,,, address schedule) = app.position(id);
        assertEq(schedule, address(0));
        uint256 threeBills = (uint256(ANNUAL) * 3 * PERIOD + 365 days - 1) / 365 days;
        assertEq(assets(id), PRINCIPAL - (threeBills - 2 * bill));
        assertEq(usd.balanceOf(PROVIDER), threeBills);
        HSS.configure(false, 22);
        vm.prank(AGENT);
        app.armRent(id);
        assertEq(HSS.count(), 4);
    }

    function testMissedScheduleCanCatchUpAndRearmWithoutDoubleBilling() public {
        uint256 id = endow(SMALL);
        vm.deal(address(app), 1e8);
        vm.prank(AGENT);
        app.armRent(id);
        bytes memory oldCallback = HSS.callback();
        uint64 firstDue = due(id);
        vm.warp(firstDue + 2 * PERIOD + 1);
        uint256 bill = (uint256(ANNUAL) * 3 * PERIOD + 365 days - 1) / 365 days;
        vm.prank(AGENT);
        app.armRent(id);
        assertEq(usd.balanceOf(PROVIDER), bill);
        assertEq(assets(id), PRINCIPAL - bill);
        assertEq(due(id), firstDue + 3 * PERIOD);
        assertEq(HSS.count(), 2);
        vm.prank(address(app));
        (bool staleOk,) = address(app).call(oldCallback);
        assertFalse(staleOk);
        assertEq(usd.balanceOf(PROVIDER), bill);
        vm.prank(AGENT);
        vm.expectRevert(IRentless.ScheduleExists.selector);
        app.armRent(id);
    }

    function testFrequentSettlementAndCatchUpChargeTheSameRent() public {
        bytes32 sku = keccak256("fractional-invoice");
        publish(sku, 1);
        uint256 regular = endow(sku);
        uint256 late = endow(sku);
        uint64 firstDue = due(late);
        for (uint256 i; i < 4; ++i) {
            uint64 at = due(regular);
            vm.warp(at);
            app.payRent(regular, at);
        }
        app.payRent(late, firstDue);
        assertEq(due(regular), due(late));
        assertEq(assets(regular), assets(late));
        assertEq(usd.balanceOf(PROVIDER), 2);
    }

    function testBookingBudgetCanOnlyReturnToAdmin() public {
        vm.deal(address(app), 1e8);
        vm.prank(AGENT);
        vm.expectRevert();
        app.withdrawBookingBudget(1);
        uint256 before = ADMIN.balance;
        vm.prank(ADMIN);
        app.withdrawBookingBudget(1e8);
        assertEq(ADMIN.balance, before + 1e8);
        assertEq(address(app).balance, 0);
    }

    function testBookingFailuresAndHTSAssociation() public {
        uint256 id = endow(SMALL);
        vm.prank(AGENT);
        vm.expectRevert(IRentless.BookingUnavailable.selector);
        app.armRent(id);
        vm.deal(address(app), 1e8);
        HSS.configure(false, 10);
        vm.prank(AGENT);
        vm.expectRevert(abi.encodeWithSelector(IRentless.ServiceFailure.selector, int64(10)));
        app.armRent(id);
        HSS.configure(true, 22);
        vm.prank(AGENT);
        vm.expectRevert(IRentless.BookingUnavailable.selector);
        app.armRent(id);
        vm.expectRevert(IRentless.SelfCallRequired.selector);
        app.bookNext(id);
        vm.expectRevert(IRentless.RentNotDue.selector);
        app.payRent(id, 1);
        vm.prank(ADMIN);
        app.associateAsset();
        vm.prank(ADMIN);
        app.associateAsset();
        assertEq(MockTokenService(address(0x167)).associated(), address(usd));
        vm.prank(AGENT);
        vm.expectRevert();
        app.associateAsset();
    }

    function testWindDownAtFloorReturnsOnlyToCurrentHolder() public {
        uint256 id = endow(SMALL);
        vm.warp(block.timestamp + 2);
        publish(SMALL, 3 * ANNUAL);
        vm.prank(AGENT);
        vm.expectRevert(IRentless.WindDownDenied.selector);
        app.windDown(id, AGENT);
        uint256 before = usd.balanceOf(HOLDER);
        vm.prank(AGENT);
        app.windDown(id, HOLDER);
        assertGt(usd.balanceOf(HOLDER), before);
        assertEq(usd.balanceOf(PROVIDER) + usd.balanceOf(HOLDER) - before, PRINCIPAL);
    }

    function testHolderCanExitWhenProviderCannotReceiveTheAsset() public {
        uint256 id = endow(SMALL);
        uint256 other = endow(LARGE);
        uint256 bill = (uint256(ANNUAL) * PERIOD + 365 days - 1) / 365 days;
        uint256 subsidy = bill / 2;
        vm.prank(HOLDER);
        app.fundSimulationReserve(subsidy);
        uint64 at = due(id);
        vm.warp(at);
        vm.mockCall(address(usd), abi.encodeCall(IERC20.transfer, (PROVIDER, bill)), abi.encode(false));
        vm.expectRevert(abi.encodeWithSelector(IERC4626.SafeERC20FailedOperation.selector, address(usd)));
        app.payRent(id, at);
        assertEq(due(id), at);

        IERC4626 vault = IERC4626(address(app));
        uint256 creditedShares = vault.previewWithdraw(bill);
        uint256 before = usd.balanceOf(HOLDER);
        vm.expectEmit(address(app));
        emit IRentless.RentCreditedInShares(id, PROVIDER, bill, subsidy, creditedShares);
        vm.prank(HOLDER);
        app.windDown(id, HOLDER);
        assertEq(usd.balanceOf(HOLDER) - before, PRINCIPAL - (bill - subsidy));
        assertEq(app.simulationReserve(), 0);
        assertEq(assets(other), 2 * PRINCIPAL);
        assertEq(usd.balanceOf(PROVIDER), 0);
        assertEq(vault.balanceOf(PROVIDER), creditedShares);
        vm.prank(PROVIDER);
        assertEq(vault.redeem(creditedShares, address(0xbeef), PROVIDER), bill);
        assertEq(usd.balanceOf(address(0xbeef)), bill);
    }

    function testSlotFreshDeploymentAndChainGuard() public {
        assertEq(
            RENTLESS_SLOT,
            keccak256(abi.encode(uint256(keccak256(bytes("rentless.storage.Endowment"))) - 1)) & ~bytes32(uint256(0xff))
        );
        RentlessConfig memory c = app.configuration();
        c.admin = c.agent;
        vm.expectRevert();
        recipe.assemble(c);
        vm.chainId(295);
        vm.expectRevert(abi.encodeWithSelector(DeployRentless.UnsupportedDeploymentChain.selector, 295));
        recipe.assemble(c);
        vm.expectRevert(DemoUSD.UnsupportedChain.selector);
        new DemoUSD(HOLDER, 1e6);
    }
}
