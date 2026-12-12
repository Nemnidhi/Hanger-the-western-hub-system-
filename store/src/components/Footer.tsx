import Link from "next/link";
import type { ShopInfo } from "@/lib/types";
import { brandOf } from "@/lib/brand";
import { CookieChoices } from "./Analytics";

const WhatsAppIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path fill="currentColor" d="M12 2a9.9 9.9 0 0 0-8.5 15l-1.4 5 5.1-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.8-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.7a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.2-.2-.4-.3Z" />
  </svg>
);

const InstagramIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
    <rect x="3" y="3" width="18" height="18" rx="5" />
    <circle cx="12" cy="12" r="4" />
    <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
  </svg>
);

const LockIcon = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </svg>
);

/** The site footer. `sale` hides the Sale link when nothing is marked down. */
export function Footer({ info, sale = true }: { info: ShopInfo | null; sale?: boolean }) {
  const { name: brand, line, city, about } = brandOf(info);
  const wa = (info?.whatsapp || "").replace(/\D/g, "");
  const insta = (info?.instagram || "").replace(/^@/, "");
  const newArrivals = `https://wa.me/${wa}?text=${encodeURIComponent(`Hi ${brand}, please send me new arrivals on WhatsApp.`)}`;
  return (
    <footer className="site">
      <div className="wrap foot-grid">
        <div>
          <h3>{brand}</h3>
          <p className="muted" style={{ maxWidth: 420 }}>
            {about || `${line} picked piece by piece${city ? ` in ${city}` : ""}. Try it on at the store, or order here and on WhatsApp.`}
          </p>
          {info?.address && (
            <p className="small muted">
              <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(info.address)}`} target="_blank" rel="noopener">
                {info.address}
              </a>
              {info.storeHours && (
                <>
                  <br />
                  Open {info.storeHours}
                </>
              )}
            </p>
          )}
          {(wa || insta) && (
            <div className="foot-social">
              {wa && (
                <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener" aria-label="WhatsApp us">
                  <WhatsAppIcon />
                </a>
              )}
              {insta && (
                <a href={`https://instagram.com/${insta}`} target="_blank" rel="noopener" aria-label={`@${insta} on Instagram`}>
                  <InstagramIcon />
                </a>
              )}
            </div>
          )}
          {wa && (
            <a className="foot-join" href={newArrivals} target="_blank" rel="noopener">
              Get new arrivals on WhatsApp <span aria-hidden="true">→</span>
            </a>
          )}
        </div>
        <div>
          <h3>Shop</h3>
          <ul>
            <li>
              <Link href="/shop?sort=new">New in</Link>
            </li>
            <li>
              <Link href="/shop">Shop all</Link>
            </li>
            {sale && (
              <li>
                <Link href="/shop?sale=1">Sale</Link>
              </li>
            )}
            <li>
              <Link href="/fitting-room">Fitting room</Link>
            </li>
            <li>
              <Link href="/size-guide">Size guide</Link>
            </li>
          </ul>
        </div>
        <div>
          <h3>Help</h3>
          <ul>
            <li>
              <Link href="/account">Your orders</Link>
            </li>
            {wa && (
              <li>
                <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener">
                  WhatsApp us
                </a>
              </li>
            )}
            <li>
              <Link href="/contact">Contact us</Link>
            </li>
            <li>
              <Link href="/shipping">Shipping</Link>
            </li>
            <li>
              <Link href="/refunds">Exchanges, refunds and cancellation</Link>
            </li>
          </ul>
        </div>
      </div>
      {/* Only the ways to pay that are switched on: cards stay off the list until Razorpay turns them on. */}
      <div className="wrap foot-pay">
        <span className="foot-secure">
          <LockIcon /> Secure checkout
        </span>
        {info?.prepaid && <span className="pay-badge">UPI</span>}
        {info?.prepaid && <span className="pay-badge">Razorpay</span>}
        {info?.cod.enabled && <span className="pay-badge">Cash on delivery</span>}
      </div>
      <div className="wrap small muted" style={{ marginTop: 18 }}>
        © {new Date().getFullYear()} {info?.legalName || brand}
        {info?.gstin ? ` · GSTIN ${info.gstin}` : ""} · <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link>
        {info?.ga4Id && (
          <>
            {" · "}
            <CookieChoices />
          </>
        )}
      </div>
    </footer>
  );
}
