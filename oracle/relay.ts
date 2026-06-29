/**
 * relay.ts — the multi-oracle relay flow, shared by oracle-service.ts and cli.ts.
 *
 * Flow for confirm-delivery (threshold = 2 of 3):
 *   1. The smart meter signs ONE delivered-energy reading.
 *   2. Oracle node 1 (oracles[0]) calls MeterOracle.submitReading(...) -> 1 vote.
 *   3. Oracle node 2 (oracles[1]) calls submitReading(...) with the SAME signed
 *      reading -> reaches threshold=2 -> MeterOracle calls EnergyTrade.confirmDelivery
 *      atomically: seller paid, buyer refunded remainder, gCERT minted to seller.
 *   4. We parse DeliveryConfirmed (MeterOracle), TradeSettled (EnergyTrade) and
 *      CertificateMinted (CertificateMinter) from the receipts and return them.
 */
import { ethers } from "ethers";
import { SmartMeter } from "./meter.ts";
import {
  loadDeployments,
  loadAccounts,
  loadAbi,
  accountByName,
  type Deployments,
} from "./config.ts";

export interface OracleSubmission {
  oracleNode: string;
  txHash: string;
  blockNumber: number;
}

export interface ConfirmResult {
  tradeId: string;
  deviceId: string;
  energyWh: string;
  deliveredKwh: string;
  oracleCount: number;
  /** Per-oracle submitReading transactions (in submission order). */
  submissions: OracleSubmission[];
  /** Convenience: tx hash of the submission that crossed threshold and settled. */
  settlementTxHash: string;
  /** Parsed from EnergyTrade.TradeSettled. Amounts are in $SOLAR wei (18 decimals). */
  settlement: {
    seller: string;
    buyer: string;
    deliveredKwh: string;
    paidAmount: string;
    paidAmountSolar: string;
    refundAmount: string;
    refundAmountSolar: string;
  };
  /** Parsed from CertificateMinter.CertificateMinted (the gCERT minted to seller). */
  certificate: {
    tradeId: string;
    prosumer: string;
    kwh: string;
  };
}

/** Narration sink so the CLI can print live and the service can stay quiet. */
export type Logger = (line: string) => void;
const noop: Logger = () => {};

export interface RelayContext {
  deployments: Deployments;
  provider: ethers.JsonRpcProvider;
  meter: SmartMeter;
  meterOracleNodes: ethers.Contract[]; // node1, node2 (signers connected)
  meterOracleRead: ethers.Contract; // read-only MeterOracle (provider-connected)
  energyTradeIface: ethers.Interface;
  certMinterIface: ethers.Interface;
  meterOracleAddr: string;
  energyTradeAddr: string;
  certMinterAddr: string;
}

/**
 * Build all the wallets/contracts once, from the synced ./data artifacts.
 * Throws a clear error (via config loaders) if ./data is missing/empty.
 */
export function buildContext(): RelayContext {
  const deployments = loadDeployments();
  const accounts = loadAccounts();

  const provider = new ethers.JsonRpcProvider(deployments.rpcUrl, {
    chainId: deployments.chainId,
    name: "solarchain-local",
  });

  const meterAcct = accountByName(accounts, "meter");
  const meter = new SmartMeter(
    meterAcct.privateKey,
    deployments.deviceId,
    deployments.contracts.MeterOracle,
    deployments.chainId
  );

  const meterOracleAbi = loadAbi("MeterOracle");
  const energyTradeAbi = loadAbi("EnergyTrade");
  const certMinterAbi = loadAbi("CertificateMinter");

  const meterOracleAddr = deployments.contracts.MeterOracle;
  const energyTradeAddr = deployments.contracts.EnergyTrade;
  const certMinterAddr = deployments.contracts.CertificateMinter;

  // Two oracle node signers (oracles[0], oracles[1]) — enough to reach threshold=2.
  const oracle1 = accountByName(accounts, "oracle1");
  const oracle2 = accountByName(accounts, "oracle2");
  const meterOracleNodes = [oracle1, oracle2].map(
    (a) =>
      new ethers.Contract(
        meterOracleAddr,
        meterOracleAbi as ethers.InterfaceAbi,
        new ethers.Wallet(a.privateKey, provider)
      )
  );

  const meterOracleRead = new ethers.Contract(
    meterOracleAddr,
    meterOracleAbi as ethers.InterfaceAbi,
    provider
  );

  return {
    deployments,
    provider,
    meter,
    meterOracleNodes,
    meterOracleRead,
    energyTradeIface: new ethers.Interface(energyTradeAbi as ethers.InterfaceAbi),
    certMinterIface: new ethers.Interface(certMinterAbi as ethers.InterfaceAbi),
    meterOracleAddr,
    energyTradeAddr,
    certMinterAddr,
  };
}

/** Search a receipt's logs from a given contract address for a named event. */
function findEvent(
  receipt: ethers.TransactionReceipt,
  iface: ethers.Interface,
  contractAddr: string,
  eventName: string
): ethers.LogDescription | null {
  const target = contractAddr.toLowerCase();
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== target) continue;
    try {
      const parsed = iface.parseLog({ topics: log.topics, data: log.data });
      if (parsed && parsed.name === eventName) return parsed;
    } catch {
      /* not our event */
    }
  }
  return null;
}

/**
 * Run the full confirm-delivery flow for one trade.
 *
 * @param ctx  shared relay context (from buildContext)
 * @param tradeId  on-chain trade id
 * @param kwh  whole kWh to report delivered (defaults to the trade's contracted volume)
 * @param log  optional narration callback (CLI uses this; service passes none)
 */
