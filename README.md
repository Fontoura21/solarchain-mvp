# SolarChain

**SolarChain is a peer-to-peer solar-energy marketplace on an EVM chain.** Prosumers (households with rooftop solar) post sell orders for surplus energy; consumers match those orders and lock `$SOLAR` tokens in escrow; an IoT smart meter ECDSA-signs the delivered-energy reading; an N-of-M oracle network reaches consensus on that reading and triggers settlement on-chain; the escrow is atomically released to the seller and a **Green Certificate NFT** (ERC-1155) is minted to the seller as a verifiable, tradeable proof of renewable generation. The entire settlement — payment, refund of the unused escrow, and certificate issuance — is atomic and trust-minimized: no central clearinghouse ever holds funds or decides who gets paid.

---

## Architecture (5 layers)

```
 ┌──────────────────────────────────────────────────────────────────────────┐
 │  LAYER 5 — WEB APP  (web/  ·  Vite + React + TypeScript + ethers v6)       │
 │  Persona switcher (Alice/Bob/Carol/Admin) · Marketplace · Trades ·         │
 │  Certificates · Dashboard. Reads RPC directly; signs with DEV wallets.     │
 └───────────────┬───────────────────────────────────────┬──────────────────┘
                 │ JSON-RPC (read + sign/send)            │ HTTP POST /confirm-delivery
                 │ http://127.0.0.1:8545                  │ http://localhost:4000
                 ▼                                        ▼
 ┌───────────────────────────────────┐   ┌──────────────────────────────────┐
 │  LAYER 1 — EVM CHAIN              │   │  LAYER 4 — ORACLE / IoT  (oracle/) │
 │  Local Hardhat node, chainId      │   │  Express service :4000             │
 │  31337, RPC :8545                 │◄──┤   meter.ts  — SmartMeter signs     │
 └───────────────┬───────────────────┘   │   ECDSA reading (EIP-191)          │
                 │                        │   3 oracle-node wallets each call  │
                 │ contract calls         │   submitReading() → 2-of-3 consensus│
                 ▼                        │   cli.ts — terminal "IoT meter"    │
 ┌───────────────────────────────────┐   └──────────────┬───────────────────┘
 │  LAYER 2 — CONTRACTS  (contracts/) │                  │ submitReading / confirmDelivery
 │  SolarToken (ERC-20 $SOLAR)        │◄─────────────────┘
 │  EnergyTrade (order book + escrow) │
 │  MeterOracle (IoT trust boundary,  │   ┌──────────────────────────────────┐
 │   N-of-M consensus)                │──►│  LAYER 3 — CERTIFICATES           │
 │                                    │   │  CertificateMinter (provenance)   │
 │                                    │   │  GreenCertificate (ERC-1155 NFT)  │
 └────────────────────────────────────┘   └──────────────────────────────────┘

 Deploy-time artifacts (shared/ → synced into each app):
   deployments.json · accounts.json · abis/*.json
```

**The headline flow, end to end:**
`postSellOrder` (Alice) → `matchOrder` + escrow lock (Bob) → meter signs reading →
2 of 3 oracle nodes `submitReading` → `MeterOracle` reaches consensus → `confirmDelivery` →
seller paid + buyer refunded remainder + `mintForTrade` → **Green Certificate NFT** to seller.

---

## White-paper → repository map

| White-paper concept                                  | Where it lives in this repo                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| `$SOLAR` settlement currency                         | `contracts/contracts/SolarToken.sol` (ERC-20, 18 decimals)                   |
| P2P order book + escrow + atomic settlement          | `contracts/contracts/EnergyTrade.sol`                                        |
| IoT smart-meter trust boundary (ECDSA-signed reading)| `contracts/contracts/MeterOracle.sol` + `oracle/meter.ts`                    |
| N-of-M decentralized oracle consensus                | `MeterOracle.sol` (2-of-3 threshold) + 3 node wallets in `oracle/oracle-service.ts` |
| Green Certificate of renewable generation (NFT)      | `contracts/contracts/GreenCertificate.sol` (ERC-1155)                        |
| Certificate issuance + provenance ledger             | `contracts/contracts/CertificateMinter.sol`                                  |
| Prosumer / consumer / device / oracle identities     | `shared/accounts.json` (Hardhat dev keys, indices 0–7)                       |
| Marketplace & wallet UX                              | `web/` (Vite + React + ethers v6)                                            |
| Off-chain oracle network + IoT meter                 | `oracle/` (Express service, meter signer, CLI)                              |
| Canonical, non-interactive proof of the full flow    | `contracts/scripts/e2e-demo.ts`                                              |

---

## Prerequisites

- **Node 24** and **npm 11** (already installed in the build environment).
- macOS or Linux with `bash`. `nc` (netcat) is used for port-waits; the script falls back to bash `/dev/tcp` if `nc` is absent.
- No external services, RPC providers, or API keys — everything runs on a **local Hardhat chain**.
- Ports that must be free: **8545** (RPC), **4000** (oracle), **5173** (web).

