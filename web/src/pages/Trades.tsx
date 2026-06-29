import { useState } from "react";
import type { SolarChainState } from "../useSolarChain";
import { TradeStatus, type Trade } from "../types";
import { fmtSolar, fmtTimestamp, nameFor } from "../format";
import { EmptyState, TradeBadge } from "../components/common";
import { confirmDelivery } from "../oracle";
import { useToast } from "../toast";

// Trades: all trades where the active persona is buyer or seller. PENDING
// trades get a "Confirm Delivery (IoT meter)" button that hits the oracle
// service; on success the trade flips to SETTLED and the gCERT is minted.
export function Trades({ state }: { state: SolarChainState }) {
  const { snapshot, activePersona, knownNames } = state;
  const me = activePersona?.address.toLowerCase() ?? "";

  const myTrades = snapshot.trades
    .filter(
      (t) => t.seller.toLowerCase() === me || t.buyer.toLowerCase() === me,
    )
    .sort((a, b) => Number(b.id - a.id));

  return (
    <div className="card">
      <div className="card-pad row-between">
        <div className="section-title" style={{ margin: 0 }}>
          Your trades
        </div>
        <span className="muted">{myTrades.length} total</span>
      </div>
      {myTrades.length === 0 ? (
        <EmptyState emoji="🔌" title="No trades yet">
          {activePersona?.key === "bob"
            ? "Head to the Marketplace and buy from an open order."
            : "Once a buyer matches your order, the trade appears here."}
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Trade</th>
                <th>Role</th>
                <th>Counterparty</th>
                <th>Volume</th>
                <th>Escrow</th>
                <th>Created</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {myTrades.map((t) => (
                <TradeRow
                  key={t.id.toString()}
                  trade={t}
                  state={state}
                  me={me}
                  knownNames={knownNames}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TradeRow({
  trade,
  state,
  me,
  knownNames,
}: {
  trade: Trade;
  state: SolarChainState;
  me: string;
  knownNames: Record<string, string>;
}) {
  const toast = useToast();
  const { refresh, oracleUp } = state;
  const [busy, setBusy] = useState(false);

  const iAmSeller = trade.seller.toLowerCase() === me;
  const counterparty = iAmSeller
    ? nameFor(trade.buyer, knownNames)
    : nameFor(trade.seller, knownNames);
  const isPending = trade.status === TradeStatus.PENDING_DELIVERY;

  async function handleConfirm() {
    setBusy(true);
    const tid = toast.push(
      "pending",
      `Meter signing reading for trade #${trade.id}; oracle nodes reaching consensus…`,
    );
    try {
      // Deliver exactly the contracted volume (clean happy path).
      const result = await confirmDelivery(trade.id, trade.volumeKwh);
      const delivered =
        result.deliveredKwh != null
          ? `${result.deliveredKwh} kWh`
          : `${trade.volumeKwh} kWh`;
      toast.update(
        tid,
        "success",
        `Settled! ${delivered} delivered — seller paid, Green Certificate minted.`,
      );
      // Re-read on-chain state so balances/status/certs update.
      await refresh();
    } catch (err) {
      toast.update(tid, "error", `Confirm delivery failed: ${errMsg(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const deliveredShown =
    trade.status === TradeStatus.SETTLED
      ? trade.deliveredKwh > trade.volumeKwh
        ? trade.volumeKwh
        : trade.deliveredKwh
      : null;

  return (
    <tr>
      <td className="mono">#{trade.id.toString()}</td>
      <td>
        <span className={`tag ${iAmSeller ? "" : "tag-you"}`}>
          {iAmSeller ? "Seller" : "Buyer"}
        </span>
      </td>
      <td>{counterparty}</td>
      <td className="mono">
        <b>{trade.volumeKwh.toString()}</b> kWh
        {deliveredShown != null && deliveredShown !== trade.volumeKwh && (
          <span className="muted"> · {deliveredShown.toString()} delivered</span>
        )}
      </td>
      <td className="mono">{fmtSolar(trade.escrowAmount)} SOLAR</td>
      <td className="muted">{fmtTimestamp(trade.createdAt)}</td>
      <td>
        <TradeBadge status={trade.status} />
      </td>
      <td style={{ textAlign: "right" }}>
        {isPending ? (
          <button
            className="btn btn-green btn-sm"
            onClick={handleConfirm}
            disabled={busy || !oracleUp}
            title={
              oracleUp
                ? "Trigger the IoT meter + oracle consensus to settle"
                : "Oracle service is offline (start it on :4000)"
            }
          >
            {busy ? "Confirming…" : "⚡ Confirm Delivery (IoT meter)"}
          </button>
        ) : trade.status === TradeStatus.SETTLED ? (
          <span className="muted">paid out</span>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
    </tr>
  );
}

function errMsg(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { shortMessage?: string; reason?: string; message?: string };
    return e.shortMessage ?? e.reason ?? e.message ?? "unknown error";
  }
  return String(err);
}
