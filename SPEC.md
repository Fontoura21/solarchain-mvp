# SolarChain MVP — Canonical Build Spec (AUTHORITATIVE)

Product: SolarChain — peer-to-peer solar energy marketplace on an EVM chain.
Prosumers post sell orders; consumers match them and lock $SOLAR in escrow;
an IoT smart meter ECDSA-signs the delivered-energy reading; N-of-M oracle nodes
reach consensus and trigger on-chain settlement; escrow releases to the seller and
a Green Certificate NFT is minted to the seller. All settlement is on-chain & atomic.

ROOT DIRECTORY: /Users/fontoura/blockchain (NOT a git repo; do not run git)
This is a MONOREPO. Respect file OWNERSHIP to avoid collisions:
- contracts/** + SPEC.md            -> Foundation agent
- web/**                              -> Frontend agent
- oracle/**                           -> Oracle agent
- README.md, scripts/**, .gitignore   -> Docs agent
- package.json (root) + final fixes   -> Integration agent
Generated at deploy time into /shared (then synced): deployments.json, accounts.json, abis/*.json

## Toolchain
- Node 24, npm 11 are installed. Solidity ^0.8.24. OpenZeppelin Contracts v5.x.
- Hardhat with @nomicfoundation/hardhat-toolbox. ethers v6 everywhere.
- TypeScript for hardhat scripts/tests and the web app. Oracle may be TS or JS (prefer TS, ts-node/tsx).
- Vite + React + TypeScript for web.
- NOTE (Foundation): OZ v5.x ships `mcopy` (EVM `cancun`) in some utils, so
  `hardhat.config.ts` sets `solidity.settings.evmVersion = "cancun"`. The local
  Hardhat network supports cancun by default, so no extra config is needed elsewhere.

## Dev accounts (Hardhat default mnemonic: "test test test test test test test test test test test junk")
Index -> role (use these consistently):
  0 = admin / deployer / treasury
  1 = Alice  (PROSUMER / seller, has solar)
  2 = Bob    (CONSUMER / buyer)
  3 = Carol  (PROSUMER 2, seeds extra order-book liquidity)
  4 = Meter  (IoT device signer key)
  5,6,7 = Oracle node 1/2/3
Hardhat exposes these accounts with well-known private keys on the local node. For the demo,
the web app and oracle sign with these keys directly (DEV-ONLY; safe on a local chain).

## Units (keep it integer & simple for a clean demo)
- Energy volume: WHOLE kWh (uint256). e.g. "10 kWh".
- Price: $SOLAR wei per kWh (uint256), token has 18 decimals. e.g. 0.18 SOLAR/kWh = 180000000000000000.
- Escrow cost on match = pricePerKwh * volumeKwh.
- Meter device reports energyWh (uint256 Wh); oracle derives kWh = energyWh / 1000. Tolerance +/-1%.
- Green Certificate amount minted = deliveredKwh (ERC-1155 amount), tokenId = tradeId.

## CONTRACTS (exact external interfaces — do not rename)

### SolarToken.sol  (ERC-20, OZ v5, Ownable)
- name "SolarChain Token", symbol "SOLAR", 18 decimals.
- constructor(address admin): mints 1_000_000 * 1e18 to admin.
- function mint(address to, uint256 amount) external onlyOwner   // demo faucet/seeding
- standard ERC20 (transfer/approve/balanceOf/allowance).

### GreenCertificate.sol  (ERC-1155, OZ v5, AccessControl)
- constructor(address admin): grants DEFAULT_ADMIN_ROLE to admin; base uri "ipfs://solarchain/{id}".
- bytes32 public constant MINTER_ROLE.
- function mint(address to, uint256 id, uint256 amount, bytes calldata data) external onlyRole(MINTER_ROLE)
- function uri(uint256 id) public view override returns (string)  // ipfs://solarchain/<id>
- name()/symbol() returning "SolarChain Green Certificate"/"gCERT".

### CertificateMinter.sol  (AccessControl)
- constructor(address greenCertificate, address admin)
- bytes32 public constant ENERGY_TRADE_ROLE.
- function setEnergyTrade(address energyTrade) external onlyRole(DEFAULT_ADMIN_ROLE) // grants ENERGY_TRADE_ROLE
- function mintForTrade(uint256 tradeId, address prosumer, uint256 kwh) external onlyRole(ENERGY_TRADE_ROLE)
    -> calls GreenCertificate.mint(prosumer, tradeId, kwh, "") ; stores provenance; emits CertificateMinted.
- struct Provenance { address prosumer; uint256 kwh; uint256 timestamp; bool exists; }
- mapping(uint256 => Provenance) public provenanceOf;
- event CertificateMinted(uint256 indexed tradeId, address indexed prosumer, uint256 kwh);

### EnergyTrade.sol  (Ownable, ReentrancyGuard, Pausable)
State:
- enum OrderStatus { OPEN, FILLED, CANCELLED }
- enum TradeStatus { PENDING_DELIVERY, SETTLED, CANCELLED }
- struct Order { uint256 id; address seller; uint256 pricePerKwh; uint256 volumeKwh; uint256 remainingKwh; uint64 expiry; OrderStatus status; }
- struct Trade { uint256 id; uint256 orderId; address seller; address buyer; uint256 pricePerKwh; uint256 volumeKwh; uint256 escrowAmount; uint64 createdAt; TradeStatus status; uint256 deliveredKwh; }
- IERC20 solar; CertificateMinter minter; address oracle; uint64 settlementWindow (default 1 days, but expose setter).
External fns:
- function postSellOrder(uint256 pricePerKwh, uint256 volumeKwh, uint64 expiry) external whenNotPaused returns (uint256 orderId)
- function matchOrder(uint256 orderId, uint256 volumeKwh) external whenNotPaused nonReentrant returns (uint256 tradeId)
     // buyer = msg.sender; requires solar.transferFrom(buyer, this, pricePerKwh*volumeKwh); decrements order.remainingKwh; FILLED when 0.
- function confirmDelivery(uint256 tradeId, uint256 deliveredKwh) external nonReentrant   // require msg.sender == oracle
     // pay seller = pricePerKwh*deliveredKwh (capped at escrow); refund buyer remainder; status SETTLED;
     // then minter.mintForTrade(tradeId, seller, deliveredKwh). Guard against double-settle.
- function cancelTrade(uint256 tradeId) external nonReentrant  // only after createdAt+settlementWindow & PENDING -> refund full escrow to buyer
- function cancelOrder(uint256 orderId) external             // seller only; OPEN->CANCELLED
- function setOracle(address) external onlyOwner; function setCertificateMinter(address) external onlyOwner; function setSettlementWindow(uint64) external onlyOwner
- function pause() external onlyOwner; function unpause() external onlyOwner
Views (for the UI; simple enumeration is fine at MVP scale):
- function getOrder(uint256) view returns (Order); function getTrade(uint256) view returns (Trade)
- function getAllOrders() view returns (Order[]); function getAllTrades() view returns (Trade[])
- function ordersCount() view; function tradesCount() view
Events:
- event SellOrderPosted(uint256 indexed orderId, address indexed seller, uint256 pricePerKwh, uint256 volumeKwh, uint64 expiry)
- event OrderMatched(uint256 indexed tradeId, uint256 indexed orderId, address indexed buyer, uint256 volumeKwh, uint256 escrowAmount)
- event TradeSettled(uint256 indexed tradeId, address indexed seller, address indexed buyer, uint256 deliveredKwh, uint256 paidAmount, uint256 refundAmount)
- event TradeCancelled(uint256 indexed tradeId); event OrderCancelled(uint256 indexed orderId)

### MeterOracle.sol  (Ownable) — the IoT trust boundary + N-of-M consensus
- constructor(address energyTrade)
- mapping(bytes32 => address) public deviceSigner;            // deviceId -> registered IoT device signer addr
- mapping(address => bool) public isOracleNode;
- uint256 public threshold;                                    // N-of-M
- function registerDevice(bytes32 deviceId, address signer) external onlyOwner
- function registerOracle(address node) external onlyOwner; function removeOracle(address node) external onlyOwner
- function setThreshold(uint256 n) external onlyOwner
- function submitReading(uint256 tradeId, bytes32 deviceId, uint256 energyWh, uint256 nonce, bytes calldata signature) external
    // require isOracleNode[msg.sender]
    // recompute digest and verify the DEVICE signature (see SIGNING below); require recovered == deviceSigner[deviceId]
    // record that THIS oracle node voted for (tradeId, energyWh); ignore duplicate vote from same node
    // when count of distinct oracle votes for tradeId whose energyWh is within 1% of each other >= threshold AND not yet confirmed:
    //    deliveredKwh = energyWh / 1000; mark confirmed; call EnergyTrade.confirmDelivery(tradeId, deliveredKwh)
- event ReadingSubmitted(uint256 indexed tradeId, address indexed oracleNode, bytes32 deviceId, uint256 energyWh)
- event DeliveryConfirmed(uint256 indexed tradeId, uint256 deliveredKwh, uint256 oracleCount)
- view: function voteCount(uint256 tradeId) view returns (uint256); function isConfirmed(uint256 tradeId) view returns (bool)

## SIGNING (MUST MATCH EXACTLY between meter sim and MeterOracle.sol)
Digest = keccak256(abi.encodePacked(tradeId, deviceId, energyWh, nonce, address(meterOracle), block.chainid))
The IoT device signs the EIP-191 personal-message form of that digest.
- Solidity: address rec = ECDSA.recover(MessageHashUtils.toEthSignedMessageHash(digest), signature);  require(rec == deviceSigner[deviceId]);
- ethers v6 meter: const digest = ethers.solidityPackedKeccak256(["uint256","bytes32","uint256","uint256","address","uint256"],[tradeId, deviceId, energyWh, nonce, meterOracleAddr, chainId]); const sig = await meterWallet.signMessage(ethers.getBytes(digest));
deviceId is a bytes32: ethers.encodeBytes32String("METER-001") on the JS side; the same constant on-chain in deploy.

## DEPLOY WIRING (contracts/scripts/deploy.ts) — exact order
1 token=SolarToken(admin); 2 cert=GreenCertificate(admin); 3 minter=CertificateMinter(cert, admin);
4 trade=EnergyTrade(token, minter, settlementWindow=86400); 5 oracle=MeterOracle(trade);
6 cert.grantRole(MINTER_ROLE, minter); 7 minter.setEnergyTrade(trade); 8 trade.setOracle(oracle);
9 oracle.registerDevice(DEVICE_ID, meterAddr); 10 register oracle nodes [5,6,7]; 11 oracle.setThreshold(2);
DEVICE_ID = ethers.encodeBytes32String("METER-001").
Then WRITE /shared/deployments.json:
  { "chainId": 31337, "rpcUrl": "http://127.0.0.1:8545",
    "contracts": { "SolarToken": "0x..", "GreenCertificate": "0x..", "CertificateMinter": "0x..", "EnergyTrade": "0x..", "MeterOracle": "0x.." },
    "deviceId": "METER-001",
    "accounts": { "admin": "0x..", "alice": "0x..", "bob": "0x..", "carol": "0x..", "meter": "0x..", "oracles": ["0x..","0x..","0x.."] } }
And WRITE /shared/accounts.json: array of { "name","role","address","privateKey" } for admin,alice,bob,carol,meter,oracle1..3 (DEV-ONLY keys from the hardhat node).
And COPY each contract ABI to /shared/abis/<Name>.json (just the abi array).
deploy.ts must create /shared and /shared/abis if missing.

## SEED (contracts/scripts/seed.ts) — run after deploy, against the running node
- admin.mint/transfer SOLAR: give Bob 10_000 SOLAR, Carol 2_000, Alice 500 (so balances look alive).
- Alice posts 2 sell orders (e.g. 12 kWh @ 0.18, 8 kWh @ 0.21); Carol posts 1 (15 kWh @ 0.16). expiry = now + 7 days.
- Leave Bob with no trades yet (the live demo creates the headline trade).

## SYNC (root script)
After deploy+seed, copy /shared -> web/public/data/ AND oracle/data/ so each app reads its own copy
(Vite only serves files under web/public). Provide an npm script "sync-artifacts" at root for this.

## ORACLE / IoT LAYER (oracle/)
- meter.ts: SmartMeter class. Given a tradeId and a target kWh, produces energyWh = kWh*1000 (optionally +/- small noise within tolerance), signs the digest per SIGNING with the meter wallet.
- oracle-service.ts: an Express HTTP service on port 4000. Loads oracle/data/deployments.json + accounts.json.
   - POST /confirm-delivery  body { tradeId, kwh }  -> meter signs a reading; THREE oracle node wallets each call submitReading (the contract confirms once threshold=2 reached); returns the TradeSettled + CertificateMinted result (tx hashes, deliveredKwh).
   - GET /health -> { ok: true }
   - Enable CORS for http://localhost:5173.
- cli.ts: a standalone "node IoT meter" CLI that does the same confirm-delivery flow for a given tradeId from the terminal (for the demo runner & for filming the oracle in a separate pane). Print clear, narrated, emoji-free progress lines.
- package.json scripts: "start" (oracle-service), "confirm" (cli). Use tsx. Add cors, express, ethers.

## WEB APP (web/)
- Vite + React + TS + ethers v6. Solar theme (warm yellows/ambers + clean greens, light UI), readable on video (large fonts, high contrast). No external network calls except the local RPC (http://127.0.0.1:8545) and the oracle service (http://localhost:4000).
- On load, fetch /data/deployments.json, /data/accounts.json, /data/abis/*.json.
- Provider: new ethers.JsonRpcProvider(rpcUrl). Persona switcher in the header: Alice / Bob / Carol / Admin -> builds an ethers.Wallet from accounts.json privateKey connected to the provider. Show the active persona's SOLAR balance + gCERT count in the header. (Also: if window.ethereum exists, offer an optional "Connect MetaMask" toggle — but default to demo wallets.)
- Pages/tabs:
  * Dashboard: hero metrics (your SOLAR balance, kWh sold/bought, gCERT owned, # active orders, total kWh traded on platform). Recent activity feed from contract events.
  * Marketplace: live order book (getAllOrders, OPEN only) with seller, price/kWh, kWh available. As Alice/Carol: a "Post Sell Order" form (price, kWh). As Bob: a "Buy" action on a row -> prompts kWh -> approves SOLAR then calls matchOrder -> shows the new PENDING trade.
  * Trades: list getAllTrades for the active user (as buyer or seller). For a PENDING trade, a prominent "Confirm Delivery (IoT meter)" button that POSTs to the oracle service /confirm-delivery -> on success the trade flips to SETTLED, seller paid, NFT minted; reflect updated balances. Show status badges.
  * Certificates: ERC-1155 Green Certificates owned by the active persona (read provenanceOf + balanceOf), each card showing tradeId, kWh, timestamp, tokenId, "verified renewable" badge.
- Poll or refetch on a timer (e.g. every 4s) and after each action so the UI feels live. Handle the approve->match two-step cleanly with status toasts.
- Keep it a clean, professional single-page app. Components small and readable. No backend besides RPC + oracle service.

## DEMO RUNNER & DOCS (scripts/ + README.md)
- scripts/demo.sh: one command that (in order) starts a hardhat node (background), waits for RPC, deploys, seeds, syncs artifacts, starts the oracle service (background), starts the web dev server; prints the URLs and the demo storyline. Trap to kill background procs on exit. Make it robust (wait-for-port loops, not fixed sleeps where possible).
- scripts/e2e-demo.ts (hardhat script): a NON-interactive end-to-end proof that runs the full headline flow against the node and asserts: Bob matches Alice's order -> escrow locked -> meter+2 oracles confirm -> Alice paid the right amount -> Bob refunded remainder -> gCERT minted to Alice with correct amount. Print a narrated transcript. This is the canonical verification.
- README.md: what SolarChain is (1 para), architecture diagram (ASCII), how each piece maps to the white paper, prerequisites, EXACT run commands (root install, demo.sh, manual steps), the demo storyline/script for the PD3 video (what to click and say), and a troubleshooting section.
- Root package.json: workspaces or plain scripts: "install:all", "node" (hardhat node), "deploy", "seed", "sync-artifacts", "oracle", "web", "demo" (-> scripts/demo.sh), "e2e" (-> hardhat run scripts/e2e-demo.ts).

## QUALITY BAR
- Everything must actually compile and run. Prefer correctness & a flawless happy-path demo over breadth.
- Clear, well-commented code matching each layer's idioms. No placeholder TODOs in the critical path.
- The headline trade->settle->NFT flow must work end-to-end with zero manual contract calls.

---

## FOUNDATION AGENT IMPLEMENTATION NOTES (for Frontend / Oracle / Integration agents)

All 5 contracts are implemented EXACTLY to the external interfaces above. Tests: 28 passing.
A few precise facts the other layers must rely on:

1. **`confirmDelivery` payment is capped at the CONTRACTED volume**, not just at escrow.
   If a reading delivers MORE kWh than the trade's `volumeKwh`, the seller is paid for
   `volumeKwh` only (full escrow), the buyer refund is 0, and the **Green Certificate amount
   is also capped at `volumeKwh`**. However `Trade.deliveredKwh` stores the RAW reading
   (e.g. 15) for provenance/UI. So: `gCERT amount == min(deliveredKwh, volumeKwh)`, while
   `trade.deliveredKwh` may be larger. For the happy-path demo (deliver exactly the
   contracted kWh) these are equal.

2. **MeterOracle consensus tolerance**: a vote counts toward threshold if its `energyWh`
   is within +/-1% of the reading being evaluated (`|v - ref| * 100 <= ref`). For the demo,
   send the SAME `energyWh` (and the same nonce/signature is fine) from all oracle nodes so
   they trivially agree. Settlement fires on the submission that reaches `threshold` (=2).

3. **The device signature is over a fixed digest** that includes `address(meterOracle)` and
   `block.chainid`. The same `(tradeId, deviceId, energyWh, nonce)` signature can be reused
   across all oracle-node submissions — each node just relays the same device-signed reading.

4. **Decimals**: SOLAR is 18-decimals. Order `pricePerKwh` is SOLAR-wei per WHOLE kWh.
   `volumeKwh` / `remainingKwh` / `deliveredKwh` are WHOLE kWh integers (no decimals).
   gCERT (ERC-1155) amount is whole kWh.

5. **Enums on the wire** (ethers returns these as bigint/number):
   - OrderStatus: 0=OPEN, 1=FILLED, 2=CANCELLED
   - TradeStatus: 0=PENDING_DELIVERY, 1=SETTLED, 2=CANCELLED

6. **`/shared` layout written by deploy.ts** (paths relative to repo root): `shared/deployments.json`,
   `shared/accounts.json`, `shared/abis/<Name>.json` (each file is the raw ABI array). The
   sync step copies `/shared` into `web/public/data/` and `oracle/data/`.

7. **No interface deviations**: every function name, parameter order, event name/args,
   struct field order, and constant matches the spec. Nothing was renamed.

8. **Toolchain note**: `hardhat.config.ts` sets `evmVersion: "cancun"` (required by OZ v5.x
   utils that use the `mcopy` opcode). The local Hardhat node already runs cancun.
