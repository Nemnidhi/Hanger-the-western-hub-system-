import mongoose from "mongoose";
import { tenantField } from "./tenant.js";

const { ObjectId } = mongoose.Schema.Types;

// The bill that came with a delivery of stock. "pakka": a GST tax invoice from a registered supplier
// (its GST is input tax credit for the accountant); "kaccha": a slip or handwritten bill with no GST,
// still the cost of the stock and money owed to the supplier. The photo of the bill is kept with it.
// Made when stock is received (Stock > Receive), changed later when it is paid or corrected.
const purchaseBillSchema = new mongoose.Schema(
  {
    ...tenantField,
    number: { type: Number, required: true },
    kind: { type: String, enum: ["pakka", "kaccha"], required: true },
    supplierId: { type: ObjectId, ref: "Supplier", default: null },
    supplierName: { type: String, default: "", trim: true, maxlength: 120 },
    supplierGstin: { type: String, default: "", uppercase: true, trim: true, match: /^$|^[0-9A-Z]{15}$/ },
    billNo: { type: String, default: "", trim: true, maxlength: 60 },
    billDate: { type: Date, required: true },
    // The whole bill, GST included; GST alone for a pakka bill.
    amountPaise: { type: Number, required: true, min: 0 },
    taxPaise: { type: Number, default: 0, min: 0 },
    photoUrl: { type: String, default: "" },
    locationId: { type: ObjectId, ref: "Location", default: null },
    pieces: { type: Number, default: 0 },
    lines: { type: [{ _id: false, skuCode: String, qty: Number }], default: [] },
    paid: { type: Boolean, default: false },
    paidVia: { type: String, enum: ["", "cash", "upi", "bank", "cheque"], default: "" },
    paidAt: { type: Date, default: null },
    note: { type: String, default: "", maxlength: 300 },
    by: { type: String, default: "" },
  },
  { timestamps: true },
);
purchaseBillSchema.index({ tenantId: 1, number: 1 }, { unique: true });
purchaseBillSchema.index({ tenantId: 1, billDate: -1 });
purchaseBillSchema.index({ tenantId: 1, paid: 1 });

export const PurchaseBill = mongoose.models.PurchaseBill || mongoose.model("PurchaseBill", purchaseBillSchema);
