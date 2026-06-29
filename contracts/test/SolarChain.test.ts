import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import {
  SolarToken,
  GreenCertificate,
  CertificateMinter,
  EnergyTrade,
  MeterOracle,
} from "../typechain-types";

const DEVICE_ID = ethers.encodeBytes32String("METER-001");
const PRICE = ethers.parseEther("0.18"); // 0.18 SOLAR/kWh
const SETTLEMENT_WINDOW = 86400n; // 1 day

/**
 * Produce a device signature exactly matching the SPEC SIGNING section:
 *   digest = keccak256(abi.encodePacked(tradeId, deviceId, energyWh, nonce, meterOracleAddr, chainId))
 *   sig    = meterWallet.signMessage(getBytes(digest))   // EIP-191 personal message
 */
async function signReading(
  meter: { signMessage: (m: Uint8Array) => Promise<string> },
  meterOracleAddr: string,
  chainId: bigint,
  tradeId: bigint,
  deviceId: string,
  energyWh: bigint,
  nonce: bigint
): Promise<string> {
  const digest = ethers.solidityPackedKeccak256(
    ["uint256", "bytes32", "uint256", "uint256", "address", "uint256"],
    [tradeId, deviceId, energyWh, nonce, meterOracleAddr, chainId]
  );
  return meter.signMessage(ethers.getBytes(digest));
}

