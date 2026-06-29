/**
 * config.ts — robust loader for the synced deployment artifacts.
 *
 * The deploy step writes shared/deployments.json, shared/accounts.json and
 * shared/abis/*.json at the repo root; the root "sync-artifacts" script copies
 * that /shared tree into oracle/data/. This module reads ONLY from oracle/data
 * so the oracle service is self-contained and never reaches outside its package.
 *
 * If the data directory is missing or empty we throw a clear, actionable error
 * telling the operator to run deploy + sync first (the most common foot-gun).
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = join(__dirname, "data");
const ABI_DIR = join(DATA_DIR, "abis");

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

const HINT =
  "Artifacts not found in oracle/data/. Start the local node, deploy and sync first:\n" +
  "  (from repo root)  npm run node    # in one terminal\n" +
  "                    npm run deploy && npm run seed && npm run sync-artifacts";

function readJson<T>(path: string, label: string): T {
  if (!existsSync(path)) {
    throw new Error(`Missing ${label} (${path}).\n${HINT}`);
  }
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`Could not read ${label} (${path}): ${(e as Error).message}\n${HINT}`);
  }
  if (!raw.trim()) {
    throw new Error(`${label} is empty (${path}).\n${HINT}`);
  }
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    throw new Error(`${label} is not valid JSON (${path}): ${(e as Error).message}\n${HINT}`);
  }
}

export function loadDeployments(): Deployments {
  const d = readJson<Deployments>(join(DATA_DIR, "deployments.json"), "deployments.json");
  if (!d.contracts?.MeterOracle || !d.contracts?.EnergyTrade) {
    throw new Error(`deployments.json is missing contract addresses.\n${HINT}`);
  }
  return d;
}

export function loadAccounts(): Account[] {
  const a = readJson<Account[]>(join(DATA_DIR, "accounts.json"), "accounts.json");
  if (!Array.isArray(a) || a.length === 0) {
    throw new Error(`accounts.json is empty or malformed.\n${HINT}`);
  }
  return a;
}

export function loadAbi(name: string): unknown[] {
  return readJson<unknown[]>(join(ABI_DIR, `${name}.json`), `abis/${name}.json`);
}

/** Find one account by its logical name (admin, alice, meter, oracle1, ...). */
export function accountByName(accounts: Account[], name: string): Account {
  const found = accounts.find((x) => x.name === name);
  if (!found) {
    throw new Error(`Account "${name}" not found in accounts.json.\n${HINT}`);
  }
  return found;
}
