/**
 * SolarChain — Canonical end-to-end verification (NON-interactive).
 *
 * Run AFTER `deploy.ts` against a running local Hardhat node:
 *   cd contracts
 *   npx hardhat run --network localhost scripts/e2e-demo.ts
 *
 * Proves the full headline flow with hard assertions (exits non-zero on any
 * failure):
 *   1. Bob approves + matches one of Alice's seeded sell orders for N kWh.
 *   2. Escrow (pricePerKwh * N) is locked in EnergyTrade; Bob debited.
 *   3. The IoT smart meter ECDSA-signs the delivered-energy reading.
 *   4. Two of the three oracle nodes submit the reading -> N-of-M (2-of-3)
 *      consensus fires settlement on-chain.
 *   5. Alice is paid pricePerKwh * N SOLAR; Bob is refunded the remainder.
 *   6. A Green Certificate (ERC-1155, amount = deliveredKwh) is minted to Alice.
 *
 * Self-contained: it reads addresses from shared/deployments.json (written by
 * deploy.ts) and the meter/oracle DEV keys from shared/accounts.json. The
 * digest + EIP-191 signature MUST match MeterOracle.sol exactly (see SPEC
 * "SIGNING"); this script is the reference implementation of that handshake.
 */
import { ethers, artifacts } from "hardhat";
import * as fs from "fs";
import * as path from "path";

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SHARED_DIR = path.join(REPO_ROOT, "shared");

// --- tiny assertion + narration helpers (no test framework needed) ----------
let step = 0;
function say(msg: string) {
  console.log(msg);
}
function head(msg: string) {
  step += 1;
  console.log(`\n[${step}] ${msg}`);
}
function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`\n  ASSERTION FAILED: ${msg}`);
    throw new Error(`Assertion failed: ${msg}`);
  }
  console.log(`  OK  ${msg}`);
}
const fmt = (v: bigint) => ethers.formatEther(v);

