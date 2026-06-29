// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @title GreenCertificate — ERC-1155 renewable-energy "Green Certificate" NFTs.
/// @notice One tokenId per trade (tokenId == tradeId); amount == delivered kWh.
///         Only holders of MINTER_ROLE (the CertificateMinter) may mint.
contract GreenCertificate is ERC1155, AccessControl {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");

    /// @param admin granted DEFAULT_ADMIN_ROLE.
    constructor(address admin) ERC1155("ipfs://solarchain/{id}") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Mint `amount` certificates of `id` to `to`. Restricted to MINTER_ROLE.
    function mint(address to, uint256 id, uint256 amount, bytes calldata data)
        external
        onlyRole(MINTER_ROLE)
    {
        _mint(to, id, amount, data);
    }

    /// @notice Per-token metadata URI: ipfs://solarchain/<id>
    function uri(uint256 id) public view override returns (string memory) {
        return string(abi.encodePacked("ipfs://solarchain/", Strings.toString(id)));
    }

    function name() public pure returns (string memory) {
        return "SolarChain Green Certificate";
    }

    function symbol() public pure returns (string memory) {
        return "gCERT";
    }

    /// @dev Resolve the ERC1155 + AccessControl supportsInterface clash.
    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC1155, AccessControl)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }
}
