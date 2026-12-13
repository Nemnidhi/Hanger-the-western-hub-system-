export interface Size {
  code: string;
  size: string;
  pricePaise: number;
  inStock: boolean;
  few: boolean;
  /** Exactly one left (from the platform since 8 Dec; older caches leave it out). */
  last?: boolean;
}

export interface Style {
  /** In the fitting room: a see-through copy of the photo of the piece alone, for the form. */
  form?: string;
  code: string;
  slug: string;
  name: string;
  category: string;
  part: "dress" | "top" | "bottom" | "layer" | "other";
  description: string;
  highlights: string[];
  imageAlt: string;
  images: string[];
  colour: string;
  fabric: string;
  fit: string;
  pattern: string;
  occasion: string[];
  sizing: "true" | "runs_small" | "runs_large";
  pairsWith: string[];
  /** The same design in other colours share this code ("" = one colour only). */
  design?: string;
  pricePaise: number;
  listPaise: number;
  offPct: number;
  isNew: boolean;
  inStock: boolean;
  /** Shown before the pieces arrive: "Coming soon - DM to reserve", nothing to buy yet. */
  preorder?: boolean;
  sizes: Size[];
  liveAt: string | null;
  /** In a list grouped by design: every colour of this article that matches, this one first. */
  variants?: DesignColour[];
}

/** One colour of a design, as a grid card switches to it. */
export type DesignColour = Pick<Style, "code" | "slug" | "name" | "colour" | "images" | "imageAlt" | "pricePaise" | "listPaise" | "offPct" | "isNew" | "inStock" | "preorder" | "sizes">;

export interface SizeChart {
  name: string;
  categories: string[];
  unit: string;
  columns: string[];
  rows: string[][];
  note: string;
}

export interface Facets {
  categories: string[];
  sizes: string[];
  occasions: string[];
  sale: boolean;
}

export interface ShopInfo {
  brandName: string;
  brand: { city: string; line: string; about: string; colour: string };
  demo: boolean;
  legalName: string;
  address: string;
  gstin: string;
  orderPrefix: string;
  cod: { enabled: boolean; maxOrderPaise: number };
  prepaid: boolean;
  shippingNote: string;
  returnsNote: string;
  whatsapp: string;
  instagram: string;
  email?: string;
  phone?: string;
  grievanceName?: string;
  holdMinutes?: number;
  codConfirmHours?: number;
  /** Set by the owner (Settings > Payments and delivery). 0 = free delivery / no COD charge. */
  deliveryPaise?: number;
  /** Delivery is free when the pieces come to this much (0 = no free-delivery value). */
  freeDeliveryAbovePaise?: number;
  /** The cash on delivery charge, paid online when ordering. */
  codFeePaise?: number;
  /** The payment gateway's charge (%) kept back when a prepaid order is refunded because she cancelled. */
  refundFeePct?: number;
  /** "Mon to Sat, 11 am to 9 pm" - shown with the store address ("" = not set yet). */
  storeHours?: string;
  /** Style codes the home page leads with, in order (the owner picks them in Settings > Website). */
  heroFirst?: string[];
  /** Google Analytics 4's measurement id ("" = not set up: no analytics and no cookie banner). */
  ga4Id?: string;
  /** Search Console's site check code, for the home page's head. */
  searchConsole?: string;
  sizeCharts: SizeChart[];
  loyalty: { enabled: boolean; pointValuePaise: number; tiers: { name: string; minSpendPaise: number; multiplier: number; perk?: string }[] };
}

export interface Account {
  name: string;
  firstName: string;
  lastName: string;
  email: string;
  /** True until her first name, last name and email are given: asked once after sign-in. */
  needsDetails: boolean;
  phone: string;
  usualSize: string;
  waist: string;
  offers: boolean;
  points: number;
  pointValuePaise: number;
  tier: { name: string; multiplier: number; perk: string; next: { name: string; needPaise: number } | null };
  spendPaise: number;
  referralCode: string;
  lastAddress: { name: string; address: string; pincode: string } | null;
}

export interface BagLine {
  skuCode: string;
  slug: string;
  name: string;
  size: string;
  colour: string;
  image: string;
  pricePaise: number;
  qty: number;
}

export interface Quote {
  lines: { skuCode: string; name: string; size: string; qty: number; unitPaise: number }[];
  listPaise: number;
  memberSavingPaise: number;
  quote: { code: { kind: string; code: string; label: string; pct: number; paise: number } | null; points: { used: number; paise: number; available: number; max: number }; totalPaise: number };
  /** The pieces after members' prices, code and points. */
  itemsPaise: number;
  deliveryPaise: number;
  freeDeliveryAbovePaise: number;
  /** Added when paying cash on delivery; paid online when ordering. */
  codFeePaise: number;
  /** The pieces + delivery (the COD charge is added when cash on delivery is chosen). */
  totalPaise: number;
  codAllowed: boolean;
  prepaidAllowed: boolean;
}

export interface CustomerOrder {
  _id: string;
  label: string;
  status: string;
  statusWords: string;
  placedAt: string;
  lines: { skuCode: string; slug: string; name: string; size: string; qty: number; unitPaise: number; returnedQty: number }[];
  totalPaise: number;
  itemsPaise: number;
  deliveryPaise: number;
  codFeePaise: number;
  /** Cash on delivery: what she pays the courier. */
  dueOnDeliveryPaise: number;
  /** A paid order she cancelled: what comes back to her card or UPI. */
  refundDuePaise: number;
  discount: { code: string; codePaise: number; pointsUsed: number; pointsPaise: number } | null;
  payment: { method: string; status: string; url: string };
  /** feeDue: the COD charge's payment page is waiting; feePaid: it was paid online. */
  cod: { band: string; needsConfirm: boolean; prepayOnly: boolean; feeDue?: boolean; feePaid?: boolean } | null;
  holdUntil: string | null;
  shipTo: { name: string; address: string; pincode: string };
  shipment: { courier: string; awb: string; trackingUrl: string };
}

export interface InstagramTile {
  image: string;
  permalink: string;
  slug: string;
  name: string;
}

export type LookPart = "dress" | "top" | "bottom" | "layer";

export interface StyledLook {
  occasion: string;
  pieces: string[];
}

export interface SavedLook {
  _id: string;
  name: string;
  pieces: { styleCode: string; size: string }[];
  createdAt?: string;
}

export interface FittingPick {
  styleCode: string;
  slug: string;
  part: LookPart;
  kind: "complete" | "swap";
  size: string;
  skuCode: string;
  left: number;
  reasons: string[];
}
