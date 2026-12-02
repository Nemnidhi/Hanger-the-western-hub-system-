// Fills a DEVELOPMENT database with a demo boutique: two locations, suppliers, twelve live styles with
// stock (drawings of the pieces as photos), staff logins and orders in every state. It wipes the
// database first, so it refuses to run in production or on a database whose name lacks "dev"/"demo".
//   node src/scripts/seedDemo.js [--name "Shop name"] [--city "City"] [--line "Western wear"] [--colour 7A2E4F]
// With DEMO_MODE (a demo on a public server) the logins are @demo.local with a fresh password, printed
// once (or set DEMO_PASSWORD).
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import mongoose from "mongoose";
import { parseArgs } from "node:util";
import { loadConfig } from "../config.js";
import { connectDb, withTransaction } from "../db.js";
import { Contact, Location, Order, Settings, Supplier, Template, User } from "../models/index.js";
import { createStyle } from "../commerce/catalog.js";
import { receiveStock } from "../commerce/stock.js";
import { choosePayment, markPacked, markShipped, placeOnlineOrder, setAddress, storeSale } from "../commerce/orders.js";
import { hashPassword, temporaryPassword } from "../security/password.js";
import { encryptField } from "../security/fieldEncryption.js";
import { generateTotpSecret } from "../security/totp.js";
import { garmentSvg } from "./demoArt.js";
import { addDemoExtras } from "./demoExtras.js";

const config = loadConfig();
const dbName = new URL(config.MONGODB_URI.replace(/^mongodb(\+srv)?:/, "http:")).pathname.slice(1);
if ((config.NODE_ENV === "production" && !config.DEMO_MODE) || !/dev|demo/i.test(dbName)) {
  console.error(`Refusing to wipe "${dbName}": the demo seed only runs on a database named *dev* or *demo*, never in production.`);
  process.exit(1);
}
await connectDb(config.MONGODB_URI, { buildIndexes: false });
await mongoose.connection.db.dropDatabase();
await Promise.all(Object.values(mongoose.models).map((model) => model.createIndexes()));
const tenantId = config.TENANT_ID;
const { values: args } = parseArgs({ options: { name: { type: "string" }, city: { type: "string" }, line: { type: "string" }, colour: { type: "string" } } });
const brandName = args.name || (config.DEMO_MODE ? "Demo Boutique" : "The Hanger");
const city = args.city || "Indore";
const line = args.line || "Western wear";

const uploadDir = path.resolve(config.UPLOAD_DIR);
await mkdir(uploadDir, { recursive: true });
const base = (config.PUBLIC_BASE_URL || `http://localhost:${config.PORT}`).replace(/\/$/, "");
// Two pictures a piece: the whole garment and a close-up (our own drawings, until real photos).
async function photos(code, colour) {
  return Promise.all(
    [false, true].map(async (closeUp) => {
      const file = `demo-${code.toLowerCase()}${closeUp ? "-close" : ""}.svg`;
      await writeFile(path.join(uploadDir, file), garmentSvg(code, colour, { closeUp }));
      return `${base}/media/${file}`;
    }),
  );
}

await Settings.create({ tenantId, brandName, brand: { city, line, colour: args.colour || "" }, legalName: `${brandName} (demo)`, gstin: "23ABCDE1234F1Z5", registeredAddress: `MG Road, ${city} 452001`, stateCode: "23", orderPrefix: brandName === "The Hanger" ? "HWH" : "ORD", onlineLocationCode: "ONL", shipping: { pickupLocation: "Online stock room" } });
const [store, online] = await Location.create([
  { tenantId, code: "ST1", name: "Main store", kind: "store", address: `MG Road, ${city}`, pincode: "452001", invoicePrefix: "ST1" },
  { tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: city, pincode: "452001", invoicePrefix: "IN1" },
]);
const [surat, jaipur] = await Supplier.create([
  { tenantId, name: "Surat Textiles (demo)", city: "Surat", notes: "Rayon and georgette; 10-day delivery" },
  { tenantId, name: "Jaipur Prints (demo)", city: "Jaipur", notes: "Block-print cotton" },
]);

