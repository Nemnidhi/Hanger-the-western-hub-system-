import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, can, type Conversation, type Me } from "./api";
import { roleLabel } from "./format";
import { Icon } from "./icons";
import { useLive } from "./live";
import { Palette } from "./Palette";
import { canPromptInstall, chime, isInstalled, onInstallChange, promptInstall, resyncDevice, showCount } from "./notify";
import type { Summary } from "./types";
import { ConfirmHost, LoadingBar } from "./ui";

// The frame every staff screen sits in: the side bar (grouped, with counts of what is waiting), a
// slim top bar with search, and on phones a tab bar along the bottom with everything else under
// "More". Ctrl+K (or /) opens search from anywhere.

export interface NavLink {
  id: string;
  label: string;
  icon: string;
  group: string;
  keywords?: string;
}

export const GROUPS = ["Sell", "Chat", "Products", "Grow", "Shop"];

// The phone's four tabs, in this order, from what this person may open.
const TAB_ORDER = ["today", "inbox", "counter", "orders", "catalogue", "stock", "trial"];

// ---- Light, dark or the device's own setting, remembered on this device.
export type Theme = "system" | "light" | "dark";
const THEME_KEY = "hanger-theme";
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
}
export function savedTheme(): Theme {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}
function useTheme() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const choose = (next: Theme) => {
    setTheme(next);
    applyTheme(next);
    try {
      if (next === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      /* private mode: this visit only */
    }
  };
  const cycle = () => choose(theme === "system" ? "light" : theme === "light" ? "dark" : "system");
  return { theme, cycle };
}
const THEME_WORDS: Record<Theme, { label: string; icon: string }> = {
  system: { label: "Theme: device", icon: "system" },
  light: { label: "Theme: light", icon: "sun" },
  dark: { label: "Theme: dark", icon: "moon" },
};

// ---- What is waiting: orders to act on and unread chats, kept fresh by the live connection.
function useCounts(me: Me) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const timer = useRef<number>(0);
  const last = useRef<{ orders: number; inbox: number } | null>(null);
  const load = useCallback(async () => {
    const [summary, chats] = await Promise.all([
      can(me, "orders:read") ? api<Summary>("/api/summary").catch(() => null) : null,
      can(me, "inbox:read") ? api<{ data: Conversation[] }>("/api/conversations?unread=1&limit=100").catch(() => null) : null,
    ]);
    const by = summary?.byStatus || {};
    const next = {
      orders: (by.awaiting_confirmation || 0) + (by.confirmed || 0) + (by.packed || 0),
      inbox: chats?.data.filter((chat) => chat.unread > 0).length || 0,
    };
    // Something new while the app is open: a soft chime (not on the first load).
    const before = last.current;
    if (before && (next.orders > before.orders || next.inbox > before.inbox)) chime();
    last.current = next;
    setCounts(next);
  }, [me]);
  const soon = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(load, 600);
  }, [load]);
  useEffect(() => {
    load();
    return () => window.clearTimeout(timer.current);
  }, [load]);
  const live = useLive(["order", "message", "conversation"], soon, load);
  return { counts, live };
}

function initials(name: string) {
  return (
    name
      .replace(/[^\p{L}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0]!.toUpperCase())
      .join("") || "·"
  );
}

function Count({ n }: { n?: number }) {
  if (!n) return null;
  return <span className="count-pill">{n > 99 ? "99+" : n}</span>;
}

interface Toast {
  id: number;
  title: string;
  body: string;
  url: string;
}

