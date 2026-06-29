/**
 * oracle-service.ts — SolarChain multi-oracle relay HTTP service.
 *
 * Listens on :4000. The web app (http://localhost:5173) POSTs a delivery
 * confirmation; this service runs the meter-sign -> 2x submitReading -> settle
 * flow on-chain and returns the settlement + minted-certificate details.
 *
 * Endpoints:
 *   GET  /health          -> { ok: true, ... }
 *   POST /confirm-delivery -> { tradeId, kwh? } -> ConfirmResult (see relay.ts)
 *
 * Run:  npm start   (tsx oracle-service.ts)
 */
import express, { type Request, type Response } from "express";
import cors from "cors";
import { buildContext, confirmDelivery, type RelayContext } from "./relay.ts";

const PORT = Number(process.env.ORACLE_PORT ?? 4000);
const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://localhost:5173";

const app = express();
app.use(express.json());
app.use(
  cors({
    origin: WEB_ORIGIN,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type"],
  })
);

// Build the relay context once at startup so a bad/empty ./data fails fast
// with a clear message instead of erroring on the first request.
let ctx: RelayContext;
try {
  ctx = buildContext();
} catch (err) {
  console.error("[oracle-service] Failed to load deployment artifacts:");
  console.error((err as Error).message);
  process.exit(1);
}

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: "solarchain-oracle",
    chainId: ctx.deployments.chainId,
    rpcUrl: ctx.deployments.rpcUrl,
    meterOracle: ctx.meterOracleAddr,
    deviceId: ctx.deployments.deviceId,
    meterSigner: ctx.meter.signerAddress,
  });
});

app.post("/confirm-delivery", async (req: Request, res: Response) => {
  const { tradeId, kwh } = (req.body ?? {}) as {
    tradeId?: number | string;
    kwh?: number | string;
  };

  // Validate tradeId (required).
  if (tradeId === undefined || tradeId === null || `${tradeId}`.trim() === "") {
    return res.status(400).json({ ok: false, error: "Missing required field: tradeId" });
  }
  let tId: bigint;
  try {
    tId = BigInt(tradeId);
    if (tId < 0n) throw new Error("negative");
  } catch {
    return res
      .status(400)
      .json({ ok: false, error: `Invalid tradeId: ${JSON.stringify(tradeId)}` });
  }

  // Validate optional kwh.
  let kwhArg: bigint | undefined;
  if (kwh !== undefined && kwh !== null && `${kwh}`.trim() !== "") {
    try {
      kwhArg = BigInt(kwh);
      if (kwhArg <= 0n) throw new Error("non-positive");
    } catch {
      return res
        .status(400)
        .json({ ok: false, error: `Invalid kwh (must be a positive whole number): ${JSON.stringify(kwh)}` });
    }
  }

  console.log(
    `[oracle-service] /confirm-delivery trade=${tId}${kwhArg !== undefined ? ` kwh=${kwhArg}` : " (auto kWh)"}`
  );

  try {
    const result = await confirmDelivery(ctx, tId, kwhArg, (line) =>
      console.log("  " + line)
    );
    console.log(`[oracle-service] trade ${tId} settled. tx=${result.settlementTxHash}`);
    return res.json({ ok: true, result });
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    console.error(`[oracle-service] confirm-delivery failed: ${message}`);
    return res.status(500).json({ ok: false, error: message });
  }
});

app.listen(PORT, () => {
  console.log("=".repeat(64));
  console.log(" SolarChain Oracle Relay Service");
  console.log("=".repeat(64));
  console.log(`  Listening:    http://localhost:${PORT}`);
  console.log(`  CORS origin:  ${WEB_ORIGIN}`);
  console.log(`  RPC:          ${ctx.deployments.rpcUrl} (chainId ${ctx.deployments.chainId})`);
  console.log(`  MeterOracle:  ${ctx.meterOracleAddr}`);
  console.log(`  Meter signer: ${ctx.meter.signerAddress} (device ${ctx.deployments.deviceId})`);
  console.log(`  Endpoints:    GET /health | POST /confirm-delivery {tradeId,kwh?}`);
  console.log("=".repeat(64));
});
