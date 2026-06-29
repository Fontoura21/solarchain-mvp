// Client for the local oracle service (oracle/oracle-service.ts) on port 4000.
//
// ASSUMED CONTRACT (per SPEC "ORACLE / IoT LAYER"):
//   POST http://localhost:4000/confirm-delivery
//     body: { tradeId: number, kwh: number }
//     -> meter signs a reading; the 3 oracle node wallets each call
//        submitReading; the contract confirms once threshold (2) is reached.
//     -> 200 JSON describing the TradeSettled + CertificateMinted result.
//        Field names are not strictly relied upon by the UI: we surface
//        deliveredKwh and any tx hashes if present, but treat HTTP 200 as
//        success and re-read on-chain state to reflect the settlement.
//   GET  http://localhost:4000/health -> { ok: true }
//   CORS enabled for http://localhost:5173.

export const ORACLE_BASE_URL = "http://localhost:4000";

export interface ConfirmDeliveryResult {
  deliveredKwh?: number;
  txHashes?: string[];
  [key: string]: unknown;
}

export async function confirmDelivery(
  tradeId: bigint,
  kwh: bigint,
): Promise<ConfirmDeliveryResult> {
  const res = await fetch(`${ORACLE_BASE_URL}/confirm-delivery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tradeId: Number(tradeId), kwh: Number(kwh) }),
  });

  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      /* ignore */
    }
    throw new Error(
      `Oracle service responded ${res.status}${detail ? `: ${detail}` : ""}`,
    );
  }

  // Body shape is best-effort; tolerate empty/non-JSON 200s.
  try {
    return (await res.json()) as ConfirmDeliveryResult;
  } catch {
    return {};
  }
}

export async function oracleHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${ORACLE_BASE_URL}/health`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}
