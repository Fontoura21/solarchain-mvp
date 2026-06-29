#!/usr/bin/env bash
#
# SolarChain — one-command local demo runner.
#
# Launches the full stack on your machine, in order:
#   1. Hardhat node            (local EVM chain, chainId 31337, RPC :8545)
#   2. deploy + seed           (contracts + order-book / balances)
#   3. sync-artifacts          (copies shared/ into web/public/data + oracle/data)
#   4. Oracle / IoT service    (Express on :4000)
#   5. Web dev server          (Vite on :5173)
#
# Then it prints the URLs and the on-screen demo storyline, and blocks. Ctrl-C
# (or any exit) tears down every background process via the EXIT/INT trap.
#
# Usage:   bash scripts/demo.sh        (or: npm run demo  from the repo root)
#
set -euo pipefail

# --- Resolve repo root regardless of where this is invoked from --------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
CONTRACTS="$ROOT/contracts"
ORACLE="$ROOT/oracle"
WEB="$ROOT/web"

RPC_PORT=8545
ORACLE_PORT=4000
WEB_PORT=5173

# Background PIDs we are responsible for tearing down.
PIDS=()

# --- Pretty output -----------------------------------------------------------
log()  { printf "\n\033[1;33m==>\033[0m \033[1m%s\033[0m\n" "$*"; }
info() { printf "    %s\n" "$*"; }
err()  { printf "\n\033[1;31mERROR:\033[0m %s\n" "$*" >&2; }

# --- Teardown ----------------------------------------------------------------
cleanup() {
  log "Shutting down SolarChain demo..."
  for pid in "${PIDS[@]:-}"; do
    if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
      # Kill the whole process group so child npm/node procs die too.
      kill -TERM "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  # Give them a moment, then hard-kill stragglers.
  sleep 1
  for pid in "${PIDS[@]:-}"; do
    if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
      kill -KILL "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    fi
  done
  info "All background processes stopped. Bye."
}
trap cleanup EXIT INT TERM

# --- Helpers -----------------------------------------------------------------
# Returns 0 if a TCP port is accepting connections.
port_open() {
  local port="$1"
  if command -v nc >/dev/null 2>&1; then
    nc -z 127.0.0.1 "$port" >/dev/null 2>&1
  else
    # Fallback using bash /dev/tcp.
    (exec 3<>"/dev/tcp/127.0.0.1/$port") >/dev/null 2>&1
  fi
}

# Polls a port until open or times out (50 * 0.4s = 20s). Not a fixed sleep.
wait_for_port() {
  local port="$1" name="$2" tries=50
  info "waiting for $name on :$port ..."
  while [ "$tries" -gt 0 ]; do
    if port_open "$port"; then
      info "$name is up on :$port"
      return 0
    fi
    sleep 0.4
    tries=$((tries - 1))
  done
  err "$name did not come up on :$port in time."
  return 1
}

require_dir() {
  if [ ! -d "$1" ]; then
    err "Expected directory not found: $1"
    info "Make sure all layers are present and 'npm run install:all' has been run from $ROOT."
    exit 1
  fi
}

# Run sync inline if the root script isn't wired yet, otherwise prefer it.
sync_artifacts() {
  if [ -f "$ROOT/package.json" ] && grep -q '"sync-artifacts"' "$ROOT/package.json" 2>/dev/null; then
    ( cd "$ROOT" && npm run --silent sync-artifacts )
  else
    # Inline fallback: copy shared/ into each app's data dir.
    mkdir -p "$WEB/public/data" "$ORACLE/data"
    cp -R "$ROOT/shared/." "$WEB/public/data/"
    cp -R "$ROOT/shared/." "$ORACLE/data/"
  fi
}

# Pre-flight: a stale hardhat node on :8545 would make deploy hit the wrong chain.
if port_open "$RPC_PORT"; then
  err "Something is already listening on :$RPC_PORT (a previous hardhat node?)."
  info "Stop it first:  pkill -f 'hardhat node'   then re-run this script."
  exit 1
