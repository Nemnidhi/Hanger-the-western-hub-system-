import Link from "next/link";
import type { ReactNode } from "react";
import type { ShopInfo } from "@/lib/types";
import { brandOf } from "@/lib/brand";

// The contact and policy pages. Every fact about the shop comes from its settings (Settings > Business
// and Settings > Website and contact in the staff app), so the pages stay true when the owner edits them.

export const POLICY_UPDATED = "10 December 2026";

export function PolicyPage({ eyebrow, title, em, children }: { eyebrow: string; title: string; em: string; children: ReactNode }) {
  return (
    <div className="wrap narrow">
      <div className="shop-head">
        <div className="eyebrow">{eyebrow}</div>
        <h1>
          {title} <em>{em}</em>
        </h1>
      </div>
      <div className="policy">
        {children}
        <p className="small muted">Last updated {POLICY_UPDATED}.</p>
      </div>
    </div>
  );
}

/** Who runs the shop: the business behind it, as on its invoices. */
export function businessName(info: ShopInfo | null) {
  return info?.legalName || brandOf(info).name;
}

export function waLink(info: ShopInfo | null) {
  const digits = (info?.whatsapp || "").replace(/\D/g, "");
  return digits ? `https://wa.me/${digits}` : "";
}

/** The business and how to reach it, as a list. Lines the owner has not filled in are left out. */
export function ShopDetails({ info }: { info: ShopInfo | null }) {
  const wa = waLink(info);
  const { name: brand } = brandOf(info);
  return (
    <dl>
      <dt>Business</dt>
      <dd>
        {businessName(info)}
        {info?.legalName && info.legalName !== brand ? ` (${brand})` : ""}
      </dd>
      {info?.address && (
        <>
          <dt>Address</dt>
          <dd>{info.address}</dd>
        </>
      )}
      {info?.gstin && (
        <>
          <dt>GSTIN</dt>
          <dd>{info.gstin}</dd>
        </>
      )}
      {info?.email && (
        <>
          <dt>Email</dt>
          <dd>
            <a href={`mailto:${info.email}`}>{info.email}</a>
          </dd>
        </>
      )}
      {info?.phone && (
        <>
          <dt>Phone</dt>
          <dd>
            <a href={`tel:${info.phone.replace(/[^\d+]/g, "")}`}>{info.phone}</a>
          </dd>
        </>
      )}
      {wa && (
        <>
          <dt>WhatsApp</dt>
          <dd>
            <a href={wa} target="_blank" rel="noopener">
              +{(info?.whatsapp || "").replace(/\D/g, "")}
            </a>
          </dd>
        </>
      )}
    </dl>
  );
}

/** The grievance officer, as the Consumer Protection (E-Commerce) Rules 2020 ask. */
export function Grievance({ info }: { info: ShopInfo | null }) {
  const reach = [info?.email, info?.phone].filter(Boolean).join(" or ");
  return (
    <p>
      Grievance officer: {info?.grievanceName || `the owner of ${businessName(info)}`}
      {reach ? `, at ${reach}` : ""}
      {info?.address ? `, ${info.address}` : ""}. We acknowledge a complaint within 48 hours and resolve it within one month.
    </p>
  );
}

export function PolicyLinks() {
  return (
    <p className="small">
      See also: <Link href="/shipping">Shipping</Link> · <Link href="/refunds">Refunds and cancellation</Link> · <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link> · <Link href="/contact">Contact</Link>
    </p>
  );
}
