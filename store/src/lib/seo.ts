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

/** Each offer's shipping (India-wide, the owner's delivery charge) and exchange terms. */
export function offerTerms(info: ShopInfo | null | undefined) {
  const days = deliveryDays(info);
  return {
    shippingDetails: {
      "@type": "OfferShippingDetails",
      shippingRate: { "@type": "MonetaryAmount", value: ((info?.deliveryPaise || 0) / 100).toFixed(2), currency: "INR" },
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "IN" },
      deliveryTime: {
        "@type": "ShippingDeliveryTime",
        handlingTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 1, unitCode: "DAY" },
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

/** The store, for the home page: a clothing store with its address, phone and Instagram. */
export function storeData(base: string, info: ShopInfo | null | undefined, brand: { name: string; city: string; about: string }) {
  const address = info?.address || "";
  const pincode = /\b(\d{6})\b/.exec(address)?.[1] || "";
  const phone = (info?.phone || info?.whatsapp || "").replace(/[^\d+]/g, "");
  const instagram = (info?.instagram || "").replace(/^@/, "").trim();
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
      priceRange: "₹₹",
      currenciesAccepted: "INR",
    },
    { "@context": "https://schema.org", "@type": "WebSite", "@id": `${base}/#website`, name: brand.name, url: `${base}/`, publisher: { "@id": `${base}/#store` } },
  ];
}

/** JSON for a <script type="application/ld+json">, safe inside HTML. */
export const ldJson = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");