---

## Setup & run

### Option A — one command (recommended)

From the repo root (`/Users/fontoura/blockchain`):

```bash
npm run install:all     # installs deps in contracts/, oracle/, and web/ (first run only)
npm run demo            # starts the whole stack and prints the URLs + storyline
```

`npm run demo` runs `scripts/demo.sh`, which:

1. starts a Hardhat node in the background and **waits for RPC :8545** (polling loop, not a fixed sleep),
2. runs `deploy` then `seed`,
3. **syncs** `shared/` into `web/public/data/` and `oracle/data/`,
4. starts the oracle service and **waits for :4000**,
5. starts the Vite dev server and **waits for :5173**,
6. prints the URLs and the demo storyline, then blocks.

Press **Ctrl-C** to tear down every background process (an `EXIT`/`INT`/`TERM` trap kills them).

Open **http://localhost:5173**.

### Option B — manual, step by step

Use **separate terminals** (the node and servers are long-running):

```bash
# Terminal 1 — local chain (leave running)
npm run node

# Terminal 2 — deploy, seed, sync (after the node is up)
npm run deploy
npm run seed
npm run sync-artifacts

# Terminal 3 — oracle / IoT service (leave running)
npm run oracle

# Terminal 4 — web app (leave running)
npm run web
```

### Canonical verification (no UI, asserts everything)

With the node up **and contracts deployed** (`npm run node`, then `npm run deploy` + `npm run seed`):

```bash
npm run e2e
# → cd contracts && npx hardhat run --network localhost scripts/e2e-demo.ts
```

This drives the full headline flow and asserts: escrow locked = `pricePerKwh * kWh`, 2-of-3 oracle consensus, Alice paid the exact amount, Bob refunded the remainder, and a gCERT of `amount = deliveredKwh` minted to Alice. It prints a narrated transcript and **exits non-zero on any assertion failure**. This is the source of truth that the system works.

> The contract unit tests (`cd contracts && npx hardhat test`, 28 passing) are the lower-level proof of each contract's behavior.

---

## Root `package.json` scripts (for the Integration agent)

The Docs layer does **not** own the root `package.json`. Integration should add these exact scripts so that `npm run demo` / `npm run e2e` (and the manual flow above) work as documented:

```jsonc
{
  "scripts": {
    "install:all":    "cd contracts && npm install && cd ../oracle && npm install && cd ../web && npm install",
    "node":           "cd contracts && npx hardhat node",
    "deploy":         "cd contracts && npx hardhat run scripts/deploy.ts --network localhost",
    "seed":           "cd contracts && npx hardhat run scripts/seed.ts --network localhost",
    "sync-artifacts": "mkdir -p web/public/data oracle/data && cp -R shared/. web/public/data/ && cp -R shared/. oracle/data/",
    "oracle":         "cd oracle && npm run start",
    "web":            "cd web && npm run dev",
    "demo":           "bash scripts/demo.sh",
    "e2e":            "cd contracts && npx hardhat run --network localhost scripts/e2e-demo.ts"
  }
}
```

Notes for Integration:
- `demo.sh` calls `npm run sync-artifacts` at the root if it exists; otherwise it falls back to an inline copy, so the demo works even before the root script is wired. Wiring it is still recommended for the manual flow.
- `sync-artifacts` must copy `shared/` into **both** `web/public/data/` (Vite only serves files under `web/public/`) and `oracle/data/`.
- `install:all` should install in all three sub-projects. If you adopt npm workspaces instead, keep a `demo`/`e2e`/`node`/`deploy`/`seed`/`oracle`/`web`/`sync-artifacts` script surface identical to the above so the README stays accurate.

---

## Recommended order for a live demo

1. `npm run install:all` (once).
2. `npm run demo` — wait for the green **"SolarChain demo is LIVE"** banner.
3. Open **http://localhost:5173**; confirm the header shows the active persona's SOLAR balance.
4. (Optional, in another terminal) `npm run e2e` against a **fresh** deploy to show the asserted transcript on camera — but note it consumes Alice's 12 kWh order, so run it on a separate deploy or buy a different order in the UI.
5. Run the video script below.
6. Ctrl-C the demo when done.

---

## PD3 video script (click-by-click + narration)

> Seeded state at start: Alice has 2 open sell orders (**12 kWh @ 0.18**, **8 kWh @ 0.21**), Carol has 1 (**15 kWh @ 0.16**). Bob holds **10,000 SOLAR** and has no trades yet.

**Scene 1 — The marketplace (persona: Alice)**
> *"SolarChain is a peer-to-peer marketplace for rooftop solar. This is Alice, a prosumer — her panels produce more than she uses."*
- Header: persona switcher set to **Alice**. Point out her SOLAR balance and gCERT count.
- Open the **Marketplace** tab. Show the live order book — Alice's and Carol's open orders.
- *(Optional)* Use **Post Sell Order** to add, e.g., **5 kWh @ 0.20**, to show order creation writing to chain. The new row appears within a few seconds (the UI polls every ~4s).

