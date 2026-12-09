import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { api, ApiError, can, type Me } from "./api";
import { useShopName } from "./brand";
import { Shell, type NavLink } from "./Shell";
import { turnOff } from "./notify";
import { Icon } from "./icons";
import { leaveGuard, Skeleton } from "./ui";
import { SignIn } from "./pages/SignIn";

// Each page is its own file, fetched the first time it is opened: the app starts faster on phones.
const Today = lazy(() => import("./pages/Today").then((m) => ({ default: m.Today })));
const Inbox = lazy(() => import("./pages/Inbox").then((m) => ({ default: m.Inbox })));
const Orders = lazy(() => import("./pages/Orders").then((m) => ({ default: m.Orders })));
const Counter = lazy(() => import("./pages/Counter").then((m) => ({ default: m.Counter })));
const TrialRoom = lazy(() => import("./pages/TrialRoom").then((m) => ({ default: m.TrialRoom })));
const Catalogue = lazy(() => import("./pages/Catalogue").then((m) => ({ default: m.Catalogue })));
const Studio = lazy(() => import("./pages/Studio").then((m) => ({ default: m.Studio })));
const Stock = lazy(() => import("./pages/Stock").then((m) => ({ default: m.Stock })));
const Reports = lazy(() => import("./pages/Reports").then((m) => ({ default: m.Reports })));
const Broadcasts = lazy(() => import("./pages/Broadcasts").then((m) => ({ default: m.Broadcasts })));
const Customers = lazy(() => import("./pages/Customers").then((m) => ({ default: m.Customers })));
const Buying = lazy(() => import("./pages/Buying").then((m) => ({ default: m.Buying })));
const Templates = lazy(() => import("./pages/Templates").then((m) => ({ default: m.Templates })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const Team = lazy(() => import("./pages/Team").then((m) => ({ default: m.Team })));
const Account = lazy(() => import("./pages/Account").then((m) => ({ default: m.Account })));
const InvoicePrint = lazy(() => import("./pages/InvoicePrint").then((m) => ({ default: m.InvoicePrint })));
const Challan = lazy(() => import("./pages/Challan").then((m) => ({ default: m.Challan })));
const Ads = lazy(() => import("./pages/Ads").then((m) => ({ default: m.Ads })));
const Instagram = lazy(() => import("./pages/Instagram").then((m) => ({ default: m.Instagram })));
const Activity = lazy(() => import("./pages/Activity").then((m) => ({ default: m.Activity })));

type Page = "today" | "inbox" | "instagram" | "orders" | "counter" | "trial" | "catalogue" | "studio" | "stock" | "reports" | "ads" | "buying" | "customers" | "broadcasts" | "templates" | "settings" | "team" | "activity" | "account";
const PAGES: Page[] = ["today", "inbox", "instagram", "orders", "counter", "trial", "catalogue", "studio", "stock", "reports", "ads", "buying", "customers", "broadcasts", "templates", "settings", "team", "activity", "account"];

function readHash(): { page: Page; invoiceId: string; challanId: string } {
  const [first, second] = window.location.hash.replace(/^#\/?/, "").split("/");
  if (first === "invoice" && /^[0-9a-f]{24}$/.test(second || "")) return { page: "today", invoiceId: second, challanId: "" };
  if (first === "challan" && /^[0-9a-f]{24}$/.test(second || "")) return { page: "stock", invoiceId: "", challanId: second };
  return { page: (PAGES.includes(first as Page) ? first : "today") as Page, invoiceId: "", challanId: "" };
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [route, setRoute] = useState(readHash);
  const shopName = useShopName();

  const loadMe = useCallback(async () => {
    try {
      setMe(await api<Me>("/api/auth/me"));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 401) setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMe();
    const onHash = () => {
      if (leaveGuard.current && !leaveGuard.current()) return;
      setRoute(readHash());
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [loadMe]);

  // Any request answered "please sign in" (session ended elsewhere) returns to the sign-in screen.
  useEffect(() => {
    const onExpired = () => setMe(null);
    window.addEventListener("session-expired", onExpired);
    return () => window.removeEventListener("session-expired", onExpired);
  }, []);

  if (loading)
    return (
      <div className="app-splash" aria-busy="true" aria-label="Loading">
        <span className="mark">
          <Icon name="hanger" size={26} />
        </span>
      </div>
    );
  if (!me || me.next) return <SignIn me={me} onSignedIn={setMe} />;
  if (route.invoiceId)
    return (
      <Suspense fallback={null}>
        <InvoicePrint id={route.invoiceId} />
      </Suspense>
    );
  if (route.challanId)
    return (
      <Suspense fallback={null}>
        <Challan id={route.challanId} me={me} />
      </Suspense>
    );

  async function signOut() {
    // A shared shop phone stops buzzing for the person who signed out.
    await turnOff().catch(() => undefined);
    await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => undefined);
    setMe(null);
  }

  const links: (NavLink & { id: Page; show: boolean })[] = [
    { id: "today", label: "Today", icon: "today", group: "Sell", show: can(me, "orders:read") },
    { id: "counter", label: "Counter", icon: "counter", group: "Sell", show: can(me, "orders:write") },
    { id: "orders", label: "Orders", icon: "orders", group: "Sell", show: can(me, "orders:read") },
    { id: "trial", label: "Trial room", icon: "trial", group: "Sell", show: can(me, "catalog:read") },
    { id: "customers", label: "Customers", icon: "customers", group: "Sell", show: can(me, "orders:read") },
    { id: "inbox", label: "Chats", icon: "chats", group: "Chat", show: can(me, "inbox:read") },
    { id: "instagram", label: "Instagram", icon: "instagram", group: "Chat", show: can(me, "inbox:read") },
    { id: "broadcasts", label: "Broadcasts", icon: "broadcasts", group: "Chat", show: can(me, "broadcasts:send") },
    { id: "templates", label: "Templates", icon: "templates", group: "Chat", show: can(me, "templates:read") },
    { id: "catalogue", label: "Catalogue", icon: "hanger", group: "Products", show: can(me, "catalog:read") },
    { id: "studio", label: "Photo studio", icon: "studio", group: "Products", show: can(me, "catalog:write") || can(me, "studio:use") },
    { id: "stock", label: "Stock", icon: "stock", group: "Products", show: can(me, "stock:read") },
    { id: "buying", label: "Buying", icon: "buying", group: "Products", show: can(me, "reports:read") },
    { id: "reports", label: "Reports", icon: "reports", group: "Grow", show: can(me, "reports:read") },
    { id: "ads", label: "Ads", icon: "ads", group: "Grow", show: can(me, "reports:read") },
    { id: "settings", label: "Settings", icon: "settings", group: "Shop", show: can(me, "settings:read") },
    { id: "team", label: "Team", icon: "team", group: "Shop", show: can(me, "users:manage") },
    { id: "activity", label: "Activity", icon: "activity", group: "Shop", show: can(me, "activity:read") },
    { id: "account", label: "My account", icon: "account", group: "You", show: true },
  ];
  const visible = links.filter((link) => link.show);
  const current = visible.some((link) => link.id === route.page) ? route.page : visible[0].id;
  const fullHeight = current === "inbox" || current === "orders" || current === "instagram";

  return (
    <Shell me={me} shopName={shopName} links={visible} current={current} fullHeight={fullHeight} onSignOut={signOut}>
      <Suspense fallback={<div className="page"><Skeleton kind="list" rows={6} /></div>}>
        {current === "today" && <Today me={me} />}
        {current === "inbox" && <Inbox me={me} />}
        {current === "orders" && <Orders me={me} />}
        {current === "counter" && <Counter />}
        {current === "trial" && <TrialRoom me={me} />}
        {current === "catalogue" && <Catalogue me={me} />}
        {current === "studio" && <Studio me={me} />}
        {current === "stock" && <Stock me={me} />}
        {current === "reports" && <Reports />}
        {current === "ads" && <Ads />}
        {current === "instagram" && <Instagram me={me} />}
        {current === "buying" && <Buying me={me} />}
        {current === "customers" && <Customers me={me} />}
        {current === "broadcasts" && <Broadcasts />}
        {current === "templates" && <Templates me={me} />}
        {current === "settings" && <SettingsPage me={me} />}
        {current === "team" && <Team me={me} />}
        {current === "activity" && <Activity me={me} />}
        {current === "account" && <Account me={me} />}
      </Suspense>
    </Shell>
  );
}
