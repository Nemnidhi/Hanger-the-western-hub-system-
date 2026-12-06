import mongoose from "mongoose";
import { PurchaseBill, Supplier, nextNumber } from "../models/index.js";

// Purchase bills: the bill that came with each delivery, pakka (GST invoice) or kaccha (no GST),
// with its photo, and whether the supplier has been paid. A month's list and totals, and a CSV for
// the accountant: the pakka bills' GST is input tax credit; kaccha bills are cost of stock only.

const IST_OFFSET_MS = 330 * 60 * 1000;

/** "2026-12-06" as the start of that day in India. */
export function istDay(text) {
  const [year, month, day] = String(text).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) - IST_OFFSET_MS);
}

/** The first moment of month "2026-12" in India, and of the month after. */
export function istMonth(text) {
  const [year, month] = String(text).split("-").map(Number);
  return { from: new Date(Date.UTC(year, month - 1, 1) - IST_OFFSET_MS), to: new Date(Date.UTC(year, month, 1) - IST_OFFSET_MS) };
}

/** The date of `at` in India, "2026-12-06". */
export function istDate(at) {
  return new Date(new Date(at).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Records the bill for a delivery just received (inside the receive transaction). */
export async function recordBill({ tenantId, bill, supplierId = null, locationId, items, by, session }) {
  const supplier = supplierId ? await Supplier.findOne({ _id: supplierId, tenantId }).session(session || null).lean() : null;
  if (!supplier && !bill.supplierName) {
    throw Object.assign(new Error("Choose the supplier, or type the supplier's name for the bill"), { status: 400, code: "SUPPLIER_REQUIRED" });
  }
  if (bill.kind === "kaccha" && bill.taxPaise) throw Object.assign(new Error("A kaccha bill has no GST"), { status: 400, code: "BAD_TAX" });
  if (bill.taxPaise > bill.amountPaise) throw Object.assign(new Error("The GST cannot be more than the whole bill"), { status: 400, code: "BAD_TAX" });
  const [row] = await PurchaseBill.create(
    [{
      tenantId,
      number: await nextNumber(`purchase:${tenantId}`, session),
      kind: bill.kind,
      supplierId: supplier?._id || null,
      supplierName: supplier?.name || bill.supplierName,
      supplierGstin: bill.supplierGstin || "",
      billNo: bill.billNo || "",
      billDate: bill.billDate ? istDay(bill.billDate) : new Date(),
      amountPaise: bill.amountPaise,
      taxPaise: bill.kind === "pakka" ? bill.taxPaise || 0 : 0,
      photoUrl: bill.photoUrl || "",
      locationId,
      pieces: items.reduce((sum, item) => sum + item.qty, 0),
      lines: items.map((item) => ({ skuCode: item.skuCode, qty: item.qty })),
      paid: Boolean(bill.paid),
      paidVia: bill.paid ? bill.paidVia || "cash" : "",
      paidAt: bill.paid ? new Date() : null,
      note: bill.note || "",
      by,
    }],
    { session },
  );
  return row;
}

/** A month's bills, newest first, with the totals by kind and what is still owed. */
export async function purchaseMonth({ tenantId, month, kind = "" }) {
  const { from, to } = istMonth(month);
  const filter = { tenantId, billDate: mongoose.trusted({ $gte: from, $lt: to }) };
  if (kind === "pakka" || kind === "kaccha") filter.kind = kind;
  const bills = await PurchaseBill.find(filter).sort({ billDate: -1, number: -1 }).lean();
  const totals = { pakkaPaise: 0, pakkaTaxPaise: 0, kacchaPaise: 0, unpaidPaise: 0, bills: bills.length, pieces: 0 };
  for (const bill of bills) {
    if (bill.kind === "pakka") {
      totals.pakkaPaise += bill.amountPaise;
      totals.pakkaTaxPaise += bill.taxPaise;
    } else totals.kacchaPaise += bill.amountPaise;
    if (!bill.paid) totals.unpaidPaise += bill.amountPaise;
    totals.pieces += bill.pieces;
  }
  return { bills, totals };
}

const csvCell = (value) => {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const rupeesText = (paise) => (paise / 100).toFixed(2);

/** The month's bills as CSV for the accountant. */
export function purchasesCsv(bills, publicBase = "") {
  const head = ["No", "Bill date", "Type", "Supplier", "Supplier GSTIN", "Bill no", "Amount (Rs)", "GST (Rs)", "Taxable (Rs)", "Pieces", "Paid", "Paid via", "Bill photo", "Note"];
  const rows = bills.map((bill) => [
    bill.number,
    istDate(bill.billDate),
    bill.kind === "pakka" ? "Pakka (GST)" : "Kaccha",
    bill.supplierName,
    bill.supplierGstin,
    bill.billNo,
    rupeesText(bill.amountPaise),
    rupeesText(bill.taxPaise),
    rupeesText(bill.amountPaise - bill.taxPaise),
    bill.pieces,
    bill.paid ? "Yes" : "No",
    bill.paidVia,
    bill.photoUrl ? `${publicBase}${bill.photoUrl}` : "",
    bill.note,
  ]);
  return [head, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}
