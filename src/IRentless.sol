// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

struct RentlessConfig {
    address admin;
    address agent;
    address publisher;
    address asset;
    address provider;
    uint32 periodSeconds;
    uint16 yieldBps;
    uint16 bufferBps;
    uint128 topUpCapacityUsd6;
    uint128 maxFeedPriceUsd6;
    uint128 initialFeedPriceUsd6;
    uint64 minBookingTinybar;
}

interface IRentless {
    error InvalidConfiguration();
    error InvalidFixing();
    error UnauthorizedPublisher();
    error FixingUnavailable(bytes32 _machineType);
    error MachineMissing(uint256 _machineId);
    error PrincipalLimit(uint256 _required, uint256 _limit);
    error InvalidAmount();
    error ExpensiveMigration();
    error WindDownDenied();
    error RentNotDue();
    error ScheduleExists();
    error BookingUnavailable();
    error ServiceFailure(int64 _response);
    error SelfCallRequired();
    error RentUnfunded(uint256 _rent, uint256 _available);

    event FixingPublished(bytes32 indexed machineType, uint128 annualUsd6, uint64 observedAt);
    event MachineEndowed(
        uint256 indexed machineId, bytes32 indexed machineType, address indexed holder, uint256 principalUsd6
    );
    event EndowmentIncreased(uint256 indexed machineId, address indexed payer, uint256 assetsUsd6);
    event EconomicsChanged(uint16 yieldBps, uint16 bufferBps);
    event FeedPriceChanged(uint256 priceUsd6);
    event MachineMigrated(uint256 indexed machineId, bytes32 indexed machineType);
    event MachineClosed(uint256 indexed machineId, address indexed holder, uint256 assetsUsd6);
    event RentScheduled(uint256 indexed machineId, address indexed schedule, uint64 dueAt, uint256 executionTime);
    event BookingBudgetReturned(address indexed recipient, uint256 tinybars);
    event RentBookingDeferred(uint256 indexed machineId, uint64 dueAt);
    event RentPaid(
        uint256 indexed machineId, address indexed provider, uint256 rentUsd6, uint256 yieldUsd6, uint64 dueAt
    );
    event RentCreditedInShares(
        uint256 indexed machineId, address indexed provider, uint256 rentUsd6, uint256 yieldUsd6, uint256 shares
    );
    event RentCaughtUp(uint256 indexed machineId, uint64 firstDueAt, uint64 lastDueAt, uint256 periods);
    event RentShortfall(uint256 indexed machineId, uint256 unpaidUsd6);
    event SimulationReserveFunded(address indexed payer, uint256 assetsUsd6);
    event SimulationReserveReturned(address indexed recipient, uint256 assetsUsd6);
    event AssetAssociated(address indexed asset, int64 response);

    function publisher() external view returns (address publisher_);
    function latestFixing(bytes32 _machineType) external view returns (uint128 annualUsd6_, uint64 observedAt_);
    function publishFixing(bytes32 _machineType, uint128 _annualUsd6, uint64 _observedAt, bytes calldata _signature)
        external;
    function configuration() external view returns (RentlessConfig memory config_);
    function setEconomics(uint16 _yieldBps, uint16 _bufferBps) external;
    function quote(bytes32 _machineType) external view returns (uint256 principalUsd6_);
    function endow(bytes32 _machineType, uint256 _maxPrincipalUsd6) external returns (uint256 machineId_);
    function position(uint256 _machineId)
        external
        view
        returns (bytes32 machineType_, uint256 valueUsd6_, uint256 healthWad_, uint64 dueAt_, address schedule_);
    function machineCount() external view returns (uint256 count_);
    function availableTopUp() external view returns (uint256 assetsUsd6_);
    function topUp(uint256 _machineId, uint256 _assets) external;
    function feedPrice() external view returns (uint256 priceUsd6_);
    function setFeedPrice(uint256 _priceUsd6) external;
    function migrate(uint256 _machineId, bytes32 _cheaperType) external;
    function windDown(uint256 _machineId, address _holder) external;
    function fundSimulationReserve(uint256 _assets) external;
    function simulationReserve() external view returns (uint256 assetsUsd6_);
    function withdrawSimulationReserve(uint256 _assets) external;
    function armRent(uint256 _machineId) external payable;
    function withdrawBookingBudget(uint256 _tinybars) external;
    function payRent(uint256 _machineId, uint64 _dueAt) external;
    function bookNext(uint256 _machineId) external;
    function associateAsset() external;
}
