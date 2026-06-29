/**
 * cli.ts — standalone "IoT meter + oracle nodes" CLI for the demo.
 *
 * Usage:
 *   tsx cli.ts <tradeId> [kwh]
 *   npm run confirm -- <tradeId> [kwh]
 *
 * Runs the exact same confirm-delivery flow as the HTTP service, narrated line
 * by line, so the oracle can be filmed in its own terminal pane during the demo.
 * If [kwh] is omitted, the trade's contracted volume is used (full happy path).
 */
import { buildContext, confirmDelivery } from "./relay.ts";

function usageAndExit(msg?: string): never {
  if (msg) console.error("Error: " + msg + "\n");
  console.error("Usage: tsx cli.ts <tradeId> [kwh]");
  console.error("       npm run confirm -- <tradeId> [kwh]");
  console.error("");
  console.error("  <tradeId>  on-chain trade id to confirm delivery for (required)");
  console.error("  [kwh]      whole kWh delivered (optional; defaults to contracted volume)");
  process.exit(1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0) usageAndExit("missing <tradeId>");

  const tradeIdRaw = args[0];
  let tradeId: bigint;
  try {
    tradeId = BigInt(tradeIdRaw);
    if (tradeId < 0n) throw new Error();
  } catch {
    usageAndExit(`invalid tradeId "${tradeIdRaw}" (expected a non-negative integer)`);
  }

  let kwh: bigint | undefined;
  if (args[1] !== undefined) {
    try {
      kwh = BigInt(args[1]);
      if (kwh <= 0n) throw new Error();
    } catch {
      usageAndExit(`invalid kwh "${args[1]}" (expected a positive integer)`);
    }
  }

  const bar = "-".repeat(64);
  console.log(bar);
  console.log(" SolarChain IoT Meter + Multi-Oracle Confirmation");
  console.log(bar);

  // buildContext throws a clear message if oracle/data is missing or empty.
  const ctx = buildContext();

  console.log(`  RPC:          ${ctx.deployments.rpcUrl} (chainId ${ctx.deployments.chainId})`);
  console.log(`  MeterOracle:  ${ctx.meterOracleAddr}`);
  console.log(`  Device:       ${ctx.deployments.deviceId} signer ${ctx.meter.signerAddress}`);
  console.log(`  Trade:        ${tradeId}${kwh !== undefined ? `  kWh: ${kwh}` : "  kWh: (auto from trade)"}`);
  console.log(bar);

  const result = await confirmDelivery(ctx, tradeId, kwh, (line) => console.log(line));

  console.log(bar);
  console.log(" RESULT");
  console.log(bar);
  console.log(`  Trade:          ${result.tradeId}`);
  console.log(`  Delivered:      ${result.deliveredKwh} kWh (${result.energyWh} Wh)`);
  console.log(`  Oracle votes:   ${result.oracleCount}`);
  console.log(`  Seller:         ${result.settlement.seller}`);
  console.log(`  Paid to seller: ${result.settlement.paidAmountSolar} SOLAR`);
  console.log(`  Refund to buyer:${result.settlement.refundAmountSolar} SOLAR`);
  console.log(`  gCERT minted:   ${result.certificate.kwh} kWh to ${result.certificate.prosumer} (tokenId=${result.certificate.tradeId})`);
  console.log(`  Settlement tx:  ${result.settlementTxHash}`);
  console.log("  Oracle txs:");
  for (const s of result.submissions) {
    console.log(`    - ${s.oracleNode}  ${s.txHash}  (block ${s.blockNumber})`);
  }
  console.log(bar);
  console.log(" Delivery confirmed and settled on-chain.");
  console.log(bar);
}

main().catch((err) => {
  console.error("");
  console.error("FAILED: " + ((err as Error).message ?? String(err)));
  process.exit(1);
});
