// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

interface ICertificateMinter {
    function mintForTrade(uint256 tradeId, address prosumer, uint256 kwh) external;
}

/// @title EnergyTrade — the SolarChain order book, escrow, and atomic settlement core.
/// @notice Prosumers post sell orders; consumers match them and lock $SOLAR in escrow.
///         The MeterOracle (set as `oracle`) triggers settlement via confirmDelivery,
///         which pays the seller, refunds any buyer remainder, and mints a Green
///         Certificate to the seller.
contract EnergyTrade is Ownable, ReentrancyGuard, Pausable {
    enum OrderStatus { OPEN, FILLED, CANCELLED }
    enum TradeStatus { PENDING_DELIVERY, SETTLED, CANCELLED }

    struct Order {
        uint256 id;
        address seller;
        uint256 pricePerKwh;
        uint256 volumeKwh;
        uint256 remainingKwh;
        uint64 expiry;
        OrderStatus status;
    }

    struct Trade {
        uint256 id;
        uint256 orderId;
        address seller;
        address buyer;
        uint256 pricePerKwh;
        uint256 volumeKwh;
        uint256 escrowAmount;
        uint64 createdAt;
        TradeStatus status;
        uint256 deliveredKwh;
    }

    IERC20 public solar;
    ICertificateMinter public minter;
    address public oracle;
    uint64 public settlementWindow;

    Order[] private _orders;
    Trade[] private _trades;

    event SellOrderPosted(
        uint256 indexed orderId,
        address indexed seller,
        uint256 pricePerKwh,
        uint256 volumeKwh,
        uint64 expiry
    );
    event OrderMatched(
        uint256 indexed tradeId,
        uint256 indexed orderId,
        address indexed buyer,
        uint256 volumeKwh,
        uint256 escrowAmount
    );
    event TradeSettled(
        uint256 indexed tradeId,
        address indexed seller,
        address indexed buyer,
        uint256 deliveredKwh,
        uint256 paidAmount,
        uint256 refundAmount
    );
    event TradeCancelled(uint256 indexed tradeId);
    event OrderCancelled(uint256 indexed orderId);

    /// @param solar_ the $SOLAR ERC-20 token.
    /// @param minter_ the CertificateMinter (must grant this contract ENERGY_TRADE_ROLE).
    /// @param settlementWindow_ seconds after a trade is created before it may be cancelled.
    constructor(address solar_, address minter_, uint64 settlementWindow_) Ownable(msg.sender) {
        solar = IERC20(solar_);
        minter = ICertificateMinter(minter_);
        settlementWindow = settlementWindow_;
    }

    // ------------------------------------------------------------------ orders

    /// @notice Prosumer posts a sell order for `volumeKwh` whole kWh at `pricePerKwh` (SOLAR wei / kWh).
    function postSellOrder(uint256 pricePerKwh, uint256 volumeKwh, uint64 expiry)
        external
        whenNotPaused
        returns (uint256 orderId)
    {
        require(pricePerKwh > 0, "price=0");
        require(volumeKwh > 0, "volume=0");
        require(expiry > block.timestamp, "expiry in past");

        orderId = _orders.length;
        _orders.push(
            Order({
                id: orderId,
                seller: msg.sender,
                pricePerKwh: pricePerKwh,
                volumeKwh: volumeKwh,
                remainingKwh: volumeKwh,
                expiry: expiry,
                status: OrderStatus.OPEN
            })
        );

        emit SellOrderPosted(orderId, msg.sender, pricePerKwh, volumeKwh, expiry);
    }

    /// @notice Seller cancels an OPEN order.
    function cancelOrder(uint256 orderId) external {
        Order storage o = _orders[orderId];
        require(o.seller == msg.sender, "not seller");
        require(o.status == OrderStatus.OPEN, "not open");
        o.status = OrderStatus.CANCELLED;
        emit OrderCancelled(orderId);
    }

    // ------------------------------------------------------------------ matching

    /// @notice Consumer matches `volumeKwh` of an OPEN order, locking SOLAR escrow.
    /// @dev Requires prior solar.approve(this, pricePerKwh*volumeKwh) by the buyer.
    function matchOrder(uint256 orderId, uint256 volumeKwh)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 tradeId)
    {
        Order storage o = _orders[orderId];
        require(o.status == OrderStatus.OPEN, "order not open");
        require(block.timestamp < o.expiry, "order expired");
        require(volumeKwh > 0, "volume=0");
        require(volumeKwh <= o.remainingKwh, "insufficient volume");

        uint256 escrowAmount = o.pricePerKwh * volumeKwh;
        require(solar.transferFrom(msg.sender, address(this), escrowAmount), "escrow transfer failed");

        o.remainingKwh -= volumeKwh;
        if (o.remainingKwh == 0) {
            o.status = OrderStatus.FILLED;
        }

        tradeId = _trades.length;
        _trades.push(
            Trade({
                id: tradeId,
                orderId: orderId,
                seller: o.seller,
                buyer: msg.sender,
                pricePerKwh: o.pricePerKwh,
                volumeKwh: volumeKwh,
                escrowAmount: escrowAmount,
                createdAt: uint64(block.timestamp),
                status: TradeStatus.PENDING_DELIVERY,
                deliveredKwh: 0
            })
        );

        emit OrderMatched(tradeId, orderId, msg.sender, volumeKwh, escrowAmount);
    }

    // ------------------------------------------------------------------ settlement

    /// @notice Oracle-only atomic settlement. Pays the seller for delivered kWh
    ///         (capped at escrow), refunds the buyer the remainder, marks SETTLED,
    ///         and mints a Green Certificate to the seller.
    function confirmDelivery(uint256 tradeId, uint256 deliveredKwh) external nonReentrant {
        require(msg.sender == oracle, "not oracle");
        Trade storage t = _trades[tradeId];
        require(t.status == TradeStatus.PENDING_DELIVERY, "not pending");

        // Cap delivered volume at what was contracted (and hence escrowed).
        uint256 payKwh = deliveredKwh > t.volumeKwh ? t.volumeKwh : deliveredKwh;
        uint256 paidAmount = t.pricePerKwh * payKwh;
        if (paidAmount > t.escrowAmount) {
            paidAmount = t.escrowAmount;
        }
        uint256 refundAmount = t.escrowAmount - paidAmount;

        t.status = TradeStatus.SETTLED;
        t.deliveredKwh = deliveredKwh;

        if (paidAmount > 0) {
            require(solar.transfer(t.seller, paidAmount), "seller pay failed");
        }
        if (refundAmount > 0) {
            require(solar.transfer(t.buyer, refundAmount), "buyer refund failed");
        }

        // Mint the Green Certificate for the (capped) delivered volume.
        minter.mintForTrade(tradeId, t.seller, payKwh);

        emit TradeSettled(tradeId, t.seller, t.buyer, deliveredKwh, paidAmount, refundAmount);
    }

    /// @notice Anyone may cancel a still-PENDING trade once the settlement window
    ///         has elapsed; the full escrow is refunded to the buyer.
    function cancelTrade(uint256 tradeId) external nonReentrant {
        Trade storage t = _trades[tradeId];
        require(t.status == TradeStatus.PENDING_DELIVERY, "not pending");
        require(block.timestamp >= t.createdAt + settlementWindow, "window not elapsed");

        t.status = TradeStatus.CANCELLED;
        require(solar.transfer(t.buyer, t.escrowAmount), "refund failed");

        emit TradeCancelled(tradeId);
    }

    // ------------------------------------------------------------------ admin

    function setOracle(address oracle_) external onlyOwner {
        oracle = oracle_;
    }

    function setCertificateMinter(address minter_) external onlyOwner {
        minter = ICertificateMinter(minter_);
    }

    function setSettlementWindow(uint64 settlementWindow_) external onlyOwner {
        settlementWindow = settlementWindow_;
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------ views

    function getOrder(uint256 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    function getTrade(uint256 tradeId) external view returns (Trade memory) {
        return _trades[tradeId];
    }

    function getAllOrders() external view returns (Order[] memory) {
        return _orders;
    }

    function getAllTrades() external view returns (Trade[] memory) {
        return _trades;
    }

    function ordersCount() external view returns (uint256) {
        return _orders.length;
    }

    function tradesCount() external view returns (uint256) {
        return _trades.length;
    }
}
