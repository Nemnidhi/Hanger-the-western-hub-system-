import { RetryableError } from "../jobs/queue.js";

// Google Ads, on the brand's own Google Ads account: spend, clicks and Google's own conversions per
// campaign, read with the Google Ads API (searchStream + GAQL) for the Ads page, beside Meta's. Our own
// sales from a Google campaign come from the website link: auto-tagging's gclid, and utm_campaign =
// the campaign's name or {campaignid} in the account's tracking template.
// Needs: a developer token, an OAuth client and a refresh token for a user with access to the account
// (scope https://www.googleapis.com/auth/adwords), the account's customer id, and, when that user signs
// in through a manager account, the manager's id (GOOGLE_ADS_LOGIN_CUSTOMER_ID).

const ymd = (date) => date.toISOString().slice(0, 10);
const digits = (value) => String(value || "").replace(/\D/g, "");
const cache = new Map();
let token = { value: "", until: 0 };

export function googleConnected(config) {
  return Boolean(config.GOOGLE_ADS_CUSTOMER_ID && config.GOOGLE_ADS_DEVELOPER_TOKEN && config.GOOGLE_ADS_CLIENT_ID && config.GOOGLE_ADS_CLIENT_SECRET && config.GOOGLE_ADS_REFRESH_TOKEN);
}

async function googleFetch({ fetchImpl, url, init, what }) {
  let response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    throw new RetryableError(`Could not reach Google (${what}): ${error?.message || error}`);
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  const detail = Array.isArray(data) ? data[0]?.error : data?.error;
  const message = `Google refused ${what} (HTTP ${response.status}): ${detail?.message || data?.error_description || detail || "no details"}`;
  if (response.status === 429 || response.status >= 500) throw new RetryableError(message);
  throw Object.assign(new Error(message), { permanent: true, status: response.status });
}

/** A short-lived access token from the refresh token, kept until a minute before it expires. */
async function accessToken({ config, fetchImpl }) {
  if (token.value && Date.now() < token.until) return token.value;
  const body = new URLSearchParams({ grant_type: "refresh_token", client_id: config.GOOGLE_ADS_CLIENT_ID, client_secret: config.GOOGLE_ADS_CLIENT_SECRET, refresh_token: config.GOOGLE_ADS_REFRESH_TOKEN });
  const data = await googleFetch({ fetchImpl, url: config.GOOGLE_OAUTH_TOKEN_URL, init: { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body }, what: "the sign-in" });
  token = { value: String(data.access_token || ""), until: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000 - 60_000 };
  return token.value;
}

/** Spend, clicks and Google's conversions per campaign over a period (15 minutes cached). */
export async function googleInsights({ config, fetchImpl = fetch, since, until }) {
  const customer = digits(config.GOOGLE_ADS_CUSTOMER_ID);
  const key = `${customer}:${ymd(since)}:${ymd(until)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit.rows;
  const query = `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '${ymd(since)}' AND '${ymd(until)}' AND metrics.impressions > 0`;
  const headers = {
    Authorization: `Bearer ${await accessToken({ config, fetchImpl })}`,
    "developer-token": config.GOOGLE_ADS_DEVELOPER_TOKEN,
    "Content-Type": "application/json",
    ...(config.GOOGLE_ADS_LOGIN_CUSTOMER_ID ? { "login-customer-id": digits(config.GOOGLE_ADS_LOGIN_CUSTOMER_ID) } : {}),
  };
  const url = `${config.GOOGLE_ADS_API_BASE.replace(/\/$/, "")}/${config.GOOGLE_ADS_API_VERSION}/customers/${customer}/googleAds:searchStream`;
  const batches = await googleFetch({ fetchImpl, url, init: { method: "POST", headers, body: JSON.stringify({ query }) }, what: "the report" });
  const rows = [];
  for (const batch of Array.isArray(batches) ? batches : [batches]) {
    for (const row of Array.isArray(batch?.results) ? batch.results : []) {
      const metrics = row.metrics || {};
      rows.push({
        campaignId: String(row.campaign?.id || ""),
        campaignName: String(row.campaign?.name || ""),
        kind: String(row.campaign?.advertisingChannelType || ""),
        spendPaise: Math.round((Number(metrics.costMicros) || 0) / 10_000),
        impressions: Number(metrics.impressions) || 0,
        clicks: Number(metrics.clicks) || 0,
        platformPurchases: Math.round((Number(metrics.conversions) || 0) * 10) / 10,
        platformValuePaise: Math.round((Number(metrics.conversionsValue) || 0) * 100),
      });
    }
  }
  cache.set(key, { at: Date.now(), rows });
  return rows;
}

/** Sample Google figures for a demo shop (DEMO_MODE only). */
export function demoGoogleInsights(days) {
  const daily = [
    { campaignId: "demo-g1", campaignName: "Search - brand", kind: "SEARCH", spend: 70, impressions: 380, clicks: 34, purchases: 0.3 },
    { campaignId: "demo-g2", campaignName: "Performance Max - dresses", kind: "PERFORMANCE_MAX", spend: 180, impressions: 5200, clicks: 61, purchases: 0.35 },
    { campaignId: "demo-g3", campaignName: "YouTube - new arrivals", kind: "VIDEO", spend: 60, impressions: 7400, clicks: 12, purchases: 0.05 },
  ];
  return daily.map((row) => ({
    campaignId: row.campaignId,
    campaignName: row.campaignName,
    kind: row.kind,
    spendPaise: row.spend * 100 * days,
    impressions: row.impressions * days,
    clicks: row.clicks * days,
    platformPurchases: Math.round(row.purchases * days),
    platformValuePaise: Math.round(row.purchases * days) * 2_400_00,
  }));
}

/** Test hook: forget the cached token and reports. */
export function resetGoogleCache() {
  cache.clear();
  token = { value: "", until: 0 };
}
