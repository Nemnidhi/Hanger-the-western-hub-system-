import "dotenv/config";
import { z } from "zod";

// Optional settings may be left empty in the .env file; empty means "not set".
const optional = (schema) => z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

// Every setting is checked once, at start-up. A missing or malformed value stops the process with a
// clear message instead of surfacing later as a failed order or a lost WhatsApp message.
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4200),
  // Only nginx and the shop site on this machine talk to the API; nothing outside reaches the port.
  HOST: z.string().min(1).default("127.0.0.1"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
  TENANT_ID: z.string().regex(/^[a-z0-9-]{2,40}$/, "TENANT_ID: lowercase letters, digits and dashes"),

  // The brand's own Meta app and WhatsApp number (Nemnidhi connects as tech partner).
  WHATSAPP_APP_SECRET: z.string().min(16, "WHATSAPP_APP_SECRET looks too short"),
  WHATSAPP_VERIFY_TOKEN: z.string().min(16, "WHATSAPP_VERIFY_TOKEN must be at least 16 characters"),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1, "WHATSAPP_ACCESS_TOKEN is required"),
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d+$/, "WHATSAPP_PHONE_NUMBER_ID is Meta's numeric id"),
  WHATSAPP_BUSINESS_ACCOUNT_ID: optional(z.string().regex(/^\d+$/, "WHATSAPP_BUSINESS_ACCOUNT_ID is Meta's numeric id")),
  // The Meta commerce catalogue that WhatsApp and Instagram show. Empty: no catalogue sync.
  META_CATALOG_ID: optional(z.string().regex(/^\d+$/, "META_CATALOG_ID is Meta's numeric id")),
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v24.0"),
  // Only tests point this elsewhere (a local stand-in for Meta).
  META_GRAPH_BASE: z.url().default("https://graph.facebook.com"),

  // 32 random bytes as 64 hex characters: encrypts staff two-step login secrets.
  DATA_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "DATA_ENCRYPTION_KEY must be 64 hex characters (32 bytes)"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  // Website sign-in codes for the whole shop in 24 hours (each is a paid WhatsApp message).
  SHOP_CODES_PER_DAY: z.coerce.number().int().min(10).max(100000).default(300),
  // Folder with the built staff app. When set, the API process serves it too.
  WEB_DIST_DIR: optional(z.string()),
  // The brand's website, used for product links in the Meta catalogue (e.g. https://thehanger.in).
  PUBLIC_STORE_URL: optional(z.url()),
  // This server's own public address (product photos are served from it, and Meta fetches them).
  PUBLIC_BASE_URL: optional(z.url()),
  // Where uploaded product photos are kept.
  UPLOAD_DIR: z.string().default("../.data/uploads"),

  // Payment gateway: Razorpay on the brand's own account. Without these, cash on delivery only.
  RAZORPAY_KEY_ID: optional(z.string()),
  RAZORPAY_KEY_SECRET: optional(z.string()),
  RAZORPAY_WEBHOOK_SECRET: optional(z.string().min(8)),
  RAZORPAY_API_BASE: z.url().default("https://api.razorpay.com"),

  // SMS backup for order updates when WhatsApp cannot deliver. India needs DLT registration.
  SMS_PROVIDER: z.enum(["none", "msg91"]).default("none"),
  MSG91_AUTH_KEY: optional(z.string().min(8)),
  MSG91_TEMPLATE_ORDER_UPDATE: optional(z.string().min(4)),
  MSG91_TEMPLATE_DELIVERY_CODE: optional(z.string().min(4)),
  MSG91_API_BASE: z.url().default("https://control.msg91.com"),

  // Photo studio. Write-ups by Claude (Anthropic API key on the brand's own account); product
  // photos (clean background, shadow, AI model / ghost mannequin) by Photoroom's image editing API.
  // Either can be left empty: that part of the studio says it is not connected.
  ANTHROPIC_API_KEY: optional(z.string().min(20)),
  // Sonnet writes a listing as well for half of Opus's price.
  STUDIO_COPY_MODEL: z.string().default("claude-sonnet-5-5"),
  // The WhatsApp stylist, on the same Anthropic key.
  STYLIST_MODEL: z.string().default("claude-opus-5-5"),
  PHOTOROOM_API_KEY: optional(z.string().min(10)),
  PHOTOROOM_API_BASE: z.url().default("https://image-api.photoroom.com"),
  // Photoroom's Remove Background API (the cheap basic plan): the cut-out behind the white and backdrop photos.
  PHOTOROOM_SEGMENT_BASE: z.url().default("https://sdk.photoroom.com"),
  // The website rail shows studio cut-outs only when they are clean (auto: not with a sandbox key).
  SHOWCASE_CUTOUTS: z.enum(["auto", "always", "never"]).default("auto"),
  // Google's Gemini image model for the AI model photos (about a third of Photoroom's price).
  GEMINI_API_KEY: optional(z.string().min(20)),
  GEMINI_API_BASE: z.url().default("https://generativelanguage.googleapis.com"),
  GEMINI_IMAGE_MODEL: z.string().default("gemini-nano-banana-2.1"),
  GEMINI_IMAGE_SIZE: z.enum(["1K", "2K", "4K"]).default("2K"),
  // The write-ups on the same Google key (about Rs 1 a piece). "auto": Claude when its key is set, else Gemini.
  GEMINI_COPY_MODEL: z.string().default("gemini-3.8-flash"),
  STUDIO_COPY_BY: z.enum(["auto", "claude", "gemini"]).default("auto"),
  // What the studio's outside services charge, in US dollars, for the cost shown per piece and the
  // monthly limit. Change them when the providers change their prices.
  STUDIO_PRICE_CUTOUT_USD: z.coerce.number().min(0).default(0.02),
  STUDIO_PRICE_PHOTOROOM_EDIT_USD: z.coerce.number().min(0).default(0.1),
  STUDIO_PRICE_GEMINI_USD: z.coerce.number().min(0).default(0.0504),
  USD_INR: z.coerce.number().min(1).default(88),
  // A sales demo on a public server: allows the stand-ins below in production. Only with a database
  // whose name contains "demo", so it can never be switched on over a real shop's data.
  DEMO_MODE: z.preprocess((value) => value === "true" || value === true, z.boolean()).default(false),
  // Development, tests and demos only: a local stand-in that returns the photo as it is and a template
  // write-up, so the studio can be tried without either account. Refused in production.
  STUDIO_STAND_IN: z.preprocess((value) => value === "true" || value === true, z.boolean()).default(false),
  // With STUDIO_STAND_IN, also a stand-in for Gemini (photos returned as given, recolours tinted), so the
  // AI photo screens can be tried locally. Development only, like STUDIO_STAND_IN.
  STUDIO_STAND_IN_GEMINI: z.preprocess((value) => value === "true" || value === true, z.boolean()).default(false),
  // Development, tests and demos only: website sign-in codes are returned to the page instead of sent on
  // WhatsApp when no template is set. Refused in production.
  SHOP_CODE_STAND_IN: z.preprocess((value) => value === "true" || value === true, z.boolean()).default(false),
  // Development, tests and demos only: a rule-based stand-in for the WhatsApp stylist. Refused in production.
  STYLIST_STAND_IN: z.preprocess((value) => value === "true" || value === true, z.boolean()).default(false),

  // Meta ads, on the brand's own Business Manager: the pixel (dataset) that receives purchases through
  // the Conversions API, the ad account the Ads page reads, and a system-user token with ads_read and
  // ads_management. META_TEST_EVENT_CODE sends events to Events Manager's test tab only.
  META_PIXEL_ID: optional(z.string().regex(/^\d+$/, "META_PIXEL_ID is Meta's numeric id")),
  META_AD_ACCOUNT_ID: optional(z.string().regex(/^\d+$/, "META_AD_ACCOUNT_ID: the number, without act_")),
  META_ADS_TOKEN: optional(z.string().min(20)),
  META_TEST_EVENT_CODE: optional(z.string().max(40)),
  // Google Analytics 4: the Measurement Protocol's API secret (GA4 > Admin > Data streams > the web
  // stream > Measurement Protocol API secrets). With it, confirmed website orders and their refunds go
  // to GA4 from the server (the measurement id itself is in Settings > Website).
  GA4_API_SECRET: optional(z.string().max(80)),

  // Google Ads, on the brand's own account: the Ads page reads spend and clicks per campaign beside
  // Meta's. A developer token (Google Ads API Center), an OAuth client and a refresh token for a user
  // with access (scope adwords), the account's customer id, and the manager's id when signing in through one.
  GOOGLE_ADS_CUSTOMER_ID: optional(z.string().trim().regex(/^\d{3}-?\d{3}-?\d{4}$/, "GOOGLE_ADS_CUSTOMER_ID: the 10-digit account id")),
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: optional(z.string().trim().regex(/^\d{3}-?\d{3}-?\d{4}$/, "GOOGLE_ADS_LOGIN_CUSTOMER_ID: the manager's 10-digit id")),
  GOOGLE_ADS_DEVELOPER_TOKEN: optional(z.string().min(10)),
  GOOGLE_ADS_CLIENT_ID: optional(z.string().min(10)),
  GOOGLE_ADS_CLIENT_SECRET: optional(z.string().min(10)),
  GOOGLE_ADS_REFRESH_TOKEN: optional(z.string().min(10)),
  GOOGLE_ADS_API_BASE: z.url().default("https://googleads.googleapis.com"),
  GOOGLE_ADS_API_VERSION: z.string().regex(/^v\d+$/).default("v26"),
  GOOGLE_OAUTH_TOKEN_URL: z.url().default("https://oauth2.googleapis.com/token"),

  // Instagram messages and comments, on the brand's professional account (Instagram API with Instagram
  // Login). The webhook is signed with the app secret (the WhatsApp app's when not set).
  INSTAGRAM_ACCOUNT_ID: optional(z.string().regex(/^\d+$/, "INSTAGRAM_ACCOUNT_ID is Meta's numeric id")),
  INSTAGRAM_ACCESS_TOKEN: optional(z.string().min(20)),
  INSTAGRAM_APP_SECRET: optional(z.string().min(16)),
  INSTAGRAM_GRAPH_BASE: z.url().default("https://graph.instagram.com"),

  // Courier booking through Shiprocket, on the brand's own Shiprocket account. Use a separate API
  // user (Shiprocket > Settings > API), not the main login. "none": tracking numbers are typed in by hand.
  // A reviewer's sign-in (Razorpay / Meta checking the website): this one number signs in with this
  // fixed code instead of a WhatsApp code. Its orders can only be paid online and are marked TEST.
  // Leave both empty once the review is done.
  REVIEW_LOGIN_PHONE: optional(z.string().trim().regex(/^[6-9]\d{9}$/, "REVIEW_LOGIN_PHONE: a 10-digit mobile number")),
  REVIEW_LOGIN_CODE: optional(z.string().trim().regex(/^\d{6}$/, "REVIEW_LOGIN_CODE: 6 digits")),
  SHIPPING_PROVIDER: z.enum(["none", "shiprocket"]).default("none"),
  SHIPROCKET_EMAIL: optional(z.email()),
  SHIPROCKET_PASSWORD: optional(z.string().min(6)),
  // Sent by Shiprocket as x-api-key on every tracking update (set the same token in its webhook page).
  SHIPROCKET_WEBHOOK_TOKEN: optional(z.string().min(16, "SHIPROCKET_WEBHOOK_TOKEN must be at least 16 characters")),
  // Only tests and the demo point this elsewhere (a local stand-in for Shiprocket).
  SHIPROCKET_API_BASE: z.url().default("https://apiv2.shiprocket.in/v1/external"),

  // Notifications on staff phones and computers (web push). One key pair for the shop, made once with
  // "npx web-push generate-vapid-keys"; changing it signs every device out of notifications.
  // Empty: no push (the staff app still shows new chats and orders while it is open).
  WEB_PUSH_PUBLIC_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{80,100}$/, "WEB_PUSH_PUBLIC_KEY: the public key from generate-vapid-keys")),
  WEB_PUSH_PRIVATE_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{40,50}$/, "WEB_PUSH_PRIVATE_KEY: the private key from generate-vapid-keys")),
  // Who the push services may contact about this sender: mailto: or the shop's https address.
  WEB_PUSH_SUBJECT: optional(z.string().regex(/^(mailto:\S+@\S+|https:\/\/\S+)$/, "WEB_PUSH_SUBJECT: mailto:someone@shop or https://the-shop")),
}).superRefine((value, ctx) => {
  const razorpay = [value.RAZORPAY_KEY_ID, value.RAZORPAY_KEY_SECRET, value.RAZORPAY_WEBHOOK_SECRET].filter(Boolean).length;
  if (razorpay && razorpay < 3) ctx.addIssue({ code: "custom", path: ["RAZORPAY_KEY_ID"], message: "Set all three Razorpay settings, or none" });
  if (Boolean(value.REVIEW_LOGIN_PHONE) !== Boolean(value.REVIEW_LOGIN_CODE)) ctx.addIssue({ code: "custom", path: ["REVIEW_LOGIN_PHONE"], message: "Set both REVIEW_LOGIN_PHONE and REVIEW_LOGIN_CODE, or neither" });
  const live = value.NODE_ENV === "production" && !value.DEMO_MODE;
  if (value.DEMO_MODE && !/\/[^/?]*demo[^/?]*(\?|$)/i.test(value.MONGODB_URI)) ctx.addIssue({ code: "custom", path: ["DEMO_MODE"], message: "DEMO_MODE needs a database with demo in its name" });
  if (value.STUDIO_STAND_IN && live) ctx.addIssue({ code: "custom", path: ["STUDIO_STAND_IN"], message: "STUDIO_STAND_IN is for development only" });
  if (value.STYLIST_STAND_IN && live) ctx.addIssue({ code: "custom", path: ["STYLIST_STAND_IN"], message: "STYLIST_STAND_IN is for development only" });
  const googleKeys = ["GOOGLE_ADS_CUSTOMER_ID", "GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET", "GOOGLE_ADS_REFRESH_TOKEN"];
  if (googleKeys.some((key) => value[key]) && !googleKeys.every((key) => value[key])) ctx.addIssue({ code: "custom", path: ["GOOGLE_ADS_CUSTOMER_ID"], message: `Google Ads needs all of ${googleKeys.join(", ")}` });
  if ((value.META_PIXEL_ID || value.META_AD_ACCOUNT_ID) && !value.META_ADS_TOKEN) ctx.addIssue({ code: "custom", path: ["META_ADS_TOKEN"], message: "META_ADS_TOKEN is needed for META_PIXEL_ID / META_AD_ACCOUNT_ID" });
  if (Boolean(value.INSTAGRAM_ACCOUNT_ID) !== Boolean(value.INSTAGRAM_ACCESS_TOKEN)) ctx.addIssue({ code: "custom", path: ["INSTAGRAM_ACCOUNT_ID"], message: "Set INSTAGRAM_ACCOUNT_ID and INSTAGRAM_ACCESS_TOKEN together" });
  if (Boolean(value.WEB_PUSH_PUBLIC_KEY) !== Boolean(value.WEB_PUSH_PRIVATE_KEY)) ctx.addIssue({ code: "custom", path: ["WEB_PUSH_PUBLIC_KEY"], message: "Set WEB_PUSH_PUBLIC_KEY and WEB_PUSH_PRIVATE_KEY together" });
  if (value.SHOP_CODE_STAND_IN && live) ctx.addIssue({ code: "custom", path: ["SHOP_CODE_STAND_IN"], message: "SHOP_CODE_STAND_IN is for development only" });
  if (value.SHIPPING_PROVIDER === "shiprocket") {
    for (const name of ["SHIPROCKET_EMAIL", "SHIPROCKET_PASSWORD", "SHIPROCKET_WEBHOOK_TOKEN"]) {
      if (!value[name]) ctx.addIssue({ code: "custom", path: [name], message: `${name} is required for SHIPPING_PROVIDER=shiprocket` });
    }
  }
  if (value.SMS_PROVIDER === "msg91") {
    for (const name of ["MSG91_AUTH_KEY", "MSG91_TEMPLATE_ORDER_UPDATE", "MSG91_TEMPLATE_DELIVERY_CODE"]) {
      if (!value[name]) ctx.addIssue({ code: "custom", path: [name], message: `${name} is required for SMS_PROVIDER=msg91` });
    }
  }
});

export function loadConfig(env = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `- ${issue.path.join(".") || "config"}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n${lines.join("\n")}`);
  }
  return Object.freeze(result.data);
}