export async function confirmDelivery(
  ctx: RelayContext,
  tradeId: bigint | number,
  kwh: bigint | number | undefined,
  log: Logger = noop
): Promise<ConfirmResult> {
  const tId = BigInt(tradeId);

  // Guard: already confirmed? (idempotency / clearer error than an on-chain revert)
  const already = (await ctx.meterOracleRead.isConfirmed(tId)) as boolean;
  if (already) {
    throw new Error(
      `Trade ${tId} is already confirmed on-chain (delivery was settled previously).`
    );
  }

  // Resolve delivered kWh. Default to the trade's contracted volume so the
  // happy path always pays the full escrow and mints volumeKwh of gCERT.
  let deliverKwh: bigint;
  if (kwh !== undefined && kwh !== null) {
    deliverKwh = BigInt(kwh);
  } else {
    const energyTrade = new ethers.Contract(
      ctx.energyTradeAddr,
      [
        "function getTrade(uint256) view returns (tuple(uint256 id,uint256 orderId,address seller,address buyer,uint256 pricePerKwh,uint256 volumeKwh,uint256 escrowAmount,uint64 createdAt,uint8 status,uint256 deliveredKwh))",
      ],
      ctx.provider
    );
    const t = await energyTrade.getTrade(tId);
    deliverKwh = BigInt(t.volumeKwh);
    if (deliverKwh === 0n) {
      throw new Error(
        `Trade ${tId} has volumeKwh=0 (does it exist?). Pass an explicit kwh value.`
      );
    }
  }

  log(`[meter] Device ${ctx.meter.humanId} measuring delivery for trade ${tId}...`);
  const reading = await ctx.meter.sign(tId, deliverKwh);
  log(
    `[meter] Reading: ${reading.energyWh} Wh ( ${deliverKwh} kWh ), nonce=${reading.nonce}`
  );
  log(`[meter] Signed digest ${reading.digest.slice(0, 18)}... with meter key.`);

  const submissions: OracleSubmission[] = [];
  let settlementReceipt: ethers.TransactionReceipt | null = null;

  for (let i = 0; i < ctx.meterOracleNodes.length; i++) {
    const node = ctx.meterOracleNodes[i];
    const nodeAddr = await (node.runner as ethers.Wallet).getAddress();
    log(`[oracle ${i + 1}] Node ${nodeAddr} submitting reading (vote ${i + 1})...`);

    const tx = await node.submitReading(
      reading.tradeId,
      reading.deviceId,
      reading.energyWh,
      reading.nonce,
      reading.signature
    );
    const receipt: ethers.TransactionReceipt = await tx.wait();
    submissions.push({
      oracleNode: nodeAddr,
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
    });

    const votes = (await ctx.meterOracleRead.voteCount(tId)) as bigint;
    const confirmed = (await ctx.meterOracleRead.isConfirmed(tId)) as boolean;
    log(
      `[oracle ${i + 1}] tx ${receipt.hash} mined. votes=${votes} confirmed=${confirmed}`
    );

    if (confirmed) {
      settlementReceipt = receipt;
      log(`[consensus] Threshold reached. Settlement fired in this transaction.`);
      break;
    }
  }

  if (!settlementReceipt) {
    throw new Error(
      `Submitted ${submissions.length} oracle votes but consensus was not reached for trade ${tId}.`
    );
  }

  // Parse the settlement events out of the threshold-crossing receipt.
  const meterOracleIface = ctx.meterOracleRead.interface;
  const confirmedEv = findEvent(
    settlementReceipt,
    meterOracleIface,
    ctx.meterOracleAddr,
    "DeliveryConfirmed"
  );
  const settledEv = findEvent(
    settlementReceipt,
    ctx.energyTradeIface,
    ctx.energyTradeAddr,
    "TradeSettled"
  );
  const mintedEv = findEvent(
    settlementReceipt,
    ctx.certMinterIface,
    ctx.certMinterAddr,
    "CertificateMinted"
  );

  if (!confirmedEv || !settledEv || !mintedEv) {
    throw new Error(
      `Settlement tx ${settlementReceipt.hash} did not emit the expected events ` +
        `(DeliveryConfirmed=${!!confirmedEv}, TradeSettled=${!!settledEv}, CertificateMinted=${!!mintedEv}).`
    );
  }

  const deliveredKwh = confirmedEv.args.deliveredKwh as bigint;
  const oracleCount = confirmedEv.args.oracleCount as bigint;
  const paidAmount = settledEv.args.paidAmount as bigint;
  const refundAmount = settledEv.args.refundAmount as bigint;

  log(
    `[settle] Trade ${tId} SETTLED. delivered=${deliveredKwh} kWh, ` +
      `paid=${ethers.formatEther(paidAmount)} SOLAR, refund=${ethers.formatEther(refundAmount)} SOLAR.`
  );
  log(
    `[certificate] gCERT minted to ${mintedEv.args.prosumer}: ${mintedEv.args.kwh} kWh (tokenId=trade ${tId}).`
  );

  return {
    tradeId: tId.toString(),
    deviceId: ctx.deployments.deviceId,
    energyWh: reading.energyWh.toString(),
    deliveredKwh: deliveredKwh.toString(),
    oracleCount: Number(oracleCount),
    submissions,
    settlementTxHash: settlementReceipt.hash,
    settlement: {
      seller: settledEv.args.seller as string,
      buyer: settledEv.args.buyer as string,
      deliveredKwh: (settledEv.args.deliveredKwh as bigint).toString(),
      paidAmount: paidAmount.toString(),
      paidAmountSolar: ethers.formatEther(paidAmount),
      refundAmount: refundAmount.toString(),
      refundAmountSolar: ethers.formatEther(refundAmount),
    },
    certificate: {
      tradeId: (mintedEv.args.tradeId as bigint).toString(),
      prosumer: mintedEv.args.prosumer as string,
      kwh: (mintedEv.args.kwh as bigint).toString(),
    },
  };
}
