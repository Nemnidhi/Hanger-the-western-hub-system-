import { useMemo, useRef, useState } from "react";
import { codeHas, sameCode } from "../codes";
import { api, can, type Me } from "../api";
import { rupees, when } from "../format";
import { EmptyState, Notice, useLoad, useRun } from "../ui";
import type { Location, Style, Supplier } from "../types";
import { TagDialog } from "./Tags";
import { uploadPhoto } from "../photos";
import type { Transfer } from "./Challan";

// Stock in and around the boutique: receive a supplier's delivery, count a size, move pieces
// between locations, and the record of every change.

type Tab = "receive" | "count" | "transfer" | "transfers" | "moves" | "purchases";

interface Move {
  _id: string;
  kind: string;
  skuCode: string;
  qty: number;
  locationId: string;
  by: string;
  note: string;
  at: string;
}

const KIND_LABEL: Record<string, string> = { receive: "Received", sale: "Sold", return: "Came back", cancel: "Cancelled", adjust: "Count", transfer_out: "Moved out", transfer_in: "Moved in" };

export function Stock({ me }: { me: Me }) {
  const [tab, setTab] = useState<Tab>(can(me, "stock:write") ? "receive" : "moves");
  const styles = useLoad<{ styles: Style[] }>("/api/styles");
  const locations = useLoad<{ locations: Location[] }>("/api/locations");
  const suppliers = useLoad<{ suppliers: Supplier[] }>("/api/suppliers");
  const locs = (locations.data?.locations || []).filter((location) => location.active);
  const sizes = useMemo(
    () => (styles.data?.styles || []).flatMap((style) => style.sizes.map((size) => ({ code: size.code, barcode: size.barcode, name: style.name, size: size.size, pricePaise: size.pricePaise, stock: size.stock }))),
    [styles.data],
  );
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: "receive", label: "Receive", show: can(me, "stock:write") },
    { id: "count", label: "Count", show: can(me, "stock:write") },
    { id: "transfer", label: "Move", show: can(me, "stock:write") && locs.length > 1 },
    { id: "transfers", label: "Challans", show: locs.length > 1 },
    { id: "moves", label: "History", show: true },
    { id: "purchases", label: "Purchases", show: can(me, "reports:read") },
  ];

  return (
    <div className="page">
      <h1>Stock</h1>
      <div className="chips" role="tablist">
        {tabs
          .filter((item) => item.show)
          .map((item) => (
            <button key={item.id} role="tab" aria-selected={tab === item.id} className={`chip${tab === item.id ? " on" : ""}`} onClick={() => setTab(item.id)}>
              {item.label}
            </button>
          ))}
      </div>
      <Notice>{styles.error || locations.error}</Notice>
      {!locs.length && locations.data && (
        <Notice tone="warn">
          Add a location first in <a href="#settings/locations">Settings</a>.
        </Notice>
      )}
      {locs.length > 0 && tab === "receive" && <ItemsForm mode="receive" sizes={sizes} locs={locs} suppliers={suppliers.data?.suppliers || []} onDone={styles.reload} />}
      {locs.length > 0 && tab === "transfer" && <ItemsForm mode="transfer" sizes={sizes} locs={locs} suppliers={[]} onDone={styles.reload} />}
      {locs.length > 0 && tab === "count" && <CountForm sizes={sizes} locs={locs} onDone={styles.reload} />}
      {tab === "transfers" && <Transfers />}
      {tab === "moves" && <Moves locs={locs} />}
      {tab === "purchases" && <Purchases canWrite={can(me, "stock:write")} />}
    </div>
  );
}

type SizeOption = { code: string; barcode: string; name: string; size: string; pricePaise: number; stock: { locationId: string; onHand: number; available: number }[] };

