import type { ShopInfo } from "./types";

// Google's structured data for the shop itself and for its delivery and exchange terms, from the
// owner's own settings (so search results never promise what the shop does not give).

/** The delivery time in the owner's shipping note ("3 to 7 days"), else 3 to 7 days. */
export function deliveryDays(info: ShopInfo | null | undefined): { min: number; max: number } {
  const found = /(\d{1,2})\s*(?:to|-|–)\s*(\d{1,2})\s*(?:working\s+)?days/i.exec(info?.shippingNote || "");
  const min = found ? Number(found[1]) : 3;
  const max = found ? Number(found[2]) : 7;
  return max >= min ? { min, max } : { min: max, max: min };
}

/** The exchange window in the owner's returns note ("within 2 working days"), else 2 days. */
export function exchangeDays(info: ShopInfo | null | undefined): number {
  const found = /within\s+(\d{1,2})\s*(?:working\s+)?days?/i.exec(info?.returnsNote || "");
  return found ? Number(found[1]) : 2;
}

/**
 * Each offer's shipping (India-wide) and exchange terms. The delivery charge is what checkout adds on
 * this piece bought alone: the owner's charge, free from the free-delivery amount up (as the feed says).
 */
export function offerTerms(info: ShopInfo | null | undefined, pricePaise = 0) {
  const days = deliveryDays(info);
  const charge = info?.deliveryPaise || 0;
  const freeFrom = info?.freeDeliveryAbovePaise || 0;
  const deliveryPaise = !charge || (freeFrom > 0 && pricePaise >= freeFrom) ? 0 : charge;
  return {
    shippingDetails: {
      "@type": "OfferShippingDetails",
      shippingRate: { "@type": "MonetaryAmount", value: (deliveryPaise / 100).toFixed(2), currency: "INR" },
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "IN" },
      deliveryTime: {
        "@type": "ShippingDeliveryTime",
        handlingTime: { "@type": "QuantitativeValue", minValue: 1, maxValue: 2, unitCode: "DAY" },
        transitTime: { "@type": "QuantitativeValue", minValue: days.min, maxValue: days.max, unitCode: "DAY" },
      },
    },
    hasMerchantReturnPolicy: {
      "@type": "MerchantReturnPolicy",
      applicableCountry: "IN",
      returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
      merchantReturnDays: exchangeDays(info),
      returnMethod: "https://schema.org/ReturnByMail",
      refundType: "https://schema.org/ExchangeRefund",
      itemCondition: "https://schema.org/NewCondition",
    },
  };
}

/** A page's place in the shop, for Google's breadcrumbs. */
export function breadcrumbs(base: string, rows: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: rows.map((row, index) => ({ "@type": "ListItem", position: index + 1, name: row.name, item: `${base}${row.path}` })),
  };
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAY = "mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const dayIndex = (word: string) => ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(word.slice(0, 3).toLowerCase());
const TIME = "\\d{1,2}(?:[:.]\\d{2})?\\s*(?:[ap]\\.?m\\.?)?|noon|midnight";
const TIME_RANGE = new RegExp(`(${TIME})\\s*(?:-|–|—|to|till|until)\\s*(${TIME})`, "i");
const DAY_PARTS = new RegExp(`\\b(${DAY})\\b\\s*(?:-|–|—|to)\\s*\\b(${DAY})\\b|\\b(${DAY})\\b|\\b(every\\s*day|everyday|daily|all\\s*days|7\\s*days|all\\s*week|weekdays|weekends?)\\b`, "gi");

/** One time ("11 am", "9.30", "noon") as hours and minutes; the am/pm as written, or "" when left out. */
function readTime(text: string): { h: number; m: number; half: "am" | "pm" | "" } | null {
  const word = text.trim().toLowerCase();
  if (word === "noon") return { h: 12, m: 0, half: "pm" };
  if (word === "midnight") return { h: 12, m: 0, half: "am" };
  const found = /^(\d{1,2})(?:[:.](\d{2}))?\s*(?:([ap])\.?m\.?)?$/.exec(word);
  if (!found) return null;
  const h = Number(found[1]);
  const m = Number(found[2] || 0);
  if (h > 24 || m > 59) return null;
  return { h, m, half: found[3] === "a" ? "am" : found[3] === "p" ? "pm" : "" };
}

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** "11 am – 9:30 pm" (or "11-9.30", "12 - 8 pm") as Google's opens/closes, guessing a left-out am/pm the way a shopper reads it. */
function readRange(open: string, close: string): { opens: string; closes: string } | null {
  const a = readTime(open);
  const b = readTime(close);
  if (!a || !b) return null;
  const written = (t: { h: number; m: number; half: string }) => ((t.half === "am" ? t.h % 12 : t.half === "pm" ? (t.h % 12) + 12 : t.h) * 60 + t.m);
  // Opening with no am/pm: "at 1" to "at 6" is the afternoon; 7 to 12 the morning (12 is noon).
  const opens = a.half || a.h > 12 ? written(a) : (a.h >= 1 && a.h <= 6 ? a.h + 12 : a.h) * 60 + a.m;
  // Closing with no am/pm: "9" after an 11 am opening is 9 pm. A bare "12" (noon or midnight?) is not guessed.
  let closes: number;
  if (b.half || b.h > 12) closes = written(b);
  else if (b.h === 12) return null;
  else closes = b.h * 60 + b.m <= opens ? (b.h + 12) * 60 + b.m : b.h * 60 + b.m;
  // Midnight (12 am, or 24:00) is the end of the day for Google.
  if (closes === 0 || closes >= 24 * 60) closes = 23 * 60 + 59;
  if (opens >= 24 * 60 || closes <= opens) return null;
  return { opens: clock(opens), closes: clock(closes) };
}

