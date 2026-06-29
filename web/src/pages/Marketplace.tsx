import { useState } from "react";
import { ethers } from "ethers";
import type { SolarChainState } from "../useSolarChain";
import { OrderStatus, type Order } from "../types";
import { fmtPrice, fmtSolar, nameFor, shortAddr } from "../format";
import { EmptyState, OrderBadge } from "../components/common";
import { useToast } from "../toast";

// Marketplace: live order book (OPEN orders). Prosumers (Alice/Carol) get a
// post form; Bob gets a Buy action per row (approve -> matchOrder two-step).
export function Marketplace({ state }: { state: SolarChainState }) {
  const { snapshot, activePersona, knownNames } = state;
  const isProsumer =
    activePersona?.key === "alice" || activePersona?.key === "carol";
  const isBuyer = activePersona?.key === "bob";

  const openOrders = snapshot.orders.filter(
    (o) => o.status === OrderStatus.OPEN && o.remainingKwh > 0n,
  );

  return (
    <div className="stack-gap">
      {isProsumer && <PostOrderForm state={state} />}

      <div className="card">
        <div className="card-pad row-between">
          <div className="section-title" style={{ margin: 0 }}>
            Live order book
          </div>
          <span className="muted">{openOrders.length} open listings</span>
        </div>
        {openOrders.length === 0 ? (
          <EmptyState emoji="📭" title="No open orders">
            {isProsumer
              ? "Post a sell order above to add liquidity."
              : "Check back once a prosumer lists solar energy."}
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Seller</th>
                  <th>Price</th>
                  <th>kWh available</th>
                  <th>Est. cost (full)</th>
                  <th>Status</th>
                  {isBuyer && <th></th>}
                </tr>
              </thead>
              <tbody>
                {openOrders.map((o) => (
                  <OrderRow
                    key={o.id.toString()}
                    order={o}
                    state={state}
                    isBuyer={isBuyer}
                    knownNames={knownNames}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function OrderRow({
  order,
  state,
  isBuyer,
  knownNames,
}: {
  order: Order;
  state: SolarChainState;
  isBuyer: boolean;
  knownNames: Record<string, string>;
}) {
  const { client, activePersona, refresh } = state;
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const me = activePersona?.address.toLowerCase();
  const isMine = order.seller.toLowerCase() === me;
  const fullCost = order.pricePerKwh * order.remainingKwh;

  async function handleBuy() {
    if (!client) return;
    const input = window.prompt(
      `How many kWh to buy? (1 – ${order.remainingKwh.toString()})`,
      order.remainingKwh.toString(),
    );
    if (input == null) return;
    let volume: bigint;
    try {
      volume = BigInt(input.trim());
    } catch {
      toast.push("error", "Enter a whole number of kWh.");
      return;
    }
    if (volume <= 0n || volume > order.remainingKwh) {
      toast.push("error", "kWh must be between 1 and available volume.");
      return;
    }

    const cost = order.pricePerKwh * volume;
    if (snapshotBalanceTooLow(state, cost)) {
      toast.push(
        "error",
        `Insufficient SOLAR: need ${fmtSolar(cost)}, have ${fmtSolar(
          state.snapshot.solarBalance,
        )}.`,
      );
      return;
    }

    setBusy(true);
    const tid = toast.push(
      "pending",
      `Approving ${fmtSolar(cost)} SOLAR for escrow…`,
    );
    try {
      await client.buy(order, volume, (step) => {
        if (step === "match") {
          toast.update(
            tid,
            "pending",
            `Matching order #${order.id} — locking ${volume} kWh in escrow…`,
          );
        }
      });
      toast.update(
        tid,
        "success",
        `Matched! ${volume} kWh escrowed. See the new pending trade in Trades.`,
      );
      await refresh();
    } catch (err) {
      toast.update(tid, "error", `Buy failed: ${errMsg(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!client) return;
    setBusy(true);
    const tid = toast.push("pending", `Cancelling order #${order.id}…`);
    try {
      await client.cancelOrder(order.id);
      toast.update(tid, "success", `Order #${order.id} cancelled.`);
      await refresh();
    } catch (err) {
      toast.update(tid, "error", `Cancel failed: ${errMsg(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr>
      <td className="mono">
        #{order.id.toString()}
      </td>
      <td>
        {nameFor(order.seller, knownNames)}{" "}
        {isMine ? (
          <span className="tag tag-you">you</span>
        ) : (
          <span className="muted mono" style={{ fontSize: 13 }}>
            {shortAddr(order.seller)}
          </span>
        )}
      </td>
      <td className="mono">{fmtPrice(order.pricePerKwh)}</td>
      <td className="mono">
        <b>{order.remainingKwh.toString()}</b> kWh
      </td>
      <td className="mono">{fmtSolar(fullCost)} SOLAR</td>
      <td>
        <OrderBadge status={order.status} />
      </td>
      {isBuyer && (
        <td style={{ textAlign: "right" }}>
          <button
            className="btn btn-primary btn-sm"
            onClick={handleBuy}
            disabled={busy}
          >
            {busy ? "Working…" : "Buy"}
          </button>
        </td>
      )}
      {!isBuyer && isMine && (
        <td style={{ textAlign: "right" }}>
          <button
            className="btn btn-ghost btn-sm"
            onClick={handleCancel}
            disabled={busy}
          >
            Cancel
          </button>
        </td>
      )}
    </tr>
  );
}

function PostOrderForm({ state }: { state: SolarChainState }) {
  const { client, refresh } = state;
  const toast = useToast();
  const [price, setPrice] = useState("0.18");
  const [kwh, setKwh] = useState("10");
  const [busy, setBusy] = useState(false);

  async function handlePost(e: React.FormEvent) {
    e.preventDefault();
    if (!client) return;

    let pricePerKwhWei: bigint;
    let volumeKwh: bigint;
    try {
      pricePerKwhWei = ethers.parseUnits(price.trim() || "0", 18);
      volumeKwh = BigInt(kwh.trim());
    } catch {
      toast.push("error", "Enter a valid price and a whole-number kWh volume.");
      return;
    }
    if (pricePerKwhWei <= 0n || volumeKwh <= 0n) {
      toast.push("error", "Price and volume must be greater than zero.");
      return;
    }

    // Expiry: now + 7 days (matches the SPEC seed convention).
    const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 3600);

    setBusy(true);
    const tid = toast.push(
      "pending",
      `Posting sell order: ${volumeKwh} kWh @ ${price} SOLAR/kWh…`,
    );
    try {
      await client.postSellOrder(pricePerKwhWei, volumeKwh, expiry);
      toast.update(tid, "success", "Sell order posted to the order book.");
      await refresh();
    } catch (err) {
      toast.update(tid, "error", `Post failed: ${errMsg(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card card-pad">
      <div className="section-title">Post a sell order</div>
      <form className="form-row" onSubmit={handlePost}>
        <div className="field">
          <label htmlFor="price">Price (SOLAR / kWh)</label>
          <input
            id="price"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
          <span className="hint">e.g. 0.18</span>
        </div>
        <div className="field">
          <label htmlFor="kwh">Volume (kWh)</label>
          <input
            id="kwh"
            inputMode="numeric"
            value={kwh}
            onChange={(e) => setKwh(e.target.value)}
          />
          <span className="hint">whole kWh</span>
        </div>
        <div className="field field-action">
          <label aria-hidden="true" className="label-spacer">&nbsp;</label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "Posting…" : "☀️ Post order"}
          </button>
        </div>
      </form>
    </div>
  );
}

function snapshotBalanceTooLow(state: SolarChainState, cost: bigint): boolean {
  return state.snapshot.solarBalance < cost;
}

function errMsg(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { shortMessage?: string; reason?: string; message?: string };
    return e.shortMessage ?? e.reason ?? e.message ?? "unknown error";
  }
  return String(err);
}
