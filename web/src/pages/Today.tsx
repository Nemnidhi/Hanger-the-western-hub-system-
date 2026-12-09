import { can, type Me } from "../api";
import { rupees } from "../format";
import { Icon } from "../icons";
import { useLive } from "../live";
import { useLoad, Notice } from "../ui";
import type { Summary } from "../types";
import { BriefCard } from "./Brief";
import { NotifyPrompt } from "./Notifications";

// The day at a glance: today's sales, the orders on their way out (and who they wait for), the
// jobs staff start most, and anything that needs a look.

const dayWords = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long" });

function greeting(hour: number) {
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

export function Today({ me }: { me: Me }) {
  const { data, error, reload } = useLoad<Summary>("/api/summary");
  useLive(["order"], reload, reload);
  const count = (...statuses: (keyof Summary["byStatus"])[]) => statuses.reduce((total, status) => total + (data?.byStatus[status] || 0), 0);
  const now = new Date();
  const first = me.user.name.split(/\s+/)[0] || me.user.name;

  const flow = [
    { label: "COD to confirm", hint: "Call or message first", n: count("awaiting_confirmation"), href: "#orders/list/awaiting_confirmation", icon: "phone", tone: "warn" },
    { label: "To pack", hint: "Confirmed and invoiced", n: count("confirmed"), href: "#orders/list/confirmed", icon: "orders", tone: "accent" },
    { label: "To ship", hint: "Book courier, add tracking", n: count("packed"), href: "#orders/list/packed", icon: "broadcasts", tone: "accent" },
    { label: "On the way", hint: "Delivered or came back", n: count("shipped"), href: "#orders/list/shipped", icon: "truck", tone: "calm" },
  ];
  const waiting = count("awaiting_confirmation", "confirmed", "packed");
  const carts = count("draft", "awaiting_payment");

  const sales = (data?.today.storePaise || 0) + (data?.today.onlinePaise || 0);
  const storeShare = sales ? Math.round(((data?.today.storePaise || 0) / sales) * 100) : 0;

  const jobs = [
    { show: can(me, "orders:write"), label: "Counter sale", hint: "Scan and bill", icon: "counter", href: "#counter" },
    { show: can(me, "catalog:read"), label: "Trial room", hint: "Pieces being tried", icon: "trial", href: "#trial" },
    { show: can(me, "stock:write"), label: "Receive stock", hint: "Count in a delivery", icon: "stock", href: "#stock" },
    { show: can(me, "catalog:write") || can(me, "studio:use"), label: "Photo studio", hint: "Model photos", icon: "studio", href: "#studio" },
    { show: can(me, "inbox:read"), label: "Chats", hint: "WhatsApp customers", icon: "chats", href: "#inbox" },
    { show: can(me, "broadcasts:send"), label: "Broadcast", hint: "Send an offer", icon: "broadcasts", href: "#broadcasts" },
  ].filter((job) => job.show);

  const alerts: { tone: string; icon: string; text: string; href: string; go: string }[] = [];
  if (data && data.needsState > 0)
    alerts.push({ tone: "warn", icon: "alert", text: `${data.needsState} confirmed order${data.needsState > 1 ? "s need" : " needs"} the delivery state checked before the invoice can be made.`, href: "#orders/list/confirmed", go: "Open orders" });
  if (data && data.lowStock > 0 && can(me, "stock:read"))
    alerts.push({ tone: "gold", icon: "hanger", text: `${data.lowStock} size${data.lowStock > 1 ? "s are" : " is"} down to the last piece.`, href: "#catalogue/low", go: "See them" });
  if (carts > 0) alerts.push({ tone: "calm", icon: "bag", text: `${carts} cart${carts > 1 ? "s" : ""} waiting on the customer: address or payment still to come.`, href: "#orders/list/open", go: "See carts" });

  return (
    <div className="page home">
      <header className="home-hero">
        <div>
          <p className="eyebrow">{dayWords.format(now)}</p>
          <h1>
            {greeting(now.getHours())}, <em>{first}</em>
          </h1>
          <p className="home-lead">{!data ? " " : waiting ? `${waiting} order${waiting > 1 ? "s are" : " is"} waiting for someone.` : "Nothing waiting on the shop floor. All caught up."}</p>
        </div>
      </header>

      <Notice>{error}</Notice>
      <NotifyPrompt />

      <section className="kpis" aria-label="Today's numbers">
        <div className="kpi kpi-main">
          <div className="kpi-glow" aria-hidden="true" />
          <span className="kpi-label">Sales today</span>
          {data ? <span className="kpi-value">{rupees(sales)}</span> : <span className="skel skel-value" />}
          <div className="sales-split" aria-hidden="true">
            <span style={{ width: `${storeShare}%` }} />
          </div>
          <div className="split-legend">
            <span>
              <i className="dot store" /> Store <b>{data ? rupees(data.today.storePaise) : "–"}</b>
            </span>
            <span>
              <i className="dot online" /> Online <b>{data ? rupees(data.today.onlinePaise) : "–"}</b>
            </span>
          </div>
        </div>
        <div className="kpi">
          <span className="kpi-icon">
            <Icon name="receipt" />
          </span>
          <span className="kpi-label">Invoices today</span>
          {data ? <span className="kpi-value">{data.today.invoices}</span> : <span className="skel skel-value" />}
        </div>
        <div className="kpi">
          <span className="kpi-icon rose">
            <Icon name="undo" />
          </span>
          <span className="kpi-label">Returns &amp; cancellations</span>
          {data ? <span className="kpi-value">{rupees(data.today.returnsPaise)}</span> : <span className="skel skel-value" />}
        </div>
      </section>

      <div className="home-grid">
        <div className="home-main">
          <section className="panel">
            <div className="panel-head">
              <h2>Orders on their way out</h2>
              <a className="panel-link" href="#orders">
                All orders <Icon name="arrow" size={15} />
              </a>
            </div>
            <ol className="flow">
              {flow.map((stage) => (
                <li key={stage.label}>
                  <a className={`stage ${stage.n ? stage.tone : "quiet"}`} href={stage.href}>
                    <span className="stage-icon">
                      <Icon name={stage.icon} size={19} />
                    </span>
                    {data ? <span className="stage-n">{stage.n}</span> : <span className="skel skel-n" />}
                    <span className="stage-label">{stage.label}</span>
                    <span className="stage-hint">{stage.hint}</span>
                  </a>
                </li>
              ))}
            </ol>
          </section>

          {can(me, "reports:read") && <BriefCard me={me} />}
        </div>

        <aside className="home-side">
          {jobs.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <h2>Start something</h2>
              </div>
              <div className="jobs">
                {jobs.map((job) => (
                  <a key={job.label} className="job" href={job.href}>
                    <span className="tile-icon">
                      <Icon name={job.icon} size={19} />
                    </span>
                    <span className="job-text">
                      <strong>{job.label}</strong>
                      <small>{job.hint}</small>
                    </span>
                  </a>
                ))}
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <h2>Needs a look</h2>
            </div>
            {!data ? (
              <span className="skel skel-line" />
            ) : alerts.length ? (
              <ul className="alerts">
                {alerts.map((alert) => (
                  <li key={alert.text} className={`alert ${alert.tone}`}>
                    <span className="alert-icon">
                      <Icon name={alert.icon} size={17} />
                    </span>
                    <span>
                      {alert.text} <a className="link-more" href={alert.href}>{alert.go} <Icon name="arrow" size={14} /></a>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="all-clear">
                <Icon name="sparkles" size={17} /> All clear. Nothing needs a look right now.
              </p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
