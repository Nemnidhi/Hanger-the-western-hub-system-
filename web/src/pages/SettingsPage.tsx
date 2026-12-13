import { useEffect, useRef, useState, type ReactNode } from "react";
import { LoyaltyForm } from "./Customers";
import { BuyingForm } from "./Buying";
import { BriefForm } from "./Brief";
import { forgetSavedReplies } from "./ChatTools";
import { DEFAULT_LOOK, TAG_SIZES, type TagLook } from "../tags";
import { TagPreview } from "./Tags";
import { api, can, type Me } from "../api";
import { phone } from "../format";
import { askConfirm, Dialog, Notice, leaveGuard, toPaise, useLoad, useRun } from "../ui";
import type { Location, PickPart, PickSettings, Settings, Supplier } from "../types";

type TabId = "shop" | "website" | "chats" | "products" | "customers";
const TABS: { id: TabId; label: string }[] = [
  { id: "shop", label: "Shop" },
  { id: "website", label: "Website" },
  { id: "chats", label: "Chats" },
  { id: "products", label: "Products" },
  { id: "customers", label: "Customers" },
];

type SettingsData = { settings: Settings; paymentsReady: boolean; courierReady: boolean };
type Ctx = SettingsData & { me: Me; canWrite: boolean; onSaved: () => void; locations: ReturnType<typeof useLoad<{ locations: Location[] }>> };
type SectionDef = { id: string; tab: TabId; title: string; words: string; summary: (c: Ctx) => string; body: (c: Ctx) => ReactNode };

const onOff = (value: boolean | undefined) => (value ? "On" : "Off");
const rs = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;
const hhmm = (hour: number, minute = 0) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");