fi

require_dir "$CONTRACTS"
require_dir "$ORACLE"
require_dir "$WEB"

# ============================================================================
log "1/5  Starting local Hardhat node (chainId 31337, RPC :$RPC_PORT)"
# setsid gives the child its own process group for clean teardown (Linux);
# fall back to a plain background job on macOS where setsid is absent.
if command -v setsid >/dev/null 2>&1; then
  ( cd "$CONTRACTS" && setsid npx hardhat node >"$ROOT/.hardhat-node.log" 2>&1 ) &
else
  ( cd "$CONTRACTS" && npx hardhat node >"$ROOT/.hardhat-node.log" 2>&1 ) &
fi
PIDS+=("$!")
wait_for_port "$RPC_PORT" "Hardhat node"

# ============================================================================
log "2/5  Deploying + seeding contracts"
( cd "$CONTRACTS" && npx hardhat run scripts/deploy.ts --network localhost )
( cd "$CONTRACTS" && npx hardhat run scripts/seed.ts   --network localhost )

# ============================================================================
log "3/5  Syncing artifacts -> web/public/data and oracle/data"
sync_artifacts
info "synced deployments.json, accounts.json, abis/*.json into both apps"

# ============================================================================
log "4/5  Starting Oracle / IoT service (:$ORACLE_PORT)"
if command -v setsid >/dev/null 2>&1; then
  ( cd "$ORACLE" && setsid npm run start >"$ROOT/.oracle.log" 2>&1 ) &
else
  ( cd "$ORACLE" && npm run start >"$ROOT/.oracle.log" 2>&1 ) &
fi
PIDS+=("$!")
wait_for_port "$ORACLE_PORT" "Oracle service"

# ============================================================================
log "5/5  Starting Web dev server (:$WEB_PORT)"
if command -v setsid >/dev/null 2>&1; then
  ( cd "$WEB" && setsid npm run dev >"$ROOT/.web.log" 2>&1 ) &
else
  ( cd "$WEB" && npm run dev >"$ROOT/.web.log" 2>&1 ) &
fi
PIDS+=("$!")
wait_for_port "$WEB_PORT" "Web dev server"

# ============================================================================
printf "\n\033[1;32m======================================================================\033[0m\n"
printf " SolarChain demo is LIVE\n"
printf "\033[1;32m======================================================================\033[0m\n"
cat <<EOF

  Web app        http://localhost:$WEB_PORT
  Oracle service http://localhost:$ORACLE_PORT   (GET /health -> { ok: true })
  RPC endpoint   http://127.0.0.1:$RPC_PORT      (chainId 31337)

  Logs:  $ROOT/.hardhat-node.log
         $ROOT/.oracle.log
         $ROOT/.web.log

----------------------------------------------------------------------
 DEMO STORYLINE (use the persona switcher in the header)
----------------------------------------------------------------------
  1. As ALICE (prosumer)  — Marketplace tab: she has seeded sell orders
                            (12 kWh @ 0.18, 8 kWh @ 0.21). Optionally post one more.
  2. As BOB (consumer)    — Marketplace tab: click Buy on Alice's 12 kWh @ 0.18
                            order. Approve SOLAR, then matchOrder locks 2.16 SOLAR
                            in escrow. A PENDING trade appears.
  3. As BOB               — Trades tab: click "Confirm Delivery (IoT meter)".
                            The smart meter signs the reading; 2 of 3 oracle nodes
                            reach consensus and settle on-chain.
  4. Watch it settle      — Alice is paid 2.16 SOLAR, the trade flips to SETTLED.
  5. As ALICE             — Certificates tab: a Green Certificate NFT (12 kWh,
                            tokenId = tradeId) is now minted to her. Balances update.

  Canonical proof (no UI):  cd contracts && npx hardhat run --network localhost scripts/e2e-demo.ts

  Press Ctrl-C to stop everything.
----------------------------------------------------------------------
EOF

# Block forever so the trap stays armed; wake on any child exit.
wait
