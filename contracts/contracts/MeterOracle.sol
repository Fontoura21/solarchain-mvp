// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

interface IEnergyTrade {
    function confirmDelivery(uint256 tradeId, uint256 deliveredKwh) external;
}

/// @title MeterOracle — the IoT trust boundary plus N-of-M oracle consensus.
/// @notice An IoT smart meter ECDSA-signs a delivered-energy reading. Registered
///         oracle nodes relay that reading via submitReading; once `threshold`
///         distinct nodes have voted for mutually-consistent readings (within 1%),
///         settlement is triggered on EnergyTrade exactly once.
contract MeterOracle is Ownable {
    IEnergyTrade public immutable energyTrade;

    mapping(bytes32 => address) public deviceSigner; // deviceId -> IoT signer address
    mapping(address => bool) public isOracleNode;
    uint256 public threshold; // N-of-M

    // Per-trade vote tracking.
    mapping(uint256 => mapping(address => bool)) private _hasVoted; // tradeId => node => voted
    mapping(uint256 => mapping(address => uint256)) private _voteEnergyWh; // tradeId => node => energyWh
    mapping(uint256 => address[]) private _voters; // tradeId => ordered list of voting nodes
    mapping(uint256 => bool) private _confirmed; // tradeId => confirmed

    event ReadingSubmitted(
        uint256 indexed tradeId,
        address indexed oracleNode,
        bytes32 deviceId,
        uint256 energyWh
    );
    event DeliveryConfirmed(uint256 indexed tradeId, uint256 deliveredKwh, uint256 oracleCount);

    constructor(address energyTrade_) Ownable(msg.sender) {
        energyTrade = IEnergyTrade(energyTrade_);
    }

    // ------------------------------------------------------------------ admin

    function registerDevice(bytes32 deviceId, address signer) external onlyOwner {
        deviceSigner[deviceId] = signer;
    }

    function registerOracle(address node) external onlyOwner {
        isOracleNode[node] = true;
    }

    function removeOracle(address node) external onlyOwner {
        isOracleNode[node] = false;
    }

    function setThreshold(uint256 n) external onlyOwner {
        require(n > 0, "threshold=0");
        threshold = n;
    }

    // ------------------------------------------------------------------ reading

    /// @notice An oracle node relays a device-signed reading for `tradeId`.
    /// @dev Digest = keccak256(abi.encodePacked(tradeId, deviceId, energyWh, nonce, address(this), block.chainid)),
    ///      signed by the device in EIP-191 personal-message form.
    function submitReading(
        uint256 tradeId,
        bytes32 deviceId,
        uint256 energyWh,
        uint256 nonce,
        bytes calldata signature
    ) external {
        require(isOracleNode[msg.sender], "not oracle node");
        address signer = deviceSigner[deviceId];
        require(signer != address(0), "device unknown");

        // Verify the IoT device signature over the canonical digest.
        bytes32 digest = keccak256(
            abi.encodePacked(tradeId, deviceId, energyWh, nonce, address(this), block.chainid)
        );
        address recovered = ECDSA.recover(MessageHashUtils.toEthSignedMessageHash(digest), signature);
        require(recovered == signer, "bad device signature");

        // Record this node's vote (ignore duplicate votes from the same node).
        if (!_hasVoted[tradeId][msg.sender]) {
            _hasVoted[tradeId][msg.sender] = true;
            _voteEnergyWh[tradeId][msg.sender] = energyWh;
            _voters[tradeId].push(msg.sender);
            emit ReadingSubmitted(tradeId, msg.sender, deviceId, energyWh);
        }

        if (_confirmed[tradeId] || threshold == 0) {
            return;
        }

        // Count how many distinct nodes voted for a reading within 1% of `energyWh`.
        uint256 agree = _countWithinTolerance(tradeId, energyWh);
        if (agree >= threshold) {
            _confirmed[tradeId] = true;
            uint256 deliveredKwh = energyWh / 1000;
            energyTrade.confirmDelivery(tradeId, deliveredKwh);
            emit DeliveryConfirmed(tradeId, deliveredKwh, agree);
        }
    }

    /// @dev Counts votes whose energyWh is within +/-1% of `reference`.
    function _countWithinTolerance(uint256 tradeId, uint256 ref)
        internal
        view
        returns (uint256 count)
    {
        address[] storage voters = _voters[tradeId];
        for (uint256 i = 0; i < voters.length; i++) {
            uint256 v = _voteEnergyWh[tradeId][voters[i]];
            uint256 diff = v > ref ? v - ref : ref - v;
            // diff <= 1% of ref  <=>  diff * 100 <= ref
            if (diff * 100 <= ref) {
                count++;
            }
        }
    }

    // ------------------------------------------------------------------ views

    function voteCount(uint256 tradeId) external view returns (uint256) {
        return _voters[tradeId].length;
    }

    function isConfirmed(uint256 tradeId) external view returns (bool) {
        return _confirmed[tradeId];
    }
}