// occasion / pairsWith / sizing / days on the rail feed the trial room's outfit picks.
const STYLES = [
  { code: "DRS-001", name: "Linen midi dress", category: "dresses", price: 1999, colour: "sage", rgb: [156, 175, 136], supplier: surat, sizes: ["XS", "S", "M", "L", "XL"], occasion: ["brunch", "day out"], pairsWith: ["JKT-002"], days: 40 },
  { code: "DRS-002", name: "Satin slip dress", category: "dresses", price: 2499, colour: "wine", rgb: [122, 46, 79], supplier: surat, sizes: ["S", "M", "L"], occasion: ["date", "party"], pairsWith: ["JKT-010"], sizing: "runs_small", days: 6 },
  { code: "TOP-014", name: "Satin wrap top", category: "tops", price: 1299, colour: "champagne", rgb: [222, 198, 160], supplier: surat, sizes: ["XS", "S", "M", "L"], occasion: ["date", "party"], pairsWith: ["SKT-008", "JNS-030"], days: 25 },
  { code: "TOP-021", name: "Block-print cotton top", category: "tops", price: 899, colour: "indigo", rgb: [60, 72, 130], supplier: jaipur, sizes: ["S", "M", "L", "XL"], occasion: ["day out", "work"], pairsWith: ["JNS-030"], days: 70 },
  { code: "TOP-040", name: "Poplin shirt", category: "tops", price: 1399, colour: "white", rgb: [240, 238, 232], supplier: jaipur, sizes: ["S", "M", "L"], occasion: ["work"], pairsWith: ["BTM-012", "JKT-010"], days: 9 },
  { code: "COR-005", name: "Linen co-ord set", category: "co-ords", price: 3299, colour: "sand", rgb: [205, 186, 150], supplier: surat, sizes: ["S", "M", "L"], occasion: ["brunch", "work"], days: 30 },
  { code: "JNS-030", name: "Wide-leg jeans", category: "jeans", price: 1799, colour: "mid blue", rgb: [92, 124, 168], supplier: surat, sizes: ["26", "28", "30", "32"], occasion: ["day out"], pairsWith: ["TOP-014", "TOP-021"], days: 50 },
  { code: "BTM-012", name: "Straight trousers", category: "trousers", price: 1999, colour: "taupe", rgb: [150, 132, 116], supplier: surat, sizes: ["26", "28", "30", "32"], occasion: ["work"], pairsWith: ["TOP-040"], days: 55 },
  { code: "SKT-008", name: "Pleated midi skirt", category: "skirts", price: 1499, colour: "black", rgb: [40, 40, 44], supplier: surat, sizes: ["S", "M", "L"], occasion: ["work", "date"], pairsWith: ["TOP-014"], days: 20 },
  { code: "JKT-002", name: "Cropped denim jacket", category: "jackets", price: 2799, colour: "light wash", rgb: [150, 176, 204], supplier: surat, sizes: ["S", "M", "L"], occasion: ["day out", "brunch"], sizing: "runs_large", days: 35 },
  { code: "JKT-010", name: "Linen blazer", category: "jackets", price: 3499, colour: "ivory", rgb: [236, 228, 210], supplier: surat, sizes: ["S", "M", "L"], occasion: ["work", "date"], pairsWith: ["BTM-012", "SKT-008"], days: 4 },
  { code: "JKT-015", name: "Soft cardigan", category: "cardigans", price: 1899, colour: "dusty rose", rgb: [206, 160, 160], supplier: jaipur, sizes: ["S", "M", "L"], occasion: ["brunch", "day out"], days: 62 },
];

