import { ethers, artifacts } from "hardhat";
import * as fs from "fs";
import * as path from "path";

// Repo root is one level above contracts/. /shared lives at repo root.
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SHARED_DIR = path.join(REPO_ROOT, "shared");
const ABIS_DIR = path.join(SHARED_DIR, "abis");

const DEVICE_ID_STRING = "METER-001";
const DEVICE_ID = ethers.encodeBytes32String(DEVICE_ID_STRING);
const SETTLEMENT_WINDOW = 86400; // 1 day

// Well-known private keys for the Hardhat default mnemonic
// ("test test test test test test test test test test test junk"), indices 0-7.
// DEV-ONLY: safe on a local chain.
const HARDHAT_PRIVATE_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", // 0 admin
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d", // 1 alice
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a", // 2 bob
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6", // 3 carol
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a", // 4 meter
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba", // 5 oracle1
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e", // 6 oracle2
  "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356", // 7 oracle3
];

async function main() {
  const signers = await ethers.getSigners();
  const [admin, alice, bob, carol, meter, o1, o2, o3] = signers;

  console.log("Deploying SolarChain contracts as admin:", admin.address);

  // 1. SolarToken
  const token = await (await ethers.getContractFactory("SolarToken")).deploy(admin.address);
  await token.waitForDeployment();

  // 2. GreenCertificate
  const cert = await (await ethers.getContractFactory("GreenCertificate")).deploy(admin.address);
  await cert.waitForDeployment();

  // 3. CertificateMinter
  const minter = await (
    await ethers.getContractFactory("CertificateMinter")
  ).deploy(await cert.getAddress(), admin.address);
  await minter.waitForDeployment();

  // 4. EnergyTrade
  const trade = await (
    await ethers.getContractFactory("EnergyTrade")
  ).deploy(await token.getAddress(), await minter.getAddress(), SETTLEMENT_WINDOW);
  await trade.waitForDeployment();

  // 5. MeterOracle
  const oracle = await (
    await ethers.getContractFactory("MeterOracle")
  ).deploy(await trade.getAddress());
  await oracle.waitForDeployment();

  // 6-8. Wiring.
  await (await cert.grantRole(await cert.MINTER_ROLE(), await minter.getAddress())).wait();
  await (await minter.setEnergyTrade(await trade.getAddress())).wait();
  await (await trade.setOracle(await oracle.getAddress())).wait();

  // 9-11. Oracle config.
  await (await oracle.registerDevice(DEVICE_ID, meter.address)).wait();
  await (await oracle.registerOracle(o1.address)).wait();
  await (await oracle.registerOracle(o2.address)).wait();
  await (await oracle.registerOracle(o3.address)).wait();
  await (await oracle.setThreshold(2)).wait();

  const contracts = {
    SolarToken: await token.getAddress(),
    GreenCertificate: await cert.getAddress(),
    CertificateMinter: await minter.getAddress(),
    EnergyTrade: await trade.getAddress(),
    MeterOracle: await oracle.getAddress(),
  };

  // Ensure /shared and /shared/abis exist.
  fs.mkdirSync(ABIS_DIR, { recursive: true });

  const chainId = Number((await ethers.provider.getNetwork()).chainId);

  // deployments.json
  const deployments = {
    chainId,
    rpcUrl: "http://127.0.0.1:8545",
    contracts,
    deviceId: DEVICE_ID_STRING,
    accounts: {
      admin: admin.address,
      alice: alice.address,
      bob: bob.address,
      carol: carol.address,
      meter: meter.address,
      oracles: [o1.address, o2.address, o3.address],
    },
  };
  fs.writeFileSync(
    path.join(SHARED_DIR, "deployments.json"),
    JSON.stringify(deployments, null, 2)
  );

  // accounts.json (DEV-ONLY keys).
  const accounts = [
    { name: "admin", role: "admin/deployer/treasury", address: admin.address, privateKey: HARDHAT_PRIVATE_KEYS[0] },
    { name: "alice", role: "prosumer/seller", address: alice.address, privateKey: HARDHAT_PRIVATE_KEYS[1] },
    { name: "bob", role: "consumer/buyer", address: bob.address, privateKey: HARDHAT_PRIVATE_KEYS[2] },
    { name: "carol", role: "prosumer2", address: carol.address, privateKey: HARDHAT_PRIVATE_KEYS[3] },
    { name: "meter", role: "iot-device-signer", address: meter.address, privateKey: HARDHAT_PRIVATE_KEYS[4] },
    { name: "oracle1", role: "oracle-node", address: o1.address, privateKey: HARDHAT_PRIVATE_KEYS[5] },
    { name: "oracle2", role: "oracle-node", address: o2.address, privateKey: HARDHAT_PRIVATE_KEYS[6] },
    { name: "oracle3", role: "oracle-node", address: o3.address, privateKey: HARDHAT_PRIVATE_KEYS[7] },
  ];
  fs.writeFileSync(path.join(SHARED_DIR, "accounts.json"), JSON.stringify(accounts, null, 2));

  // Copy each ABI (just the abi array) to /shared/abis/<Name>.json.
  const names = ["SolarToken", "GreenCertificate", "CertificateMinter", "EnergyTrade", "MeterOracle"];
  for (const name of names) {
    const art = await artifacts.readArtifact(name);
    fs.writeFileSync(path.join(ABIS_DIR, `${name}.json`), JSON.stringify(art.abi, null, 2));
  }

  console.log("\nDeployed contracts:");
  for (const [k, v] of Object.entries(contracts)) console.log(`  ${k.padEnd(18)} ${v}`);
  console.log(`\nWrote artifacts to ${SHARED_DIR}`);
  console.log("  deployments.json, accounts.json, abis/*.json");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
