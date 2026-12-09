import { useEffect, useMemo, useRef, useState } from "react";
import { api, can, type Conversation, type Me } from "./api";
import { rupees } from "./format";
import { Icon } from "./icons";
import type { NavLink } from "./Shell";
import type { Order } from "./types";

// Search from anywhere (Ctrl+K): jump to a screen, start a common job, or find an order or a chat
// by number, name or phone.

interface Item {
  key: string;
  section: string;
  label: string;
  hint?: string;
  icon: string;
  href?: string;
  run?: () => void;
  words?: string;
}

const KEYWORDS: Record<string, string> = {
  today: "home dashboard sales summary",
  inbox: "whatsapp messages chats",
  counter: "pos bill sale scan barcode",
  orders: "cod pack ship courier",
  trial: "fitting try",
  catalogue: "pieces products styles prices",
  studio: "photos models ai images",
  stock: "inventory receive count transfer",
  buying: "purchase supplier po",
  reports: "gst sales numbers",
  broadcasts: "campaign offers bulk",
  templates: "whatsapp messages approved",
  settings: "shop website hero ring delivery",
  team: "staff users roles",
  account: "password profile two-step",
};

function matches(item: Item, q: string) {
  const text = `${item.label} ${item.hint || ""} ${item.words || ""}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
}

export function Palette({ me, links, onClose, onTheme, onSignOut }: { me: Me; links: NavLink[]; onClose: () => void; onTheme: () => void; onSignOut: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<Item[]>([]);
  const [looking, setLooking] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  const fixed = useMemo<Item[]>(() => {
    const go: Item[] = links.map((link) => ({ key: `go-${link.id}`, section: "Go to", label: link.label, hint: link.group, icon: link.icon, href: `#${link.id}`, words: KEYWORDS[link.id] }));
    const has = (id: string) => links.some((link) => link.id === id);
    const jobs: Item[] = [];
    if (has("counter")) jobs.push({ key: "do-sale", section: "Do", label: "New counter sale", icon: "counter", href: "#counter", words: "bill pos" });
    if (has("orders")) jobs.push({ key: "do-cod", section: "Do", label: "COD orders to confirm", icon: "phone", href: "#orders/list/awaiting_confirmation" });
    if (has("orders")) jobs.push({ key: "do-pack", section: "Do", label: "Orders to pack", icon: "orders", href: "#orders/list/confirmed" });
    if (has("stock") && can(me, "stock:write")) jobs.push({ key: "do-receive", section: "Do", label: "Receive stock", icon: "stock", href: "#stock", words: "inward" });
    if (has("catalogue")) jobs.push({ key: "do-low", section: "Do", label: "Sizes down to the last piece", icon: "alert", href: "#catalogue/low", words: "low stock" });
    if (has("inbox")) jobs.push({ key: "do-unread", section: "Do", label: "Unread chats", icon: "chats", href: "#inbox", words: "whatsapp" });
    jobs.push({ key: "do-theme", section: "Do", label: "Switch light / dark", icon: "moon", run: onTheme, words: "theme night" });
    jobs.push({ key: "do-out", section: "Do", label: "Sign out", icon: "logout", run: onSignOut, words: "log out" });
    return [...jobs, ...go];
  }, [links, me, onTheme, onSignOut]);

  // Orders and chats from the server once two letters (or a number) are typed.
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) {
      setFound([]);
      setLooking(false);
      return;
    }
    let live = true;
    setLooking(true);
    const timer = window.setTimeout(async () => {
      const [orders, chats] = await Promise.all([
        can(me, "orders:read") ? api<{ prefix: string; orders: Order[] }>(`/api/orders?q=${encodeURIComponent(text)}`).catch(() => null) : null,
        can(me, "inbox:read") ? api<{ data: Conversation[] }>(`/api/conversations?q=${encodeURIComponent(text)}&limit=5`).catch(() => null) : null,
      ]);
      if (!live) return;
      const items: Item[] = [];
      for (const order of (orders?.orders || []).slice(0, 5))
        items.push({ key: `o-${order._id}`, section: "Orders", label: `${orders!.prefix}-${order.number} · ${order.customer.name || order.shipTo.name || "Walk-in"}`, hint: rupees(order.totals.totalPaise), icon: "orders", href: `#orders/${order._id}` });
      for (const chat of chats?.data || [])
        items.push({ key: `c-${chat.id}`, section: "Chats", label: chat.contact?.name || `+${chat.contact?.waId || ""}`, hint: chat.lastMessage?.text?.slice(0, 60) || "", icon: "chats", href: `#inbox/${chat.id}` });
      setFound(items);
      setLooking(false);
    }, 220);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [q, me]);

  const shown = useMemo(() => {
    const text = q.trim();
    const local = text ? fixed.filter((item) => matches(item, text)) : fixed.filter((item) => item.section === "Do").slice(0, 6).concat(fixed.filter((item) => item.section === "Go to"));
    return [...local, ...found];
  }, [q, fixed, found]);

  useEffect(() => setActive(0), [q, found.length]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    if (item.run) item.run();
    else if (item.href) window.location.hash = item.href;
  };

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(shown.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(shown[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  let lastSection = "";
  return (
    <div className="palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search">
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input autoFocus value={q} onChange={(event) => setQ(event.target.value)} onKeyDown={onKey} placeholder="Search screens, orders, chats…" aria-label="Search" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={shown[active] ? `pi-${active}` : undefined} />
          {looking && <span className="spinner" aria-hidden="true" />}
          <kbd onClick={onClose}>Esc</kbd>
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {shown.map((item, index) => {
            const head = item.section !== lastSection ? item.section : "";
            lastSection = item.section;
            return (
              <div key={item.key}>
                {head && <div className="palette-section">{head}</div>}
                <button id={`pi-${index}`} data-i={index} role="option" aria-selected={index === active} className={`palette-item${index === active ? " on" : ""}`} onMouseMove={() => setActive(index)} onClick={() => choose(item)}>
                  <span className="tile-icon">
                    <Icon name={item.icon} size={17} />
                  </span>
                  <span className="palette-text">
                    <span>{item.label}</span>
                    {item.hint && <small>{item.hint}</small>}
                  </span>
                  {index === active && <Icon name="enter" size={15} className="palette-enter" />}
                </button>
              </div>
            );
          })}
          {!shown.length && !looking && <div className="palette-empty">Nothing found for “{q}”.</div>}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
