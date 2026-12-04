// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRentless} from "./IRentless.sol";
import {Fixing, MAX_FIXING_AGE, RentlessLib, RentlessState} from "./RentlessLib.sol";
import {ECDSA} from "@lattice/utils/libraries/ECDSA.sol";

contract RentlessOracleFacet {
    bytes32 private constant DOMAIN =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant FIXING = keccak256("Fixing(bytes32 machineType,uint128 annualUsd6,uint64 observedAt)");

    function publisher() external view returns (address publisher_) {
        return RentlessLib.state().config.publisher;
    }

    function latestFixing(bytes32 _machineType) external view returns (uint128 annualUsd6_, uint64 observedAt_) {
        Fixing storage f = RentlessLib.state().fixings[_machineType];
        return (f.annualUsd6, f.observedAt);
    }

    function publishFixing(bytes32 _machineType, uint128 _annualUsd6, uint64 _observedAt, bytes calldata _signature)
        external
    {
        RentlessState storage s = RentlessLib.state();
        if (
            _machineType == 0 || _annualUsd6 == 0 || _observedAt > block.timestamp
                || _observedAt <= s.fixings[_machineType].observedAt
                || block.timestamp > uint256(_observedAt) + MAX_FIXING_AGE
        ) {
            revert IRentless.InvalidFixing();
        }
        bytes32 domain =
            keccak256(abi.encode(DOMAIN, keccak256("Rentless"), keccak256("1"), block.chainid, address(this)));
        bytes32 digest =
            ECDSA.toTypedDataHash(domain, keccak256(abi.encode(FIXING, _machineType, _annualUsd6, _observedAt)));
        if (ECDSA.recover(digest, _signature) != s.config.publisher) revert IRentless.UnauthorizedPublisher();
        s.fixings[_machineType] = Fixing(_annualUsd6, _observedAt);
        emit IRentless.FixingPublished(_machineType, _annualUsd6, _observedAt);
    }

    function exportSelectors() external pure returns (bytes memory selectors_) {
        return abi.encodePacked(this.publisher.selector, this.latestFixing.selector, this.publishFixing.selector);
    }
}
