// Typed contract layer: loads synced artifacts and builds ethers v6 Contract
// instances bound to the active persona's signer (a dev wallet from accounts.json).
import { ethers } from "ethers";
import type {
  Account,
  Certificate,
  ContractName,
  Deployments,
  Order,
  Trade,
} from "./types";
import { OrderStatus } from "./types";

const ABI_NAMES: ContractName[] = [
  "SolarToken",
  "GreenCertificate",
  "CertificateMinter",
  "EnergyTrade",
  "MeterOracle",
];

export interface Artifacts {
  deployments: Deployments;
  accounts: Account[];
  abis: Record<ContractName, ethers.InterfaceAbi>;
}

// Fetch all runtime artifacts from /data. Throws if anything is missing so the
// caller can render a clean "waiting for artifacts" state.
export async function loadArtifacts(): Promise<Artifacts> {
  const [deployments, accounts] = await Promise.all([
    fetchJson<Deployments>("/data/deployments.json"),
    fetchJson<Account[]>("/data/accounts.json"),
  ]);

  const abiEntries = await Promise.all(
    ABI_NAMES.map(async (name) => {
      const abi = await fetchJson<ethers.InterfaceAbi>(`/data/abis/${name}.json`);
      return [name, abi] as const;
    }),
  );
  const abis = Object.fromEntries(abiEntries) as Record<
    ContractName,
    ethers.InterfaceAbi
  >;

  return { deployments, accounts, abis };
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Could not load ${url} (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

// A bundle of read-only + signer-bound contracts for the active persona.
export class ChainClient {
  readonly provider: ethers.JsonRpcProvider;
  // NonceManager tracks the nonce locally and increments it after each tx, so a
  // two-step action (approve -> matchOrder) can't reuse a nonce against the
  // automining local node. We reset() it before each user action to stay in
  // sync with the chain (and immune to drift from the background refetch poller).
  readonly signer: ethers.NonceManager;
  private readonly artifacts: Artifacts;

  constructor(artifacts: Artifacts, privateKey: string) {
    this.artifacts = artifacts;
    this.provider = new ethers.JsonRpcProvider(artifacts.deployments.rpcUrl);
    this.signer = new ethers.NonceManager(
      new ethers.Wallet(privateKey, this.provider),
    );
  }

  private contract(name: ContractName): ethers.Contract {
    const { contracts } = this.artifacts.deployments;
    return new ethers.Contract(
      contracts[name],
      this.artifacts.abis[name],
      this.signer,
    );
  }

  get token() {
    return this.contract("SolarToken");
  }
  get greenCert() {
    return this.contract("GreenCertificate");
  }
  get minter() {
    return this.contract("CertificateMinter");
  }
  get energyTrade() {
    return this.contract("EnergyTrade");
  }
  get meterOracle() {
    return this.contract("MeterOracle");
  }

  // ---- Reads -------------------------------------------------------------

  async solarBalance(address: string): Promise<bigint> {
    return (await this.token.balanceOf(address)) as bigint;
  }

  async getAllOrders(): Promise<Order[]> {
    const raw = (await this.energyTrade.getAllOrders()) as RawOrder[];
    return raw.map(normalizeOrder);
  }

  async getAllTrades(): Promise<Trade[]> {
    const raw = (await this.energyTrade.getAllTrades()) as RawTrade[];
    return raw.map(normalizeTrade);
  }

  // Green Certificates owned by `address`. tokenId == tradeId, so we scan all
  // trades (MVP scale) and check balanceOf + provenance for each tokenId.
  async getCertificates(address: string): Promise<Certificate[]> {
    const trades = await this.getAllTrades();
    const ids = trades.map((t) => t.id);
    const out: Certificate[] = [];
    for (const tokenId of ids) {
      const amount = (await this.greenCert.balanceOf(address, tokenId)) as bigint;
      if (amount <= 0n) continue;
      const prov = (await this.minter.provenanceOf(tokenId)) as RawProvenance;
      out.push({
        tokenId,
        amount,
        prosumer: prov.prosumer ?? prov[0],
        kwh: (prov.kwh ?? prov[1]) as bigint,
        timestamp: (prov.timestamp ?? prov[2]) as bigint,
      });
    }
    return out;
  }

  // Total gCERT balance across all of this persona's certificate tokenIds.
  async gcertCount(address: string): Promise<bigint> {
    const certs = await this.getCertificates(address);
    return certs.reduce((sum, c) => sum + c.amount, 0n);
  }

  // ---- Writes ------------------------------------------------------------

  async postSellOrder(
    pricePerKwhWei: bigint,
    volumeKwh: bigint,
    expiry: bigint,
  ): Promise<ethers.ContractTransactionReceipt | null> {
    this.signer.reset();
    const tx = await this.energyTrade.postSellOrder(
      pricePerKwhWei,
      volumeKwh,
      expiry,
    );
    return await tx.wait();
  }

  // approve(EnergyTrade, cost) then matchOrder. Two-step; caller drives toasts
  // via the onStep callback.
  async buy(
    order: Order,
    volumeKwh: bigint,
    onStep: (step: "approve" | "match") => void,
  ): Promise<ethers.ContractTransactionReceipt | null> {
    this.signer.reset();
    const cost = order.pricePerKwh * volumeKwh;
    const spender = this.artifacts.deployments.contracts.EnergyTrade;
    const owner = await this.signer.getAddress();

    const allowance = (await this.token.allowance(owner, spender)) as bigint;
    if (allowance < cost) {
      onStep("approve");
      const approveTx = await this.token.approve(spender, cost);
      await approveTx.wait();
    }

    onStep("match");
    const matchTx = await this.energyTrade.matchOrder(order.id, volumeKwh);
    return await matchTx.wait();
  }

  async cancelOrder(orderId: bigint) {
    this.signer.reset();
    const tx = await this.energyTrade.cancelOrder(orderId);
    return await tx.wait();
  }
}

// ---- raw struct shapes returned by ethers (array-like + named) ----------
interface RawOrder {
  id: bigint;
  seller: string;
  pricePerKwh: bigint;
  volumeKwh: bigint;
  remainingKwh: bigint;
  expiry: bigint;
  status: bigint;
}
interface RawTrade {
  id: bigint;
  orderId: bigint;
  seller: string;
  buyer: string;
  pricePerKwh: bigint;
  volumeKwh: bigint;
  escrowAmount: bigint;
  createdAt: bigint;
  status: bigint;
  deliveredKwh: bigint;
}
interface RawProvenance {
  prosumer: string;
  kwh: bigint;
  timestamp: bigint;
  exists: boolean;
  [index: number]: unknown;
}

function normalizeOrder(r: RawOrder): Order {
  return {
    id: r.id,
    seller: r.seller,
    pricePerKwh: r.pricePerKwh,
    volumeKwh: r.volumeKwh,
    remainingKwh: r.remainingKwh,
    expiry: r.expiry,
    status: Number(r.status) as OrderStatus,
  };
}

function normalizeTrade(r: RawTrade): Trade {
  return {
    id: r.id,
    orderId: r.orderId,
    seller: r.seller,
    buyer: r.buyer,
    pricePerKwh: r.pricePerKwh,
    volumeKwh: r.volumeKwh,
    escrowAmount: r.escrowAmount,
    createdAt: r.createdAt,
    status: Number(r.status),
    deliveredKwh: r.deliveredKwh,
  };
}
