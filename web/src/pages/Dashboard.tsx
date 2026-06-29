import type { SolarChainState } from "../useSolarChain";
import { OrderStatus, TradeStatus } from "../types";
import { fmtKwh, fmtSolar, fmtTimestamp, nameFor } from "../format";
import { EmptyState, Metric } from "../components/common";

// Dashboard: hero metrics for the active persona + platform-wide stats, and a
// recent activity feed derived from current trades/orders state.
export function Dashboard({ state }: { state: SolarChainState }) {
  const { snapshot, activePersona, knownNames } = state;
  const me = activePersona?.address.toLowerCase() ?? "";

  const trades = snapshot.trades;
  const orders = snapshot.orders;

  // kWh sold (as seller, settled) / bought (as buyer, settled).
  let kwhSold = 0n;
  let kwhBought = 0n;
  for (const t of trades) {
    if (t.status !== TradeStatus.SETTLED) continue;
    const delivered =
      t.deliveredKwh > t.volumeKwh ? t.volumeKwh : t.deliveredKwh;
    if (t.seller.toLowerCase() === me) kwhSold += delivered;
    if (t.buyer.toLowerCase() === me) kwhBought += delivered;
  }

  const myActiveOrders = orders.filter(
    (o) => o.seller.toLowerCase() === me && o.status === OrderStatus.OPEN,
  ).length;

  // Platform total delivered kWh across all settled trades.
  let platformKwh = 0n;
  for (const t of trades) {
    if (t.status === TradeStatus.SETTLED) {
      platformKwh += t.deliveredKwh > t.volumeKwh ? t.volumeKwh : t.deliveredKwh;
    }
  }

  return (
    <div className="stack-gap">
      <div>
        <h2 style={{ margin: "0 0 4px", fontSize: 26, letterSpacing: "-0.02em" }}>
          Welcome, {activePersona?.label ?? "—"}
        </h2>
        <p className="muted" style={{ margin: 0 }}>
          {activePersona?.role}
        </p>
      </div>

      <div className="metric-grid">
        <Metric
          label="Your SOLAR balance"
          value={fmtSolar(snapshot.solarBalance)}
          unit="SOLAR"
        />
        <Metric label="kWh sold" value={kwhSold.toString()} unit="kWh" green />
        <Metric
          label="kWh bought"
          value={kwhBought.toString()}
          unit="kWh"
        />
        <Metric
          label="Green Certificates"
          value={snapshot.gcertCount.toString()}
          unit="gCERT"
          green
        />
        <Metric label="Your active orders" value={myActiveOrders} />
        <Metric
          label="Platform kWh traded"
          value={platformKwh.toString()}
          unit="kWh"
          green
        />
      </div>

      <div className="card card-pad">
        <div className="section-title">Recent activity</div>
        <ActivityFeed state={state} knownNames={knownNames} />
      </div>
    </div>
  );
}

function ActivityFeed({
  state,
  knownNames,
}: {
  state: SolarChainState;
  knownNames: Record<string, string>;
}) {
  const { orders, trades } = state.snapshot;

  // Build a unified, recency-sorted feed from on-chain state. Trades carry a
  // createdAt; orders don't expose a timestamp, so we sort orders after trades
  // by id as a stable proxy.
  type Item = {
    key: string;
    icon: string;
    tone: "amber" | "green" | "gray";
    text: JSX.Element;
    when: string;
    sortTrade: bigint;
  };
  const items: Item[] = [];

  for (const t of trades) {
    const seller = nameFor(t.seller, knownNames);
    const buyer = nameFor(t.buyer, knownNames);
    if (t.status === TradeStatus.SETTLED) {
      items.push({
        key: `t-settled-${t.id}`,
        icon: "⚡",
        tone: "green",
        sortTrade: t.createdAt + 1n,
        when: fmtTimestamp(t.createdAt),
        text: (
          <>
            <b>{seller}</b> delivered{" "}
            <b>
              {fmtKwh(
                t.deliveredKwh > t.volumeKwh ? t.volumeKwh : t.deliveredKwh,
              )}
            </b>{" "}
            to <b>{buyer}</b> — settled, gCERT minted
          </>
        ),
      });
    } else {
      items.push({
        key: `t-open-${t.id}`,
        icon: "🤝",
        tone: "amber",
        sortTrade: t.createdAt,
        when: fmtTimestamp(t.createdAt),
        text: (
          <>
            <b>{buyer}</b> matched <b>{seller}</b>'s order for{" "}
            <b>{fmtKwh(t.volumeKwh)}</b> — escrow locked
          </>
        ),
      });
    }
  }

  for (const o of orders) {
    if (o.status !== OrderStatus.OPEN) continue;
    items.push({
      key: `o-${o.id}`,
      icon: "☀️",
      tone: "gray",
      sortTrade: 0n,
      when: `expires ${fmtTimestamp(o.expiry)}`,
      text: (
        <>
          <b>{nameFor(o.seller, knownNames)}</b> listed{" "}
          <b>{fmtKwh(o.remainingKwh)}</b> @ {fmtSolar(o.pricePerKwh)} SOLAR/kWh
        </>
      ),
    });
  }

  items.sort((a, b) => Number(b.sortTrade - a.sortTrade));
  const top = items.slice(0, 8);

  if (top.length === 0) {
    return (
      <EmptyState emoji="🌱" title="No activity yet">
        Post or match an order to get the marketplace moving.
      </EmptyState>
    );
  }

  return (
    <div className="feed">
      {top.map((it) => (
        <div className="feed-item" key={it.key}>
          <div className={`feed-dot ${it.tone}`} aria-hidden>
            {it.icon}
          </div>
          <div className="feed-text">{it.text}</div>
          <div className="feed-time">{it.when}</div>
        </div>
      ))}
    </div>
  );
}
