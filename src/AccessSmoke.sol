// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccessControl} from "@lattice/access/AccessControl.sol";

/// @notice Exercises the dependency's access facet under this project's remappings.
contract AccessSmoke is AccessControl {}
