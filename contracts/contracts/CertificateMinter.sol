// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

interface IGreenCertificate {
    function mint(address to, uint256 id, uint256 amount, bytes calldata data) external;
}

/// @title CertificateMinter — provenance-tracking minter for Green Certificates.
/// @notice EnergyTrade (granted ENERGY_TRADE_ROLE) calls mintForTrade on settlement.
///         This contract must itself hold MINTER_ROLE on the GreenCertificate.
contract CertificateMinter is AccessControl {
    bytes32 public constant ENERGY_TRADE_ROLE = keccak256("ENERGY_TRADE_ROLE");

    IGreenCertificate public immutable greenCertificate;

    struct Provenance {
        address prosumer;
        uint256 kwh;
        uint256 timestamp;
        bool exists;
    }

    mapping(uint256 => Provenance) public provenanceOf;

    event CertificateMinted(uint256 indexed tradeId, address indexed prosumer, uint256 kwh);

    constructor(address greenCertificate_, address admin) {
        greenCertificate = IGreenCertificate(greenCertificate_);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Grant ENERGY_TRADE_ROLE to the EnergyTrade contract.
    function setEnergyTrade(address energyTrade) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _grantRole(ENERGY_TRADE_ROLE, energyTrade);
    }

    /// @notice Mint a Green Certificate for a settled trade and record provenance.
    /// @param tradeId doubles as the ERC-1155 tokenId.
    /// @param prosumer the seller who delivered the energy (certificate recipient).
    /// @param kwh delivered kWh == minted amount.
    function mintForTrade(uint256 tradeId, address prosumer, uint256 kwh)
        external
        onlyRole(ENERGY_TRADE_ROLE)
    {
        provenanceOf[tradeId] = Provenance({
            prosumer: prosumer,
            kwh: kwh,
            timestamp: block.timestamp,
            exists: true
        });
        greenCertificate.mint(prosumer, tradeId, kwh, "");
        emit CertificateMinted(tradeId, prosumer, kwh);
    }
}
