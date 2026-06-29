import type { ReactNode } from "react";
import { OrderStatus, TradeStatus } from "../types";

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="center-screen">
      <div>
        <div className="spinner" />
        {label && <p className="muted">{label}</p>}
      </div>
    </div>
  );
}

export function EmptyState({
  emoji,
  title,
  children,
}: {
  emoji: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="emoji" aria-hidden>
        {emoji}
      </span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

export function Metric({
  label,
  value,
  unit,
  green,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  green?: boolean;
}) {
  return (
    <div className={`metric${green ? " green" : ""}`}>
      <div className="label">{label}</div>
      <div className="value mono">
        {value}
        {unit && <span className="unit">{unit}</span>}
      </div>
    </div>
  );
}

export function TradeBadge({ status }: { status: TradeStatus }) {
  if (status === TradeStatus.SETTLED)
    return <span className="badge badge-settled">✓ Settled</span>;
  if (status === TradeStatus.CANCELLED)
    return <span className="badge badge-cancelled">Cancelled</span>;
  return <span className="badge badge-pending">◷ Pending delivery</span>;
}

export function OrderBadge({ status }: { status: OrderStatus }) {
  if (status === OrderStatus.OPEN)
    return <span className="badge badge-open">Open</span>;
  if (status === OrderStatus.FILLED)
    return <span className="badge badge-cancelled">Filled</span>;
  return <span className="badge badge-cancelled">Cancelled</span>;
}