**Scene 2 — Buying energy & locking escrow (persona: Bob)**
> *"Now meet Bob, a consumer who wants clean energy."*
- Switch persona to **Bob** in the header. His balance shows **10,000 SOLAR**.
- On the **Marketplace** tab, find Alice's **12 kWh @ 0.18** order and click **Buy**.
- Enter **12** kWh when prompted. The app shows a two-step flow:
  1. **Approve** — *"Bob approves the EnergyTrade contract to move 2.16 SOLAR."*
  2. **Match** — *"matchOrder locks 2.16 SOLAR (12 × 0.18) in on-chain escrow. No one can touch it until delivery is proven."*
- A toast confirms the new **PENDING** trade.

**Scene 3 — Proving delivery with the IoT meter + oracle network (persona: Bob)**
> *"Energy now flows over the grid. A tamper-resistant smart meter measures it."*
- Open the **Trades** tab. The 12 kWh trade is **PENDING_DELIVERY**.
- Click **Confirm Delivery (IoT meter)**.
> *"This calls the oracle service. The smart meter ECDSA-signs the reading — 12,000 Wh. Three independent oracle nodes each verify that signature and submit it on-chain. When two of the three agree — our N-of-M consensus — the contract settles automatically. No human, no central server, decides the payout."*
- The trade flips to **SETTLED**. (You can show the separate oracle terminal pane narrating `submitReading` from each node if filming split-screen — run `cd oracle && npm run confirm -- <tradeId>`.)

**Scene 4 — Atomic settlement & the Green Certificate (persona: Alice)**
> *"Settlement is atomic: the seller is paid, the buyer refunded any unused escrow, and a renewable certificate is minted — all in one transaction."*
- Switch persona to **Alice**. Her SOLAR balance has increased by **2.16 SOLAR** (header updates).
- Open the **Certificates** tab. A new **Green Certificate** card appears: **12 kWh**, **tokenId = tradeId**, timestamp, and a **"verified renewable"** badge.
> *"Alice now holds an on-chain, tradeable proof that she generated 12 kWh of clean energy. The whole loop — match, meter, consensus, settle, mint — was trust-minimized and atomic."*

**Scene 5 — Dashboard wrap-up (any persona)**
- Open the **Dashboard** tab to show the updated hero metrics (kWh traded, gCERTs owned, recent activity feed from contract events).
> *"That's SolarChain: a complete decentralized energy market — from a rooftop reading to a settled trade and a green certificate — running on-chain."*

---

## Troubleshooting

| Symptom | Cause / Fix |
| --- | --- |
| `ERROR: Something is already listening on :8545` | A previous Hardhat node is still running. `pkill -f "hardhat node"` then re-run `npm run demo`. |
| Web shows no orders / "failed to load data" | Artifacts weren't synced. Run `npm run sync-artifacts` (or restart `npm run demo`). The web app reads `web/public/data/deployments.json`; if missing, deploy + sync first. |
| Oracle service fails to start or `/health` is down | Check `.oracle.log` at the repo root. Most often `oracle/data/` is missing — run `npm run sync-artifacts`. Ensure port 4000 is free (`lsof -i :4000`). |
| "Confirm Delivery" button errors / CORS | The oracle service must be running on :4000 with CORS enabled for `http://localhost:5173`. Confirm `curl http://localhost:4000/health` returns `{ "ok": true }`. |
| `confirmDelivery` reverts / signature mismatch | The meter digest must exactly match `MeterOracle.sol`: `keccak256(abi.encodePacked(tradeId, deviceId, energyWh, nonce, meterOracleAddr, chainId))`, signed via EIP-191 (`signMessage(getBytes(digest))`). `deviceId = encodeBytes32String("METER-001")`. The reference is `contracts/scripts/e2e-demo.ts`. |
| Settlement never fires | Consensus needs **2** distinct oracle nodes to submit readings within ±1% of each other. The demo sends the **same** `energyWh` from all nodes so they trivially agree. |
| Balances/orders look stale in the UI | The UI polls every ~4s and refetches after each action. Give it a moment, or switch tabs to force a refetch. |
| `npm run e2e` says "found an OPEN sell order" failed | Alice's 12 kWh order was already consumed (e.g. you bought it in the UI). Re-run `npm run deploy` + `npm run seed` for a fresh order book, or it will pick her 8 kWh order if still open. |
| Stale chain state after code changes | Stop everything (Ctrl-C), `pkill -f "hardhat node"`, then `npm run demo` again — a fresh node redeploys deterministic addresses. |
| Wallet/persona has 0 SOLAR | Seeding didn't run. Run `npm run seed` (Bob 10,000 · Carol 2,000 · Alice 500 SOLAR). |
| Ports 4000 / 5173 in use | `lsof -i :4000` / `lsof -i :5173` and kill the stragglers, or stop other dev servers. |

Background logs (when run via `npm run demo`): `.hardhat-node.log`, `.oracle.log`, `.web.log` at the repo root.
