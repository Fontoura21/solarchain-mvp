// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title SolarToken — the $SOLAR ERC-20 used to settle energy trades.
/// @notice 18 decimals. 1,000,000 SOLAR minted to admin at deploy. Owner can mint
///         more for the demo faucet / order-book seeding.
contract SolarToken is ERC20, Ownable {
    /// @param admin receives the initial supply and becomes the contract owner.
    constructor(address admin) ERC20("SolarChain Token", "SOLAR") Ownable(admin) {
        _mint(admin, 1_000_000 * 1e18);
    }

    /// @notice Demo faucet / seeding: owner can mint arbitrary SOLAR.
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