/** Every settings section: its tab, a one-line summary of what is saved, and words "Find a setting" matches. */
const SECTIONS: SectionDef[] = [
  {
    id: "business",
    tab: "shop",
    title: "Business and GST",
    words: "brand name city what you sell website colour about legal name invoices gstin gst registered address order number prefix hsn",
    summary: ({ settings: s }) => join(s.brandName, s.gstin ? `GSTIN ${s.gstin}` : "GSTIN not set", `order numbers ${s.orderPrefix || "ORD"}-…`),
    body: (c) => <BusinessForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "cod",
    tab: "shop",
    title: "Cash on delivery",
    words: "cod cash on delivery risk score band prepaid only confirm medium risk limit",
    summary: ({ settings: s }) => ((s.cod?.enabled ?? true) ? join("On", s.cod?.maxOrderPaise ? `none above ${rs(s.cod.maxOrderPaise)}` : "no limit", `ships at once below ${s.cod?.lowBelow ?? 0.35}`) : "Off: customers pay online"),
    body: (c) => <CodForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "payments",
    tab: "shop",
    title: "WhatsApp and payments",
    words: "razorpay online payment upi card window minutes order update template whatsapp meta online orders ship from location refund refunds cash back store staff limit",
    summary: ({ settings: s, paymentsReady }) => join(`Razorpay ${paymentsReady ? "connected" : "not connected"}`, `pay within ${s.paymentHoldMinutes || 10} min`, `store refunds up to ${rs(s.refunds?.staffLimitPaise ?? 200000)}`),
    body: (c) => <PaymentsForm settings={c.settings} paymentsReady={c.paymentsReady} locations={c.locations.data?.locations || []} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "charges",
    tab: "shop",
    title: "Delivery and charges",
    words: "delivery charge shipping charge free delivery above order value cod charge cash on delivery fee refund transaction charge gateway razorpay deduction cancel",
    summary: ({ settings: s }) =>
      join(
        s.delivery?.chargePaise ? `delivery ${rs(s.delivery.chargePaise)}${s.delivery.freeAbovePaise ? `, free above ${rs(s.delivery.freeAbovePaise)}` : ""}` : "free delivery",
        s.cod?.feePaise ? `COD charge ${rs(s.cod.feePaise)}` : "no COD charge",
        s.refunds?.feePct ? `refunds keep ${s.refunds.feePct}%` : "refunds in full",
      ),
    body: (c) => <ChargesForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "locations",
    tab: "shop",
    title: "Locations",
    words: "store stock room warehouse branch invoice series prefix address pincode",
    summary: ({ locations }) => {
      const list = locations.data?.locations || [];
      return list.length ? `${list.length} · ${list.map((row) => row.name).join(", ")}` : "None yet";
    },
    body: (c) => <Locations canWrite={c.canWrite} onlineCode={c.settings.onlineLocationCode || ""} list={c.locations} />,
  },
  {
    id: "suppliers",
    tab: "shop",
    title: "Suppliers",
    words: "supplier vendor buy purchase whatsapp",
    summary: () => "Who you buy from, for the buying desk and receiving stock",
    body: (c) => <Suppliers canWrite={can(c.me, "catalog:write")} />,
  },
  {
    id: "eway",
    tab: "shop",
    title: "E-way bills",
    words: "eway e-way bill delivery challan stock transfer distance km",
    summary: ({ settings: s }) => join(`From ${rs(s.eway?.thresholdPaise ?? 50_000_00)}`, `usual distance ${s.eway?.defaultDistanceKm ?? 0} km`),
    body: (c) => <EwayForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "website",
    tab: "website",
    title: "Website and contact",
    words: "customer care email phone whatsapp number upi id qr instagram handle grievance officer store opening hours rail mood cards lead delivery promise returns exchange policy sign-in login code template",
    summary: ({ settings: s }) => join(s.shop?.supportPhone || "care phone missing", s.shop?.storeHours ? `hours ${s.shop.storeHours}` : "store hours not set", s.shop?.upiId ? "UPI ID set" : "no UPI ID"),
    body: (c) => <WebsiteForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "google",
    tab: "website",
    title: "Google Analytics and Search Console",
    words: "google analytics ga4 measurement id search console verification seo tag cookies consent banner",
    summary: ({ settings: s }) => join(s.shop?.ga4Id ? `Analytics ${s.shop.ga4Id}` : "Analytics not set up", s.shop?.searchConsole ? "Search Console tag set" : "no Search Console tag"),
    body: (c) => <GoogleForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "rail",
    tab: "website",
    title: "Home page rail",
    words: "home page rail hangers pieces hang colours one per design order pick",
    summary: ({ settings: s }) => (s.shop?.railPieces?.length ? `${s.shop.railPieces.length} pieces picked, only these hang` : "None picked: every design that can hang, newest first"),
    body: (c) => <RailPicksForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "ring",
    tab: "website",
    title: "Home page ring",
    words: "home page ring models turning hero top first screen",
    summary: ({ settings: s }) => (s.shop?.heroRing?.length ? `${s.shop.heroRing.length} pieces picked` : "None picked: the 8 newest turn"),
    body: (c) => <HeroRingForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "shipping",
    tab: "website",
    title: "Shipping",
    words: "shiprocket courier pickup address parcel weight box size dimensions delivery",
    summary: ({ settings: s, courierReady }) => {
      const p = s.shipping;
      return join(courierReady ? "Shiprocket connected" : "couriers typed by hand", `pickup: ${p?.pickupLocation || "not chosen"}`, p && `${p.lengthCm}x${p.breadthCm}x${p.heightCm} cm, ${p.weightGrams} g`);
    },
    body: (c) => <ShippingForm settings={c.settings} courierReady={c.courierReady} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "replies",
    tab: "chats",
    title: "Automatic replies",
    words: "auto reply bot assistant welcome hi store hours quiet pause handover rules keywords answers whatsapp instagram",
    summary: ({ settings: s }) => join(`WhatsApp ${onOff(s.replies?.whatsapp)}`, `Instagram ${onOff(s.replies?.instagram)}`, `${s.replies?.rules?.length || 0} word rules`),
    body: (c) => <RepliesForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "saved-replies",
    tab: "chats",
    title: "Saved replies",
    words: "saved replies quick answers canned templates staff chat one tap whatsapp instagram",
    summary: ({ settings: s }) => `${s.savedReplies?.length || 0} replies staff can tap in a chat`,
    body: (c) => <SavedRepliesForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "stylist",
    tab: "chats",
    title: "WhatsApp stylist (AI)",
    words: "ai stylist gemini whatsapp answer questions notes",
    summary: ({ settings: s }) => (s.stylist?.enabled ? join("On", `up to ${s.stylist.dailyLimit} replies a chat a day`) : "Off"),
    body: (c) => <StylistForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "instagram",
    tab: "chats",
    title: "Instagram",
    words: "instagram comments private reply public reply human agent 7 days screenshot photo match reel ai reminder nudge 24 hour window",
    summary: ({ settings: s }) => join(`comment replies ${onOff(s.instagram?.commentReplies)}`, `screenshot matching ${onOff(s.instagram?.matchScreenshots)}`, `reminder ${onOff(s.instagram?.nudge ?? true)}`),
    body: (c) => <InstagramForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "broadcasts",
    tab: "chats",
    title: "WhatsApp broadcasts",
    words: "broadcast offer campaign marketing daily limit hours send",
    summary: ({ settings: s }) => {
      const b = s.broadcasts;
      return join(`one offer every ${b?.minGapDays ?? 3} days`, `up to ${b?.dailyLimit ?? 1000} a day`, `${hhmm(b?.sendFromHour ?? 10)}-${hhmm(b?.sendUntilHour ?? 20)}`);
    },
    body: (c) => <BroadcastsForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "picks",
    tab: "chats",
    title: "Outfit picks",
    words: "outfit picks trial room score weights recommend suggestions automatic whatsapp template new slow",
    summary: ({ settings: s }) => join(`automatic picks ${onOff(s.picks?.autoSend)}`, `new for ${s.picks?.newDays ?? 14} days`, `slow after ${s.picks?.slowDays ?? 45}`),
    body: (c) => <PicksForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "studio",
    tab: "products",
    title: "Photo studio",
    words: "photo studio backdrop colour voice write-up hashtags model gemini photoroom monthly limit spend styling guide shoes sneakers heels outfit",
    summary: ({ settings: s }) => join(`model photos by ${s.studio?.modelEngine === "photoroom" ? "Photoroom" : "Gemini"}`, s.studio?.monthlyLimit ? `up to ₹${s.studio.monthlyLimit.toLocaleString("en-IN")} a month` : "no monthly limit"),
    body: (c) => <StudioForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "tags",
    tab: "products",
    title: "Price tags",
    words: "price tag label printer barcode qr size",
    summary: ({ settings: s }) => {
      const look = { ...DEFAULT_LOOK, ...(s.tags || {}) };
      return join(`${look.widthMm} x ${look.heightMm} mm`, look.showName ? "with the piece's name" : "no name");
    },
    body: (c) => <TagsForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "buying",
    tab: "products",
    title: "Buying desk",
    words: "buying reorder cover lead days markup trial calendar season festival",
    summary: ({ settings: s }) => join(`stock for ${s.buying?.coverDays ?? 45} days`, `supplier takes ${s.buying?.leadDays ?? 14} days`, `${s.buying?.calendar?.length || 0} dates in the calendar`),
    body: (c) => <BuyingForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "members",
    tab: "customers",
    title: "Members' circle",
    words: "loyalty points members circle referral friend tiers reward redeem",
    summary: ({ settings: s }) => ((s.loyalty?.enabled ?? true) ? join("On", `1 point per ₹${s.loyalty?.rupeesPerPoint ?? 100}`, `${s.loyalty?.tiers?.length || 0} tiers`) : "Off"),
    body: (c) => <LoyaltyForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "brief",
    tab: "customers",
    title: "Morning brief",
    words: "morning brief daily summary whatsapp report owner",
    summary: ({ settings: s }) => (s.brief?.enabled ? join(`On at ${hhmm(s.brief.hour, s.brief.minute)}`, `to ${s.brief.phones.length} number${s.brief.phones.length === 1 ? "" : "s"}`) : "Off"),
    body: (c) => <BriefForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
  {
    id: "ads",
    tab: "customers",
    title: "Meta ads",
    words: "meta ads facebook pixel conversions api purchases",
    summary: ({ settings: s }) => ((s.ads?.sendPurchases ?? true) ? `Confirmed orders go to Meta (${(s.ads?.channels || ["website", "whatsapp", "store"]).join(", ")})` : "Off"),
    body: (c) => <AdsForm settings={c.settings} canWrite={c.canWrite} onSaved={c.onSaved} />,
  },
];
const sectionById = (id: string | null) => SECTIONS.find((section) => section.id === id);

/** The section named in the address (#settings/cod), if any. */
function sectionFromHash(): string | null {
  const [first, second] = window.location.hash.replace(/^#\/?/, "").split("/");
  return first === "settings" && sectionById(second || "") ? second : null;
}

/** What the inputs of an open section hold now; compared with what they held before staff touched them. */
function snapshot(root: HTMLElement): string {
  return [...root.querySelectorAll<HTMLElement>("input, select, textarea, [aria-pressed], [data-watch]")]
    .filter((field) => !(field instanceof HTMLInputElement && field.type === "search"))
    .map((field) => {
      if (field instanceof HTMLInputElement) return field.type === "checkbox" || field.type === "radio" ? String(field.checked) : field.value;
      if (field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) return field.value;
      return `${field.getAttribute("aria-pressed") ?? ""}${field.hasAttribute("data-watch") ? field.textContent : ""}`;
    })
    .join("\u0001");
}

// The owner's settings, in five tabs of closed rows; one row opens at a time.
export function SettingsPage({ me }: { me: Me }) {
  const loaded = useLoad<SettingsData>("/api/settings");
  const locations = useLoad<{ locations: Location[] }>("/api/locations");
  const canWrite = can(me, "settings:write");
  const [open, setOpen] = useState<string | null>(sectionFromHash);
  const [tab, setTab] = useState<TabId>(() => sectionById(sectionFromHash())?.tab || "shop");
  const [query, setQuery] = useState("");
  const isDirty = useRef<() => boolean>(() => false);
  const openRef = useRef(open);
  openRef.current = open;

  const mayLeave = async () => {
    if (!isDirty.current()) return true;
    const ok = await askConfirm(`Your changes in "${sectionById(openRef.current)?.title}" are not saved yet.`, { title: "Leave without saving?", confirm: "Leave them", danger: true });
    if (ok) isDirty.current = () => false;
    return ok;
  };
  const show = async (id: string | null) => {
    if (id === open) return;
    if (open && !(await mayLeave())) return;
    setOpen(id);
    const section = sectionById(id);
    if (section) setTab(section.tab);
  };
  const chooseTab = async (next: TabId) => {
    if (open && sectionById(open)?.tab !== next) {
      if (!(await mayLeave())) return;
      setOpen(null);
    }
    setQuery("");
    setTab(next);
  };

  // The open section is part of the address, so a link can open it (#settings/website).
  useEffect(() => {
    const want = `#settings${open ? `/${open}` : ""}`;
    if (window.location.hash !== want) window.history.replaceState(null, "", want);
    if (open) requestAnimationFrame(() => document.getElementById(`set-${open}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [open]);

  // Leaving with unsaved changes asks first: another page of the app or a link to another section
  // (the app asks leaveGuard before it switches page; staying puts the address back), or closing the tab.
  useEffect(() => {
    const target = () => {
      const [first] = window.location.hash.replace(/^#\/?/, "").split("/");
      return first === "settings" ? sectionFromHash() : undefined;
    };
    leaveGuard.current = () => {
      if (target() === openRef.current || !isDirty.current()) return true;
      // Stay for now, ask, and go where staff were going only after "Leave them".
      const wanted = window.location.hash;
      window.history.replaceState(null, "", `#settings${openRef.current ? `/${openRef.current}` : ""}`);
      void mayLeave().then((ok) => {
        if (ok) window.location.hash = wanted;
      });
      return false;
    };
    const onHash = () => {
      const next = target();
      if (next === undefined || next === openRef.current) return;
      setOpen(next);
      const section = sectionById(next);
      if (section) setTab(section.tab);
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (isDirty.current()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      leaveGuard.current = null;
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const ctx: Ctx | null = loaded.data ? { ...loaded.data, me, canWrite, onSaved: loaded.reload, locations } : null;
  const matches = (section: SectionDef) => {
    const text = `${section.title} ${ctx ? section.summary(ctx) : ""} ${section.words}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const found = words.length ? SECTIONS.filter(matches) : [];
  const rows = words.length ? SECTIONS.filter((section) => matches(section) || section.id === open) : SECTIONS.filter((section) => section.tab === tab);

  return (
    <div className="page settings">
      <h1>Settings</h1>
      <Notice>{loaded.error}</Notice>
      <div className="set-tools">
        <div className="set-tabs" role="tablist" aria-label="Settings">
          {TABS.map((row) => (
            <button key={row.id} type="button" role="tab" aria-selected={!words.length && tab === row.id} className={!words.length && tab === row.id ? "on" : ""} onClick={() => chooseTab(row.id)}>
              {row.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="input set-find"
          aria-label="Find a setting"
          placeholder="Find a setting: UPI, COD, store hours…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && found.length === 1) {
              void show(found[0].id);
              setQuery("");
            }
          }}
        />
      </div>
      {words.length > 0 && found.length === 0 && <p className="muted">Nothing matches "{query}". Try another word, like GST, Instagram or tags.</p>}
      {ctx && (
        <div className="set-list">
          {rows.map((section) => (
            <SettingsRow
              key={section.id}
              section={section}
              ctx={ctx}
              open={open === section.id}
              showTab={words.length > 0}
              version={loaded.data}
              isDirty={isDirty}
              onToggle={() => {
                void show(open === section.id ? null : section.id);
                if (words.length) setQuery("");
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SettingsRow({ section, ctx, open, showTab, version, isDirty, onToggle }: { section: SectionDef; ctx: Ctx; open: boolean; showTab: boolean; version: unknown; isDirty: React.MutableRefObject<() => boolean>; onToggle: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  const before = useRef<string | null>(null);
  // A save reloads the settings: what is on screen now is what is saved.
  useEffect(() => {
    before.current = null;
  }, [version]);
  useEffect(() => {
    if (!open) return;
    before.current = null;
    isDirty.current = () => before.current !== null && !!body.current && snapshot(body.current) !== before.current;
    return () => {
      isDirty.current = () => false;
    };
  }, [open, isDirty]);
  // The "before" picture is taken the moment staff first touch the section (after its own data has loaded).
  const touch = () => {
    if (before.current === null && body.current) before.current = snapshot(body.current);
  };
  return (
    <section className={`set-row${open ? " open" : ""}`} id={`set-${section.id}`}>
      <button type="button" className="set-head" aria-expanded={open} onClick={onToggle}>
        <span className="set-title">
          {section.title}
          {showTab && <small className="set-tab">{TABS.find((row) => row.id === section.tab)?.label}</small>}
        </span>
        <span className="set-sum">{section.summary(ctx)}</span>
      </button>
      {open && (
        <div className="set-body" ref={body} onFocusCapture={touch} onPointerDownCapture={touch} onKeyDownCapture={touch}>
          {section.body(ctx)}
        </div>
      )}
    </section>
  );
}

/** Brand and GST details for invoices and the website. */
function BusinessForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const [form, setForm] = useState(() => toForm(settings));
  useEffect(() => setForm(toForm(settings)), [settings]);
  const set = (key: keyof ReturnType<typeof toForm>) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [key]: event.target.value });
  const save = () =>
    run(async () => {
      await api("/api/settings", {
        method: "PATCH",
        body: {
          brandName: form.brandName.trim(),
          brand: { city: form.city.trim(), line: form.line.trim() || "Fashion", about: form.about.trim(), colour: form.colour.trim().replace(/^#/, "") },
          legalName: form.legalName.trim(),
          ...(form.gstin.trim() ? { gstin: form.gstin.trim().toUpperCase() } : {}),
          registeredAddress: form.registeredAddress.trim(),
          orderPrefix: form.orderPrefix.trim().toUpperCase(),
          defaultHsn: form.defaultHsn.trim(),
        },
      });
      setSaved("Saved.");
      onSaved();
    });

  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Business and GST</h2>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="brand">Brand name</label>
            <input id="brand" className="input" value={form.brandName} onChange={set("brandName")} />
          </div>
          <div className="field">
            <label htmlFor="brand-city">City</label>
            <input id="brand-city" className="input" maxLength={60} value={form.city} onChange={set("city")} />
          </div>
          <div className="field">
            <label htmlFor="brand-line">What you sell</label>
            <input id="brand-line" className="input" maxLength={40} value={form.line} onChange={set("line")} placeholder="Western wear" />
          </div>
          <div className="field">
            <label htmlFor="brand-colour">Website colour</label>
            <input id="brand-colour" className="input" maxLength={7} value={form.colour} onChange={set("colour")} placeholder="7A2E4F (blank: wine)" />
          </div>
          <div className="field span-2">
            <label htmlFor="brand-about">Two lines about the shop (website)</label>
            <input id="brand-about" className="input" maxLength={300} value={form.about} onChange={set("about")} />
          </div>
          <div className="field span-2">
            <label htmlFor="legal">Legal name (on invoices)</label>
            <input id="legal" className="input" value={form.legalName} onChange={set("legalName")} />
          </div>
          <div className="field">
            <label htmlFor="gstin">GSTIN</label>
            <input id="gstin" className="input" value={form.gstin} onChange={set("gstin")} placeholder="23ABCDE1234F1Z5" maxLength={15} />
          </div>
          <div className="field span-2">
            <label htmlFor="address">Registered address</label>
            <input id="address" className="input" value={form.registeredAddress} onChange={set("registeredAddress")} />
          </div>
          <div className="field">
            <label htmlFor="prefix">Order number prefix</label>
            <input id="prefix" className="input" value={form.orderPrefix} onChange={set("orderPrefix")} maxLength={5} />
          </div>
          <div className="field">
            <label htmlFor="hsn">Default HSN</label>
            <input id="hsn" className="input" value={form.defaultHsn} onChange={set("defaultHsn")} />
          </div>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save business details
        </button>
      )}
    </form>
  );
}

/** Cash on delivery: whether it is offered and what each risk band does. */
function CodForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const [form, setForm] = useState(() => toForm(settings));
  useEffect(() => setForm(toForm(settings)), [settings]);
  const set = (key: keyof ReturnType<typeof toForm>) => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.type === "checkbox" ? event.target.checked : event.target.value });
  const save = () =>
    run(async () => {
      const low = Number(form.lowBelow);
      const high = Number(form.highFrom);
      if (!(low >= 0 && high <= 1 && low < high)) throw new Error("COD bands: 'ships at once below' must be lower than 'prepaid only from', both between 0 and 1.");
      const maxOrder = form.maxOrder.trim() ? toPaise(form.maxOrder) : 0;
      if (Number.isNaN(maxOrder)) throw new Error("COD limit must be an amount in rupees.");
      await api("/api/settings", { method: "PATCH", body: { cod: { enabled: form.codEnabled, maxOrderPaise: maxOrder, lowBelow: low, highFrom: high, confirmHours: Number(form.confirmHours) } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Cash on delivery</h2>
      <p className="muted small-text">
        Every COD order gets a risk score from 0 (safe) to 1 (likely to be refused), from the customer's and the pincode's record, the order value and the address. You choose what each band does.
      </p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <label className="check span-3">
            <input type="checkbox" checked={form.codEnabled} onChange={set("codEnabled")} /> Offer cash on delivery
          </label>
          <div className="field">
            <label htmlFor="low">Ships at once below</label>
            <input id="low" className="input" type="number" step="0.05" min={0} max={1} value={form.lowBelow} onChange={set("lowBelow")} />
          </div>
          <div className="field">
            <label htmlFor="high">Prepaid only from</label>
            <input id="high" className="input" type="number" step="0.05" min={0} max={1} value={form.highFrom} onChange={set("highFrom")} />
          </div>
          <div className="field">
            <label htmlFor="confirm">Hours to confirm a medium-risk COD</label>
            <input id="confirm" className="input" type="number" min={1} max={72} value={form.confirmHours} onChange={set("confirmHours")} />
          </div>
          <div className="field">
            <label htmlFor="max">No COD above (₹, blank: no limit)</label>
            <input id="max" className="input" inputMode="decimal" value={form.maxOrder} onChange={set("maxOrder")} />
          </div>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save cash on delivery
        </button>
      )}
    </form>
  );
}

/** Online payment window, where online orders ship from, and the WhatsApp order-update template. */
function PaymentsForm({ settings, paymentsReady, locations, canWrite, onSaved }: { settings: Settings; paymentsReady: boolean; locations: Location[]; canWrite: boolean; onSaved: () => void }) {
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const [form, setForm] = useState(() => toForm(settings));
  useEffect(() => setForm(toForm(settings)), [settings]);
  const set = (key: keyof ReturnType<typeof toForm>) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [key]: event.target.value });
  const save = () =>
    run(async () => {
      await api("/api/settings", {
        method: "PATCH",
        body: {
          onlineLocationCode: form.onlineLocationCode,
          paymentHoldMinutes: Number(form.paymentHoldMinutes),
          refunds: Number.isFinite(toPaise(form.staffRefundLimit)) ? { staffLimitPaise: toPaise(form.staffRefundLimit) } : undefined,
          templates: { orderUpdate: { name: form.template.trim(), language: form.templateLanguage.trim() || "en" } },
        },
      });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>WhatsApp and payments</h2>
      <p className="muted small-text">Online payments (Razorpay): {paymentsReady ? "connected." : "not connected yet; customers can only choose cash on delivery."}</p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="hold">Online payment window (minutes)</label>
            <input id="hold" className="input" type="number" min={5} max={1440} value={form.paymentHoldMinutes} onChange={set("paymentHoldMinutes")} />
          </div>
          <div className="field">
            <label htmlFor="online">Online orders ship from</label>
            <select id="online" className="input" value={form.onlineLocationCode} onChange={set("onlineLocationCode")}>
              <option value="">First location</option>
              {locations.map((location) => (
                <option key={location._id} value={location.code}>
                  {location.name} ({location.code})
                </option>
              ))}
            </select>
          </div>
          <div />
          <div className="field">
            <label htmlFor="template">Order update template (approved by Meta)</label>
            <input id="template" className="input" value={form.template} onChange={set("template")} placeholder="Type the name, e.g. order_update" />
          </div>
          <div className="field">
            <label htmlFor="lang">Template language</label>
            <input id="lang" className="input" value={form.templateLanguage} onChange={set("templateLanguage")} placeholder="en" />
          </div>
          <div className="field">
            <label htmlFor="staff-refund">Store staff can refund up to (₹)</label>
            <input id="staff-refund" className="input" inputMode="decimal" value={form.staffRefundLimit} onChange={set("staffRefundLimit")} />
            <span className="muted small-text">Money back above this is recorded by a manager or you. 0: staff give exchanges or store credit only.</span>
          </div>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save WhatsApp and payments
        </button>
      )}
    </form>
  );
}

/** What online orders add to the pieces: delivery, the COD charge; and what a prepaid refund keeps back. */
function ChargesForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const fromPaise = (paise?: number) => (paise ? String(paise / 100) : "0");
  const start = () => ({ delivery: fromPaise(settings.delivery?.chargePaise), freeAbove: fromPaise(settings.delivery?.freeAbovePaise), codFee: fromPaise(settings.cod?.feePaise), feePct: String(settings.refunds?.feePct ?? 0) });
  const [form, setForm] = useState(start);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setForm(start()), [settings]);
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const set = (key: keyof ReturnType<typeof start>) => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value });
  const save = () =>
    run(async () => {
      const money = (text: string, what: string) => {
        const paise = text.trim() ? toPaise(text) : 0;
        if (!Number.isFinite(paise) || paise < 0) throw new Error(`${what}: type an amount in rupees, or 0.`);
        return paise;
      };
      const feePct = Number(form.feePct || 0);
      if (!Number.isFinite(feePct) || feePct < 0 || feePct > 10) throw new Error("Transaction charge: a percentage from 0 to 10.");
      await api("/api/settings", {
        method: "PATCH",
        body: {
          delivery: { chargePaise: money(form.delivery, "Delivery charge"), freeAbovePaise: money(form.freeAbove, "Free delivery above") },
          cod: { feePaise: money(form.codFee, "Cash on delivery charge") },
          refunds: { feePct },
        },
      });
      setSaved("Saved. The website shows the new charges within a few minutes.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Delivery and charges</h2>
      <p className="muted small-text">For website and WhatsApp orders (not store bills). Charges go on the GST invoice with the pieces, and the bag, checkout and policy pages show them.</p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="delivery-charge">Delivery charge (₹ per order)</label>
            <input id="delivery-charge" className="input" inputMode="decimal" value={form.delivery} onChange={set("delivery")} />
            <span className="muted small-text">0: delivery is free.</span>
          </div>
          <div className="field">
            <label htmlFor="free-above">Free delivery when the order is (₹) or more</label>
            <input id="free-above" className="input" inputMode="decimal" value={form.freeAbove} onChange={set("freeAbove")} />
            <span className="muted small-text">0: the delivery charge applies to every order.</span>
          </div>
          <div className="field">
            <label htmlFor="cod-fee">Cash on delivery charge (₹ per order)</label>
            <input id="cod-fee" className="input" inputMode="decimal" value={form.codFee} onChange={set("codFee")} />
            <span className="muted small-text">Paid online when she orders, which confirms the order; the courier collects the rest. Needs Razorpay. 0: no charge.</span>
          </div>
          <div className="field">
            <label htmlFor="refund-fee">Transaction charge kept on refunds (%)</label>
            <input id="refund-fee" className="input" inputMode="decimal" value={form.feePct} onChange={set("feePct")} />
            <span className="muted small-text">Taken off a prepaid order she cancels or returns (Razorpay: 2% + GST = 2.36). A wrong, damaged or defective piece, or an order you cancel, is refunded in full.</span>
          </div>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save delivery and charges
        </button>
      )}
    </form>
  );
}

/** Courier booking: which Shiprocket pickup address to use, and the usual parcel size. */
function ShippingForm({ settings, courierReady, canWrite, onSaved }: { settings: Settings; courierReady: boolean; canWrite: boolean; onSaved: () => void }) {
  const shipping = settings.shipping || { pickupLocation: "", weightGrams: 500, lengthCm: 30, breadthCm: 25, heightCm: 4 };
  const pickups = useLoad<{ ready: boolean; locations: { name: string; pincode: string; city: string; primary: boolean }[] }>(courierReady ? "/api/shipping/pickup-locations" : null);
  const [form, setForm] = useState(() => ({ ...shipping, weightGrams: String(shipping.weightGrams), lengthCm: String(shipping.lengthCm), breadthCm: String(shipping.breadthCm), heightCm: String(shipping.heightCm) }));
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [key]: event.target.value });
  const save = () =>
    run(async () => {
      await api("/api/settings", {
        method: "PATCH",
        body: { shipping: { pickupLocation: form.pickupLocation.trim(), weightGrams: Number(form.weightGrams), lengthCm: Number(form.lengthCm), breadthCm: Number(form.breadthCm), heightCm: Number(form.heightCm) } },
      });
      setSaved("Saved.");
      onSaved();
    });
  const names = pickups.data?.locations || [];
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Shipping</h2>
      <p className="muted small-text">
        {courierReady
          ? "Couriers are booked through the brand's own Shiprocket account. Tracking updates move orders to Shipped, Delivered or RTO by themselves."
          : "Courier booking is not connected: staff type the courier and tracking number by hand. To connect Shiprocket, add its API user to the server settings."}
      </p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field span-2">
            <label htmlFor="pickup">Pickup address (its name in Shiprocket)</label>
            {names.length > 0 ? (
              <select id="pickup" className="input" value={form.pickupLocation} onChange={set("pickupLocation")}>
                <option value="">Choose the pickup address</option>
                {names.map((row) => (
                  <option key={row.name} value={row.name}>
                    {row.name} · {row.city} {row.pincode}
                    {row.primary ? " (primary)" : ""}
                  </option>
                ))}
              </select>
            ) : (
              <input id="pickup" className="input" value={form.pickupLocation} onChange={set("pickupLocation")} placeholder="Primary" />
            )}
          </div>
          <div className="field">
            <label htmlFor="grams">Usual parcel weight (grams)</label>
            <input id="grams" className="input" type="number" min={50} max={30000} step={50} value={form.weightGrams} onChange={set("weightGrams")} />
          </div>
          <div className="field">
            <label htmlFor="length">Box length (cm)</label>
            <input id="length" className="input" type="number" min={1} max={200} value={form.lengthCm} onChange={set("lengthCm")} />
          </div>
          <div className="field">
            <label htmlFor="breadth">Breadth (cm)</label>
            <input id="breadth" className="input" type="number" min={1} max={200} value={form.breadthCm} onChange={set("breadthCm")} />
          </div>
          <div className="field">
            <label htmlFor="height">Height (cm)</label>
            <input id="height" className="input" type="number" min={1} max={200} value={form.heightCm} onChange={set("heightCm")} />
          </div>
        </div>
        <p className="muted small-text">Couriers charge by the higher of the real weight and the box size (length x breadth x height / 5000 kg), so a snug box costs less.</p>
      </fieldset>
      <Notice>{pickups.error}</Notice>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save shipping
        </button>
      )}
    </form>
  );
}

/** What the website shows customers: how to reach the shop, and the delivery and returns promises
 *  that the policy pages quote. */
function WebsiteForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const shop = settings.shop || {};
  const [form, setForm] = useState({
    supportEmail: shop.supportEmail || "",
    supportPhone: shop.supportPhone || "",
    whatsappNumber: shop.whatsappNumber || "",
    upiId: shop.upiId || "",
    instagram: shop.instagram || "",
    grievanceName: shop.grievanceName || "",
    storeHours: shop.storeHours || "",
    heroFirst: (shop.heroFirst || []).join(", "),
    shippingNote: shop.shippingNote || "",
    returnsNote: shop.returnsNote || "",
    loginTemplate: shop.loginTemplate?.name || "",
    loginLanguage: shop.loginTemplate?.language || "en",
  });
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value });
  const save = () =>
    run(async () => {
      const { loginTemplate, loginLanguage, heroFirst, ...rest } = form;
      const trimmed = Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, value.trim()]));
      const codes = heroFirst
        .split(/[\s,]+/)
        .map((code) => code.trim().toUpperCase())
        .filter(Boolean);
      await api("/api/settings", { method: "PATCH", body: { shop: { ...trimmed, heroFirst: [...new Set(codes)], loginTemplate: { name: loginTemplate.trim(), language: loginLanguage.trim() || "en" } } } });
      setSaved("Saved. The website shows it within a few minutes.");
      onSaved();
    });
  const missing = [!settings.legalName && "legal name", !settings.registeredAddress && "address", !form.supportEmail.trim() && "email", !form.supportPhone.trim() && "phone"].filter(Boolean);
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Website and contact</h2>
      <p className="muted small-text">
        Shown on the website's Contact, Terms, Privacy, Refunds and Shipping pages. Razorpay checks these pages before it turns on online payment.
        {missing.length > 0 && ` Still missing: ${missing.join(", ")}.`}
      </p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="support-email">Customer care email</label>
            <input id="support-email" className="input" type="email" maxLength={120} value={form.supportEmail} onChange={set("supportEmail")} />
          </div>
          <div className="field">
            <label htmlFor="support-phone">Customer care phone</label>
            <input id="support-phone" className="input" maxLength={16} value={form.supportPhone} onChange={set("supportPhone")} placeholder="+91 98xxxxxxxx" />
          </div>
          <div className="field">
            <label htmlFor="shop-wa">WhatsApp number</label>
            <input id="shop-wa" className="input" maxLength={20} value={form.whatsappNumber} onChange={set("whatsappNumber")} placeholder="91 98xxxxxxxx" />
          </div>
          <div className="field">
            <label htmlFor="shop-upi">UPI ID (the counter's payment QR)</label>
            <input id="shop-upi" className="input" maxLength={80} value={form.upiId} onChange={set("upiId")} placeholder="thehanger@okhdfc" />
          </div>
          <div className="field">
            <label htmlFor="shop-ig">Instagram handle</label>
            <input id="shop-ig" className="input" maxLength={60} value={form.instagram} onChange={set("instagram")} placeholder="@thehanger" />
          </div>
          <div className="field span-2">
            <label htmlFor="grievance">Grievance officer (name)</label>
            <input id="grievance" className="input" maxLength={80} value={form.grievanceName} onChange={set("grievanceName")} placeholder="The owner, usually" />
          </div>
          <div className="field span-2">
            <label htmlFor="store-hours">Store opening hours</label>
            <input id="store-hours" className="input" maxLength={120} value={form.storeHours} onChange={set("storeHours")} placeholder="Mon-Sat 11 am - 9 pm, Sun 12 - 8 pm" />
          </div>
          <div className="field span-2">
            <label htmlFor="hero-first">Mood cards and Try the look lead with (style codes, in order)</label>
            <input id="hero-first" className="input" maxLength={300} value={form.heroFirst} onChange={set("heroFirst")} placeholder="DRS-006, JKT-001, COR-001" />
            <span className="muted small-text">These pieces come first in the mood cards and in Try the look; the rest follow, newest first. The rail and the turning models at the top have their own pickers below.</span>
          </div>
          <div className="field span-2">
            <label htmlFor="shipping-note">Delivery promise</label>
            <input id="shipping-note" className="input" maxLength={300} value={form.shippingNote} onChange={set("shippingNote")} />
          </div>
          <div className="field span-2">
            <label htmlFor="returns-note">Returns and exchange promise</label>
            <input id="returns-note" className="input" maxLength={300} value={form.returnsNote} onChange={set("returnsNote")} />
          </div>
          <div className="field">
            <label htmlFor="login-template">Sign-in code template (approved by Meta)</label>
            <input id="login-template" className="input" maxLength={80} value={form.loginTemplate} onChange={set("loginTemplate")} placeholder="Type the name, e.g. hanger_login" />
          </div>
          <div className="field">
            <label htmlFor="login-lang">Its language code</label>
            <input id="login-lang" className="input" maxLength={10} value={form.loginLanguage} onChange={set("loginLanguage")} placeholder="en" />
          </div>
          <p className="muted small-text span-2">
            Customers sign in to the website with a code sent on WhatsApp. Without this template, a code reaches only people who messaged the shop in the last 24 hours.
          </p>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save website details
        </button>
      )}
    </form>
  );
}

type HeroOption = { code: string; name: string; category: string; pricePaise: number; photo: string };

/** The models turning at the top of the home page: staff pick up to 8 pieces and their order. */
function HeroRingForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const loaded = useLoad<{ max: number; options: HeroOption[] }>("/api/showcase/hero-options");
  const [picks, setPicks] = useState<string[]>(settings.shop?.heroRing || []);
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const max = loaded.data?.max || 8;
  const options = loaded.data?.options || [];
  const byCode = new Map(options.map((option) => [option.code, option]));
  // A pick that sold out or lost its model photo is not offered; it stays listed so staff see it dropped out.
  const toggle = (code: string) => {
    setSaved("");
    setPicks(picks.includes(code) ? picks.filter((row) => row !== code) : picks.length < max ? [...picks, code] : picks);
  };
  const move = (index: number, by: number) => {
    const next = [...picks];
    const [row] = next.splice(index, 1);
    next.splice(index + by, 0, row);
    setSaved("");
    setPicks(next);
  };
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { shop: { heroRing: picks } } });
      setSaved("Saved. The home page shows it within a few minutes.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Home page ring</h2>
      <p className="muted small-text">
        The models turning at the top of the home page. Pick up to {max} pieces and put them in order; with fewer, or none, the newest pieces fill the ring. Only pieces in stock with a
        model photo ticked "Use" can stand in it: a picked piece that sells out drops out by itself.
      </p>
      <Notice>{loaded.error}</Notice>
      <div className="hero-picks">
        <div className="hero-picks-head">
          <b>
            {picks.length} of {max} picked
          </b>
          {canWrite && picks.length > 0 && (
            <button type="button" className="btn small link" onClick={() => (setSaved(""), setPicks([]))}>
              Clear all
            </button>
          )}
        </div>
        {picks.length === 0 ? (
          <p className="muted small-text">None picked: the ring shows the {max} newest.</p>
        ) : (
          <ol className="hero-order" data-watch>
            {picks.map((code, index) => {
              const option = byCode.get(code);
              return (
                <li key={code} className={option ? "" : "gone"}>
                  <span className="hero-order-n">{index + 1}</span>
                  {option ? <img src={option.photo} alt="" /> : <span className="hero-order-none" />}
                  <span className="hero-order-name">
                    <b>{option?.name || code}</b>
                    <small>{option ? code : `${code} · sold out or no model photo, not shown`}</small>
                  </span>
                  {canWrite && (
                    <span className="hero-order-tools">
                      <button type="button" className="btn small" aria-label={`Move ${code} earlier`} disabled={index === 0} onClick={() => move(index, -1)}>
                        ↑
                      </button>
                      <button type="button" className="btn small" aria-label={`Move ${code} later`} disabled={index === picks.length - 1} onClick={() => move(index, 1)}>
                        ↓
                      </button>
                      <button type="button" className="btn small" aria-label={`Take ${code} out`} onClick={() => toggle(code)}>
                        ✕
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {loaded.data && options.length === 0 && <p className="muted small-text">No piece in stock has a model photo ticked "Use" yet.</p>}
      <div className="hero-grid">
        {options.map((option) => {
          const at = picks.indexOf(option.code);
          const full = at < 0 && picks.length >= max;
          return (
            <button key={option.code} type="button" className={`hero-option${at >= 0 ? " on" : ""}`} aria-pressed={at >= 0} disabled={!canWrite || full} title={full ? `${max} picked already: take one out first` : undefined} onClick={() => toggle(option.code)}>
              <img src={option.photo} alt="" loading="lazy" />
              {at >= 0 && <span className="hero-option-n">{at + 1}</span>}
              <span className="hero-option-name">{option.name}</span>
              <small>{option.code}</small>
            </button>
          );
        })}
      </div>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save home page ring
        </button>
      )}
    </form>
  );
}

/** Google Analytics 4's measurement id and Search Console's site check (Settings > Website). */
function GoogleForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const [ga4Id, setGa4Id] = useState(settings.shop?.ga4Id || "");
  const [searchConsole, setSearchConsole] = useState(settings.shop?.searchConsole || "");
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { shop: { ga4Id: ga4Id.trim(), searchConsole: searchConsole.trim() } } });
      setSaved("Saved. The website picks it up within a few minutes.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Google Analytics and Search Console</h2>
      <p className="muted small-text">
        With a measurement id, the website asks visitors about cookies and, if they agree, Google Analytics counts visits and each step to the bag and checkout. Confirmed website
        orders and their returns are sent to Google Analytics by the server, so cash on delivery sales count too. Leave it empty to keep analytics and the cookie banner off.
      </p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="ga4-id">GA4 measurement id</label>
            <input id="ga4-id" className="input" maxLength={20} value={ga4Id} onChange={(event) => (setSaved(""), setGa4Id(event.target.value))} placeholder="G-AB12CD34EF" />
            <span className="muted small-text">Google Analytics › Admin › Data streams › the website's stream.</span>
          </div>
          <div className="field">
            <label htmlFor="search-console">Search Console code</label>
            <input id="search-console" className="input" maxLength={300} value={searchConsole} onChange={(event) => (setSaved(""), setSearchConsole(event.target.value))} placeholder='Paste the whole <meta name="google-site-verification" …> tag' />
            <span className="muted small-text">Search Console › Add property › URL prefix › HTML tag. Save here, wait a few minutes, then press Verify there.</span>
          </div>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save Google settings
        </button>
      )}
    </form>
  );
}

interface RailColour { code: string; name: string; colour: string; category: string; pricePaise: number; photo: string; cutout: boolean }
interface RailDesign { design: string; name: string; category: string; colours: RailColour[] }

/**
 * The home page's rail: the designs that hang, in order, one hanger each, in the colour chosen (her
 * other colours are a tap away on the rail). No limit. With none picked, every design that can hang.
 */
function RailPicksForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const loaded = useLoad<{ options: RailDesign[] }>("/api/showcase/rail-options");
  const [picks, setPicks] = useState<string[]>(settings.shop?.railPieces || []);
  const [category, setCategory] = useState("");
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const options = loaded.data?.options || [];
  const designOf = new Map(options.flatMap((option) => option.colours.map((colour) => [colour.code, option] as const)));
  const colourOf = new Map(options.flatMap((option) => option.colours.map((colour) => [colour.code, colour] as const)));
  const pickedDesign = new Map(picks.map((code, index) => [designOf.get(code)?.design || code, index]));
  const categories = [...new Set(options.map((option) => option.category))];
  const change = (next: string[]) => (setSaved(""), setPicks(next));
  // From the latest picks, so quick taps one after another each count.
  const toggle = (option: RailDesign) => {
    setSaved("");
    setPicks((current) => {
      const codes = new Set(option.colours.map((colour) => colour.code));
      return current.some((code) => codes.has(code)) ? current.filter((code) => !codes.has(code)) : [...current, option.colours[0].code];
    });
  };
  const move = (index: number, by: number) => {
    const next = [...picks];
    const [row] = next.splice(index, 1);
    next.splice(index + by, 0, row);
    change(next);
  };
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { shop: { railPieces: picks } } });
      setSaved(picks.length ? "Saved. Only these hang on the home page rail, within a few minutes." : "Saved. Every design that can hang is on the rail again.");
      onSaved();
    });
  const shown = options.filter((option) => !category || option.category === category);
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Home page rail</h2>
      <p className="muted small-text">
        The pieces hanging on the home page. Each design hangs once, in the colour you choose; on the rail she taps it to see its other colours. Pick as many as you like and put them in
        order: only your picks hang. With none picked, every design that can hang is there, newest first. A piece can hang when it is in stock and has a photo of the piece alone; when the
        colour you chose sells out, the next colour of that design takes its place.
      </p>
      <Notice>{loaded.error}</Notice>
      <div className="hero-picks">
        <div className="hero-picks-head">
          <b>{picks.length ? `${picks.length} picked: only these hang` : "None picked: every design hangs"}</b>
          {canWrite && (
            <span style={{ display: "flex", gap: 6 }}>
              {options.length > 0 && picks.length < options.length && (
                <button type="button" className="btn small link" onClick={() => change([...picks, ...options.filter((option) => !pickedDesign.has(option.design)).map((option) => option.colours[0].code)])}>
                  Add all the rest
                </button>
              )}
              {picks.length > 0 && (
                <button type="button" className="btn small link" onClick={() => change([])}>
                  Clear all
                </button>
              )}
            </span>
          )}
        </div>
        {picks.length > 0 && (
          <ol className="hero-order" data-watch>
            {picks.map((code, index) => {
              const option = designOf.get(code);
              const colour = colourOf.get(code);
              return (
                <li key={`${code}-${index}`} className={option ? "" : "gone"}>
                  <span className="hero-order-n">{index + 1}</span>
                  {colour ? <img src={colour.photo} alt="" /> : <span className="hero-order-none" />}
                  <span className="hero-order-name">
                    <b>{option?.name || code}</b>
                    {option && option.colours.length > 1 ? (
                      <select className="input" style={{ width: "auto", marginTop: 4 }} value={code} disabled={!canWrite} onChange={(event) => change(picks.map((row, i) => (i === index ? event.target.value : row)))} aria-label={`Colour that hangs for ${option.name}`}>
                        {option.colours.map((row) => (
                          <option key={row.code} value={row.code}>
                            {row.colour || row.code} ({row.code})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <small>{option ? `${code}${colour?.colour ? ` · ${colour.colour}` : ""}` : `${code} · sold out or no photo of the piece alone: not hanging`}</small>
                    )}
                  </span>
                  {canWrite && (
                    <span className="hero-order-tools">
                      <button type="button" className="btn small" aria-label={`Move ${code} earlier`} disabled={index === 0} onClick={() => move(index, -1)}>
                        ↑
                      </button>
                      <button type="button" className="btn small" aria-label={`Move ${code} later`} disabled={index === picks.length - 1} onClick={() => move(index, 1)}>
                        ↓
                      </button>
                      <button type="button" className="btn small" aria-label={`Take ${code} off the rail`} onClick={() => change(picks.filter((_, i) => i !== index))}>
                        ✕
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {categories.length > 1 && (
        <div className="chips" style={{ marginBottom: 10 }}>
          <button type="button" className={`chip${category ? "" : " on"}`} onClick={() => setCategory("")}>
            All ({options.length})
          </button>
          {categories.map((row) => (
            <button key={row} type="button" className={`chip${category === row ? " on" : ""}`} onClick={() => setCategory(row)}>
              {row} ({options.filter((option) => option.category === row).length})
            </button>
          ))}
        </div>
      )}
      {loaded.data && options.length === 0 && <p className="muted small-text">No piece in stock has a photo of the piece alone yet.</p>}
      <div className="hero-grid">
        {shown.map((option) => {
          const at = pickedDesign.get(option.design);
          const photo = (at !== undefined && colourOf.get(picks[at])?.photo) || option.colours[0].photo;
          return (
            <button key={option.design} type="button" className={`hero-option${at !== undefined ? " on" : ""}`} aria-pressed={at !== undefined} disabled={!canWrite} onClick={() => toggle(option)}>
              <img src={photo} alt="" loading="lazy" style={{ objectFit: "contain" }} />
              {at !== undefined && <span className="hero-option-n">{at + 1}</span>}
              <span className="hero-option-name">{option.name}</span>
              <small>{option.colours.length > 1 ? `${option.colours.length} colours` : option.colours[0].code}</small>
            </button>
          );
        })}
      </div>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save home page rail
        </button>
      )}
    </form>
  );
}

const PICK_PARTS: { key: PickPart; label: string; hint: string }[] = [
  { key: "size", label: "Her size in stock", hint: "Her size (or the right one for how it runs) is on the rail, and how many are left" },
  { key: "pair", label: "Goes with what she has on", hint: "Staff set it in the catalogue under 'Goes with'" },
  { key: "colour", label: "Colours work together", hint: "Neutrals go with anything; some colour pairs are known to work" },
  { key: "occasion", label: "Same occasion", hint: "Work with work, party with party" },
  { key: "taste", label: "Her taste and budget", hint: "Her usual spend and colours; anything she returned scores nothing here" },
  { key: "push", label: "What the shop wants moving", hint: "New arrivals and pieces on the rail a long time" },
];
const DEFAULT_PICKS: PickSettings = { weights: { size: 30, pair: 20, colour: 15, occasion: 15, taste: 10, push: 10 }, newDays: 14, slowDays: 45, autoSend: false, autoSendDelayMinutes: 60, minGapDays: 7, template: { name: "", language: "en" } };

/** Outfit picks: how much each reason counts, the shop's push, and the automatic WhatsApp picks. */
function PicksForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const initial = () => {
    const picks = { ...DEFAULT_PICKS, ...(settings.picks || {}) };
    return { ...picks, weights: { ...DEFAULT_PICKS.weights, ...picks.weights }, template: { ...DEFAULT_PICKS.template, ...picks.template } };
  };
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const total = PICK_PARTS.reduce((sum, part) => sum + form.weights[part.key], 0);
  const number = (key: "newDays" | "slowDays" | "autoSendDelayMinutes" | "minGapDays") => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: Number(event.target.value) });
  const save = () =>
    run(async () => {
      if (!total) throw new Error("At least one reason needs a weight above 0.");
      if (form.newDays >= form.slowDays) throw new Error("'New for' must be fewer days than 'slow after'.");
      await api("/api/settings", { method: "PATCH", body: { picks: { ...form, template: { name: form.template.name.trim(), language: form.template.language.trim() || "en" } } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Outfit picks</h2>
      <p className="muted small-text">
        In the trial room (and on WhatsApp), every live piece in stock gets a score out of 100 from these six reasons. Nothing is cut off except a piece with no size left: a higher weight makes that reason count for more.
      </p>
      <fieldset disabled={!canWrite}>
        <div className="weights">
          {PICK_PARTS.map((part) => (
            <div key={part.key} className="weight-row">
              <label htmlFor={`w-${part.key}`}>
                <strong>{part.label}</strong>
                <span className="muted small-text">{part.hint}</span>
              </label>
              <input id={`w-${part.key}`} type="range" min={0} max={40} value={form.weights[part.key]} onChange={(event) => setForm({ ...form, weights: { ...form.weights, [part.key]: Number(event.target.value) } })} />
              <span className="weight-share">{total ? Math.round((form.weights[part.key] / total) * 100) : 0}%</span>
            </div>
          ))}
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="new-days">New for (days on the rail)</label>
            <input id="new-days" className="input" type="number" min={1} max={90} value={form.newDays} onChange={number("newDays")} />
          </div>
          <div className="field">
            <label htmlFor="slow-days">Slow after (days on the rail)</label>
            <input id="slow-days" className="input" type="number" min={7} max={365} value={form.slowDays} onChange={number("slowDays")} />
          </div>
          <div className="field">
            <label htmlFor="picks-template">Picks template (approved by Meta)</label>
            <input id="picks-template" className="input" value={form.template.name} onChange={(event) => setForm({ ...form, template: { ...form.template, name: event.target.value } })} placeholder="Type the name, e.g. hanger_picks" />
          </div>
          <div className="field">
            <label htmlFor="picks-lang">Template language</label>
            <input id="picks-lang" className="input" value={form.template.language} onChange={(event) => setForm({ ...form, template: { ...form.template, language: event.target.value } })} placeholder="en" />
          </div>
          <label className="check span-3">
            <input type="checkbox" checked={form.autoSend} onChange={(event) => setForm({ ...form, autoSend: event.target.checked })} /> Send picks automatically after a customer saves or leaves a look on the website
          </label>
          <div className="field">
            <label htmlFor="delay">Wait before sending (minutes)</label>
            <input id="delay" className="input" type="number" min={10} max={1440} value={form.autoSendDelayMinutes} onChange={number("autoSendDelayMinutes")} />
          </div>
          <div className="field">
            <label htmlFor="gap">At most once in (days)</label>
            <input id="gap" className="input" type="number" min={1} max={60} value={form.minGapDays} onChange={number("minGapDays")} />
          </div>
        </div>
        <p className="muted small-text">
          Picks go only to customers who agreed to offers on WhatsApp. Inside 24 hours of her last message they go as a product list from the catalogue; after that only the approved template can be sent. The template's body needs three blanks: her first name, the piece she looked at, and the picks (for example: "Hi {"{{1}}"}, these go with the {"{{2}}"}: {"{{3}}"}. Reply to see them.").
        </p>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save outfit picks
        </button>
      )}
    </form>
  );
}

/** Photo studio: the brand backdrop colour, the voice for write-ups, and the shop's own hashtags. */
function BroadcastsForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const initial = () => ({ minGapDays: String(settings.broadcasts?.minGapDays ?? 3), dailyLimit: String(settings.broadcasts?.dailyLimit ?? 1000), sendFromHour: String(settings.broadcasts?.sendFromHour ?? 10), sendUntilHour: String(settings.broadcasts?.sendUntilHour ?? 20) });
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { broadcasts: { minGapDays: Number(form.minGapDays), dailyLimit: Number(form.dailyLimit), sendFromHour: Number(form.sendFromHour), sendUntilHour: Number(form.sendUntilHour) } } });
      setSaved("Saved.");
      onSaved();
    });
  const field = (key: keyof ReturnType<typeof initial>, label: string, min: number, max: number) => (
    <div className="field">
      <label htmlFor={`bc-${key}`}>{label}</label>
      <input id={`bc-${key}`} className="input" type="number" min={min} max={max} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
    </div>
  );
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>WhatsApp broadcasts</h2>
      <p className="muted small-text">
        How often one customer may get an offer, how many customers the WhatsApp number may message a day (its limit in WhatsApp Manager), and the hours messages go out (India time).
      </p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          {field("minGapDays", "Days between offers to one customer", 0, 30)}
          {field("dailyLimit", "Customers a day at most", 50, 100000)}
          <div />
          {field("sendFromHour", "Send from (hour, 0-23)", 0, 23)}
          {field("sendUntilHour", "Until (hour, 1-24)", 1, 24)}
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save broadcasts
        </button>
      )}
    </form>
  );
}

// The house styling guide Gemini follows while the shop has none of its own (the same words as
// DEFAULT_STYLE_GUIDE in server/src/studio/gemini.js): shown greyed in the box, and to start from.
const HOUSE_STYLE_GUIDE =
  "Polished, modern Indian boutique styling with good taste; the piece for sale is always the hero. Shoes: clean white sneakers with casual pieces (tops, sweaters, denim, co-ords, tracksuits, knits); nude or tan block heels or strappy heeled sandals with dresses, gowns and evening or party pieces; never loafers, boots, flip-flops or sports shoes. Anything else the model wears is plain and solid in a quiet neutral (white, beige, black, or blue denim), simple and modern, and never competes with the piece. Jewellery: small earrings, at most a fine chain. No hats, scarves, belts, bags or sunglasses.";

function StudioForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const initial = () => ({
    backdrop: `#${settings.studio?.backdrop || "F4ECE6"}`,
    voice: settings.studio?.voice || "",
    hashtags: (settings.studio?.hashtags || []).map((tag) => `#${tag}`).join(" "),
    monthlyLimit: settings.studio?.monthlyLimit ? String(settings.studio.monthlyLimit) : "",
    modelEngine: settings.studio?.modelEngine || "gemini",
    modelLook: settings.studio?.modelLook || "",
    styleGuide: settings.studio?.styleGuide || "",
  });
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const save = () =>
    run(async () => {
      const hashtags = form.hashtags.split(/[\s,]+/).map((tag) => tag.replace(/^#/, "")).filter(Boolean);
      if (hashtags.length > 10) throw new Error("Keep the shop's own hashtags to 10 or fewer; the write-up adds the rest.");
      const monthlyLimit = Number(form.monthlyLimit || 0);
      if (!Number.isInteger(monthlyLimit) || monthlyLimit < 0) throw new Error("The monthly limit is whole rupees (blank or 0 for no limit).");
      await api("/api/settings", { method: "PATCH", body: { studio: { backdrop: form.backdrop, voice: form.voice.trim(), hashtags, monthlyLimit, modelEngine: form.modelEngine, modelLook: form.modelLook.trim(), styleGuide: form.styleGuide.trim() } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Photo studio</h2>
      <p className="muted small-text">Used for every new piece in the photo studio: the colour behind the brand photos, how the write-ups should sound, hashtags every Instagram caption carries, who makes the model photos, and how much the studio may spend a month.</p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="studio-backdrop">Backdrop colour</label>
            <div className="colour-pick">
              <input id="studio-backdrop" type="color" value={form.backdrop} onChange={(event) => setForm({ ...form, backdrop: event.target.value })} />
              <span>{form.backdrop.toUpperCase()}</span>
            </div>
          </div>
          <div className="field span-2">
            <label htmlFor="studio-tags">Shop hashtags (always added)</label>
            <input id="studio-tags" className="input" value={form.hashtags} onChange={(event) => setForm({ ...form, hashtags: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="studio-limit">Monthly limit (₹, blank: none)</label>
            <input id="studio-limit" className="input" inputMode="numeric" value={form.monthlyLimit} onChange={(event) => setForm({ ...form, monthlyLimit: event.target.value.replace(/\D/g, "") })} placeholder="3000" />
          </div>
          <div className="field">
            <label htmlFor="studio-engine">Model photos by</label>
            <select id="studio-engine" className="input" value={form.modelEngine} onChange={(event) => setForm({ ...form, modelEngine: event.target.value as "gemini" | "photoroom" })}>
              <option value="gemini">Gemini (cheaper)</option>
              <option value="photoroom">Photoroom</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="studio-look">The model (Gemini)</label>
            <input id="studio-look" className="input" maxLength={200} value={form.modelLook} onChange={(event) => setForm({ ...form, modelLook: event.target.value })} placeholder="a young Indian woman model" />
          </div>
          <div className="field span-3">
            <label htmlFor="studio-guide">Styling guide for model photos (Gemini)</label>
            <textarea id="studio-guide" className="input" rows={5} maxLength={800} value={form.styleGuide} onChange={(event) => setForm({ ...form, styleGuide: event.target.value })} placeholder={HOUSE_STYLE_GUIDE} />
            <span className="muted small-text">
              How the model is dressed around the piece you sell: the shoes, anything else she wears, jewellery. Every model photo follows it; a piece&apos;s own styling note comes first.{" "}
              {form.styleGuide.trim() ? `${form.styleGuide.trim().length} of 800 letters.` : "Empty: Gemini follows the guide shown in grey."}{" "}
              {!form.styleGuide.trim() && (
                <button type="button" className="btn link" onClick={() => setForm({ ...form, styleGuide: HOUSE_STYLE_GUIDE })}>
                  Start from it
                </button>
              )}
            </span>
          </div>
          <div className="field span-3">
            <label htmlFor="studio-voice">Voice for write-ups</label>
            <textarea id="studio-voice" className="input" rows={2} maxLength={600} value={form.voice} onChange={(event) => setForm({ ...form, voice: event.target.value })} placeholder="Warm and simple, like a friend in the shop. No big words. Mention trial at the Indore store." />
          </div>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save photo studio
        </button>
      )}
    </form>
  );
}

/** Price tags: what the label printer prints on each piece, with a preview. */
function TagsForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const initial = () => ({ ...DEFAULT_LOOK, ...(settings.tags || {}) });
  const [form, setForm] = useState<TagLook>(initial);
  useEffect(() => setForm(initial()), [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const preset = TAG_SIZES.findIndex((size) => size.widthMm === form.widthMm && size.heightMm === form.heightMm);
  const sample = { code: "DRS-015-M", name: "Linen midi dress", size: "M", pricePaise: 249900 };
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { tags: { ...form, brandLine: form.brandLine.trim(), qrUrl: form.qrUrl.trim(), footer: form.footer.trim() } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Price tags</h2>
      <p className="muted small-text">
        Printed from Catalogue (Price tags on a style) or after receiving stock. Every tag has the size code as a barcode and in large type, so staff can type it when the scanner can't read it.
      </p>
      <TagPreview item={sample} look={form} brandName={settings.brandName} />
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="tag-brand">Brand line</label>
            <input id="tag-brand" className="input" maxLength={30} value={form.brandLine} onChange={(event) => setForm({ ...form, brandLine: event.target.value })} placeholder={settings.brandName} />
          </div>
          <div className="field">
            <label htmlFor="tag-size">Label size</label>
            <select id="tag-size" className="input" value={preset} onChange={(event) => {
                const picked = TAG_SIZES[Number(event.target.value)];
                if (picked) setForm({ ...form, widthMm: picked.widthMm, heightMm: picked.heightMm });
              }}>
              {preset < 0 && <option value={-1}>{form.widthMm} x {form.heightMm} mm</option>}
              {TAG_SIZES.map((size, index) => (
                <option key={size.label} value={index}>
                  {size.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="tag-footer">Line under the QR</label>
            <input id="tag-footer" className="input" maxLength={30} value={form.footer} onChange={(event) => setForm({ ...form, footer: event.target.value })} placeholder="www.thehanger.in" />
          </div>
          <div className="field span-3">
            <label htmlFor="tag-qr">QR code link (optional; {"{code}"} becomes the size code)</label>
            <input id="tag-qr" className="input" type="url" value={form.qrUrl} onChange={(event) => setForm({ ...form, qrUrl: event.target.value })} placeholder="https://www.instagram.com/thehanger" />
          </div>
          <label className="check span-3">
            <input type="checkbox" checked={form.showName} onChange={(event) => setForm({ ...form, showName: event.target.checked })} /> Show the piece's name
          </label>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
      {canWrite && (
        <button className="btn primary" disabled={busy}>
          Save price tags
        </button>
      )}
    </form>
  );
}

function toForm(settings: Settings) {
  return {
    staffRefundLimit: String((settings.refunds?.staffLimitPaise ?? 200000) / 100),
    brandName: settings.brandName || "",
    city: settings.brand?.city || "",
    line: settings.brand?.line || "Fashion",
    about: settings.brand?.about || "",
    colour: settings.brand?.colour || "",
    legalName: settings.legalName || "",
    gstin: settings.gstin || "",
    registeredAddress: settings.registeredAddress || "",
    orderPrefix: settings.orderPrefix || "ORD",
    onlineLocationCode: settings.onlineLocationCode || "",
    defaultHsn: settings.defaultHsn || "6204",
    paymentHoldMinutes: String(settings.paymentHoldMinutes || 10),
    codEnabled: settings.cod?.enabled ?? true,
    lowBelow: String(settings.cod?.lowBelow ?? 0.35),
    highFrom: String(settings.cod?.highFrom ?? 0.6),
    confirmHours: String(settings.cod?.confirmHours ?? 12),
    maxOrder: settings.cod?.maxOrderPaise ? String(settings.cod.maxOrderPaise / 100) : "",
    template: settings.templates?.orderUpdate?.name || "",
    templateLanguage: settings.templates?.orderUpdate?.language || "en",
  };
}

function Locations({ canWrite, onlineCode, list }: { canWrite: boolean; onlineCode: string; list: ReturnType<typeof useLoad<{ locations: Location[] }>> }) {
  const { busy, error, run } = useRun();
  const empty = { code: "", name: "", kind: "store", address: "", pincode: "", city: "", gstin: "", invoicePrefix: "" };
  const [editing, setEditing] = useState<Location | null>(null);
  const [form, setForm] = useState(empty);
  const add = () =>
    run(async () => {
      await api("/api/locations", { method: "POST", body: { ...form, code: form.code.trim().toUpperCase(), invoicePrefix: form.invoicePrefix.trim().toUpperCase(), ...(form.pincode.trim() ? { pincode: form.pincode.trim() } : { pincode: undefined }) } });
      setForm(empty);
      list.reload();
    });
  return (
    <section className="card form-card">
      <h2>Locations</h2>
      <p className="muted small-text">Each store and stock room keeps its own stock and its own invoice series (GST rule: unique per financial year).</p>
      <table className="table plain">
        <thead>
          <tr>
            <th>Code</th>
            <th>Name</th>
            <th>Kind</th>
            <th>Invoice series</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.data?.locations.map((location) => (
            <tr key={location._id}>
              <td>{location.code}</td>
              <td>
                {location.name}
                <div className="muted small-text">
                  {location.address} {location.city} {location.pincode}
                  {location.gstin && ` · GSTIN ${location.gstin}`}
                </div>
              </td>
              <td>{location.kind}</td>
              <td>{location.invoicePrefix}/…</td>
              <td>
                {location.code === onlineCode && <span className="badge accent">ships online</span>}{" "}
                {canWrite && (
                  <button type="button" className="btn small" onClick={() => setEditing(location)}>
                    Edit
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canWrite && (
        <form className="form-grid" onSubmit={(event) => (event.preventDefault(), add())}>
          <div className="field">
            <label htmlFor="loc-code">Code</label>
            <input id="loc-code" className="input" required value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} placeholder="ST1" pattern="[A-Za-z0-9]{2,6}" />
          </div>
          <div className="field">
            <label htmlFor="loc-name">Name</label>
            <input id="loc-name" className="input" required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="MG Road store" />
          </div>
          <div className="field">
            <label htmlFor="loc-kind">Kind</label>
            <select id="loc-kind" className="input" value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
              <option value="store">Store (counter sales)</option>
              <option value="warehouse">Stock room</option>
            </select>
          </div>
          <div className="field span-2">
            <label htmlFor="loc-address">Address</label>
            <input id="loc-address" className="input" value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="loc-pin">Pincode</label>
            <input id="loc-pin" className="input" value={form.pincode} onChange={(event) => setForm({ ...form, pincode: event.target.value })} inputMode="numeric" pattern="[1-9][0-9]{5}" />
          </div>
          <div className="field">
            <label htmlFor="loc-city">Town or city</label>
            <input id="loc-city" className="input" value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} placeholder="Indore" />
          </div>
          <div className="field">
            <label htmlFor="loc-gstin">Own GSTIN (other state only)</label>
            <input id="loc-gstin" className="input" value={form.gstin} onChange={(event) => setForm({ ...form, gstin: event.target.value.toUpperCase() })} placeholder="Blank = the business's" maxLength={15} />
          </div>
          <div className="field">
            <label htmlFor="loc-prefix">Invoice prefix</label>
            <input id="loc-prefix" className="input" required value={form.invoicePrefix} onChange={(event) => setForm({ ...form, invoicePrefix: event.target.value })} placeholder="ST1" pattern="[A-Za-z0-9]{2,4}" />
          </div>
          <div className="field end">
            <button className="btn" disabled={busy}>
              Add location
            </button>
          </div>
        </form>
      )}
      <Notice>{error || list.error}</Notice>
      {editing && (
        <LocationDialog
          location={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      )}
    </section>
  );
}

function LocationDialog({ location, onClose, onSaved }: { location: Location; onClose: () => void; onSaved: () => void }) {
  const { busy, error, run } = useRun();
  const [form, setForm] = useState({ name: location.name, address: location.address || "", pincode: location.pincode || "", city: location.city || "", gstin: location.gstin || "" });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: key === "gstin" ? event.target.value.toUpperCase() : event.target.value });
  const save = () =>
    run(async () => {
      await api(`/api/locations/${location.code}`, { method: "PATCH", body: { ...form, ...(form.pincode.trim() ? { pincode: form.pincode.trim() } : { pincode: undefined }) } });
      onSaved();
    });
  return (
    <Dialog title={`Edit ${location.code}`} onClose={onClose}>
      <form onSubmit={(event) => (event.preventDefault(), save())}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="le-name">Name</label>
            <input id="le-name" className="input" required value={form.name} onChange={set("name")} />
          </div>
          <div className="field span-2">
            <label htmlFor="le-address">Address</label>
            <input id="le-address" className="input" value={form.address} onChange={set("address")} />
          </div>
          <div className="field">
            <label htmlFor="le-city">Town or city</label>
            <input id="le-city" className="input" value={form.city} onChange={set("city")} />
          </div>
          <div className="field">
            <label htmlFor="le-pin">Pincode</label>
            <input id="le-pin" className="input" value={form.pincode} onChange={set("pincode")} inputMode="numeric" pattern="[1-9][0-9]{5}" />
          </div>
          <div className="field">
            <label htmlFor="le-gstin">Own GSTIN (other state only)</label>
            <input id="le-gstin" className="input" value={form.gstin} onChange={set("gstin")} maxLength={15} placeholder="Blank = the business's" />
          </div>
        </div>
        <p className="muted small-text">The invoice prefix and code stay as they are: invoices already carry them.</p>
        <Notice>{error}</Notice>
        <div className="row-actions">
          <button className="btn primary" disabled={busy}>
            Save
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function EwayForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const [form, setForm] = useState({ limit: String((settings.eway?.thresholdPaise ?? 50_000_00) / 100), km: String(settings.eway?.defaultDistanceKm ?? 0) });
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { eway: { thresholdPaise: Math.round(Number(form.limit) * 100), defaultDistanceKm: Number(form.km) || 0 } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>E-way bills</h2>
      <p className="muted small-text">Stock moved between your locations gets a delivery challan. From this value it also needs an e-way bill (₹50,000 in most cases; some states set another limit inside the state, so check with your CA).</p>
      <fieldset disabled={!canWrite}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="ew-limit">E-way bill from (₹)</label>
            <input id="ew-limit" className="input" inputMode="numeric" value={form.limit} onChange={(event) => setForm({ ...form, limit: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="ew-km">Usual distance between locations (km)</label>
            <input id="ew-km" className="input" inputMode="numeric" value={form.km} onChange={(event) => setForm({ ...form, km: event.target.value })} />
          </div>
          <div className="field end">
            <button className="btn" disabled={busy}>
              Save
            </button>
          </div>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
    </form>
  );
}

const REPLY_DEFAULTS = { whatsapp: false, instagram: false, welcome: "Hi! Welcome to {brand}. Ask me the price, sizes in stock, delivery or anything about a piece, or tap a button below.", storeHours: "", pauseMinutes: 120, handoffHours: 24, dailyLimit: 20, rules: [] };
const splitWords = (value: string) => value.split(",").map((word) => word.trim().toLowerCase()).filter(Boolean);

function RepliesForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const start = { ...REPLY_DEFAULTS, ...(settings.replies || {}) };
  const [form, setForm] = useState({ whatsapp: start.whatsapp, instagram: start.instagram, welcome: start.welcome, storeHours: start.storeHours, pauseMinutes: String(start.pauseMinutes), handoffHours: String(start.handoffHours), dailyLimit: String(start.dailyLimit) });
  const [rules, setRules] = useState(start.rules.map((rule) => ({ keywords: rule.keywords.join(", "), reply: rule.reply, codes: rule.codes.join(", "), handoff: rule.handoff })));
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const change = (index: number, patch: Partial<(typeof rules)[number]>) => setRules(rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  const save = () =>
    run(async () => {
      setSaved("");
      await api("/api/settings", {
        method: "PATCH",
        body: {
          replies: {
            whatsapp: form.whatsapp,
            instagram: form.instagram,
            welcome: form.welcome.trim(),
            storeHours: form.storeHours.trim(),
            pauseMinutes: Number(form.pauseMinutes) || 0,
            handoffHours: Number(form.handoffHours) || 24,
            dailyLimit: Number(form.dailyLimit) || 20,
            rules: rules
              .filter((rule) => splitWords(rule.keywords).length)
              .map((rule) => ({ keywords: splitWords(rule.keywords), reply: rule.reply.trim(), codes: rule.codes.split(",").map((code) => code.trim().toUpperCase()).filter(Boolean), handoff: rule.handoff })),
          },
        },
      });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Automatic replies</h2>
      <p className="muted small-text">
        Answers the everyday questions on its own, from your own stock and settings: price, sizes in stock, more photos, colours, fabric, the size chart, delivery and cash on delivery, returns,
        the store address, where is my order, and new arrivals. Pieces go as cards with Buy now and Order on WhatsApp. It knows the piece when she writes about a reel or post you tagged
        (Instagram, Posts), a code like DRS-015, or a link from the website. Complaints, returns, payments, cancellations, wholesale and "human" go to you, and it stays quiet in that chat.
        It also stays quiet after a staff reply. What it does not understand waits for you in the inbox (on WhatsApp, the stylist answers it when the stylist is on).
      </p>
      <fieldset disabled={!canWrite}>
        <label className="check">
          <input type="checkbox" checked={form.whatsapp} onChange={(event) => setForm({ ...form, whatsapp: event.target.checked })} /> Answer on WhatsApp
        </label>
        <label className="check">
          <input type="checkbox" checked={form.instagram} onChange={(event) => setForm({ ...form, instagram: event.target.checked })} /> Answer Instagram messages
        </label>
        <div className="field">
          <label htmlFor="rp-welcome">Reply to "hi" (sent with the buttons New arrivals, Track my order, Talk to the team)</label>
          <textarea id="rp-welcome" className="input" rows={2} maxLength={500} value={form.welcome} onChange={(event) => setForm({ ...form, welcome: event.target.value })} />
          <p className="muted small-text">{"{brand}"} becomes the shop's name.</p>
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="rp-hours">Store hours</label>
            <input id="rp-hours" className="input" maxLength={120} value={form.storeHours} onChange={(event) => setForm({ ...form, storeHours: event.target.value })} placeholder="11 am to 9 pm, every day" />
          </div>
          <div className="field">
            <label htmlFor="rp-limit">Replies a chat in 24 hours (at most)</label>
            <input id="rp-limit" className="input" inputMode="numeric" value={form.dailyLimit} onChange={(event) => setForm({ ...form, dailyLimit: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="rp-pause">Quiet after a staff reply (minutes)</label>
            <input id="rp-pause" className="input" inputMode="numeric" value={form.pauseMinutes} onChange={(event) => setForm({ ...form, pauseMinutes: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="rp-hand">Quiet after handing over (hours)</label>
            <input id="rp-hand" className="input" inputMode="numeric" value={form.handoffHours} onChange={(event) => setForm({ ...form, handoffHours: event.target.value })} />
          </div>
        </div>
        <h3>Your own answers</h3>
        <p className="muted small-text">Tried first. When a message has one of the words, this answer goes instead. Add style codes to send those pieces as cards, or tick "Hand over" to pass such chats to staff.</p>
        {rules.map((rule, index) => (
          <div key={index} className="form-grid">
            <div className="field">
              <label htmlFor={`rr-k-${index}`}>Words (comma between)</label>
              <input id={`rr-k-${index}`} className="input" value={rule.keywords} onChange={(event) => change(index, { keywords: event.target.value })} placeholder="sale, offer, discount" />
            </div>
            <div className="field" style={{ gridColumn: "span 2" }}>
              <label htmlFor={`rr-r-${index}`}>Answer</label>
              <input id={`rr-r-${index}`} className="input" maxLength={900} value={rule.reply} onChange={(event) => change(index, { reply: event.target.value })} placeholder="Our winter sale: 20% off on jackets till Sunday!" />
            </div>
            <div className="field">
              <label htmlFor={`rr-c-${index}`}>Pieces (codes)</label>
              <input id={`rr-c-${index}`} className="input" value={rule.codes} onChange={(event) => change(index, { codes: event.target.value })} placeholder="JKT-004, JKT-007" />
            </div>
            <div className="field end">
              <label className="check">
                <input type="checkbox" checked={rule.handoff} onChange={(event) => change(index, { handoff: event.target.checked })} /> Hand over
              </label>
              <button type="button" className="btn small" onClick={() => setRules(rules.filter((_, i) => i !== index))}>
                Remove
              </button>
            </div>
          </div>
        ))}
        <div className="row-actions">
          <button type="button" className="btn small" onClick={() => setRules([...rules, { keywords: "", reply: "", codes: "", handoff: false }])}>
            Add an answer
          </button>
          <button className="btn" disabled={busy}>
            Save
          </button>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
    </form>
  );
}

function StylistForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const start = settings.stylist || { enabled: false, dailyLimit: 15, pauseMinutes: 120, handoffHours: 24, notes: "" };
  const [form, setForm] = useState({ enabled: start.enabled, dailyLimit: String(start.dailyLimit), pauseMinutes: String(start.pauseMinutes), handoffHours: String(start.handoffHours), notes: start.notes });
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { stylist: { enabled: form.enabled, dailyLimit: Number(form.dailyLimit) || 15, pauseMinutes: Number(form.pauseMinutes) || 0, handoffHours: Number(form.handoffHours) || 24, notes: form.notes.trim() } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>WhatsApp stylist (AI)</h2>
      <p className="muted small-text">
        When it is on, a customer's question in her own words ("do you have this in M?", "something for a sangeet under 3,000?") gets an answer from Claude with pieces in stock online, sent as a
        product list. Complaints, returns, payments, order changes and anything it is unsure of go to you in Chats, and it stays quiet in that chat. It never takes an address or a payment. Needs
        ANTHROPIC_API_KEY on the server.
      </p>
      <fieldset disabled={!canWrite}>
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} /> Let the stylist answer questions on WhatsApp
        </label>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="st-limit">Replies a chat in 24 hours (at most)</label>
            <input id="st-limit" className="input" inputMode="numeric" value={form.dailyLimit} onChange={(event) => setForm({ ...form, dailyLimit: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="st-pause">Quiet after a staff reply (minutes)</label>
            <input id="st-pause" className="input" inputMode="numeric" value={form.pauseMinutes} onChange={(event) => setForm({ ...form, pauseMinutes: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="st-hand">Quiet after handing over (hours)</label>
            <input id="st-hand" className="input" inputMode="numeric" value={form.handoffHours} onChange={(event) => setForm({ ...form, handoffHours: event.target.value })} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="st-notes">Your notes for the stylist</label>
          <textarea id="st-notes" className="input" rows={3} maxLength={1500} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Talk like our store staff. Push the new festive drop this month. Never promise same-day delivery." />
        </div>
        <button className="btn" disabled={busy}>
          Save
        </button>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
    </form>
  );
}

function InstagramForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const start = settings.instagram || { commentReplies: false, rules: [] };
  const [enabled, setEnabled] = useState(start.commentReplies);
  const [humanAgent, setHumanAgent] = useState(Boolean(start.humanAgent));
  const [matchScreenshots, setMatchScreenshots] = useState(Boolean(start.matchScreenshots));
  const [nudge, setNudge] = useState(start.nudge !== false);
  const [autoPublic, setAutoPublic] = useState(start.publicReply ?? "Sent you the details in DM!");
  const [rules, setRules] = useState(start.rules.length ? start.rules : [{ keyword: "price", reply: "Hi! Here are the details and the sizes in stock: {link}", publicReply: "Sent you a DM!" }]);
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const change = (index: number, key: "keyword" | "reply" | "publicReply", value: string) => setRules(rules.map((rule, i) => (i === index ? { ...rule, [key]: value } : rule)));
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { instagram: { commentReplies: enabled, humanAgent, matchScreenshots, nudge, publicReply: autoPublic.trim(), rules: rules.filter((rule) => rule.keyword.trim() && rule.reply.trim()) } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Instagram comments</h2>
      <p className="muted small-text">
        A comment with one of these words gets one private reply in her messages (Instagram allows one, within 7 days), and the short public reply under the comment if you write one. {"{link}"}{" "}
        becomes the website's shop page, {"{pieces}"} the pieces tagged in that post (Instagram, Posts) with price, sizes and link. The word * answers any comment. On a tagged post, a
        comment asking the price, size or details is answered with its pieces even without a word here. Never twice to the same person on the same post in 24 hours, and never inside a reply
        thread.
      </p>
      <fieldset disabled={!canWrite}>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Reply to comments with these words on their own
        </label>
        <div className="field">
          <label htmlFor="ig-auto-public">Public reply under a question on a tagged post</label>
          <input id="ig-auto-public" className="input" maxLength={200} value={autoPublic} onChange={(event) => setAutoPublic(event.target.value)} />
        </div>
        <label className="check">
          <input type="checkbox" checked={humanAgent} onChange={(event) => setHumanAgent(event.target.checked)} /> Staff may reply up to 7 days after her last message (Human Agent: tick only after Meta
          approves it for the app)
        </label>
        <label className="check">
          <input type="checkbox" checked={matchScreenshots} onChange={(event) => setMatchScreenshots(event.target.checked)} /> Find the piece in a photo she sends (a screenshot of a reel): the AI
          looks at it and suggests the piece (Gemini, under a rupee a photo). When it is sure and automatic replies are on, she gets the piece's card; otherwise staff see its guesses in the chat.
        </label>
        <label className="check">
          <input type="checkbox" checked={nudge} onChange={(event) => setNudge(event.target.checked)} /> Remind staff when pieces were sent in a chat, no order came, and the 24-hour reply window
          closes in 4 hours
        </label>
        {rules.map((rule, index) => (
          <div key={index} className="form-grid">
            <div className="field">
              <label htmlFor={`ig-k-${index}`}>Word</label>
              <input id={`ig-k-${index}`} className="input" value={rule.keyword} onChange={(event) => change(index, "keyword", event.target.value)} />
            </div>
            <div className="field" style={{ gridColumn: "span 2" }}>
              <label htmlFor={`ig-r-${index}`}>Private reply</label>
              <input id={`ig-r-${index}`} className="input" value={rule.reply} onChange={(event) => change(index, "reply", event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor={`ig-p-${index}`}>Public reply (optional)</label>
              <input id={`ig-p-${index}`} className="input" value={rule.publicReply} onChange={(event) => change(index, "publicReply", event.target.value)} />
            </div>
            <div className="field end">
              <button type="button" className="btn small" onClick={() => setRules(rules.filter((_, i) => i !== index))}>
                Remove
              </button>
            </div>
          </div>
        ))}
        <div className="row-actions">
          <button type="button" className="btn small" onClick={() => setRules([...rules, { keyword: "", reply: "", publicReply: "" }])}>
            Add a word
          </button>
          <button className="btn" disabled={busy}>
            Save
          </button>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
    </form>
  );
}

const AD_CHANNELS: [string, string][] = [["website", "Website"], ["whatsapp", "WhatsApp"], ["store", "Store bills with a phone"]];

function AdsForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const start = settings.ads || { sendPurchases: true, channels: ["website", "whatsapp", "store"] };
  const [send, setSend] = useState(start.sendPurchases);
  const [channels, setChannels] = useState<string[]>(start.channels);
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { ads: { sendPurchases: send, channels } } });
      setSaved("Saved.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Meta ads</h2>
      <p className="muted small-text">Confirmed orders go to Meta's Conversions API so it learns which ads sell (only when META_PIXEL_ID is set on the server). Only hashed phone, name and pincode leave, with the ad click when there is one. Mention it in the website's privacy policy.</p>
      <fieldset disabled={!canWrite}>
        <label className="check">
          <input type="checkbox" checked={send} onChange={(event) => setSend(event.target.checked)} /> Send confirmed orders to Meta
        </label>
        <div className="row-actions">
          {AD_CHANNELS.map(([id, label]) => (
            <label key={id} className="check">
              <input type="checkbox" checked={channels.includes(id)} onChange={(event) => setChannels(event.target.checked ? [...channels, id] : channels.filter((value) => value !== id))} /> {label}
            </label>
          ))}
        </div>
        <button className="btn" disabled={busy}>
          Save
        </button>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
    </form>
  );
}

function Suppliers({ canWrite }: { canWrite: boolean }) {
  const list = useLoad<{ suppliers: Supplier[] }>("/api/suppliers");
  const { busy, error, run } = useRun();
  const [form, setForm] = useState({ name: "", city: "", waId: "", notes: "" });
  const add = () =>
    run(async () => {
      const digits = form.waId.replace(/\D/g, "");
      await api("/api/suppliers", { method: "POST", body: { name: form.name.trim(), city: form.city.trim(), notes: form.notes.trim(), ...(digits ? { waId: digits.length === 10 ? `91${digits}` : digits } : {}) } });
      setForm({ name: "", city: "", waId: "", notes: "" });
      list.reload();
    });
  return (
    <section className="card form-card">
      <h2>Suppliers</h2>
      <table className="table plain">
        <tbody>
          {list.data?.suppliers.map((supplier) => (
            <tr key={supplier._id}>
              <td>
                {supplier.name}
                <div className="muted small-text">{supplier.notes}</div>
              </td>
              <td>{supplier.city}</td>
              <td>{supplier.waId && phone(supplier.waId)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data && !list.data.suppliers.length && <p className="muted">No suppliers yet.</p>}
      {canWrite && (
        <form className="form-grid" onSubmit={(event) => (event.preventDefault(), add())}>
          <div className="field">
            <label htmlFor="sup-name">Name</label>
            <input id="sup-name" className="input" required minLength={2} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="sup-city">City</label>
            <input id="sup-city" className="input" value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} placeholder="Surat" />
          </div>
          <div className="field">
            <label htmlFor="sup-wa">WhatsApp</label>
            <input id="sup-wa" className="input" inputMode="tel" value={form.waId} onChange={(event) => setForm({ ...form, waId: event.target.value })} />
          </div>
          <div className="field span-2">
            <label htmlFor="sup-notes">Notes</label>
            <input id="sup-notes" className="input" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Good for linen co-ords; 10-day delivery" />
          </div>
          <div className="field end">
            <button className="btn" disabled={busy}>
              Add supplier
            </button>
          </div>
        </form>
      )}
      <Notice>{error || list.error}</Notice>
    </section>
  );
}

/** Saved replies: one tap in a chat (WhatsApp or Instagram) puts the reply in the box, to change before sending. */
function SavedRepliesForm({ settings, canWrite, onSaved }: { settings: Settings; canWrite: boolean; onSaved: () => void }) {
  const [rows, setRows] = useState(settings.savedReplies?.length ? settings.savedReplies : [{ title: "", text: "" }]);
  const { busy, error, run } = useRun();
  const [saved, setSaved] = useState("");
  const change = (index: number, key: "title" | "text", value: string) => (setSaved(""), setRows(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row))));
  const move = (index: number, by: number) => {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    next.splice(Math.max(0, Math.min(next.length, index + by)), 0, row);
    setRows(next);
  };
  const save = () =>
    run(async () => {
      await api("/api/settings", { method: "PATCH", body: { savedReplies: rows.map((row) => ({ title: row.title.trim(), text: row.text.trim() })).filter((row) => row.title && row.text) } });
      forgetSavedReplies();
      setSaved("Saved. Staff see them in the chats now.");
      onSaved();
    });
  return (
    <form className="card form-card" onSubmit={(event) => (event.preventDefault(), save())}>
      <h2>Saved replies</h2>
      <p className="muted small-text">
        The answers staff give again and again. In a WhatsApp or Instagram chat they show as buttons above the reply box: one tap puts the reply in the box, to change before sending.
        {" {name}"} becomes her first name, {"{link}"} the website's shop page. Up to 30, in this order.
      </p>
      <fieldset disabled={!canWrite}>
        {rows.map((row, index) => (
          <div key={index} className="form-grid">
            <div className="field">
              <label htmlFor={`sr-t-${index}`}>Button</label>
              <input id={`sr-t-${index}`} className="input" maxLength={40} placeholder="Delivery time" value={row.title} onChange={(event) => change(index, "title", event.target.value)} />
            </div>
            <div className="field" style={{ gridColumn: "span 2" }}>
              <label htmlFor={`sr-x-${index}`}>Reply</label>
              <textarea id={`sr-x-${index}`} className="input" rows={2} maxLength={1000} value={row.text} onChange={(event) => change(index, "text", event.target.value)} />
            </div>
            <div className="field end" style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn small" onClick={() => move(index, -1)} disabled={index === 0} aria-label="Move up">
                ↑
              </button>
              <button type="button" className="btn small" onClick={() => move(index, 1)} disabled={index === rows.length - 1} aria-label="Move down">
                ↓
              </button>
              <button type="button" className="btn small" onClick={() => setRows(rows.filter((_, i) => i !== index))}>
                Remove
              </button>
            </div>
          </div>
        ))}
        <div className="row-actions">
          <button type="button" className="btn small" onClick={() => setRows([...rows, { title: "", text: "" }])} disabled={rows.length >= 30}>
            Add a reply
          </button>
          <button className="btn" disabled={busy}>
            Save
          </button>
        </div>
      </fieldset>
      <Notice>{error}</Notice>
      <Notice tone="ok">{saved}</Notice>
    </form>
  );
}
