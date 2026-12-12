import { useState } from "react";
import { rupees, when } from "../format";
import { Notice, useLoad } from "../ui";

// Meta and Google ads on one page: spend, clicks and each platform's own purchase count per campaign,
// beside our own sales from that campaign (the website link's utm_campaign / gclid, or the
// Click-to-WhatsApp ad she tapped). ROAS is our sales divided by spend. Every other source of sales sits
// below, so the page also works with no ads running.

type Platform = "meta" | "google";
interface Campaign { id: string; platform: Platform; kind: string; name: string; spendPaise: number; impressions: number; clicks: number; platformPurchases: number; platformValuePaise: number; orders: number; salesPaise: number; roas: number | null; costPerOrderPaise: number | null }
interface PlatformTotals { connected: boolean; error: string; campaigns: number; spendPaise: number; impressions: number; clicks: number; orders: number; salesPaise: number; roas: number | null; costPerOrderPaise: number | null }
interface Other { source: string; medium: string; campaign: string; orders: number; salesPaise: number }
interface Summary {
  period: { days: number; since: string; until: string };
  connected: boolean;
  demo?: boolean;
  error: string;
  platforms: Record<Platform, PlatformTotals>;
  pixel: { connected: boolean; test: boolean; sent: number; failed: { number: number; error: string }[] };
  totals: { orders: number; salesPaise: number; spendPaise: number; adSalesPaise: number; roas: number | null };
  campaigns: Campaign[];
  others: Other[];
}

const SOURCE: Record<string, string> = { direct: "Direct", store: "In the store", creator: "Creator code", meta: "Meta", instagram: "Instagram", facebook: "Facebook", google: "Google", whatsapp: "WhatsApp" };
const roasText = (value: number | null) => (value === null ? "–" : `${value.toFixed(2)}×`);
const number = (value: number) => value.toLocaleString("en-IN");
const PLATFORM: Record<Platform, { name: string; where: string; setup: string }> = {
  meta: { name: "Meta", where: "Facebook · Instagram · WhatsApp", setup: "META_AD_ACCOUNT_ID and META_ADS_TOKEN" },
  google: { name: "Google", where: "Search · Shopping · YouTube", setup: "the GOOGLE_ADS_* keys" },
};
const KIND: Record<string, string> = { SEARCH: "Search", PERFORMANCE_MAX: "Performance Max", SHOPPING: "Shopping", VIDEO: "YouTube", DISPLAY: "Display", DEMAND_GEN: "Demand Gen" };