/** A box that takes a scanned barcode, a size code, or a few letters of the name. */
function SizePicker({ sizes, onPick, autoFocus = false }: { sizes: SizeOption[]; onPick: (code: string) => void; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const term = text.trim().toUpperCase();
  const matches = term.length >= 2 ? sizes.filter((row) => codeHas(row.code, term) || sameCode(term, row.code, row.barcode) || row.name.toUpperCase().includes(term)).slice(0, 8) : [];
  const pick = (code: string) => {
    onPick(code);
    setText("");
  };
  return (
    <div className="picker">
      <input
        className="input"
        autoFocus={autoFocus}
        value={text}
        placeholder="Scan barcode, or type size code / name"
        aria-label="Find a size"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const exact = sizes.find((row) => sameCode(term, row.code, row.barcode));
          if (exact) pick(exact.code);
          else if (matches.length === 1) pick(matches[0].code);
        }}
      />
      {matches.length > 0 && (
        <div className="picker-list">
          {matches.map((row) => (
            <button type="button" key={row.code} onClick={() => pick(row.code)}>
              <strong>{row.code}</strong> {row.name} · {row.size}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ItemsForm({ mode, sizes, locs, suppliers, onDone }: { mode: "receive" | "transfer"; sizes: SizeOption[]; locs: Location[]; suppliers: Supplier[]; onDone: () => void }) {
  const { busy, error, run } = useRun();
  const [lines, setLines] = useState<{ code: string; qty: number }[]>([]);
  const [to, setTo] = useState(locs[0]?.code || "");
  const [from, setFrom] = useState(locs[1]?.code || "");
  const [supplierId, setSupplierId] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState("");
  const [moved, setMoved] = useState<Transfer | null>(null);
  // The delivery just received, for its price tags.
  const [received, setReceived] = useState<{ code: string; qty: number }[]>([]);
  const [tagging, setTagging] = useState(false);
  const [bill, setBill] = useState(EMPTY_BILL);
  const [billPhotoBusy, setBillPhotoBusy] = useState(false);
  const add = (code: string) => setLines((current) => (current.some((line) => line.code === code) ? current.map((line) => (line.code === code ? { ...line, qty: line.qty + 1 } : line)) : [...current, { code, qty: 1 }]));
  const pieces = lines.reduce((sum, line) => sum + line.qty, 0);
  const fromLoc = locs.find((location) => location.code === from);

  const submit = () =>
    run(async () => {
      const items = lines.filter((line) => line.qty > 0).map((line) => ({ skuCode: line.code, qty: line.qty }));
      if (mode === "receive") await api("/api/stock/receive", { method: "POST", body: { location: to, items, note, ...(supplierId ? { supplierId } : {}), ...(bill.kind ? { bill: billBody(bill) } : {}) } });
      else setMoved((await api<{ transfer: Transfer }>("/api/stock/transfer", { method: "POST", body: { from, to, items, note } })).transfer);
      setDone(`${mode === "receive" ? "Received" : "Moved"} ${pieces} piece${pieces > 1 ? "s" : ""}.`);
      if (mode === "receive") setReceived(items.map((item) => ({ code: item.skuCode, qty: item.qty })));
      setLines([]);
      setNote("");
      setBill(EMPTY_BILL);
      onDone();
    });

  return (
    <div className="card form-card">
      <div className="form-grid">
        {mode === "transfer" && (
          <div className="field">
            <label htmlFor="from">From</label>
            <select id="from" className="input" value={from} onChange={(event) => setFrom(event.target.value)}>
              {locs.map((location) => (
                <option key={location._id} value={location.code}>
                  {location.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="to">{mode === "receive" ? "Into" : "To"}</label>
          <select id="to" className="input" value={to} onChange={(event) => setTo(event.target.value)}>
            {locs.map((location) => (
              <option key={location._id} value={location.code}>
                {location.name}
              </option>
            ))}
          </select>
        </div>
        {mode === "receive" && (
          <div className="field">
            <label htmlFor="supplier">From supplier</label>
            <select id="supplier" className="input" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
              <option value="">—</option>
              {suppliers.map((supplier) => (
                <option key={supplier._id} value={supplier._id}>
                  {supplier.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="note">Note</label>
          <input id="note" className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder={mode === "receive" ? "Anything to remember" : "Reason"} />
        </div>
      </div>
      {mode === "receive" && (
        <BillFields
          bill={bill}
          setBill={setBill}
          supplierChosen={Boolean(supplierId)}
          photoBusy={billPhotoBusy}
          onPhoto={async (file) => {
            setBillPhotoBusy(true);
            try {
              setBill((current) => ({ ...current, photoUrl: "" }));
              const url = await uploadPhoto(file);
              setBill((current) => ({ ...current, photoUrl: url }));
            } finally {
              setBillPhotoBusy(false);
            }
          }}
        />
      )}
      <SizePicker sizes={sizes} onPick={add} autoFocus />
      {lines.length > 0 && (
        <table className="table plain">
          <tbody>
            {lines.map((line) => {
              const row = sizes.find((item) => item.code === line.code);
              const have = row?.stock.find((item) => item.locationId === fromLoc?._id)?.available ?? 0;
              return (
                <tr key={line.code}>
                  <td>
                    <strong>{line.code}</strong> <span className="muted">{row?.name}</span>
                    {mode === "transfer" && <div className="muted small-text">{have} free at {fromLoc?.code}</div>}
                  </td>
                  <td className="num">
                    <input className="input qty-input" type="number" min={0} max={500} value={line.qty} onChange={(event) => setLines(lines.map((item) => (item.code === line.code ? { ...item, qty: Math.max(0, Math.floor(Number(event.target.value) || 0)) } : item)))} aria-label={`Quantity of ${line.code}`} />
                  </td>
                  <td>
                    <button className="btn small" onClick={() => setLines(lines.filter((item) => item.code !== line.code))} aria-label={`Remove ${line.code}`}>
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <Notice>{error}</Notice>
      <Notice tone="ok">{done}</Notice>
      {moved && done && (
        <Notice tone={moved.ewayNeeded ? "warn" : "ok"}>
          Challan {moved.challanNo}, worth {rupees(moved.valuePaise)}.{moved.ewayNeeded ? " This needs an e-way bill before the goods leave." : ""} <a href={`#challan/${moved._id}`}>Open the challan</a>
        </Notice>
      )}
      {mode === "receive" && received.length > 0 && (
        <div className="row-actions">
          <button className="btn" onClick={() => setTagging(true)}>
            Print tags for these {received.reduce((sum, line) => sum + line.qty, 0)} pieces
          </button>
        </div>
      )}
      {tagging && (
        <TagDialog
          title="Price tags for this delivery"
          lines={received.flatMap((line) => {
            const row = sizes.find((item) => item.code === line.code);
            return row ? [{ item: { code: row.code, name: row.name, size: row.size, pricePaise: row.pricePaise }, qty: line.qty }] : [];
          })}
          onClose={() => setTagging(false)}
        />
      )}
      <div className="row-actions">
        <button className="btn primary" disabled={busy || billPhotoBusy || !pieces || (mode === "transfer" && from === to) || (mode === "receive" && Boolean(bill.kind) && !billReady(bill, Boolean(supplierId)))} onClick={submit}>
          {mode === "receive" ? `Receive ${pieces || ""} piece${pieces === 1 ? "" : "s"}` : `Move ${pieces || ""} piece${pieces === 1 ? "" : "s"}`}
        </button>
      </div>
    </div>
  );
}

type BillKind = "" | "pakka" | "kaccha";
interface BillDraft {
  kind: BillKind;
  supplierName: string;
  supplierGstin: string;
  billNo: string;
  billDate: string;
  amount: string;
  gst: string;
  photoUrl: string;
  paid: boolean;
  paidVia: string;
}
const todayInIndia = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const EMPTY_BILL: BillDraft = { kind: "", supplierName: "", supplierGstin: "", billNo: "", billDate: "", amount: "", gst: "", photoUrl: "", paid: false, paidVia: "cash" };
const toPaise = (text: string) => Math.round((Number(text) || 0) * 100);
const billReady = (bill: BillDraft, supplierChosen: boolean) => toPaise(bill.amount) > 0 && (supplierChosen || bill.supplierName.trim().length > 0);
const billBody = (bill: BillDraft) => ({
  kind: bill.kind,
  supplierName: bill.supplierName.trim(),
  supplierGstin: bill.kind === "pakka" ? bill.supplierGstin.trim() : "",
  billNo: bill.billNo.trim(),
  billDate: bill.billDate || todayInIndia(),
  amountPaise: toPaise(bill.amount),
  taxPaise: bill.kind === "pakka" ? toPaise(bill.gst) : 0,
  photoUrl: bill.photoUrl,
  paid: bill.paid,
  paidVia: bill.paid ? bill.paidVia : "",
});

/** The bill that came with the delivery: pakka (GST invoice), kaccha (slip, no GST) or none. */
function BillFields({ bill, setBill, supplierChosen, photoBusy, onPhoto }: { bill: BillDraft; setBill: (bill: BillDraft) => void; supplierChosen: boolean; photoBusy: boolean; onPhoto: (file: File) => Promise<void> }) {
  const set = (changes: Partial<BillDraft>) => setBill({ ...bill, ...changes });
  return (
    <fieldset className="bill-fields">
      <legend>Bill</legend>
      <div className="chips" role="radiogroup" aria-label="Bill type">
        {([["", "No bill"], ["pakka", "Pakka (GST bill)"], ["kaccha", "Kaccha (no GST)"]] as [BillKind, string][]).map(([kind, label]) => (
          <button key={kind || "none"} type="button" role="radio" aria-checked={bill.kind === kind} className={`chip${bill.kind === kind ? " on" : ""}`} onClick={() => set({ kind, billDate: bill.billDate || todayInIndia() })}>
            {label}
          </button>
        ))}
      </div>
      {bill.kind && (
        <>
          <div className="form-grid">
            {!supplierChosen && (
              <div className="field">
                <label htmlFor="bill-supplier">Supplier name</label>
                <input id="bill-supplier" className="input" value={bill.supplierName} onChange={(event) => set({ supplierName: event.target.value })} placeholder="Or choose one above" />
              </div>
            )}
            {bill.kind === "pakka" && (
              <div className="field">
                <label htmlFor="bill-gstin">Supplier GSTIN</label>
                <input id="bill-gstin" className="input" value={bill.supplierGstin} maxLength={15} onChange={(event) => set({ supplierGstin: event.target.value.toUpperCase() })} placeholder="15 letters and digits" />
              </div>
            )}
            <div className="field">
              <label htmlFor="bill-no">Bill no.</label>
              <input id="bill-no" className="input" value={bill.billNo} onChange={(event) => set({ billNo: event.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="bill-date">Bill date</label>
              <input id="bill-date" className="input" type="date" value={bill.billDate} max={todayInIndia()} onChange={(event) => set({ billDate: event.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="bill-amount">Bill total (₹)</label>
              <input id="bill-amount" className="input" type="number" min={0} step="0.01" value={bill.amount} onChange={(event) => set({ amount: event.target.value })} />
            </div>
            {bill.kind === "pakka" && (
              <div className="field">
                <label htmlFor="bill-gst">GST on the bill (₹)</label>
                <input id="bill-gst" className="input" type="number" min={0} step="0.01" value={bill.gst} onChange={(event) => set({ gst: event.target.value })} />
              </div>
            )}
          </div>
          <div className="row wrap">
            <label className="btn small">
              {photoBusy ? "Uploading…" : bill.photoUrl ? "Change bill photo" : "Add bill photo"}
              <input type="file" accept="image/*" capture="environment" hidden onChange={(event) => event.target.files?.[0] && void onPhoto(event.target.files[0])} />
            </label>
            {bill.photoUrl && (
              <a href={bill.photoUrl} target="_blank" rel="noreferrer">
                <img src={bill.photoUrl} alt="The bill" className="bill-thumb" />
              </a>
            )}
            <label className="check">
              <input type="checkbox" checked={bill.paid} onChange={(event) => set({ paid: event.target.checked })} /> Paid already
            </label>
            {bill.paid && (
              <select className="input auto" value={bill.paidVia} onChange={(event) => set({ paidVia: event.target.value })} aria-label="Paid by">
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer</option>
                <option value="cheque">Cheque</option>
              </select>
            )}
          </div>
          {!billReady(bill, supplierChosen) && <p className="muted small-text">Add the bill total{supplierChosen ? "" : " and the supplier"} to receive with this bill.</p>}
        </>
      )}
    </fieldset>
  );
}

interface PurchaseBill {
  _id: string;
  number: number;
  kind: "pakka" | "kaccha";
  supplierName: string;
  supplierGstin: string;
  billNo: string;
  billDate: string;
  amountPaise: number;
  taxPaise: number;
  photoUrl: string;
  pieces: number;
  paid: boolean;
  paidVia: string;
  note: string;
  by: string;
}
interface PurchaseTotals {
  pakkaPaise: number;
  pakkaTaxPaise: number;
  kacchaPaise: number;
  unpaidPaise: number;
  bills: number;
  pieces: number;
}

const PAID_VIA: Record<string, string> = { cash: "Cash", upi: "UPI", bank: "Bank", cheque: "Cheque" };

/** The month's purchase bills: pakka and kaccha totals, what is still owed, the accountant's CSV. */
function Purchases({ canWrite }: { canWrite: boolean }) {
  const [month, setMonth] = useState(todayInIndia().slice(0, 7));
  const [kind, setKind] = useState<"" | "pakka" | "kaccha">("");
  const query = `month=${month}${kind ? `&kind=${kind}` : ""}`;
  const list = useLoad<{ bills: PurchaseBill[]; totals: PurchaseTotals }>(`/api/purchases?${query}`);
  const { busy, error, run } = useRun();
  const totals = list.data?.totals;
  const pay = (bill: PurchaseBill, paid: boolean, paidVia = "cash") =>
    run(async () => {
      await api(`/api/purchases/${bill._id}`, { method: "PATCH", body: paid ? { paid, paidVia } : { paid } });
      list.reload();
    });

  return (
    <div className="card">
      <div className="row wrap">
        <label htmlFor="purchase-month">Month</label>
        <input id="purchase-month" className="input auto" type="month" value={month} onChange={(event) => event.target.value && setMonth(event.target.value)} />
        <select className="input auto" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)} aria-label="Bill type">
          <option value="">Pakka and kaccha</option>
          <option value="pakka">Pakka only</option>
          <option value="kaccha">Kaccha only</option>
        </select>
        <a className="btn small" href={`/api/purchases.csv?${query}`}>
          Download CSV for the accountant
        </a>
      </div>
      <Notice>{list.error || error}</Notice>
      {totals && (
        <div className="stats">
          <div className="stat">
            <span className="muted small-text">Pakka bills</span>
            <div className="stat-value">{rupees(totals.pakkaPaise)}</div>
            <span className="muted small-text">GST in them {rupees(totals.pakkaTaxPaise)}</span>
          </div>
          <div className="stat">
            <span className="muted small-text">Kaccha bills</span>
            <div className="stat-value">{rupees(totals.kacchaPaise)}</div>
          </div>
          <div className="stat">
            <span className="muted small-text">Still to pay</span>
            <div className="stat-value">{rupees(totals.unpaidPaise)}</div>
          </div>
          <div className="stat">
            <span className="muted small-text">Bills · pieces</span>
            <div className="stat-value">
              {totals.bills} · {totals.pieces}
            </div>
          </div>
        </div>
      )}
      {list.data && !list.data.bills.length && <p className="muted">No bills this month. Add one when you receive stock (Receive &gt; Bill).</p>}
      {list.data && list.data.bills.length > 0 && (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Supplier</th>
                <th>Bill</th>
                <th className="num">Amount</th>
                <th className="num">GST</th>
                <th className="num">Pieces</th>
                <th>Photo</th>
                <th>Paid</th>
              </tr>
            </thead>
            <tbody>
              {list.data.bills.map((bill) => (
                <tr key={bill._id}>
                  <td>{new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(new Date(bill.billDate))}</td>
                  <td>
                    {bill.supplierName}
                    {bill.supplierGstin && <div className="muted small-text">{bill.supplierGstin}</div>}
                  </td>
                  <td>
                    <span className={`badge${bill.kind === "kaccha" ? " warn" : ""}`}>{bill.kind === "pakka" ? "Pakka" : "Kaccha"}</span> {bill.billNo}
                  </td>
                  <td className="num">{rupees(bill.amountPaise)}</td>
                  <td className="num">{bill.kind === "pakka" ? rupees(bill.taxPaise) : "–"}</td>
                  <td className="num">{bill.pieces}</td>
                  <td>
                    {bill.photoUrl ? (
                      <a href={bill.photoUrl} target="_blank" rel="noreferrer">
                        <img src={bill.photoUrl} alt={`Bill ${bill.billNo}`} className="bill-thumb" />
                      </a>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                  <td>
                    {bill.paid ? (
                      <>
                        {PAID_VIA[bill.paidVia] || "Paid"}
                        {canWrite && (
                          <button className="btn small" disabled={busy} onClick={() => pay(bill, false)}>
                            Undo
                          </button>
                        )}
                      </>
                    ) : canWrite ? (
                      <select className="input auto" value="" disabled={busy} onChange={(event) => event.target.value && pay(bill, true, event.target.value)} aria-label={`Mark bill ${bill.billNo} paid`}>
                        <option value="">Not paid · mark paid…</option>
                        <option value="cash">Paid in cash</option>
                        <option value="upi">Paid by UPI</option>
                        <option value="bank">Paid by bank</option>
                        <option value="cheque">Paid by cheque</option>
                      </select>
                    ) : (
                      <span className="badge warn">Not paid</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CountForm({ sizes, locs, onDone }: { sizes: SizeOption[]; locs: Location[]; onDone: () => void }) {
  const { busy, error, run } = useRun();
  const [location, setLocation] = useState(locs[0]?.code || "");
  const [code, setCode] = useState("");
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState("");
  const countRef = useRef<HTMLInputElement>(null);
  const row = sizes.find((item) => item.code === code);
  const loc = locs.find((item) => item.code === location);
  const level = row?.stock.find((item) => item.locationId === loc?._id);

  const submit = () =>
    run(async () => {
      const result = await api<{ change: number }>("/api/stock/count", { method: "POST", body: { location, skuCode: code, counted: Number(counted), note } });
      setDone(`${code}: ${result.change === 0 ? "matches the record" : `${result.change > 0 ? "+" : ""}${result.change} corrected`}.`);
      setCode("");
      setCounted("");
      onDone();
    });

  return (
    <div className="card form-card">
      <div className="form-grid">
        <div className="field">
          <label htmlFor="count-loc">Location</label>
          <select id="count-loc" className="input" value={location} onChange={(event) => setLocation(event.target.value)}>
            {locs.map((item) => (
              <option key={item._id} value={item.code}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {!code && (
        <SizePicker
          sizes={sizes}
          autoFocus
          onPick={(picked) => {
            setCode(picked);
            setTimeout(() => countRef.current?.focus(), 0);
          }}
        />
      )}
      {code && (
        <form className="form-grid" onSubmit={(event) => (event.preventDefault(), submit())}>
          <div className="field span-3">
            <strong>{code}</strong> {row?.name} · the record says {level?.onHand ?? 0} on the shelf{level && level.onHand !== level.available ? ` (${level.onHand - level.available} held in carts)` : ""}.{" "}
            <button type="button" className="btn link" onClick={() => setCode("")}>
              Change
            </button>
          </div>
          <div className="field">
            <label htmlFor="counted">Counted on the shelf</label>
            <input id="counted" ref={countRef} className="input" type="number" min={0} required value={counted} onChange={(event) => setCounted(event.target.value)} />
          </div>
          <div className="field span-2">
            <label htmlFor="count-note">Reason</label>
            <input id="count-note" className="input" required minLength={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Monthly count / damaged / found" />
          </div>
          <div>
            <button className="btn primary" disabled={busy || counted === "" || note.trim().length < 2}>
              Save count
            </button>
          </div>
        </form>
      )}
      <Notice>{error}</Notice>
      <Notice tone="ok">{done}</Notice>
    </div>
  );
}

function Moves({ locs }: { locs: Location[] }) {
  const [sku, setSku] = useState("");
  const moves = useLoad<{ moves: Move[] }>(`/api/stock/moves${sku.trim().length >= 3 ? `?sku=${encodeURIComponent(sku.trim())}` : ""}`);
  return (
    <div>
      <div className="toolbar">
        <input className="input" placeholder="Size code, e.g. DRS-001-M" value={sku} onChange={(event) => setSku(event.target.value)} aria-label="Filter by size code" />
      </div>
      <Notice>{moves.error}</Notice>
      <table className="table">
        <thead>
          <tr>
            <th>When</th>
            <th>What</th>
            <th>Size</th>
            <th className="num">Pieces</th>
            <th>Where</th>
            <th>By</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>
          {moves.data?.moves.map((move) => (
            <tr key={move._id}>
              <td>{when(move.at)}</td>
              <td>{KIND_LABEL[move.kind] || move.kind}</td>
              <td>{move.skuCode}</td>
              <td className={`num ${move.qty < 0 ? "neg" : ""}`}>{move.qty > 0 ? `+${move.qty}` : move.qty}</td>
              <td>{locs.find((location) => location._id === move.locationId)?.code || ""}</td>
              <td>{move.by}</td>
              <td>{move.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {moves.data && !moves.data.moves.length && <EmptyState icon="stock" title="No stock changes yet" />}
    </div>
  );
}

type TransferRow = Transfer & { from: string; to: string; pieces: number };
function Transfers() {
  const list = useLoad<{ transfers: TransferRow[] }>("/api/transfers");
  const rows = list.data?.transfers || [];
  return (
    <div>
      <Notice>{list.error}</Notice>
      {list.data && !rows.length && <EmptyState icon="truck" title="No moves between locations yet" />}
      {rows.length > 0 && (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Challan</th>
                <th>When</th>
                <th>From → to</th>
                <th className="num">Pieces</th>
                <th className="num">Value</th>
                <th>E-way bill</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row._id}>
                  <td>
                    <a href={`#challan/${row._id}`}>{row.challanNo}</a>
                  </td>
                  <td>{when(row.at)}</td>
                  <td>
                    {row.from} → {row.to}
                  </td>
                  <td className="num">{row.pieces}</td>
                  <td className="num">{rupees(row.valuePaise)}</td>
                  <td>{row.ewayBillNo ? row.ewayBillNo : row.ewayNeeded ? <span className="badge warn">needed</span> : <span className="muted">not needed</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
