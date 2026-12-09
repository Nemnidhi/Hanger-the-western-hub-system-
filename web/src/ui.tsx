import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { Icon } from "./icons";

/** Runs an action with a busy flag and a readable error. */
/** A page with unsaved changes can stop the app from switching page: it returns false (after putting the
 *  address back) to stay. The app asks it on every address change, before anything else. */
export const leaveGuard: { current: null | (() => boolean) } = { current: null };

export function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError("");
    try {
      return await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** Loads a GET endpoint; `reload` fetches it again. */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(path)
      .then((result) => {
        if (live) {
          setData(result);
          setError("");
        }
      })
      .catch((failure) => live && setError(failure.message));
    return () => {
      live = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { data, error, reload, setData };
}

export function Notice({ tone = "error", children }: { tone?: "error" | "warn" | "ok" | ""; children: ReactNode }) {
  if (!children) return null;
  return (
    <div className={`notice ${tone}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`dialog${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** Rupees typed by staff ("1,999" or "1999.50") to paise; NaN when it is not a number. */
export function toPaise(text: string): number {
  const value = Number(String(text).replace(/[, ]/g, ""));
  return Number.isFinite(value) ? Math.round(value * 100) : NaN;
}

/** One look for every empty screen: an icon, one line, and the next thing to do. */
export function EmptyState({ icon = "more", title, children, action, fill = false }: { icon?: string; title: string; children?: ReactNode; action?: ReactNode; fill?: boolean }) {
  return (
    <div className={`empty-state${fill ? " fill" : ""}`}>
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** A calm stand-in while a page's data loads, shaped like what is coming. */
export function Skeleton({ kind = "list", rows = 5 }: { kind?: "list" | "table" | "cards" | "stats"; rows?: number }) {
  return (
    <div className={`skeleton skeleton-${kind}`} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="skeleton-item" style={{ animationDelay: `${index * 80}ms` }} />
      ))}
    </div>
  );
}

/** A piece's photo; when the file is missing, a neat tile with the code instead of a broken image. */
export function Photo({ src, alt = "", code = "", className = "", loading = "lazy" }: { src?: string; alt?: string; code?: string; className?: string; loading?: "lazy" | "eager" }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    return (
      <span className={`photo-missing ${className}`} role="img" aria-label={alt || code || "No photo"}>
        {code || <Icon name="hanger" size={20} />}
      </span>
    );
  }
  return <img src={src} alt={alt} className={className} loading={loading} onError={() => setFailed(true)} />;
}

/** One short line under a title; the longer explanation opens on "How it works". */
export function Explain({ short, children }: { short: ReactNode; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="explain">
      <p>
        {short}
        {children && (
          <button type="button" className="explain-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "How it works"}
          </button>
        )}
      </p>
      {open && children && <div className="explain-more">{children}</div>}
    </div>
  );
}

type ConfirmAsk = { message: string; title: string; confirm: string; danger: boolean; resolve: (ok: boolean) => void };
let showConfirm: ((ask: ConfirmAsk) => void) | null = null;

/** The app's own "are you sure" dialog in place of the browser's: `if (await askConfirm("…")) …`. */
export function askConfirm(message: string, options: { title?: string; confirm?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const ask = { message, title: options.title || "Are you sure?", confirm: options.confirm || "Yes", danger: options.danger ?? false, resolve };
    if (showConfirm) showConfirm(ask);
    else resolve(window.confirm(message));
  });
}

/** Mounted once by the app; shows the questions askConfirm puts. */
export function ConfirmHost() {
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  useEffect(() => {
    showConfirm = setAsk;
    return () => {
      showConfirm = null;
    };
  }, []);
  if (!ask) return null;
  const answer = (ok: boolean) => {
    ask.resolve(ok);
    setAsk(null);
  };
  return (
    <Dialog title={ask.title} onClose={() => answer(false)}>
      <p className="confirm-text">{ask.message}</p>
      <div className="row-actions confirm-actions">
        <button type="button" className="btn" onClick={() => answer(false)}>
          Cancel
        </button>
        <button type="button" className={`btn ${ask.danger ? "danger-solid" : "primary"}`} autoFocus onClick={() => answer(true)}>
          {ask.confirm}
        </button>
      </div>
    </Dialog>
  );
}

/** A thin bar at the top while the app is waiting for the server (after a short pause, so quick calls show nothing). */
export function LoadingBar() {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let timer = 0;
    const onChange = (event: Event) => {
      const waiting = (event as CustomEvent<number>).detail > 0;
      window.clearTimeout(timer);
      if (waiting) timer = window.setTimeout(() => setBusy(true), 250);
      else setBusy(false);
    };
    window.addEventListener("api-busy", onChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("api-busy", onChange);
    };
  }, []);
  return <div className={`loading-bar${busy ? " on" : ""}`} aria-hidden="true" />;
}