/**
 * The owner's store hours in words ("Every day, 11 am – 9:30 pm", "Mon-Sat 11 am - 9 pm, Sun 12 - 8 pm",
 * "Mon–Sat 11–9, Sunday closed") as Google's opening hours. Anything it cannot read is left out, never guessed into
 * wrong hours: then Google shows no hours, as before.
 */
export function openingHours(text: string | null | undefined) {
  const rows: { days: number[]; opens: string; closes: string }[] = [];
  let carried: number[] = [];
  for (const part of String(text || "").split(/[,;|\n]+/)) {
    const days: number[] = [];
    for (const found of part.matchAll(DAY_PARTS)) {
      if (found[1] && found[2]) {
        const from = dayIndex(found[1]);
        const to = dayIndex(found[2]);
        for (let i = from, n = 0; n < 7; i = (i + 1) % 7, n++) {
          days.push(i);
          if (i === to) break;
        }
      } else if (found[3]) days.push(dayIndex(found[3]));
      else {
        const word = found[4].toLowerCase().replace(/\s+/g, "");
        days.push(...(word === "weekdays" ? [0, 1, 2, 3, 4] : word.startsWith("weekend") ? [5, 6] : [0, 1, 2, 3, 4, 5, 6]));
      }
    }
    const range = TIME_RANGE.exec(part);
    if (/\bclosed\b|\boff\b|\bholiday\b/i.test(part)) {
      carried = [];
      continue;
    }
    if (!range) {
      carried = [...carried, ...days];
      continue;
    }
    const times = readRange(range[1], range[2]);
    const on = [...carried, ...days];
    carried = [];
    if (!times) continue;
    rows.push({ days: on.length ? [...new Set(on)] : [0, 1, 2, 3, 4, 5, 6], ...times });
  }
  // A day given twice keeps its first hours.
  const seen = new Set<number>();
  return rows
    .map((row) => ({ ...row, days: row.days.filter((day) => !seen.has(day) && seen.add(day)).sort((x, y) => x - y) }))
    .filter((row) => row.days.length)
    .map((row) => ({ "@type": "OpeningHoursSpecification", dayOfWeek: row.days.map((day) => DAYS[day]), opens: row.opens, closes: row.closes }));
}

/** The store, for the home page: a clothing store with its address, phone and Instagram. */
export function storeData(base: string, info: ShopInfo | null | undefined, brand: { name: string; city: string; about: string }) {
  const address = info?.address || "";
  const pincode = /\b(\d{6})\b/.exec(address)?.[1] || "";
  const phone = (info?.phone || info?.whatsapp || "").replace(/[^\d+]/g, "");
  const instagram = (info?.instagram || "").replace(/^@/, "").trim();
  const hours = openingHours(info?.storeHours);
  return [
    {
      "@context": "https://schema.org",
      "@type": "ClothingStore",
      "@id": `${base}/#store`,
      name: brand.name,
      url: `${base}/`,
      image: `${base}/opengraph-image.jpg`,
      ...(brand.about ? { description: brand.about } : {}),
      ...(address
        ? {
            address: {
              "@type": "PostalAddress",
              streetAddress: address,
              ...(brand.city ? { addressLocality: brand.city } : {}),
              ...(pincode ? { postalCode: pincode } : {}),
              addressCountry: "IN",
            },
          }
        : {}),
      ...(phone ? { telephone: phone.startsWith("+") ? phone : phone.length === 10 ? `+91${phone}` : `+${phone}` } : {}),
      ...(info?.email ? { email: info.email } : {}),
      ...(instagram ? { sameAs: [/^https?:/.test(instagram) ? instagram : `https://www.instagram.com/${instagram}`] } : {}),
      ...(hours.length ? { openingHoursSpecification: hours } : {}),
      priceRange: "₹₹",
      currenciesAccepted: "INR",
    },
    { "@context": "https://schema.org", "@type": "WebSite", "@id": `${base}/#website`, name: brand.name, url: `${base}/`, publisher: { "@id": `${base}/#store` } },
  ];
}

/** JSON for a <script type="application/ld+json">, safe inside HTML. */
export const ldJson = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");
