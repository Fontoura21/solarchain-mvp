import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ToastKind = "info" | "success" | "error" | "pending";

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  toasts: Toast[];
  // push a toast; returns an id you can use to update/dismiss it (for the
  // approve->match two-step we update one toast in place).
  push: (kind: ToastKind, message: string) => number;
  update: (id: number, kind: ToastKind, message: string) => void;
  dismiss: (id: number) => void;
}

const ToastCtx = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
  }, []);

  const scheduleAutoDismiss = useCallback(
    (id: number, kind: ToastKind) => {
      // Pending toasts persist until explicitly updated/dismissed.
      if (kind === "pending") return;
      const ms = kind === "error" ? 7000 : 4500;
      window.setTimeout(() => dismiss(id), ms);
    },
    [dismiss],
  );

  const push = useCallback(
    (kind: ToastKind, message: string) => {
      const id = nextId.current++;
      setToasts((ts) => [...ts, { id, kind, message }]);
      scheduleAutoDismiss(id, kind);
      return id;
    },
    [scheduleAutoDismiss],
  );

  const update = useCallback(
    (id: number, kind: ToastKind, message: string) => {
      setToasts((ts) =>
        ts.map((t) => (t.id === id ? { ...t, kind, message } : t)),
      );
      scheduleAutoDismiss(id, kind);
    },
    [scheduleAutoDismiss],
  );

  const api = useMemo<ToastApi>(
    () => ({ toasts, push, update, dismiss }),
    [toasts, push, update, dismiss],
  );

  return <ToastCtx.Provider value={api}>{children}</ToastCtx.Provider>;
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

export function ToastViewport() {
  const { toasts, dismiss } = useToast();
  return (
    <div className="toast-viewport" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role="status">
          <span className="toast-icon" aria-hidden>
            {t.kind === "success"
              ? "✓"
              : t.kind === "error"
                ? "✕"
                : t.kind === "pending"
                  ? "◷"
                  : "•"}
          </span>
          <span className="toast-msg">{t.message}</span>
          <button
            className="toast-close"
            onClick={() => dismiss(t.id)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