async function main() {
  console.log("==========================================================");
  console.log(" SolarChain — end-to-end headline-flow verification");
  console.log("==========================================================");

  // ---- Load deploy artifacts + dev keys --------------------------------------
  const deploymentsPath = path.join(SHARED_DIR, "deployments.json");
  const accountsPath = path.join(SHARED_DIR, "accounts.json");
  if (!fs.existsSync(deploymentsPath)) {
    throw new Error(
      `Missing ${deploymentsPath}. Run deploy.ts first (npm run deploy).`
    );
  }
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8"));
  const accounts: { name: string; address: string; privateKey: string }[] =
    JSON.parse(fs.readFileSync(accountsPath, "utf8"));
  const c = deployments.contracts;

  const provider = ethers.provider;
  const chainId = Number((await provider.getNetwork()).chainId);

  const key = (n: string) => {
    const a = accounts.find((x) => x.name === n);
    if (!a) throw new Error(`account ${n} not found in accounts.json`);
    return a.privateKey;
  };
  const alice = new ethers.Wallet(key("alice"), provider);
  const bob = new ethers.Wallet(key("bob"), provider);
  const meter = new ethers.Wallet(key("meter"), provider);
  const oracleNodes = [
    new ethers.Wallet(key("oracle1"), provider),
    new ethers.Wallet(key("oracle2"), provider),
    new ethers.Wallet(key("oracle3"), provider),
  ];

  const token = await ethers.getContractAt("SolarToken", c.SolarToken);
  const trade = await ethers.getContractAt("EnergyTrade", c.EnergyTrade);
  const meterOracle = await ethers.getContractAt("MeterOracle", c.MeterOracle);
  const cert = await ethers.getContractAt("GreenCertificate", c.GreenCertificate);

  const deviceId = ethers.encodeBytes32String(deployments.deviceId); // "METER-001"

  // ---- 1. Pick one of Alice's OPEN seeded orders -----------------------------
  head("Select one of Alice's OPEN sell orders");
  const allOrders = await trade.getAllOrders();
  const aliceOrder = allOrders.find(
    (o: any) =>
      o.seller.toLowerCase() === alice.address.toLowerCase() &&
      Number(o.status) === 0 /* OPEN */ &&
      o.remainingKwh > 0n
  );
  assert(!!aliceOrder, "found an OPEN sell order owned by Alice");
  const orderId: bigint = aliceOrder!.id;
  const pricePerKwh: bigint = aliceOrder!.pricePerKwh;
  const available: bigint = aliceOrder!.remainingKwh;

  // Buy the whole order so it FILLs and the math is unambiguous.
  const buyKwh: bigint = available;
  const escrowAmount = pricePerKwh * buyKwh;
  say(
    `  order #${orderId}: ${available} kWh @ ${fmt(pricePerKwh)} SOLAR/kWh ` +
      `(seller Alice ${alice.address.slice(0, 10)}…)`
  );
  say(`  Bob will buy ${buyKwh} kWh -> escrow = ${fmt(escrowAmount)} SOLAR`);

  // ---- Snapshot balances -----------------------------------------------------
  const aliceBefore = await token.balanceOf(alice.address);
  const bobBefore = await token.balanceOf(bob.address);
  const tradeBefore = await token.balanceOf(c.EnergyTrade);

  // ---- 2. Bob approves + matches (escrow lock) -------------------------------
  head("Bob approves SOLAR then matches the order (escrow locks)");
  await (await token.connect(bob).approve(c.EnergyTrade, escrowAmount)).wait();
  say("  approve() mined");
  const matchTx = await trade.connect(bob).matchOrder(orderId, buyKwh);
  const matchRcpt = await matchTx.wait();

  // Recover tradeId from the OrderMatched event.
  let tradeId: bigint | undefined;
  for (const log of matchRcpt!.logs) {
    try {
      const parsed = trade.interface.parseLog(log as any);
      if (parsed?.name === "OrderMatched") tradeId = parsed.args.tradeId;
    } catch {
      /* not our event */
    }
  }
  assert(tradeId !== undefined, "OrderMatched event emitted with a tradeId");
  say(`  trade #${tradeId} created`);

  const t = await trade.getTrade(tradeId!);
  assert(Number(t.status) === 0, "trade status == PENDING_DELIVERY (0)");
  assert(t.escrowAmount === escrowAmount, `escrowAmount == ${fmt(escrowAmount)} SOLAR`);

  const bobAfterMatch = await token.balanceOf(bob.address);
  const tradeAfterMatch = await token.balanceOf(c.EnergyTrade);
  assert(
    bobBefore - bobAfterMatch === escrowAmount,
    `Bob debited exactly ${fmt(escrowAmount)} SOLAR`
  );
  assert(
    tradeAfterMatch - tradeBefore === escrowAmount,
    `EnergyTrade escrow holding increased by ${fmt(escrowAmount)} SOLAR`
  );

  // ---- 3. The IoT smart meter signs the delivered-energy reading -------------
  head("IoT smart meter signs the delivered-energy reading (ECDSA / EIP-191)");
  // Happy path: deliver exactly the contracted volume.
  const deliveredKwh = buyKwh;
  const energyWh = deliveredKwh * 1000n; // meter reports Wh
  const nonce = BigInt(Date.now());

  // Digest MUST match MeterOracle.sol:
  //   keccak256(abi.encodePacked(tradeId, deviceId, energyWh, nonce, meterOracle, chainId))
  const digest = ethers.solidityPackedKeccak256(
    ["uint256", "bytes32", "uint256", "uint256", "address", "uint256"],
    [tradeId!, deviceId, energyWh, nonce, c.MeterOracle, chainId]
  );
  // Device signs the EIP-191 personal-message form of that digest.
  const signature = await meter.signMessage(ethers.getBytes(digest));
  say(`  meter reported ${energyWh} Wh (= ${deliveredKwh} kWh), nonce=${nonce}`);
  say(`  device signature: ${signature.slice(0, 22)}…`);

  // ---- 4. Two oracle nodes submit -> 2-of-3 consensus fires settlement -------
  head("Oracle nodes submit the signed reading (2-of-3 consensus)");
  // Node 1 votes — below threshold, no settlement yet.
  await (
    await meterOracle
      .connect(oracleNodes[0])
      .submitReading(tradeId!, deviceId, energyWh, nonce, signature)
  ).wait();
  assert(
    Number(await meterOracle.voteCount(tradeId!)) === 1,
    "after node 1: voteCount == 1"
  );
  assert(
    (await meterOracle.isConfirmed(tradeId!)) === false,
    "after node 1: not yet confirmed (threshold is 2)"
  );

  // Node 2 votes — reaches threshold, settlement fires on-chain.
  const submit2 = await meterOracle
    .connect(oracleNodes[1])
    .submitReading(tradeId!, deviceId, energyWh, nonce, signature);
  const submit2Rcpt = await submit2.wait();
  assert(
    (await meterOracle.isConfirmed(tradeId!)) === true,
    "after node 2: delivery CONFIRMED (consensus reached)"
  );

  // Confirm DeliveryConfirmed + TradeSettled were emitted.
  let sawDeliveryConfirmed = false;
  let settledPaid: bigint | undefined;
  let settledRefund: bigint | undefined;
  let settledDelivered: bigint | undefined;
  for (const log of submit2Rcpt!.logs) {
    try {
      const p = meterOracle.interface.parseLog(log as any);
      if (p?.name === "DeliveryConfirmed") sawDeliveryConfirmed = true;
    } catch {}
    try {
      const p = trade.interface.parseLog(log as any);
      if (p?.name === "TradeSettled") {
        settledDelivered = p.args.deliveredKwh;
        settledPaid = p.args.paidAmount;
        settledRefund = p.args.refundAmount;
      }
    } catch {}
  }
  assert(sawDeliveryConfirmed, "MeterOracle emitted DeliveryConfirmed");
  assert(settledPaid !== undefined, "EnergyTrade emitted TradeSettled");
  say(
    `  TradeSettled: delivered=${settledDelivered} kWh paid=${fmt(
      settledPaid!
    )} refund=${fmt(settledRefund!)} SOLAR`
  );

  // ---- 5. Assert payout + refund math ----------------------------------------
  head("Verify on-chain settlement math");
  const tFinal = await trade.getTrade(tradeId!);
  assert(Number(tFinal.status) === 1, "trade status == SETTLED (1)");

  const expectedPaid = pricePerKwh * deliveredKwh;
  const expectedRefund = escrowAmount - expectedPaid; // exact-delivery -> 0
  assert(settledPaid === expectedPaid, `paidAmount == ${fmt(expectedPaid)} SOLAR`);
  assert(settledRefund === expectedRefund, `refundAmount == ${fmt(expectedRefund)} SOLAR`);

  const aliceAfter = await token.balanceOf(alice.address);
  const bobAfter = await token.balanceOf(bob.address);
  const tradeAfter = await token.balanceOf(c.EnergyTrade);
  assert(
    aliceAfter - aliceBefore === expectedPaid,
    `Alice received exactly ${fmt(expectedPaid)} SOLAR`
  );
  assert(
    bobBefore - bobAfter === expectedPaid,
    `Bob net cost == ${fmt(expectedPaid)} SOLAR (escrow minus refund)`
  );
  assert(
    tradeAfter === tradeBefore,
    "EnergyTrade escrow fully released (back to starting balance)"
  );

  // ---- 6. Green Certificate minted to Alice ----------------------------------
  head("Verify Green Certificate (ERC-1155) minted to the seller");
  // tokenId == tradeId, amount == deliveredKwh.
  const gcertBal = await cert.balanceOf(alice.address, tradeId!);
  assert(
    gcertBal === deliveredKwh,
    `gCERT balanceOf(Alice, tokenId=${tradeId}) == ${deliveredKwh}`
  );
  const minter = await ethers.getContractAt("CertificateMinter", c.CertificateMinter);
  const prov = await minter.provenanceOf(tradeId!);
  assert(prov.exists === true, "CertificateMinter recorded provenance.exists == true");
  assert(
    prov.prosumer.toLowerCase() === alice.address.toLowerCase(),
    "provenance.prosumer == Alice"
  );
  assert(prov.kwh === deliveredKwh, `provenance.kwh == ${deliveredKwh}`);

  console.log("\n==========================================================");
  console.log(" PASS — full headline flow verified end-to-end:");
  console.log(`   Bob matched order #${orderId} for ${buyKwh} kWh`);
  console.log(`   escrow ${fmt(escrowAmount)} SOLAR locked then settled`);
  console.log(`   Alice paid ${fmt(expectedPaid)} SOLAR, Bob refunded ${fmt(expectedRefund)}`);
  console.log(`   gCERT amount ${deliveredKwh} minted to Alice (tokenId ${tradeId})`);
  console.log("==========================================================");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("\nE2E FAILED:", err.message || err);
    process.exit(1);
  });