for (const item of STYLES) {
  await withTransaction(async (session) => {
    const { style, skus } = await createStyle({
      tenantId,
      data: { code: item.code, name: item.name, category: item.category, pricePaise: item.price * 100, costPaise: Math.round(item.price * 45), supplierId: item.supplier._id, attributes: { colour: item.colour, occasion: item.occasion || [] }, pairsWith: item.pairsWith || [], sizing: item.sizing || "true", images: await photos(item.code, item.rgb), description: `${item.name} in ${item.colour}.` },
      sizes: item.sizes,
      session,
    });
    style.status = "live";
    style.liveAt = new Date(Date.now() - (item.days || 30) * 86_400_000);
    await style.save({ session });
    // A realistic spread: more of the middle sizes, one size down to its last piece.
    const qty = (size, index) => (["M", "28", "30"].includes(size) ? 4 : index === 0 ? 1 : 2);
    await receiveStock({ tenantId, locationId: store._id, items: skus.map((sku, index) => ({ sku, qty: qty(sku.size, index) })), supplierId: item.supplier._id, by: "Demo", note: "opening stock", session });
    await receiveStock({ tenantId, locationId: online._id, items: skus.map((sku) => ({ sku, qty: 3 })), supplierId: item.supplier._id, by: "Demo", note: "opening stock", session });
  });
}

// Staff logins. The owner's two-step login is switched on with a known secret (shown below) so the
// demo can be signed in to; set up a real one in production.
const password = process.env.DEMO_PASSWORD || (config.DEMO_MODE ? temporaryPassword() : "Demo-hanger-2026");
const domain = config.DEMO_MODE ? "demo.local" : "hanger.local";
const secret = generateTotpSecret();
await User.create([
  { tenantId, name: "Owner (demo)", email: `owner@${domain}`, role: "owner", status: "active", passwordHash: await hashPassword(password), mustChangePassword: false, twoFactor: { enabled: true, secretEnc: encryptField(secret, config.DATA_ENCRYPTION_KEY) } },
  { tenantId, name: "Riya (store)", email: `staff@${domain}`, role: "staff", status: "active", passwordHash: await hashPassword(password), mustChangePassword: false },
  { tenantId, name: "Aman (packing)", email: `packer@${domain}`, role: "packer", status: "active", passwordHash: await hashPassword(password), mustChangePassword: false },
]);

