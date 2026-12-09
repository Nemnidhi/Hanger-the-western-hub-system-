import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { FindBillDialog, REFUND_LABEL, type ReturnDone } from "./Returns";
import { codeHas, sameCode } from "../codes";
import { api } from "../api";
import { rupees } from "../format";
import { EmptyState, Notice, Photo, Skeleton, useLoad, useRun } from "../ui";
import type { Invoice, Location, Order, Settings, Style } from "../types";

// Billing at the store counter, in three steps on one screen: (1) the pieces - tap them on the left or
// scan the price tag; (2) the customer's mobile, for her points and the bill on her record (optional);
// (3) how she pays - UPI shows a QR with the amount, cash works out the change, card is taken on the
// machine - then "Complete sale" makes the GST invoice. Returns and exchanges have their own tab: find
// the bill, take the pieces back, and an exchange's credit comes off the next bill.

interface Quote {
  member: { _id: string; name: string; points: number; tier: { name: string; perk: string; next: { name: string; needPaise: number } | null }; usualSize: string; offers: boolean } | null;
  quote: { code: { kind: string; code: string; pct: number; label: string; paise: number } | null; points: { used: number; paise: number; available: number; max: number }; memberSavingPaise?: number; totalPaise: number };
}

interface CartLine {
  code: string;
  name: string;
  size: string;
  pricePaise: number;
  qty: number;
  available: number;
}

type Method = "store_upi" | "store_cash" | "store_card";
const METHOD_LABEL: Record<Method, string> = { store_upi: "UPI", store_cash: "Cash", store_card: "Card" };

/** A piece on sale at this counter: its sizes with the stock here. */
interface Piece {
  style: Style;
  sizes: { code: string; barcode: string; size: string; pricePaise: number; available: number }[];
  available: number;
}

function UpiQr({ upiId, payee, amountPaise, note }: { upiId: string; payee: string; amountPaise: number; note: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    const link = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payee)}&am=${(amountPaise / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;
    let live = true;
    QRCode.toDataURL(link, { margin: 1, width: 240, errorCorrectionLevel: "M" })
      .then((url) => live && setSrc(url))
      .catch(() => live && setSrc(""));
    return () => {
      live = false;
    };
  }, [upiId, payee, amountPaise, note]);
  return src ? <img className="upi-qr" src={src} alt={`UPI QR for ${rupees(amountPaise)} to ${upiId}`} width={200} height={200} /> : null;
}