describe("SolarChain", () => {
  let admin: HardhatEthersSigner;
  let alice: HardhatEthersSigner; // prosumer/seller
  let bob: HardhatEthersSigner; // consumer/buyer
  let carol: HardhatEthersSigner; // prosumer 2
  let meter: HardhatEthersSigner; // IoT device signer
  let o1: HardhatEthersSigner;
  let o2: HardhatEthersSigner;
  let o3: HardhatEthersSigner;

  let token: SolarToken;
  let cert: GreenCertificate;
  let minter: CertificateMinter;
  let trade: EnergyTrade;
  let oracle: MeterOracle;
  let chainId: bigint;

  beforeEach(async () => {
    [admin, alice, bob, carol, meter, o1, o2, o3] = await ethers.getSigners();
    chainId = (await ethers.provider.getNetwork()).chainId;

    token = await (await ethers.getContractFactory("SolarToken")).deploy(admin.address);
    cert = await (await ethers.getContractFactory("GreenCertificate")).deploy(admin.address);
    minter = await (
      await ethers.getContractFactory("CertificateMinter")
    ).deploy(await cert.getAddress(), admin.address);
    trade = await (
      await ethers.getContractFactory("EnergyTrade")
    ).deploy(await token.getAddress(), await minter.getAddress(), SETTLEMENT_WINDOW);
    oracle = await (
      await ethers.getContractFactory("MeterOracle")
    ).deploy(await trade.getAddress());

    // Wiring per SPEC deploy order.
    await cert.connect(admin).grantRole(await cert.MINTER_ROLE(), await minter.getAddress());
    await minter.connect(admin).setEnergyTrade(await trade.getAddress());
    await trade.connect(admin).setOracle(await oracle.getAddress());
    await oracle.connect(admin).registerDevice(DEVICE_ID, meter.address);
    await oracle.connect(admin).registerOracle(o1.address);
    await oracle.connect(admin).registerOracle(o2.address);
    await oracle.connect(admin).registerOracle(o3.address);
    await oracle.connect(admin).setThreshold(2);

    // Give Bob SOLAR to spend.
    await token.connect(admin).transfer(bob.address, ethers.parseEther("10000"));
  });

  // ---------------------------------------------------------------- SolarToken

  describe("SolarToken", () => {
    it("mints 1,000,000 SOLAR to admin and has correct metadata", async () => {
      expect(await token.name()).to.equal("SolarChain Token");
      expect(await token.symbol()).to.equal("SOLAR");
      expect(await token.decimals()).to.equal(18);
      // admin started with 1M, transferred 10k to Bob.
      expect(await token.balanceOf(admin.address)).to.equal(ethers.parseEther("990000"));
    });

    it("owner can mint, non-owner cannot", async () => {
      await token.connect(admin).mint(carol.address, ethers.parseEther("2000"));
      expect(await token.balanceOf(carol.address)).to.equal(ethers.parseEther("2000"));
      await expect(token.connect(alice).mint(alice.address, 1n)).to.be.reverted;
    });

    it("supports standard transfer", async () => {
      await token.connect(bob).transfer(alice.address, ethers.parseEther("100"));
      expect(await token.balanceOf(alice.address)).to.equal(ethers.parseEther("100"));
    });
  });

  // ---------------------------------------------------------------- order book

  describe("Order book", () => {
    it("posts a sell order and exposes it via views/events", async () => {
      const expiry = (await time.latest()) + 7 * 24 * 3600;
      await expect(trade.connect(alice).postSellOrder(PRICE, 12n, expiry))
        .to.emit(trade, "SellOrderPosted")
        .withArgs(0, alice.address, PRICE, 12n, expiry);

      expect(await trade.ordersCount()).to.equal(1);
      const o = await trade.getOrder(0);
      expect(o.seller).to.equal(alice.address);
      expect(o.remainingKwh).to.equal(12n);
      expect(o.status).to.equal(0); // OPEN
      expect((await trade.getAllOrders()).length).to.equal(1);
    });

    it("rejects zero price/volume and past expiry", async () => {
      const future = (await time.latest()) + 1000;
      await expect(trade.connect(alice).postSellOrder(0, 12n, future)).to.be.revertedWith("price=0");
      await expect(trade.connect(alice).postSellOrder(PRICE, 0n, future)).to.be.revertedWith("volume=0");
      const past = (await time.latest()) - 10;
      await expect(trade.connect(alice).postSellOrder(PRICE, 12n, past)).to.be.revertedWith(
        "expiry in past"
      );
    });

    it("seller can cancel an OPEN order; others cannot", async () => {
      const expiry = (await time.latest()) + 7 * 24 * 3600;
      await trade.connect(alice).postSellOrder(PRICE, 12n, expiry);
      await expect(trade.connect(bob).cancelOrder(0)).to.be.revertedWith("not seller");
      await expect(trade.connect(alice).cancelOrder(0)).to.emit(trade, "OrderCancelled").withArgs(0);
      expect((await trade.getOrder(0)).status).to.equal(2); // CANCELLED
      await expect(trade.connect(alice).cancelOrder(0)).to.be.revertedWith("not open");
    });
  });

  // ---------------------------------------------------------------- matching

  describe("matchOrder", () => {
    let expiry: number;
    beforeEach(async () => {
      expiry = (await time.latest()) + 7 * 24 * 3600;
      await trade.connect(alice).postSellOrder(PRICE, 12n, expiry);
    });

    it("locks the correct escrow and creates a PENDING trade", async () => {
      const volume = 10n;
      const cost = PRICE * volume; // 1.8 SOLAR
      await token.connect(bob).approve(await trade.getAddress(), cost);

      const tradeAddr = await trade.getAddress();
      const bobBefore = await token.balanceOf(bob.address);

      await expect(trade.connect(bob).matchOrder(0, volume))
        .to.emit(trade, "OrderMatched")
        .withArgs(0, 0, bob.address, volume, cost);

      expect(await token.balanceOf(tradeAddr)).to.equal(cost);
      expect(await token.balanceOf(bob.address)).to.equal(bobBefore - cost);

      const t = await trade.getTrade(0);
      expect(t.seller).to.equal(alice.address);
      expect(t.buyer).to.equal(bob.address);
      expect(t.escrowAmount).to.equal(cost);
      expect(t.volumeKwh).to.equal(volume);
      expect(t.status).to.equal(0); // PENDING_DELIVERY

      // Order partially filled.
      const o = await trade.getOrder(0);
      expect(o.remainingKwh).to.equal(2n);
      expect(o.status).to.equal(0); // still OPEN
    });

    it("marks order FILLED when fully matched", async () => {
      await token.connect(bob).approve(await trade.getAddress(), PRICE * 12n);
      await trade.connect(bob).matchOrder(0, 12n);
      expect((await trade.getOrder(0)).status).to.equal(1); // FILLED
    });

    it("reverts when over-matching or without approval", async () => {
      await expect(trade.connect(bob).matchOrder(0, 13n)).to.be.revertedWith("insufficient volume");
      // no approval
      await expect(trade.connect(bob).matchOrder(0, 5n)).to.be.reverted;
    });
  });

  // ---------------------------------------------------------------- settlement

  describe("confirmDelivery (settlement)", () => {
    const volume = 10n;
    const cost = PRICE * volume;

    beforeEach(async () => {
      const expiry = (await time.latest()) + 7 * 24 * 3600;
      await trade.connect(alice).postSellOrder(PRICE, volume, expiry);
      await token.connect(bob).approve(await trade.getAddress(), cost);
      await trade.connect(bob).matchOrder(0, volume);
    });

    it("is only callable by the oracle address", async () => {
      await expect(trade.connect(bob).confirmDelivery(0, volume)).to.be.revertedWith("not oracle");
      await expect(trade.connect(admin).confirmDelivery(0, volume)).to.be.revertedWith("not oracle");
    });

    it("happy path: pays seller exactly, refunds buyer remainder, mints gCERT", async () => {
      // Deliver full 10 kWh -> seller paid full escrow, buyer refunded 0.
      const aliceBefore = await token.balanceOf(alice.address);
      const bobBefore = await token.balanceOf(bob.address);

      // Drive settlement through the oracle consensus path (threshold=2).
      const energyWh = volume * 1000n;
      const nonce = 1n;
      const sig = await signReading(
        meter,
        await oracle.getAddress(),
        chainId,
        0n,
        DEVICE_ID,
        energyWh,
        nonce
      );
      await oracle.connect(o1).submitReading(0, DEVICE_ID, energyWh, nonce, sig);
      await expect(oracle.connect(o2).submitReading(0, DEVICE_ID, energyWh, nonce, sig))
        .to.emit(trade, "TradeSettled")
        .withArgs(0, alice.address, bob.address, volume, cost, 0n);

      expect(await token.balanceOf(alice.address)).to.equal(aliceBefore + cost);
      expect(await token.balanceOf(bob.address)).to.equal(bobBefore); // no refund (full delivery)

      const t = await trade.getTrade(0);
      expect(t.status).to.equal(1); // SETTLED
      expect(t.deliveredKwh).to.equal(volume);

      // gCERT minted to seller: tokenId == tradeId, amount == delivered kWh.
      expect(await cert.balanceOf(alice.address, 0)).to.equal(volume);
      const prov = await minter.provenanceOf(0);
      expect(prov.prosumer).to.equal(alice.address);
      expect(prov.kwh).to.equal(volume);
      expect(prov.exists).to.equal(true);
    });

    it("partial delivery: pays seller pro-rata and refunds buyer the remainder", async () => {
      // Deliver only 8 kWh of the 10 contracted.
      const delivered = 8n;
      const aliceBefore = await token.balanceOf(alice.address);
      const bobBefore = await token.balanceOf(bob.address);

      // Call confirmDelivery directly by temporarily pointing oracle at admin.
      await trade.connect(admin).setOracle(admin.address);
      const paid = PRICE * delivered;
      const refund = cost - paid;
      await expect(trade.connect(admin).confirmDelivery(0, delivered))
        .to.emit(trade, "TradeSettled")
        .withArgs(0, alice.address, bob.address, delivered, paid, refund);

      expect(await token.balanceOf(alice.address)).to.equal(aliceBefore + paid);
      expect(await token.balanceOf(bob.address)).to.equal(bobBefore + refund);
      expect(await cert.balanceOf(alice.address, 0)).to.equal(delivered);
    });

    it("caps payment at escrow if delivered exceeds contracted volume", async () => {
      await trade.connect(admin).setOracle(admin.address);
      const aliceBefore = await token.balanceOf(alice.address);
      // Deliver 15 but only 10 contracted -> seller gets full escrow, cert amount capped at 10.
      await trade.connect(admin).confirmDelivery(0, 15n);
      expect(await token.balanceOf(alice.address)).to.equal(aliceBefore + cost);
      expect(await cert.balanceOf(alice.address, 0)).to.equal(volume); // capped at 10
      expect((await trade.getTrade(0)).deliveredKwh).to.equal(15n); // raw reading stored
    });

    it("prevents double settle", async () => {
      await trade.connect(admin).setOracle(admin.address);
      await trade.connect(admin).confirmDelivery(0, volume);
      await expect(trade.connect(admin).confirmDelivery(0, volume)).to.be.revertedWith("not pending");
    });
  });

  // ---------------------------------------------------------------- cancelTrade

  describe("cancelTrade", () => {
    const volume = 10n;
    const cost = PRICE * volume;
    beforeEach(async () => {
      const expiry = (await time.latest()) + 7 * 24 * 3600;
      await trade.connect(alice).postSellOrder(PRICE, volume, expiry);
      await token.connect(bob).approve(await trade.getAddress(), cost);
      await trade.connect(bob).matchOrder(0, volume);
    });

    it("reverts before the settlement window elapses", async () => {
      await expect(trade.connect(bob).cancelTrade(0)).to.be.revertedWith("window not elapsed");
    });

    it("refunds full escrow to buyer after window", async () => {
      const bobBefore = await token.balanceOf(bob.address);
      await time.increase(SETTLEMENT_WINDOW + 1n);
      await expect(trade.connect(bob).cancelTrade(0)).to.emit(trade, "TradeCancelled").withArgs(0);
      expect(await token.balanceOf(bob.address)).to.equal(bobBefore + cost);
      expect((await trade.getTrade(0)).status).to.equal(2); // CANCELLED
    });
  });

  // ---------------------------------------------------------------- pause

  describe("Pausable", () => {
    it("blocks postSellOrder and matchOrder when paused", async () => {
      const expiry = (await time.latest()) + 7 * 24 * 3600;
      await trade.connect(alice).postSellOrder(PRICE, 12n, expiry);
      await trade.connect(admin).pause();
      await expect(trade.connect(alice).postSellOrder(PRICE, 1n, expiry)).to.be.reverted;
      await token.connect(bob).approve(await trade.getAddress(), PRICE * 5n);
      await expect(trade.connect(bob).matchOrder(0, 5n)).to.be.reverted;
      await trade.connect(admin).unpause();
      await expect(trade.connect(bob).matchOrder(0, 5n)).to.emit(trade, "OrderMatched");
    });

    it("only owner can pause", async () => {
      await expect(trade.connect(alice).pause()).to.be.reverted;
    });
  });

  // ---------------------------------------------------------------- MeterOracle

  describe("MeterOracle", () => {
    const volume = 10n;
    const cost = PRICE * volume;
    const energyWh = volume * 1000n;

    beforeEach(async () => {
      const expiry = (await time.latest()) + 7 * 24 * 3600;
      await trade.connect(alice).postSellOrder(PRICE, volume, expiry);
      await token.connect(bob).approve(await trade.getAddress(), cost);
      await trade.connect(bob).matchOrder(0, volume);
    });

    it("verifies a valid device signature", async () => {
      const nonce = 7n;
      const sig = await signReading(
        meter,
        await oracle.getAddress(),
        chainId,
        0n,
        DEVICE_ID,
        energyWh,
        nonce
      );
      await expect(oracle.connect(o1).submitReading(0, DEVICE_ID, energyWh, nonce, sig))
        .to.emit(oracle, "ReadingSubmitted")
        .withArgs(0, o1.address, DEVICE_ID, energyWh);
    });

    it("rejects a forged signature (signed by a non-device wallet)", async () => {
      const nonce = 7n;
      // Sign with Bob's key instead of the registered meter key.
      const forged = await signReading(
        bob,
        await oracle.getAddress(),
        chainId,
        0n,
        DEVICE_ID,
        energyWh,
        nonce
      );
      await expect(
        oracle.connect(o1).submitReading(0, DEVICE_ID, energyWh, nonce, forged)
      ).to.be.revertedWith("bad device signature");
    });

    it("rejects submissions from non-oracle nodes", async () => {
      const nonce = 7n;
      const sig = await signReading(
        meter,
        await oracle.getAddress(),
        chainId,
        0n,
        DEVICE_ID,
        energyWh,
        nonce
      );
      await expect(
        oracle.connect(bob).submitReading(0, DEVICE_ID, energyWh, nonce, sig)
      ).to.be.revertedWith("not oracle node");
    });

    it("N-of-M consensus: one vote does NOT settle, second DOES", async () => {
      const nonce = 1n;
      const sig = await signReading(
        meter,
        await oracle.getAddress(),
        chainId,
        0n,
        DEVICE_ID,
        energyWh,
        nonce
      );

      // First oracle node votes -> no settlement yet.
      await oracle.connect(o1).submitReading(0, DEVICE_ID, energyWh, nonce, sig);
      expect(await oracle.voteCount(0)).to.equal(1);
      expect(await oracle.isConfirmed(0)).to.equal(false);
      expect((await trade.getTrade(0)).status).to.equal(0); // still PENDING

      // Second oracle node votes -> threshold (2) reached -> settle.
      await expect(oracle.connect(o2).submitReading(0, DEVICE_ID, energyWh, nonce, sig))
        .to.emit(oracle, "DeliveryConfirmed")
        .withArgs(0, volume, 2);
      expect(await oracle.isConfirmed(0)).to.equal(true);
      expect((await trade.getTrade(0)).status).to.equal(1); // SETTLED
      expect(await cert.balanceOf(alice.address, 0)).to.equal(volume);
    });

    it("ignores a duplicate vote from the same node", async () => {
      const nonce = 1n;
      const sig = await signReading(
        meter,
        await oracle.getAddress(),
        chainId,
        0n,
        DEVICE_ID,
        energyWh,
        nonce
      );
      await oracle.connect(o1).submitReading(0, DEVICE_ID, energyWh, nonce, sig);
      await oracle.connect(o1).submitReading(0, DEVICE_ID, energyWh, nonce, sig);
      expect(await oracle.voteCount(0)).to.equal(1);
      expect(await oracle.isConfirmed(0)).to.equal(false);
    });

    it("only owner can register devices/oracles and set threshold", async () => {
      await expect(oracle.connect(bob).registerDevice(DEVICE_ID, bob.address)).to.be.reverted;
      await expect(oracle.connect(bob).registerOracle(bob.address)).to.be.reverted;
      await expect(oracle.connect(bob).setThreshold(1)).to.be.reverted;
    });
  });

  // ---------------------------------------------------------------- AccessControl

  describe("CertificateMinter / GreenCertificate access control", () => {
    it("mintForTrade is restricted to ENERGY_TRADE_ROLE", async () => {
      await expect(minter.connect(bob).mintForTrade(99, alice.address, 5n)).to.be.reverted;
    });

    it("GreenCertificate.mint is restricted to MINTER_ROLE", async () => {
      await expect(cert.connect(bob).mint(bob.address, 1, 1, "0x")).to.be.reverted;
    });

    it("GreenCertificate metadata/uri", async () => {
      expect(await cert.name()).to.equal("SolarChain Green Certificate");
      expect(await cert.symbol()).to.equal("gCERT");
      expect(await cert.uri(42)).to.equal("ipfs://solarchain/42");
    });

    it("only DEFAULT_ADMIN can setEnergyTrade on the minter", async () => {
      await expect(minter.connect(bob).setEnergyTrade(bob.address)).to.be.reverted;
    });
  });
});