// Orders in every state.
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000);
async function onlineOrder({ waId, name, items, address, pay, minutesAgo }) {
  return withTransaction(async (session) => {
    const [contact] = await Contact.create([{ tenantId, waId, profileName: name, name }], { session });
    let order = await placeOnlineOrder({ tenantId, channel: "whatsapp", contact, conversationId: null, items, session, now: at(minutesAgo) });
    if (address) order = await setAddress({ tenantId, order, address, razorpayReady: false, session, now: at(minutesAgo - 2) });
    if (pay) order = await choosePayment({ tenantId, order, method: pay, razorpayReady: false, session, now: at(minutesAgo - 3) });
    return order;
  });
}
const shipped = await onlineOrder({ waId: "919800000101", name: "Neha Sharma", items: [{ skuCode: "DRS-001-M", qty: 1 }], address: "Neha Sharma, 14 Saket Nagar, near Saket club, Indore 452018", pay: "cod", minutesAgo: 60 * 26 });
await withTransaction(async (session) => {
  const order = await Order.findById(shipped._id).session(session);
  await markPacked({ tenantId, order, by: "Aman (packing)", session, now: at(60 * 25) });
  await markShipped({ tenantId, order, courier: "Delhivery", awb: "1490112233445", by: "Aman (packing)", session, now: at(60 * 24) });
});
await onlineOrder({ waId: "919800000102", name: "Pooja Verma", items: [{ skuCode: "TOP-014-S", qty: 1 }, { skuCode: "SKT-008-S", qty: 1 }], address: "Pooja Verma, Flat 302, Silver Oak apartment, Vijay Nagar main road, Indore 452010", pay: "cod", minutesAgo: 90 });
await onlineOrder({ waId: "919800000103", name: "Kritika Jain", items: [{ skuCode: "COR-005-M", qty: 1 }, { skuCode: "DRS-002-M", qty: 1 }], address: "Kritika Jain, 22 Shivaji Nagar, Bhopal 462016", pay: "cod", minutesAgo: 45 });
await onlineOrder({ waId: "919800000104", name: "Simran Kaur", items: [{ skuCode: "JKT-002-M", qty: 1 }], address: "Simran Kaur, B-12 Model Town, near the gurudwara, Ludhiana 141002", pay: "cod", minutesAgo: 30 });
await onlineOrder({ waId: "919800000105", name: "Ananya", items: [{ skuCode: "JNS-030-28", qty: 1 }], minutesAgo: 10 });
await withTransaction((session) => storeSale({ tenantId, locationId: store._id, items: [{ skuCode: "TOP-021-M", qty: 2 }], method: "store_upi", customer: { name: "Walk-in" }, by: "Riya (store)", session, now: at(120) }));
await withTransaction((session) => storeSale({ tenantId, locationId: store._id, items: [{ skuCode: "DRS-001-S", qty: 1 }, { skuCode: "SKT-008-M", qty: 1 }], method: "store_cash", by: "Riya (store)", session, now: at(40) }));
// A regular for the trial room: two earlier visits, sizes on file, agreed to picks on WhatsApp.
await Contact.create({ tenantId, waId: "919800000110", name: "Meera Joshi", profileName: "Meera", fit: { usualSize: "M", waist: "30" }, consents: { offers: { given: true, at: at(60 * 24 * 20), source: "store:Riya (store)" } } });
await withTransaction((session) => storeSale({ tenantId, locationId: store._id, items: [{ skuCode: "TOP-014-M", qty: 1 }, { skuCode: "JNS-030-30", qty: 1 }], method: "store_upi", customer: { name: "Meera Joshi", phone: "9800000110" }, by: "Riya (store)", session, now: at(60 * 24 * 20) }));
await withTransaction((session) => storeSale({ tenantId, locationId: store._id, items: [{ skuCode: "SKT-008-M", qty: 1 }], method: "store_card", customer: { name: "Meera Joshi", phone: "9800000110" }, by: "Riya (store)", session, now: at(60 * 24 * 6) }));

// An approved Marketing template for broadcasts (in real use it comes from WhatsApp Manager), and two
// more customers who agreed to offers.
const DROP = "Hi {{1}}, new {{2}} just landed. Come try them on, or reply here and we'll send photos in your size.";
await Template.create({ tenantId, name: "new_arrivals", language: "en", category: "MARKETING", status: "APPROVED", bodyText: DROP, paramCount: 2, components: [{ type: "BODY", text: DROP }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Stop promotions" }] }] });
await Contact.create([
  { tenantId, waId: "919800000111", name: "Tanvi Gupta", profileName: "Tanvi", fit: { usualSize: "S" }, lastAddress: { pincode: "452001" }, consents: { offers: { given: true, at: at(60 * 24 * 9), source: "whatsapp:button" } } },
  { tenantId, waId: "919800000112", name: "Ishita Rao", profileName: "Ishita", fit: { usualSize: "L" }, lastAddress: { pincode: "462016" }, consents: { offers: { given: true, at: at(60 * 24 * 3), source: "store:Riya (store)" } } },
]);

// A month of sales, chats, Instagram, broadcasts, buying and studio work, so no screen is empty.
await addDemoExtras({ tenantId, store, online, surat, jaipur, city, base });

console.log(`Demo boutique ready in "${dbName}".`);
// On a server, put this key in an authenticator app once to show the owner's screens.
if (config.DEMO_MODE) console.log(`Owner two-step key for an authenticator app: ${secret}`);
console.log(`Sign in: owner@${domain} / ${password}  (two-step code: ${config.DEMO_MODE ? "from the authenticator key above" : "node src/scripts/demoCode.js"})`);
console.log(`Also: staff@${domain} and packer@${domain}, same password, no two-step code.`);
await writeFile(path.join(uploadDir, ".demo-totp"), secret);
await mongoose.disconnect();
