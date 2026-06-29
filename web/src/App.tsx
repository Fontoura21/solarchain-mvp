import { useState } from "react";
import { useSolarChain } from "./useSolarChain";
import type { PersonaKey } from "./types";
import { fmtSolar } from "./format";
import { Spinner } from "./components/common";
import { Dashboard } from "./pages/Dashboard";
import { Marketplace } from "./pages/Marketplace";
import { Trades } from "./pages/Trades";
import { Certificates } from "./pages/Certificates";

type TabKey = "dashboard" | "marketplace" | "trades" | "certificates";

const TABS: { key: TabKey; label: string }[] = [
  { key: "dashboard", label: "Dashboard" },
  { key: "marketplace", label: "Marketplace" },
  { key: "trades", label: "Trades" },
  { key: "certificates", label: "Certificates" },
];

export default function App() {
  const state = useSolarChain();
  const [tab, setTab] = useState<TabKey>("dashboard");

  if (state.loadState === "loading") {
    return <Spinner label="Loading SolarChain…" />;
  }

  if (state.loadState === "no-artifacts") {
    return <NoArtifacts />;
  }

  if (state.loadState === "error") {
    return (
      <div className="center-screen">
        <div className="card card-pad" style={{ maxWidth: 520 }}>
          <h2>Couldn't load contract artifacts</h2>
          <p className="muted">{state.loadError}</p>
          <p className="muted">
            Make sure the deploy + sync step has run and{" "}
            <code>web/public/data</code> is populated.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Header state={state} />
      <main className="app">
        {!state.chainReachable && (
          <div className="banner banner-error">
            <span aria-hidden>⚠️</span>
            Can't reach the chain at{" "}
            <code>{state.artifacts?.deployments.rpcUrl}</code>. Start the Hardhat
            node — the UI will reconnect automatically.
          </div>
        )}

        <nav className="tabs">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`tab${tab === t.key ? " active" : ""}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        {tab === "dashboard" && <Dashboard state={state} />}
        {tab === "marketplace" && <Marketplace state={state} />}
        {tab === "trades" && <Trades state={state} />}
        {tab === "certificates" && <Certificates state={state} />}
      </main>
    </>
  );
}

function Header({ state }: { state: ReturnType<typeof useSolarChain> }) {
  const { personas, activePersona, setPersona, snapshot, oracleUp } = state;

  return (
    <header className="header">
      <div className="header-inner">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            ☀️
          </span>
          <span>
            SolarChain
            <small>P2P solar energy marketplace</small>
          </span>
        </div>

        <div className="header-spacer" />

        <span className="health-chip" title="Oracle service health">
          <span className={`dot ${oracleUp ? "up" : "down"}`} />
          Oracle {oracleUp ? "online" : "offline"}
        </span>

        <div className="persona-switch" role="tablist" aria-label="Persona">
          {personas.map((p) => (
            <button
              key={p.key}
              className={`persona-btn${
                activePersona?.key === p.key ? " active" : ""
              }`}
              onClick={() => setPersona(p.key as PersonaKey)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="wallet-pill">
          <div className="stat">
            <b className="mono">{fmtSolar(snapshot.solarBalance)}</b>
            <span>SOLAR</span>
          </div>
          <div className="divider" />
          <div className="stat">
            <b className="mono">{snapshot.gcertCount.toString()}</b>
            <span>gCERT</span>
          </div>
        </div>
      </div>
    </header>
  );
}

function NoArtifacts() {
  return (
    <div className="center-screen">
      <div className="card card-pad" style={{ maxWidth: 560 }}>
        <span style={{ fontSize: 44 }} aria-hidden>
          🛰️
        </span>
        <h2 style={{ marginTop: 12 }}>Waiting for contract artifacts</h2>
        <p className="muted">
          SolarChain hasn't found its deployment data yet. Run the deploy + sync
          step so <code>web/public/data</code> is populated:
        </p>
        <pre
          style={{
            background: "var(--amber-50)",
            border: "1px solid var(--amber-200)",
            borderRadius: 10,
            padding: 16,
            textAlign: "left",
            overflowX: "auto",
            fontSize: 14,
          }}
        >
{`# from the repo root
npm run demo          # full one-command demo
# — or manually —
npm run node          # terminal 1: hardhat node
npm run deploy        # terminal 2
npm run seed
npm run sync-artifacts`}
        </pre>
        <p className="muted">This screen refreshes once data is available.</p>
        <button
          className="btn btn-primary"
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
      </div>
    </div>
  );
}
