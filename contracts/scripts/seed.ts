import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

// Reads the addresses written by deploy.ts and seeds balances + an order book.
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SHARED_DIR = path.join(REPO_ROOT, "shared");

async function main() {
  const deployments = JSON.parse(
    fs.readFileSync(path.join(SHARED_DIR, "deployments.json"), "utf8")
  );
  const c = deployments.contracts;

  const signers = await ethers.getSigners();
  const [admin, alice, bob, carol] = signers;

  const token = await ethers.getContractAt("SolarToken", c.SolarToken);
  const trade = await ethers.getContractAt("EnergyTrade", c.EnergyTrade);

  console.log("Seeding SOLAR balances...");
  // Give balances so the demo looks alive. (Avoid double-seeding on reruns by
  // transferring fixed amounts; admin holds the bulk supply.)
  await (await token.connect(admin).transfer(bob.address, ethers.parseEther("10000"))).wait();
  await (await token.connect(admin).transfer(carol.address, ethers.parseEther("2000"))).wait();
  await (await token.connect(admin).transfer(alice.address, ethers.parseEther("500"))).wait();

  const now = (await ethers.provider.getBlock("latest"))!.timestamp;
  const expiry = now + 7 * 24 * 3600; // +7 days

  console.log("Posting sell orders...");
  // Alice: 12 kWh @ 0.18, 8 kWh @ 0.21
  await (
    await trade.connect(alice).postSellOrder(ethers.parseEther("0.18"), 12n, expiry)
  ).wait();
  await (
    await trade.connect(alice).postSellOrder(ethers.parseEther("0.21"), 8n, expiry)
  ).wait();
  // Carol: 15 kWh @ 0.16
  await (
    await trade.connect(carol).postSellOrder(ethers.parseEther("0.16"), 15n, expiry)
  ).wait();

  const orders = await trade.getAllOrders();
  console.log(`\nSeed complete. ${orders.length} open orders:`);
  for (const o of orders) {
    console.log(
      `  order #${o.id}  seller=${o.seller.slice(0, 8)}…  ${o.remainingKwh} kWh @ ${ethers.formatEther(
        o.pricePerKwh
      )} SOLAR/kWh`
    );
  }
  console.log("\nBalances: Bob=10000, Carol=2000, Alice=500 SOLAR. Bob has no trades yet.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