export function Counter() {
  const styles = useLoad<{ styles: Style[] }>("/api/styles?status=selling");
  const locations = useLoad<{ locations: Location[] }>("/api/locations");
  const settings = useLoad<{ settings: Settings }>("/api/settings");
  const stores = useMemo(() => (locations.data?.locations || []).filter((location) => location.kind === "store" && location.active), [locations.data]);
  const [locationId, setLocationId] = useState(() => {
    try {
      return localStorage.getItem("counter-location") || "";
    } catch {
      return "";
    }
  });
  const location = stores.find((store) => store._id === locationId) || stores[0];
  const [mode, setMode] = useState<"sell" | "return">("sell");
  const [scan, setScan] = useState("");
  const [category, setCategory] = useState("");
  const [open, setOpen] = useState<string>("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customer, setCustomer] = useState({ name: "", phone: "" });
  const [method, setMethod] = useState<Method | "">("");
  const [cashGiven, setCashGiven] = useState("");
  const [done, setDone] = useState<{ order: Order; invoice: Invoice; creditPaise: number; method: Method; cashGivenPaise: number } | null>(null);
  const [message, setMessage] = useState("");
  // A return at the counter: an exchange credit goes into the next bill; a refund is just shown.
  const [returning, setReturning] = useState(false);
  // Kept in the browser too, so a reload in the middle of an exchange does not lose the credit.
  const [credit, setCreditState] = useState<{ returnId: string; number: number; amountPaise: number } | null>(() => {
    try {
      return JSON.parse(localStorage.getItem("counter-credit") || "null");
    } catch {
      return null;
    }
  });
  const setCredit = (value: { returnId: string; number: number; amountPaise: number } | null) => {
    setCreditState(value);
    try {
      if (value) localStorage.setItem("counter-credit", JSON.stringify(value));
      else localStorage.removeItem("counter-credit");
    } catch {
      /* private window */
    }
  };
  const [returned, setReturned] = useState<ReturnDone | null>(null);
  // The members' circle: her tier and points from the phone number, a creator's or friend's code, points to use.
  const [code, setCode] = useState("");
  const [redeem, setRedeem] = useState(0);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const { busy, error, run, setError } = useRun();
  const scanRef = useRef<HTMLInputElement>(null);
  const billRef = useRef<HTMLElement>(null);

  const shopSettings = settings.data?.settings;
  const upiId = shopSettings?.shop?.upiId || "";
  const payee = shopSettings?.brandName || "The shop";

  useEffect(() => {
    if (!location) return;
    try {
      localStorage.setItem("counter-location", location._id);
    } catch {
      /* private window */
    }
  }, [location]);

  // Every style on sale here (live, or a draft not yet photographed), with its sizes' stock at this counter.
  const pieces = useMemo<Piece[]>(() => {
    return (styles.data?.styles || []).map((style) => {
      const sizes = style.sizes.map((size) => ({ code: size.code, barcode: size.barcode, size: size.size, pricePaise: size.pricePaise, available: size.stock.find((row) => row.locationId === location?._id)?.available || 0 }));
      return { style, sizes, available: sizes.reduce((sum, size) => sum + size.available, 0) };
    });
  }, [styles.data, location]);
  const sizeRows = useMemo(() => pieces.flatMap((piece) => piece.sizes.map((size) => ({ ...size, name: piece.style.name, styleCode: piece.style.code }))), [pieces]);
  const categories = useMemo(() => [...new Set(pieces.filter((piece) => piece.available > 0).map((piece) => piece.style.category))].sort(), [pieces]);

  const term = scan.trim().toUpperCase();
  const shown = useMemo(() => {
    return pieces
      .filter((piece) => piece.available > 0 || term)
      .filter((piece) => !category || piece.style.category === category)
      .filter((piece) => !term || piece.style.name.toUpperCase().includes(term) || codeHas(piece.style.code, term) || piece.sizes.some((size) => codeHas(size.code, term) || sameCode(term, size.code, size.barcode)))
      .slice(0, 60);
  }, [pieces, category, term]);

  function add(sizeCode: string) {
    const row = sizeRows.find((item) => item.code === sizeCode);
    if (!row) return;
    setDone(null);
    setError("");
    setCart((lines) => {
      const existing = lines.find((line) => line.code === sizeCode);
      const qty = (existing?.qty || 0) + 1;
      if (qty > row.available) {
        setMessage(row.available ? `Only ${row.available} of ${row.name} (${row.size}) in this store.` : `${row.name} (${row.size}) is not in stock in this store.`);
        return lines;
      }
      setMessage("");
      return existing ? lines.map((line) => (line.code === sizeCode ? { ...line, qty } : line)) : [...lines, { code: row.code, name: row.name, size: row.size, pricePaise: row.pricePaise, qty: 1, available: row.available }];
    });
    setScan("");
    setOpen("");
    scanRef.current?.focus();
  }

  function onScanKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    // A scanner types the barcode and presses Enter: an exact barcode or size code is added at once.
    const exact = sizeRows.find((row) => sameCode(term, row.code, row.barcode));
    if (exact) return add(exact.code);
    if (shown.length === 1) {
      const inStock = shown[0].sizes.filter((size) => size.available > 0);
      if (inStock.length === 1) return add(inStock[0].code);
      setOpen(shown[0].style.code);
      return;
    }
    if (!shown.length) setMessage(`Nothing matches "${scan.trim()}".`);
  }

  const setQty = (sizeCode: string, qty: number) => setCart((lines) => lines.flatMap((line) => (line.code !== sizeCode ? [line] : qty <= 0 ? [] : [{ ...line, qty: Math.min(qty, line.available) }])));
  const gross = cart.reduce((sum, line) => sum + line.pricePaise * line.qty, 0);
  const count = cart.reduce((sum, line) => sum + line.qty, 0);
  const digits = customer.phone.replace(/\D/g, "");
  const total = gross - (quote?.quote.totalPaise || 0);
  // What she pays now: the bill, less an exchange credit.
  const due = Math.max(0, total - (credit?.amountPaise || 0));
  const giveBack = credit && cart.length && total < credit.amountPaise ? credit.amountPaise - total : 0;
  const cashPaise = Math.round((Number(cashGiven.replace(/[^\d.]/g, "")) || 0) * 100);

  useEffect(() => {
    if (digits.length < 10 && !code.trim()) {
      setQuote(null);
      setQuoteError("");
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      api<Quote>("/api/counter/quote", { method: "POST", body: { phone: digits, code: code.trim(), redeem, grossPaise: gross, items: cart.map((line) => ({ skuCode: line.code, qty: line.qty })) } })
        .then((result) => {
          if (!live) return;
          setQuote(result);
          setQuoteError("");
          if (!customer.name && result.member?.name) setCustomer((current) => (current.name ? current : { ...current, name: result.member?.name || "" }));
        })
        .catch((failure) => {
          if (!live) return;
          setQuoteError(failure.message);
          // A bad code or too many points: the bill is shown without them until fixed.
          setQuote((current) => (current ? { ...current, quote: { code: null, points: { ...current.quote.points, used: 0, paise: 0 }, totalPaise: 0 } } : null));
        });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [digits, code, redeem, gross]); // eslint-disable-line react-hooks/exhaustive-deps

  const newBill = () => {
    setDone(null);
    setCart([]);
    setCustomer({ name: "", phone: "" });
    setCode("");
    setRedeem(0);
    setQuote(null);
    setMethod("");
    setCashGiven("");
    setMessage("");
    setError("");
    setTimeout(() => scanRef.current?.focus(), 0);
  };

  const complete = () =>
    run(async () => {
      if (!location || !method) return;
      const result = await api<{ order: Order; invoice: Invoice }>("/api/store-sales", {
        method: "POST",
        body: { location: location.code, items: cart.map((line) => ({ skuCode: line.code, qty: line.qty })), method, customer: { name: customer.name.trim() || undefined, phone: digits || undefined }, exchangeReturnId: credit?.returnId, code: code.trim(), redeem },
      });
      setDone({ ...result, creditPaise: credit?.amountPaise || 0, method, cashGivenPaise: method === "store_cash" ? cashPaise : 0 });
      setCredit(null);
      setReturned(null);
      styles.reload();
    });

  if (locations.data && !stores.length) {
    return (
      <div className="page">
        <h1>Counter</h1>
        <Notice tone="warn">
          No store is set up yet. Add one in <a href="#settings/locations">Settings</a> (kind: store).
        </Notice>
      </div>
    );
  }

  const header = (
    <div className="detail-head counter-head">
      <h1>Counter</h1>
      {stores.length > 1 ? (
        <select className="input auto" value={location?._id || ""} onChange={(event) => setLocationId(event.target.value)} aria-label="Store">
          {stores.map((store) => (
            <option key={store._id} value={store._id}>
              {store.name}
            </option>
          ))}
        </select>
      ) : (
        <span className="muted">{location?.name}</span>
      )}
      <span className="spacer" />
      <div className="seg" role="tablist" aria-label="Counter">
        <button role="tab" aria-selected={mode === "sell"} className={mode === "sell" ? "on" : ""} onClick={() => setMode("sell")}>
          New bill
        </button>
        <button role="tab" aria-selected={mode === "return"} className={mode === "return" ? "on" : ""} onClick={() => setMode("return")}>
          Return or exchange
        </button>
      </div>
    </div>
  );

  // ---- Returns and exchanges -----------------------------------------------------------------------
  if (mode === "return") {
    return (
      <div className="page counter">
        {header}
        <div className="card return-guide">
          <h2>Take a piece back</h2>
          <ol className="steps">
            <li>
              <b>Find the bill.</b> Type the invoice number from her bill, or her mobile number.
            </li>
            <li>
              <b>Choose what came back</b> and why. Tick “damaged” if it cannot be sold again; anything else goes back on the shelf.
            </li>
            <li>
              <b>Give the money back:</b> as an <b>exchange</b> (the credit comes off her new bill), or in cash, UPI, card or store credit. A GST credit note is made for the pieces.
            </li>
          </ol>
          <button className="btn primary big" onClick={() => setReturning(true)} disabled={!location}>
            Find the bill
          </button>
          {returned && (
            <Notice tone="ok">
              Return {returned.return.number}: {rupees(returned.return.refund.amountPaise)} back by {REFUND_LABEL[returned.return.refund.method].toLowerCase()}.{" "}
              {returned.creditNote && (
                <a href={`#invoice/${returned.creditNote._id}`} target="_blank" rel="noreferrer">
                  Print credit note {returned.creditNote.number}
                </a>
              )}
            </Notice>
          )}
          <p className="muted small-text">Online orders are returned from Orders: open the order and choose Return.</p>
        </div>
        {returning && location && (
          <FindBillDialog
            location={location.code}
            onClose={() => setReturning(false)}
            onDone={(result) => {
              setReturning(false);
              setReturned(result);
              styles.reload();
              if (result.return.refund.method === "exchange") {
                newBill();
                setCredit({ returnId: result.return._id, number: result.return.number, amountPaise: result.return.refund.amountPaise });
                setMode("sell");
              }
            }}
          />
        )}
      </div>
    );
  }

  // ---- Sale complete -------------------------------------------------------------------------------
  if (done) {
    const paid = Math.max(0, done.invoice.totals.totalPaise - done.creditPaise);
    const back = done.creditPaise > done.invoice.totals.totalPaise ? done.creditPaise - done.invoice.totals.totalPaise : 0;
    const change = done.method === "store_cash" && done.cashGivenPaise > paid ? done.cashGivenPaise - paid : 0;
    return (
      <div className="page counter">
        {header}
        <div className="card sale-done">
          <div className="tick" aria-hidden="true">
            ✓
          </div>
          <h2>Sale complete</h2>
          <p className="big-num">{rupees(paid)}</p>
          <p className="muted">
            Invoice {done.invoice.number} · {METHOD_LABEL[done.method]}
            {done.creditPaise ? ` · exchange credit ${rupees(done.creditPaise)} used` : ""}
          </p>
          {change > 0 && <Notice tone="warn">Give back {rupees(change)} in change.</Notice>}
          {back > 0 && <Notice tone="warn">The new pieces cost less than the credit: give back {rupees(back)}.</Notice>}
          <div className="sale-done-actions">
            <a className="btn" href={`#invoice/${done.invoice._id}`} target="_blank" rel="noreferrer">
              Print bill
            </a>
            <button className="btn primary big" onClick={newBill} autoFocus>
              Next customer
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---- A new bill ----------------------------------------------------------------------------------
  const canComplete = cart.length > 0 && Boolean(method) && !busy && !(method === "store_cash" && cashGiven.trim() && cashPaise < due);
  return (
    <div className="page counter">
      {header}
      {credit && (
        <Notice tone="ok">
          Exchange: return {credit.number} gave {rupees(credit.amountPaise)} of credit. Add the new pieces; the credit comes off this bill.
        </Notice>
      )}
      <Notice>{styles.error || locations.error}</Notice>

      <div className="counter-grid">
        <section aria-label="Pieces">
          <div className="scan">
            <input ref={scanRef} className="input big" autoFocus placeholder="Scan a tag, or type a name or code" value={scan} onChange={(event) => setScan(event.target.value)} onKeyDown={onScanKey} aria-label="Scan or search" />
          </div>
          {categories.length > 1 && (
            <div className="chips" role="group" aria-label="Category">
              <button className={!category ? "chip on" : "chip"} onClick={() => setCategory("")}>
                All
              </button>
              {categories.map((name) => (
                <button key={name} className={category === name ? "chip on" : "chip"} onClick={() => setCategory(category === name ? "" : name)}>
                  {name}
                </button>
              ))}
            </div>
          )}
          <Notice tone="warn">{message}</Notice>
          {styles.data && !shown.length && (term ? <EmptyState icon="search" title={`Nothing matches "${scan.trim()}"`}>Try the code on the tag, or part of the name.</EmptyState> : <EmptyState icon="stock" title="No pieces in stock at this store">Receive stock in Stock, or add pieces in Catalogue.</EmptyState>)}
          {!styles.data && !styles.error && <Skeleton kind="cards" rows={8} />}
          <div className="piece-grid">
            {shown.map((piece) => {
              const isOpen = open === piece.style.code;
              return (
                <div key={piece.style._id} className={`piece${isOpen ? " open" : ""}${piece.available ? "" : " out"}`}>
                  <button className="piece-main" onClick={() => setOpen(isOpen ? "" : piece.style.code)} aria-expanded={isOpen}>
                    <Photo src={piece.style.images[0]} code={piece.style.code} className="piece-img" />
                    <span className="piece-name">{piece.style.name}</span>
                    <span className="piece-meta">
                      {rupees(piece.style.pricePaise)} · {piece.available ? `${piece.available} here` : "none here"}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="piece-sizes" role="group" aria-label={`Sizes of ${piece.style.name}`}>
                      <span className="muted small-text">Tap the size</span>
                      {piece.sizes.map((size) => (
                        <button key={size.code} className="size-btn" disabled={size.available <= 0} onClick={() => add(size.code)} title={`${size.available} in this store`}>
                          {size.size}
                          <small>{size.available}</small>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <aside className="bill card" aria-label="Bill" ref={billRef}>
          <div className="step">
            <span className="step-n">1</span>
            <h3>Pieces {count ? <span className="muted small-text">{count} pc</span> : null}</h3>
          </div>
          {!cart.length && <p className="muted small-text">Tap a piece on the left and its size, or scan its price tag.</p>}
          {cart.map((line) => (
            <div key={line.code} className="bill-line">
              <div>
                {line.name}
                <div className="muted small-text">
                  Size {line.size} · {rupees(line.pricePaise)}
                </div>
              </div>
              <div className="qty">
                <button className="btn small" onClick={() => setQty(line.code, line.qty - 1)} aria-label={`One less ${line.code}`}>
                  −
                </button>
                <span>{line.qty}</span>
                <button className="btn small" onClick={() => setQty(line.code, line.qty + 1)} disabled={line.qty >= line.available} aria-label={`One more ${line.code}`}>
                  +
                </button>
              </div>
              <div className="num">{rupees(line.pricePaise * line.qty)}</div>
            </div>
          ))}
          {quote?.quote.memberSavingPaise ? (
            <div className="bill-line credit-line">
              <span>
                Members' price <span className="muted small-text">quiet markdown</span>
              </span>
              <span className="num">− {rupees(quote.quote.memberSavingPaise)}</span>
            </div>
          ) : null}
          {quote?.quote.code && (
            <div className="bill-line credit-line">
              <span>
                {quote.quote.code.label} <span className="muted small-text">{quote.quote.code.code}, {quote.quote.code.pct}% off</span>
              </span>
              <span className="num">− {rupees(quote.quote.code.paise)}</span>
            </div>
          )}
          {quote?.quote.points.used ? (
            <div className="bill-line credit-line">
              <span>
                Points <span className="muted small-text">{quote.quote.points.used} used</span>
              </span>
              <span className="num">− {rupees(quote.quote.points.paise)}</span>
              <button className="btn small" onClick={() => setRedeem(0)} aria-label="Do not use points">
                ×
              </button>
            </div>
          ) : null}
          {credit && (
            <div className="bill-line credit-line">
              <span>
                Exchange credit <span className="muted small-text">return {credit.number}</span>
              </span>
              <span className="num">− {rupees(credit.amountPaise)}</span>
              <button className="btn small" onClick={() => setCredit(null)} aria-label="Remove the exchange credit">
                ×
              </button>
            </div>
          )}
          <div className="bill-total">
            <span>
              {credit && !cart.length ? "Credit to spend" : giveBack ? "To give back" : "To pay"} <span className="muted small-text">{credit && !cart.length ? "add the new pieces" : "incl. GST"}</span>
            </span>
            <strong>{rupees(credit && !cart.length ? credit.amountPaise : giveBack || due)}</strong>
          </div>

          <div className="step">
            <span className="step-n">2</span>
            <h3>
              Customer <span className="muted small-text">optional</span>
            </h3>
          </div>
          <div className="field-row">
            <input className="input" placeholder="Mobile number" inputMode="tel" value={customer.phone} onChange={(event) => setCustomer({ ...customer, phone: event.target.value })} aria-label="Customer mobile" />
            <input className="input" placeholder="Name" value={customer.name} onChange={(event) => setCustomer({ ...customer, name: event.target.value })} aria-label="Customer name" />
          </div>
          {quote?.member && (
            <div className="member-line">
              <span>
                <strong>{quote.member.name || "Member"}</strong> · <span className="badge accent">{quote.member.tier.name}</span> · {quote.member.points} points
                {quote.member.usualSize ? ` · size ${quote.member.usualSize}` : ""}
              </span>
              {!quote.quote.points.used && quote.quote.points.max > 0 && cart.length > 0 && (
                <button className="btn small" onClick={() => setRedeem(quote.quote.points.max)}>
                  Use {quote.quote.points.max} points
                </button>
              )}
            </div>
          )}
          {digits.length >= 10 && quote && !quote.member && <p className="muted small-text">New customer: she joins the members' circle with this bill.</p>}
          {digits.length === 0 && <p className="muted small-text">With her mobile number she earns points and the bill is on her record.</p>}
          <input className="input" placeholder="Creator or friend's code (optional)" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} aria-label="Discount code" />
          <Notice tone="warn">{quoteError}</Notice>

          <div className="step">
            <span className="step-n">3</span>
            <h3>Payment</h3>
          </div>
          <div className="seg wide" role="radiogroup" aria-label="How she pays">
            {(["store_upi", "store_cash", "store_card"] as Method[]).map((id) => (
              <button key={id} role="radio" aria-checked={method === id} className={method === id ? "on" : ""} disabled={!cart.length} onClick={() => setMethod(id)}>
                {METHOD_LABEL[id]}
              </button>
            ))}
          </div>
          {!cart.length && <p className="muted small-text">Add the pieces first.</p>}
          {cart.length > 0 && !method && <p className="muted small-text">Choose how she pays.</p>}
          {cart.length > 0 && method === "store_upi" && due > 0 && (
            <div className="pay-panel">
              {upiId ? (
                <>
                  <UpiQr upiId={upiId} payee={payee} amountPaise={due} note={`${payee} bill`} />
                  <p className="small-text">
                    She scans this with any UPI app; the amount {rupees(due)} is filled in. Complete the sale once your UPI app shows it received.
                  </p>
                </>
              ) : (
                <p className="small-text muted">
                  Take {rupees(due)} on the shop's UPI. To show a QR with the amount here, add the shop's UPI ID in <a href="#settings/website">Settings</a> (Website and contact).
                </p>
              )}
            </div>
          )}
          {cart.length > 0 && method === "store_cash" && due > 0 && (
            <div className="pay-panel">
              <label className="small-text" htmlFor="cash-given">
                Cash she gives (optional)
              </label>
              <input id="cash-given" className="input" inputMode="decimal" placeholder={`${due / 100}`} value={cashGiven} onChange={(event) => setCashGiven(event.target.value)} />
              {cashGiven.trim() && cashPaise >= due && <p className="change">Give back {rupees(cashPaise - due)}</p>}
              {cashGiven.trim() && cashPaise < due && <p className="short">{rupees(due - cashPaise)} short</p>}
            </div>
          )}
          {cart.length > 0 && method === "store_card" && due > 0 && (
            <div className="pay-panel">
              <p className="small-text">Take {rupees(due)} on the card machine, then complete the sale.</p>
            </div>
          )}
          <Notice>{error}</Notice>
          <button className="btn primary big block" disabled={!canComplete} onClick={complete}>
            {busy ? "Saving…" : method ? (due ? `Complete sale · ${rupees(due)} by ${METHOD_LABEL[method]}` : giveBack ? `Complete exchange · give back ${rupees(giveBack)} by ${METHOD_LABEL[method]}` : "Complete exchange") : "Complete sale"}
          </button>
          {(cart.length > 0 || credit) && (
            <button className="btn link" onClick={() => (newBill(), setCredit(null))}>
              Clear bill
            </button>
          )}
        </aside>
      </div>
      {cart.length > 0 && (
        <button className="bill-jump" onClick={() => billRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
          <span>
            Bill · {count} pc
          </span>
          <strong>{rupees(due)} →</strong>
        </button>
      )}
    </div>
  );
}
