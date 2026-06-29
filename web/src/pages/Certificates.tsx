import type { SolarChainState } from "../useSolarChain";
import { fmtTimestamp, nameFor } from "../format";
import { EmptyState } from "../components/common";

// Certificates: ERC-1155 Green Certificates owned by the active persona.
// tokenId == tradeId; amount == delivered kWh; provenance from CertificateMinter.
export function Certificates({ state }: { state: SolarChainState }) {
  const { snapshot, activePersona, knownNames } = state;
  const certs = snapshot.certificates;

  return (
    <div className="stack-gap">
      <div className="row-between">
        <div>
          <h2
            style={{ margin: "0 0 4px", fontSize: 24, letterSpacing: "-0.02em" }}
          >
            Green Certificates
          </h2>
          <p className="muted" style={{ margin: 0 }}>
            On-chain proof of renewable energy delivered — held by{" "}
            {activePersona?.label}.
          </p>
        </div>
      </div>

      {certs.length === 0 ? (
        <div className="card">
          <EmptyState emoji="🌿" title="No certificates yet">
            A Green Certificate NFT is minted to the seller each time a trade
            settles. Settle a trade to mint one.
          </EmptyState>
        </div>
      ) : (
        <div className="cert-grid">
          {certs.map((c) => (
            <div className="cert-card" key={c.tokenId.toString()}>
              <span className="sun" aria-hidden>
                ☀️
              </span>
              <span className="badge badge-verified">✓ Verified renewable</span>
              <div className="cert-kwh" style={{ marginTop: 14 }}>
                {c.amount.toString()} <span>kWh</span>
              </div>
              <div className="cert-meta">
                <div className="row">
                  <span>Token ID</span>
                  <b className="mono">#{c.tokenId.toString()}</b>
                </div>
                <div className="row">
                  <span>Trade</span>
                  <b className="mono">#{c.tokenId.toString()}</b>
                </div>
                <div className="row">
                  <span>Prosumer</span>
                  <b>{nameFor(c.prosumer, knownNames)}</b>
                </div>
                <div className="row">
                  <span>Minted</span>
                  <b>{fmtTimestamp(c.timestamp)}</b>
                </div>
                <div className="row">
                  <span>URI</span>
                  <b className="mono" style={{ fontSize: 12 }}>
                    ipfs://solarchain/{c.tokenId.toString()}
                  </b>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
