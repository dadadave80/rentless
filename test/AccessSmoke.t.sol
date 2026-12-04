// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccessSmoke} from "../src/AccessSmoke.sol";
import {Test} from "forge-std/Test.sol";

contract AccessSmokeTest is Test {
    function testFreshFacetHasNoAdministrator() external {
        assertFalse(new AccessSmoke().hasRole(bytes32(0), address(this)));
    }
}
