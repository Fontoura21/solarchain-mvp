// Shared types mirroring the on-chain structs and the synced artifact files.

export interface Deployments {
  chainId: number;
  rpcUrl: string;
  contracts: {
    SolarToken: string;
    GreenCertificate: string;
    CertificateMinter: string;
    EnergyTrade: string;
    MeterOracle: string;
  };
  deviceId: string;
  accounts: {
    admin: string;
    alice: string;
    bob: string;
    carol: string;
    meter: string;
    oracles: string[];
  };
}

export interface Account {
  name: string;
  role: string;
  address: string;
  privateKey: string;
}

export type ContractName = keyof Deployments["contracts"];

// On-chain enums (wire values per Foundation report).
export enum OrderStatus {
  OPEN = 0,
  FILLED = 1,
  CANCELLED = 2,
}

export enum TradeStatus {
  PENDING_DELIVERY = 0,
  SETTLED = 1,
  CANCELLED = 2,
}

// Normalized (bigint -> friendly) views used across the UI.
export interface Order {
  id: bigint;
  seller: string;
  pricePerKwh: bigint; // SOLAR wei per kWh
  volumeKwh: bigint;
  remainingKwh: bigint;
  expiry: bigint;
  status: OrderStatus;
}

export interface Trade {
  id: bigint;
  orderId: bigint;
  seller: string;
  buyer: string;
  pricePerKwh: bigint;
  volumeKwh: bigint;
  escrowAmount: bigint;
  createdAt: bigint;
  status: TradeStatus;
  deliveredKwh: bigint;
}

export interface Certificate {
  tokenId: bigint; // == tradeId
  amount: bigint; // delivered kWh held by persona
  prosumer: string;
  kwh: bigint; // provenance kWh
  timestamp: bigint;
}

// Personas selectable in the header.
export type PersonaKey = "alice" | "bob" | "carol" | "admin";

export interface Persona {
  key: PersonaKey;
  label: string;
  role: string;
  address: string;
  privateKey: string;
}