export function Ads() {
  const [days, setDays] = useState(7);
  const loaded = useLoad<Summary>(`/api/ads/summary?days=${days}`);
  const data = loaded.data;
  return (
    <div className="page">
      <div className="report-head">
        <h1>Ads</h1>
        <div className="chips" role="group" aria-label="Period">
          {[1, 7, 14, 30, 90].map((value) => (
            <button key={value} className={`chip${days === value ? " on" : ""}`} onClick={() => setDays(value)}>
              {value === 1 ? "Today" : `${value} days`}
            </button>
          ))}
        </div>
      </div>
      <Notice>{loaded.error}</Notice>
      {data && (
        <>
          {data.demo && <Notice>Sample ad figures for this demo shop: no ad account is connected. Sales and sources are the demo's own orders.</Notice>}
          {(["meta", "google"] as Platform[]).map((platform) =>
            data.platforms[platform].error ? (
              <Notice key={platform} tone="warn">
                {PLATFORM[platform].name}'s numbers could not be read just now: {data.platforms[platform].error}
              </Notice>
            ) : null,
          )}
          <div className="stats">
            <Stat label="Sales" value={rupees(data.totals.salesPaise)} hint={`${data.totals.orders} orders, every source`} />
            <Stat label="Ad spend" value={rupees(data.totals.spendPaise)} hint="Meta + Google, this period" />
            <Stat label="Sales from ads" value={rupees(data.totals.adSalesPaise)} hint="Orders we can trace to a campaign" />
            <Stat label="Return on ad spend" value={roasText(data.totals.roas)} hint="Sales from ads / spend" />
          </div>

          <div className="ad-platforms">
            {(["meta", "google"] as Platform[]).map((platform) => {
              const row = data.platforms[platform];
              const share = data.totals.spendPaise ? Math.round((row.spendPaise / data.totals.spendPaise) * 100) : 0;
              return (
                <section key={platform} className={`ad-platform ${platform}`}>
                  <header>
                    <span className={`ad-dot ${platform}`} aria-hidden="true" />
                    <div>
                      <strong>{PLATFORM[platform].name}</strong>
                      <div className="muted small-text">{PLATFORM[platform].where}</div>
                    </div>
                    {row.connected ? <span className="badge accent">{row.campaigns} campaigns</span> : <span className="badge">Not connected</span>}
                  </header>
                  {row.connected ? (
                    <>
                      <div className="ad-figures">
                        <div><span className="muted">Spend</span><b>{rupees(row.spendPaise)}</b></div>
                        <div><span className="muted">Our sales</span><b>{rupees(row.salesPaise)}</b></div>
                        <div><span className="muted">ROAS</span><b className={row.roas !== null && row.roas < 1 ? "bad" : ""}>{roasText(row.roas)}</b></div>
                        <div><span className="muted">Orders</span><b>{row.orders}</b></div>
                        <div><span className="muted">Clicks</span><b>{number(row.clicks)}</b></div>
                        <div><span className="muted">Per order</span><b>{row.costPerOrderPaise === null ? "–" : rupees(row.costPerOrderPaise)}</b></div>
                      </div>
                      <div className="ad-share" title={`${share}% of all ad spend`}>
                        <span style={{ width: `${share}%` }} />
                      </div>
                      <div className="muted small-text">{share}% of this period's ad spend</div>
                    </>
                  ) : (
                    <p className="muted small-text">Set {PLATFORM[platform].setup} on the server to read spend and clicks here. Sales from it still show under Other sources.</p>
                  )}
                </section>
              );
            })}
          </div>

          <h2 className="section-title">Campaigns</h2>
          {data.campaigns.length ? (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Campaign</th>
                    <th className="num">Spend</th>
                    <th className="num">Clicks</th>
                    <th className="num">Platform says</th>
                    <th className="num">Our orders</th>
                    <th className="num">Our sales</th>
                    <th className="num">ROAS</th>
                    <th className="num">Per order</th>
                  </tr>
                </thead>
                <tbody>
                  {data.campaigns.map((row) => (
                    <tr key={`${row.platform}:${row.id}`}>
                      <td>
                        <span className={`ad-dot ${row.platform}`} aria-hidden="true" /> <strong>{row.name || row.id}</strong>
                        <div className="muted small-text">
                          {PLATFORM[row.platform].name}
                          {row.kind ? ` · ${KIND[row.kind] || row.kind.toLowerCase()}` : ""} · {number(row.impressions)} seen
                        </div>
                      </td>
                      <td className="num">{rupees(row.spendPaise)}</td>
                      <td className="num">{number(row.clicks)}</td>
                      <td className="num">{row.platformPurchases ? `${row.platformPurchases} · ${rupees(row.platformValuePaise)}` : "–"}</td>
                      <td className="num">{row.orders || "–"}</td>
                      <td className="num">{row.salesPaise ? rupees(row.salesPaise) : "–"}</td>
                      <td className={`num${row.roas !== null && row.roas < 1 ? " bad" : ""}`}>{roasText(row.roas)}</td>
                      <td className="num">{row.costPerOrderPaise === null ? "–" : rupees(row.costPerOrderPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">{data.platforms.meta.connected || data.platforms.google.connected ? "No campaign spent anything in this period." : "Connect an ad account to see campaigns here."}</p>
          )}
          <p className="muted small-text">
            "Platform says" is Meta's or Google's own count of purchases. "Our orders" are the ones that came through a campaign's own link or Click-to-WhatsApp ad. Put{" "}
            <code>utm_campaign</code> = the campaign's name on every Meta ad's website link; in Google Ads keep auto-tagging on and set the tracking template's utm_campaign to{" "}
            {"{campaignid}"} or the campaign's name.
          </p>

          <h2 className="section-title">Other sources</h2>
          {data.others.length ? (
            <div className="table-scroll">
              <table className="table plain">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Campaign / code</th>
                    <th className="num">Orders</th>
                    <th className="num">Sales</th>
                  </tr>
                </thead>
                <tbody>
                  {data.others.map((row) => (
                    <tr key={`${row.source}|${row.medium}|${row.campaign}`}>
                      <td>
                        {SOURCE[row.source] || row.source}
                        {row.medium && row.source !== "store" ? <span className="muted"> · {row.medium}</span> : null}
                      </td>
                      <td>{row.campaign || <span className="muted">–</span>}</td>
                      <td className="num">{row.orders}</td>
                      <td className="num">{rupees(row.salesPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No sales in this period.</p>
          )}

          <h2 className="section-title">Purchases sent to Meta</h2>
          <p className="muted">
            {data.pixel.connected
              ? `${data.pixel.sent} confirmed orders sent to the Conversions API in this period${data.pixel.test ? " (test events only: META_TEST_EVENT_CODE is set)" : ""}. Only hashed phone, name and pincode leave, with the ad click when there is one.`
              : "Not connected: set META_PIXEL_ID and META_ADS_TOKEN on the server to send confirmed orders to Meta, so it learns which ads sell."}
          </p>
          {data.pixel.failed.length > 0 && (
            <Notice tone="warn">
              Meta refused: {data.pixel.failed.map((row) => `order ${row.number} (${row.error})`).join("; ")}
            </Notice>
          )}
          <p className="muted small-text">Period {when(data.period.since)} to {when(data.period.until)}. Meta's numbers are refreshed every 15 minutes.</p>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat">
      <div className="muted">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="muted small-text">{hint}</div>}
    </div>
  );
}
