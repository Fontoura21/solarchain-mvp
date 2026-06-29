import { ethers } from "ethers";

// SOLAR has 18 decimals. Display with up to 4 fraction digits, trimmed.
export function fmtSolar(wei: bigint, maxFrac = 4): string {
  const s = ethers.formatUnits(wei, 18);
  const n = Number(s);
  if (Number.isFinite(n)) {
    return n.toLocaleString(undefined, { maximumFractionDigits: maxFrac });
  }
  return s;
}

// Price is SOLAR-wei per kWh. Show as e.g. "0.18 SOLAR/kWh".
export function fmtPrice(weiPerKwh: bigint): string {
  return `${fmtSolar(weiPerKwh)} SOLAR/kWh`;
}

export function fmtKwh(kwh: bigint): string {
  return `${kwh.toString()} kWh`;
}

export function shortAddr(addr: string): string {
  if (!addr) return "";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function fmtTimestamp(unixSeconds: bigint): string {
  if (unixSeconds <= 0n) return "—";
  const d = new Date(Number(unixSeconds) * 1000);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Resolve a known address to a friendly persona name when possible.
export function nameFor(
  address: string,
  known: Record<string, string>,
): string {
  const hit = known[address.toLowerCase()];
  return hit ?? shortAddr(address);
}
