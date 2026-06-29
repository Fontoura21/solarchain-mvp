import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChainClient, loadArtifacts, type Artifacts } from "./chain";
import { oracleHealthy } from "./oracle";
import type {
  Certificate,
  Order,
  Persona,
  PersonaKey,
  Trade,
} from "./types";

const PERSONA_DEFS: { key: PersonaKey; label: string; accountName: string }[] = [
  { key: "alice", label: "Alice", accountName: "alice" },
  { key: "bob", label: "Bob", accountName: "bob" },
  { key: "carol", label: "Carol", accountName: "carol" },
  { key: "admin", label: "Admin", accountName: "admin" },
];

const POLL_MS = 4000;

export type LoadState = "loading" | "ready" | "no-artifacts" | "error";

export interface ChainSnapshot {
  orders: Order[];
  trades: Trade[];
  certificates: Certificate[];
  solarBalance: bigint;
  gcertCount: bigint;
}

const EMPTY_SNAPSHOT: ChainSnapshot = {
  orders: [],
  trades: [],
  certificates: [],
  solarBalance: 0n,
  gcertCount: 0n,
};

export interface SolarChainState {
  loadState: LoadState;
  loadError: string | null;
  artifacts: Artifacts | null;
  personas: Persona[];
  activePersona: Persona | null;
  setPersona: (key: PersonaKey) => void;
  client: ChainClient | null;
  snapshot: ChainSnapshot;
  chainReachable: boolean;
  oracleUp: boolean;
  // address -> friendly name map for display
  knownNames: Record<string, string>;
  refresh: () => Promise<void>;
}

export function useSolarChain(): SolarChainState {
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<Artifacts | null>(null);
  const [personaKey, setPersonaKey] = useState<PersonaKey>("bob");
  const [snapshot, setSnapshot] = useState<ChainSnapshot>(EMPTY_SNAPSHOT);
  const [chainReachable, setChainReachable] = useState(false);
  const [oracleUp, setOracleUp] = useState(false);

  // Build personas from accounts.json.
  const personas = useMemo<Persona[]>(() => {
    if (!artifacts) return [];
    return PERSONA_DEFS.flatMap((def) => {
      const acct = artifacts.accounts.find((a) => a.name === def.accountName);
      if (!acct) return [];
      return [
        {
          key: def.key,
          label: def.label,
          role: acct.role,
          address: acct.address,
          privateKey: acct.privateKey,
        },
      ];
    });
  }, [artifacts]);

  const activePersona = useMemo(
    () => personas.find((p) => p.key === personaKey) ?? personas[0] ?? null,
    [personas, personaKey],
  );

  const client = useMemo(() => {
    if (!artifacts || !activePersona) return null;
    return new ChainClient(artifacts, activePersona.privateKey);
  }, [artifacts, activePersona]);

  const knownNames = useMemo<Record<string, string>>(() => {
    if (!artifacts) return {};
    const map: Record<string, string> = {};
    for (const a of artifacts.accounts) {
      const label = a.name.charAt(0).toUpperCase() + a.name.slice(1);
      map[a.address.toLowerCase()] = label;
    }
    return map;
  }, [artifacts]);

  // Load artifacts once on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const arts = await loadArtifacts();
        if (cancelled) return;
        setArtifacts(arts);
        setLoadState("ready");
      } catch (err) {
        if (cancelled) return;
        // Missing files (404) => artifacts not synced yet; everything else is
        // a genuine error worth surfacing.
        const msg = err instanceof Error ? err.message : String(err);
        if (/HTTP 404/.test(msg)) {
          setLoadState("no-artifacts");
        } else {
          setLoadError(msg);
          setLoadState("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Stable ref to current client for the polling loop.
  const clientRef = useRef<ChainClient | null>(null);
  clientRef.current = client;
  const addressRef = useRef<string | null>(null);
  addressRef.current = activePersona?.address ?? null;

  const refresh = useCallback(async () => {
    const c = clientRef.current;
    const addr = addressRef.current;
    if (!c || !addr) return;
    try {
      const [orders, trades, solarBalance, certificates] = await Promise.all([
        c.getAllOrders(),
        c.getAllTrades(),
        c.solarBalance(addr),
        c.getCertificates(addr),
      ]);
      const gcertCount = certificates.reduce((s, x) => s + x.amount, 0n);
      setSnapshot({
        orders,
        trades,
        certificates,
        solarBalance,
        gcertCount,
      });
      setChainReachable(true);
    } catch {
      // Node likely not running yet; keep last snapshot, flag unreachable.
      setChainReachable(false);
    }
  }, []);

  // Poll chain state + oracle health every POLL_MS once ready.
  useEffect(() => {
    if (loadState !== "ready") return;
    let active = true;
    const tick = async () => {
      if (!active) return;
      await refresh();
      const up = await oracleHealthy();
      if (active) setOracleUp(up);
    };
    void tick();
    const interval = window.setInterval(tick, POLL_MS);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [loadState, refresh, personaKey]);

  // When persona changes, immediately clear persona-specific balances so the
  // header doesn't show the previous persona's numbers during the next fetch.
  const setPersona = useCallback((key: PersonaKey) => {
    setPersonaKey(key);
    setSnapshot((s) => ({ ...s, solarBalance: 0n, gcertCount: 0n }));
  }, []);

  return {
    loadState,
    loadError,
    artifacts,
    personas,
    activePersona,
    setPersona,
    client,
    snapshot,
    chainReachable,
    oracleUp,
    knownNames,
    refresh,
  };
}
