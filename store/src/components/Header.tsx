"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useBag } from "@/lib/bag";
import { titleCase } from "@/lib/format";

export interface MenuCategory {
  key: string;
  count: number;
}

export interface MenuInfo {
  whatsapp?: string;
  address?: string;
  storeHours?: string;
}

/**
 * sale: something is marked down (the Sale link shows only then). categories: every category with
 * pieces in stock and how many, most first: the desktop bar shows the first three, the phone menu all.
 */
export function Header({ brand, tagline, sale = false, categories = [], info = {} }: { brand: string; tagline: string; sale?: boolean; categories?: MenuCategory[]; info?: MenuInfo }) {
  const shopLink = (key: string) => `/shop?category=${encodeURIComponent(key)}`;
  const desktop = [
    { href: "/shop?sort=new", label: "New in" },
    { href: "/shop", label: "Shop all" },
    ...categories.slice(0, 3).map((category) => ({ href: shopLink(category.key), label: titleCase(category.key) })),
    { href: "/fitting-room", label: "Fitting room" },
    ...(sale ? [{ href: "/shop?sale=1", label: "Sale" }] : []),
  ];
  const { count, ready } = useBag();
  const [menu, setMenu] = useState(false);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    setMenu(false);
    setSearching(false);
  }, [path]);
  // While the phone menu is open the page behind it does not scroll, and Escape closes it.
  useEffect(() => {
    if (!menu) return;
    const root = document.documentElement;
    // The sheet starts just under the header, wherever the header is (the strip above it may have scrolled away).
    const head = document.querySelector("header.site");
    if (head) root.style.setProperty("--head-bottom", `${Math.round(head.getBoundingClientRect().bottom)}px`);
    root.classList.add("menu-open");
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setMenu(false);
    window.addEventListener("keydown", onKey);
    return () => {
      root.classList.remove("menu-open");
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);
  const [first, ...rest] = brand.split(" ");
  const wa = (info.whatsapp || "").replace(/\D/g, "");
  const total = categories.reduce((sum, category) => sum + category.count, 0);

  return (
    <header className="site">
      <div className="wrap head-row">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button className="icon-btn menu-btn" aria-label={menu ? "Close the menu" : "Menu"} aria-expanded={menu} aria-controls="phone-menu" onClick={() => (setSearching(false), setMenu(!menu))}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d={menu ? "M6 6l12 12M18 6L6 18" : "M4 7h16M4 12h16M4 17h16"} />
            </svg>
          </button>
          <nav className="nav" aria-label="Main">
            {desktop.map((item) => (
              <Link key={item.href} href={item.href}>
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
        <Link className="logo" href="/" aria-label={`${brand} home`}>
          <div className="logo-word">
            {rest.length ? (
              <>
                {first} <em>{rest.join(" ")}</em>
              </>
            ) : (
              brand
            )}
            <small>{tagline}</small>
          </div>
        </Link>
        <div className="head-tools">
          <button className="icon-btn" aria-label="Search" onClick={() => (setMenu(false), setSearching(!searching))}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
          </button>
          <Link className="icon-btn" href="/account" aria-label="Your account">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
            </svg>
          </Link>
          <Link className="icon-btn" href="/bag" aria-label={`Bag, ${count} piece${count === 1 ? "" : "s"}`}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 8h14l-1 13H6L5 8z" />
              <path d="M9 8V6a3 3 0 016 0v2" />
            </svg>
            {ready && count > 0 && <span className="bag-count">{count}</span>}
          </Link>
        </div>
      </div>
      {searching && (
        <div className="search-bar">
          <form
            className="wrap"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`);
            }}
          >
            <label className="visually-hidden" htmlFor="site-search">
              Search the collection
            </label>
            <input id="site-search" className="input" type="search" enterKeyHint="search" autoFocus value={q} onChange={(event) => setQ(event.target.value)} placeholder="Try: black dress, co-ord, party" />
            <button className="btn dark">Search</button>
          </form>
        </div>
      )}
      {menu && (
        <nav id="phone-menu" className="phone-menu" aria-label="Main">
          <div className="wrap phone-menu-inner">
            <div className="pm-group">
              <Link className="pm-row big" href="/shop?sort=new">
                New in <span aria-hidden="true">→</span>
              </Link>
              <Link className="pm-row big" href="/shop">
                Shop all <b>{total || ""}</b>
              </Link>
              {categories.map((category) => (
                <Link key={category.key} className="pm-row big" href={shopLink(category.key)}>
                  {titleCase(category.key)} <b>{category.count}</b>
                </Link>
              ))}
              {sale && (
                <Link className="pm-row big sale" href="/shop?sale=1">
                  Sale <span aria-hidden="true">→</span>
                </Link>
              )}
            </div>
            <div className="pm-group">
              <Link className="pm-row" href="/fitting-room">
                Fitting room
              </Link>
              <Link className="pm-row" href="/account">
                Your account, orders and points
              </Link>
              <Link className="pm-row" href="/size-guide">
                Size guide
              </Link>
              <Link className="pm-row" href="/contact">
                Contact us
              </Link>
            </div>
            <div className="pm-foot">
              {wa && (
                <a className="btn wine block" href={`https://wa.me/${wa}?text=${encodeURIComponent(`Hi ${brand}!`)}`} target="_blank" rel="noopener">
                  Chat on WhatsApp
                </a>
              )}
              {info.address && (
                <p className="small muted">
                  {info.address}
                  {info.storeHours ? (
                    <>
                      <br />
                      <b>Open</b> {info.storeHours}
                    </>
                  ) : null}
                </p>
              )}
            </div>
          </div>
        </nav>
      )}
    </header>
  );
}