export function Shell({ me, shopName, links, current, fullHeight, onSignOut, children }: { me: Me; shopName: string; links: NavLink[]; current: string; fullHeight: boolean; onSignOut: () => void; children: ReactNode }) {
  const { theme, cycle } = useTheme();
  const { counts, live } = useCounts(me);
  const [slim, setSlim] = useState(() => {
    try {
      return localStorage.getItem("hanger-side") === "slim";
    } catch {
      return false;
    }
  });
  const [more, setMore] = useState(false);
  const [search, setSearch] = useState(false);
  const here = links.find((link) => link.id === current);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [installable, setInstallable] = useState(canPromptInstall);
  useEffect(() => onInstallChange(() => setInstallable(canPromptInstall())), []);

  // What is waiting, on the tab's title and icon and the installed app's icon.
  const waiting = (counts.orders || 0) + (counts.inbox || 0);
  useEffect(() => showCount(waiting, shopName), [waiting, shopName]);

  // This browser's notifications follow whoever is signed in; news pushed while the app is in front
  // shows as a toast; a tapped notification opens its screen.
  useEffect(() => {
    void resyncDevice();
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data || {};
      if (data.type === "open" && typeof data.url === "string") {
        const hash = new URL(data.url, window.location.origin).hash;
        if (hash) window.location.hash = hash;
      } else if (data.type === "push") {
        const toast = { id: Date.now() + Math.random(), title: String(data.title || ""), body: String(data.body || ""), url: String(data.url || "") };
        setToasts((list) => [...list.slice(-2), toast]);
        window.setTimeout(() => setToasts((list) => list.filter((item) => item.id !== toast.id)), 7000);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [me.user.id]);

  const toggleSlim = () => {
    setSlim(!slim);
    try {
      localStorage.setItem("hanger-side", slim ? "wide" : "slim");
    } catch {
      /* this visit only */
    }
  };

  // Ctrl+K / Cmd+K from anywhere; "/" when not typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName));
      if ((event.key === "k" || event.key === "K") && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setSearch((open) => !open);
      } else if (event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Leaving a page closes the phone's "More" sheet.
  useEffect(() => setMore(false), [current]);
  useEffect(() => {
    const main = document.querySelector("main");
    if (!main) return;
    let frame = 0;
    const label = () => {
      frame = 0;
      for (const table of main.querySelectorAll<HTMLTableElement>("table.table")) {
        const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent?.trim() || "");
        if (!heads.length) continue;
        for (const row of table.querySelectorAll("tbody tr")) {
          [...row.children].forEach((cell, index) => {
            const name = heads[index] || "";
            if (cell.getAttribute("data-label") !== name) cell.setAttribute("data-label", name);
          });
        }
      }
    };
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(label);
    });
    observer.observe(main, { childList: true, subtree: true });
    label();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const tabIds = [...TAB_ORDER.filter((id) => links.some((link) => link.id === id)), ...links.map((link) => link.id)].filter((id, index, all) => all.indexOf(id) === index && id !== "account").slice(0, 4);
  const tabs = tabIds.map((id) => links.find((link) => link.id === id)!);
  const moreOn = !tabIds.includes(current);
  const groups = GROUPS.map((group) => ({ group, items: links.filter((link) => link.group === group) })).filter((entry) => entry.items.length);
  const themeWords = THEME_WORDS[theme];

  return (
    <div className={`app${slim ? " slim" : ""}`}>
      <aside className="side" aria-label="Main">
        <div className="side-brand">
          <span className="mark" aria-hidden="true">
            <Icon name="hanger" size={18} />
          </span>
          <span className="side-name">
            <strong>{shopName || "The shop"}</strong>
            <small>Staff</small>
          </span>
          <button className="icon-btn side-toggle" onClick={toggleSlim} aria-label={slim ? "Widen the side bar" : "Narrow the side bar"} title={slim ? "Widen" : "Narrow"}>
            <Icon name="panel" size={17} />
          </button>
        </div>
        <button className="side-search" onClick={() => setSearch(true)} title="Search (Ctrl K)">
          <Icon name="search" size={16} />
          <span className="label">Search or jump to</span>
          <kbd>Ctrl K</kbd>
        </button>
        <nav className="side-nav">
          {groups.map(({ group, items }) => (
            <div className="side-group" key={group}>
              <div className="side-label">{group}</div>
              {items.map((link) => (
                <a key={link.id} href={`#${link.id}`} className={`side-link${current === link.id ? " on" : ""}`} aria-current={current === link.id ? "page" : undefined} title={slim ? link.label : undefined}>
                  <Icon name={link.icon} />
                  <span className="label">{link.label}</span>
                  <Count n={counts[link.id]} />
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          {installable && !isInstalled() && (
            <button className="side-link install" onClick={() => void promptInstall()} title={slim ? "Install the app" : undefined}>
              <Icon name="plus" />
              <span className="label">Install the app</span>
            </button>
          )}
          <button className="side-link" onClick={cycle} title={slim ? themeWords.label : undefined}>
            <Icon name={themeWords.icon} />
            <span className="label">{themeWords.label}</span>
          </button>
          <a href="#account" className={`me-card${current === "account" ? " on" : ""}`} title={slim ? `${me.user.name} · My account` : undefined}>
            <span className="avatar">{initials(me.user.name)}</span>
            <span className="label">
              <strong>{me.user.name}</strong>
              <small>{roleLabel[me.user.role]}</small>
            </span>
          </a>
          <button className="icon-btn sign-out" onClick={onSignOut} aria-label="Sign out" title="Sign out">
            <Icon name="logout" size={17} />
          </button>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <a className="top-mark" href="#today" aria-label="Today">
            <Icon name="hanger" size={18} />
          </a>
          <div className="crumbs">
            {here && <span className="crumb-group">{here.group}</span>}
            <span className="crumb-page">{here?.label || ""}</span>
          </div>
          <span className={`live-dot${live ? "" : " down"}`} title={live ? "Live: new orders and chats appear by themselves" : "Reconnecting…"}>
            <i />
            <span>{live ? "Live" : "Offline"}</span>
          </span>
          <button className="top-search" onClick={() => setSearch(true)} aria-label="Search">
            <Icon name="search" size={16} />
            <span className="label">Search</span>
            <kbd>Ctrl K</kbd>
          </button>
          {can(me, "orders:write") && current !== "counter" && (
            <a className="btn primary top-sale" href="#counter">
              <Icon name="plus" size={16} />
              <span>New sale</span>
            </a>
          )}
          <a className="top-avatar avatar" href="#account" aria-label="My account">
            {initials(me.user.name)}
          </a>
          <LoadingBar />
        </header>
        <main className={`main${fullHeight ? " full" : ""}`}>
          <div className={`route${fullHeight ? " full" : ""}`} key={current}>
            {children}
          </div>
        </main>
        <nav className="tabbar" aria-label="Main">
          {tabs.map((link) => (
            <a key={link.id} href={`#${link.id}`} className={current === link.id && !more ? "on" : ""} aria-current={current === link.id ? "page" : undefined}>
              <span className="tab-icon">
                <Icon name={link.icon} size={21} />
                <Count n={counts[link.id]} />
              </span>
              <span>{link.id === "inbox" ? "Chats" : link.label.replace("Photo studio", "Studio")}</span>
            </a>
          ))}
          <button className={more || moreOn ? "on" : ""} onClick={() => setMore(!more)} aria-expanded={more}>
            <span className="tab-icon">
              <Icon name="more" size={21} />
            </span>
            <span>More</span>
          </button>
        </nav>
      </div>

      {more && (
        <div className="sheet-backdrop" onClick={() => setMore(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Everything else" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-grip" aria-hidden="true" />
            {groups.map(({ group, items }) => {
              const rest = items.filter((link) => !tabIds.includes(link.id));
              if (!rest.length) return null;
              return (
                <div key={group} className="sheet-group">
                  <div className="side-label">{group}</div>
                  <div className="sheet-grid">
                    {rest.map((link) => (
                      <a key={link.id} href={`#${link.id}`} className={`sheet-tile${current === link.id ? " on" : ""}`} onClick={() => setMore(false)}>
                        <span className="tile-icon">
                          <Icon name={link.icon} size={20} />
                        </span>
                        <span>{link.label}</span>
                        <Count n={counts[link.id]} />
                      </a>
                    ))}
                  </div>
                </div>
              );
            })}
            {installable && !isInstalled() && (
              <button className="btn primary sheet-install" onClick={() => void promptInstall()}>
                <Icon name="plus" size={16} /> Install the app on this phone
              </button>
            )}
            <div className="sheet-foot">
              <a href="#account" className="me-card" onClick={() => setMore(false)}>
                <span className="avatar">{initials(me.user.name)}</span>
                <span className="label">
                  <strong>{me.user.name}</strong>
                  <small>{roleLabel[me.user.role]}</small>
                </span>
              </a>
              <button className="icon-btn" onClick={cycle} aria-label={themeWords.label} title={themeWords.label}>
                <Icon name={themeWords.icon} size={18} />
              </button>
              <button className="icon-btn" onClick={onSignOut} aria-label="Sign out" title="Sign out">
                <Icon name="logout" size={18} />
              </button>
            </div>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="toasts" role="status" aria-live="polite">
          {toasts.map((toast) => (
            <a key={toast.id} className="toast" href={toast.url ? new URL(toast.url, window.location.origin).hash || "#today" : "#today"} onClick={() => setToasts((list) => list.filter((item) => item.id !== toast.id))}>
              <span className="tile-icon">
                <Icon name={toast.url.includes("orders") ? "orders" : toast.url.includes("instagram") ? "instagram" : "chats"} size={17} />
              </span>
              <span className="toast-text">
                <strong>{toast.title}</strong>
                {toast.body && <small>{toast.body}</small>}
              </span>
            </a>
          ))}
        </div>
      )}

      {search && <Palette me={me} links={links} onClose={() => setSearch(false)} onTheme={cycle} onSignOut={onSignOut} />}
      <ConfirmHost />
    </div>
  );
}
