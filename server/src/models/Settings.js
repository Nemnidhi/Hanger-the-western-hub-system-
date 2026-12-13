import mongoose from "mongoose";
import { DEFAULT_GST_SLABS } from "../commerce/gst.js";

// The boutique's own rules, set by the owner: business and GST details, which location ships online
// orders, cash-on-delivery rules, payment hold time and WhatsApp templates. One document per brand.
const slabSchema = new mongoose.Schema({ uptoPaise: { type: Number, default: null }, rate: { type: Number, required: true, min: 0, max: 28 } }, { _id: false });

const settingsSchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true },
    brandName: { type: String, default: "Your Shop", trim: true, maxlength: 80 },
    // How the shop presents itself on its website: the city, what it sells (one short line, "Western
    // wear"), two lines about it, and its main colour (hex, no #; blank keeps the wine of the design).
    brand: {
      city: { type: String, default: "", trim: true, maxlength: 60 },
      line: { type: String, default: "Fashion", trim: true, maxlength: 40 },
      about: { type: String, default: "", trim: true, maxlength: 300 },
      colour: { type: String, default: "", match: /^$|^[0-9A-Fa-f]{6}$/ },
    },
    // Printed on every GST invoice.
    legalName: { type: String, default: "", trim: true, maxlength: 120 },
    gstin: { type: String, default: "", trim: true, uppercase: true, match: /^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/ },
    registeredAddress: { type: String, default: "", trim: true, maxlength: 300 },
    // GST state code of the registration (23 = Madhya Pradesh). Decides CGST+SGST versus IGST.
    stateCode: { type: String, default: "23", match: /^\d{2}$/ },
    orderPrefix: { type: String, default: "ORD", match: /^[A-Z]{2,5}$/ },
    // The location whose stock online orders (WhatsApp, website) are taken from and shipped.
    onlineLocationCode: { type: String, default: "", trim: true, uppercase: true },
    gstSlabs: { type: [slabSchema], default: () => DEFAULT_GST_SLABS.map((slab) => ({ ...slab })) },
    // HSN for a style that has none of its own (6204: women's woven dresses, suits, skirts, trousers).
    defaultHsn: { type: String, default: "6204", match: /^\d{4,8}$/ },
    // A prepaid order holds its stock this long while the customer pays.
    paymentHoldMinutes: { type: Number, default: 10, min: 5, max: 24 * 60 },
    // Money back (cash, UPI, card, to the original payment) above this needs a manager or the owner;
    // a store-staff login can give up to it. Exchanges and store credit are not limited. 0 = none.
    refunds: {
      staffLimitPaise: { type: Number, default: 200000, min: 0 },
      // The payment gateway's charge kept back when a prepaid order is refunded because the customer
      // cancelled or returned it (2.36 = Razorpay's 2% + GST). A wrong, damaged or defective piece, or an
      // order the shop cancelled, is refunded in full.
      feePct: { type: Number, default: 0, min: 0, max: 10 },
    },
    // Delivery for online orders (website and WhatsApp; not store bills): a flat charge, free when the
    // pieces come to freeAbovePaise or more. Both 0 = free delivery.
    delivery: {
      chargePaise: { type: Number, default: 0, min: 0 },
      freeAbovePaise: { type: Number, default: 0, min: 0 },
    },
    cod: {
      enabled: { type: Boolean, default: true },
      // Orders above this value are prepaid only (0 = no limit).
      maxOrderPaise: { type: Number, default: 0, min: 0 },
      // Risk bands on the 0-1 score: below lowBelow ships at once; from highFrom the customer is asked
      // to prepay; in between, the customer confirms on WhatsApp first. Graded, set by the owner.
      lowBelow: { type: Number, default: 0.35, min: 0, max: 1 },
      highFrom: { type: Number, default: 0.6, min: 0, max: 1 },
      // An unconfirmed COD order is cancelled and its stock released after this many hours.
      confirmHours: { type: Number, default: 12, min: 1, max: 72 },
      // The cash on delivery charge, paid online when ordering (a payment link); the rest is paid on
      // delivery. Paying it confirms the order. 0 = no charge.
      feePaise: { type: Number, default: 0, min: 0 },
    },
    // Courier booking defaults. pickupLocation is the pickup address's name in the Shiprocket account.
    shipping: {
      pickupLocation: { type: String, default: "", trim: true, maxlength: 60 },
      weightGrams: { type: Number, default: 500, min: 50, max: 30000 },
      lengthCm: { type: Number, default: 30, min: 1, max: 200 },
      breadthCm: { type: Number, default: 25, min: 1, max: 200 },
      heightCm: { type: Number, default: 4, min: 1, max: 200 },
    },
    // Outfit picks: how much each part of the score counts (0-40 each), when a piece counts as new or
    // slow, and the automatic follow-up after a customer saves or leaves a look on the website.
    picks: {
      weights: {
        size: { type: Number, default: 30, min: 0, max: 40 },
        pair: { type: Number, default: 20, min: 0, max: 40 },
        colour: { type: Number, default: 15, min: 0, max: 40 },
        occasion: { type: Number, default: 15, min: 0, max: 40 },
        taste: { type: Number, default: 10, min: 0, max: 40 },
        push: { type: Number, default: 10, min: 0, max: 40 },
      },
      newDays: { type: Number, default: 14, min: 1, max: 90 },
      slowDays: { type: Number, default: 45, min: 7, max: 365 },
      autoSend: { type: Boolean, default: false },
      autoSendDelayMinutes: { type: Number, default: 60, min: 10, max: 24 * 60 },
      // Automatic picks go to one customer at most once in this many days.
      minGapDays: { type: Number, default: 7, min: 1, max: 60 },
      // Approved Marketing template for picks outside WhatsApp's 24-hour window
      // (blanks: first name, the piece they looked at, the picks in one line).
      template: { name: { type: String, default: "" }, language: { type: String, default: "en" } },
    },
    // The members' circle: points per rupee kept, what a point is worth, how much of a bill points may
    // pay, the tiers by spend over the last 12 months, and the referral rewards.
    loyalty: {
      enabled: { type: Boolean, default: true },
      rupeesPerPoint: { type: Number, default: 100, min: 1, max: 10000 },
      pointValuePaise: { type: Number, default: 100, min: 1, max: 10000 },
      maxRedeemPct: { type: Number, default: 20, min: 0, max: 100 },
      minRedeemPoints: { type: Number, default: 100, min: 0, max: 100000 },
      tiers: {
        type: [{ _id: false, name: String, minSpendPaise: Number, multiplier: Number, perk: String }],
        default: [
          { name: "Circle", minSpendPaise: 0, multiplier: 1, perk: "1 point for every Rs 100 you keep" },
          { name: "Inner Circle", minSpendPaise: 15_000_00, multiplier: 1.5, perk: "1.5x points, first look at new drops" },
          { name: "Front Row", minSpendPaise: 40_000_00, multiplier: 2, perk: "2x points, private trial hour" },
        ],
      },
      referrerPoints: { type: Number, default: 200, min: 0, max: 100000 },
      referralDiscountPct: { type: Number, default: 10, min: 0, max: 50 },
    },
    // WhatsApp broadcasts: one customer gets at most one offer in this many days, at most this many
    // customers are messaged a day (the WhatsApp number's limit), and only between these hours (India).
    broadcasts: {
      minGapDays: { type: Number, default: 3, min: 0, max: 30 },
      dailyLimit: { type: Number, default: 1000, min: 50, max: 100000 },
      sendFromHour: { type: Number, default: 10, min: 0, max: 23 },
      sendUntilHour: { type: Number, default: 20, min: 1, max: 24 },
    },
    // The website storefront: the WhatsApp authentication template for sign-in codes (blank: codes go
    // only to customers whose chat is open), the shop's WhatsApp and Instagram for the footer, the
    // delivery and returns lines shown on every product, and the size charts (by category; a chart
    // with no categories is the default).
    shop: {
      loginTemplate: { name: { type: String, default: "" }, language: { type: String, default: "en" } },
      whatsappNumber: { type: String, default: "" },
      // The shop's UPI ID: the counter shows a QR with the bill's amount for the customer to scan.
      upiId: { type: String, default: "", trim: true, lowercase: true, maxlength: 80 },
      instagram: { type: String, default: "" },
      // Shown on the website's contact and policy pages (payment gateways and the e-commerce rules
      // ask for a reachable email and phone, and a grievance officer by name).
      supportEmail: { type: String, default: "", trim: true, lowercase: true, maxlength: 120 },
      supportPhone: { type: String, default: "", trim: true, maxlength: 20 },
      grievanceName: { type: String, default: "", trim: true, maxlength: 80 },
      // The store's opening hours, as customers read them ("Mon-Sat 11 am - 9 pm, Sun 12 - 8 pm").
      storeHours: { type: String, default: "", trim: true, maxlength: 120 },
      // Style codes the home page leads with (the rail, the mood cards and Try the look), in this
      // order; the rest follow, newest first.
      heroFirst: { type: [String], default: [] },
      // The pieces whose models stand in the home page's turning ring, in this order (at most 8);
      // empty: the newest.
      heroRing: { type: [String], default: [] },
      // The home page's rail (Settings > Website): the pieces that hang, in order, one per design, in the
      // colour that hangs. Empty = every design that can hang, newest first.
      railPieces: { type: [String], default: [] },
      // Google: the GA4 measurement id ("G-..."): with it the website loads Google Analytics once a
      // visitor agrees to cookies; and Search Console's HTML-tag code, put in the home page's head.
      ga4Id: { type: String, default: "", trim: true, uppercase: true, maxlength: 20 },
      searchConsole: { type: String, default: "", trim: true, maxlength: 100 },
      shippingNote: { type: String, default: "Delivery across India in 3 to 7 days. Cash on delivery on most pincodes." },
      returnsNote: { type: String, default: "Size exchange only, within 2 working days of delivery. Unworn, with tags." },
      sizeCharts: {
        type: [{ _id: false, name: String, categories: [String], unit: String, columns: [String], rows: [[String]], note: String }],
        default: [
          {
            name: "Tops, dresses and co-ords",
            categories: [],
            unit: "inches",
            columns: ["Size", "Bust", "Waist", "Hip"],
            rows: [["XS", "32", "26", "35"], ["S", "34", "28", "37"], ["M", "36", "30", "39"], ["L", "38", "32", "41"], ["XL", "40", "34", "43"], ["XXL", "42", "36", "45"]],
            note: "Body measurements. Between two sizes? Take the larger for a relaxed fit.",
          },
          {
            name: "Jeans and trousers",
            categories: ["jeans", "trousers", "skirts"],
            unit: "inches",
            columns: ["Size", "Waist", "Hip", "Inseam"],
            rows: [["26", "26", "35", "28"], ["28", "28", "37", "28"], ["30", "30", "39", "29"], ["32", "32", "41", "29"], ["34", "34", "43", "30"], ["36", "36", "45", "30"]],
            note: "Measure around your natural waist, where you wear your jeans.",
          },
        ],
      },
    },
    // E-way bills for stock moved between locations: needed from this value (Rs 50,000 by default; some
    // states set a different limit inside the state, so check with the CA), and the usual distance.
    eway: {
      thresholdPaise: { type: Number, default: 50_000_00, min: 0, max: 1_00_00_000_00 },
      defaultDistanceKm: { type: Number, default: 0, min: 0, max: 4000 },
    },
    // The owner's morning brief on WhatsApp: on or off, the time (India), the numbers it goes to, and
    // the approved Utility template used outside the 24-hour window (blanks: the date, the headline).
    brief: {
      enabled: { type: Boolean, default: false },
      hour: { type: Number, default: 9, min: 5, max: 12 },
      minute: { type: Number, default: 0, min: 0, max: 59 },
      phones: { type: [String], default: [] },
      template: { name: { type: String, default: "" }, language: { type: String, default: "en" } },
    },
    // The buying desk: how many days of selling a reorder should cover, the usual supplier lead time
    // (until a supplier has its own record), the smallest markup over cost a markdown may leave, how
    // long a test buy runs before it is judged, and the buying calendar (moments the shop buys for).
    buying: {
      coverDays: { type: Number, default: 45, min: 7, max: 180 },
      leadDays: { type: Number, default: 14, min: 1, max: 120 },
      minMarkupPct: { type: Number, default: 15, min: 0, max: 300 },
      trialDays: { type: Number, default: 21, min: 7, max: 90 },
      calendar: {
        type: [{ _id: false, name: String, date: String, yearly: Boolean, buyWeeksBefore: Number, categories: [String], note: String }],
        default: [
          { name: "Valentine's Day", date: "2027-02-14", yearly: true, buyWeeksBefore: 3, categories: ["dresses", "tops"], note: "Date-night dresses, red and pink" },
          { name: "Holi", date: "2027-03-22", yearly: false, buyWeeksBefore: 3, categories: ["tops", "tees"], note: "White kurtis-tops and tees; check the date" },
          { name: "Summer drop", date: "2027-04-01", yearly: true, buyWeeksBefore: 4, categories: ["dresses", "co-ords", "tops"], note: "Linen and cotton, light colours" },
          { name: "Monsoon", date: "2027-06-20", yearly: true, buyWeeksBefore: 3, categories: ["tops", "jeans"], note: "Quick-dry fabrics, darker colours" },
          { name: "End-of-season sale (summer)", date: "2027-07-01", yearly: true, buyWeeksBefore: 0, categories: [], note: "Clear summer stock before festive buying" },
          { name: "Festive season", date: "2027-10-01", yearly: true, buyWeeksBefore: 5, categories: ["dresses", "co-ords"], note: "Navratri to Diwali: fusion and party wear" },
          { name: "Diwali", date: "2027-10-29", yearly: false, buyWeeksBefore: 5, categories: ["dresses", "co-ords"], note: "Check the date each year" },
          { name: "Wedding season", date: "2027-11-15", yearly: true, buyWeeksBefore: 5, categories: ["dresses", "jackets"], note: "Cocktail and sangeet outfits" },
          { name: "New Year's Eve", date: "2026-12-31", yearly: true, buyWeeksBefore: 4, categories: ["dresses", "jumpsuits"], note: "Party wear, sequins, black" },
          { name: "End-of-season sale (winter)", date: "2027-01-10", yearly: true, buyWeeksBefore: 0, categories: [], note: "Clear winter and party stock" },
        ],
      },
    },
    // Photo studio: the backdrop colour of the brand photos (hex, no #), notes on the brand's voice for
    // the write-ups, and hashtags every Instagram caption carries (without the #).
    studio: {
      backdrop: { type: String, default: "F4ECE6", match: /^[0-9A-Fa-f]{6}$/ },
      voice: { type: String, default: "", maxlength: 600 },
      hashtags: { type: [String], default: [] },
      // Rupees a month the studio may spend on outside services (0 = no limit), who makes the AI model
      // photos by default, and how the model should look (Gemini's prompt; "" = a young Indian woman).
      monthlyLimit: { type: Number, default: 0, min: 0 },
      modelEngine: { type: String, enum: ["gemini", "photoroom"], default: "gemini" },
      modelLook: { type: String, default: "", maxlength: 200 },
      // How the shop dresses the model around the piece for sale (shoes, the other garments, jewellery):
      // Gemini follows it in every model photo. "" = the house default in studio/gemini.js.
      styleGuide: { type: String, default: "", trim: true, maxlength: 800 },
    },
    // Price tags for the label printer: the brand line at the top, an optional link for the QR code
    // ("{code}" is replaced by the size code), a short line under the QR (the website, say), and the
    // label size in millimetres (the 4Barcode rolls are 2 x 1 inch).
    tags: {
      brandLine: { type: String, default: "", maxlength: 30 },
      qrUrl: { type: String, default: "", maxlength: 200 },
      footer: { type: String, default: "", maxlength: 30 },
      showName: { type: Boolean, default: true },
      widthMm: { type: Number, default: 50.8, min: 25, max: 110 },
      heightMm: { type: Number, default: 25.4, min: 15, max: 80 },
    },
    // The WhatsApp stylist (Claude): off until the owner turns it on. It answers free-text questions
    // ("do you have this in M?", "what goes with a white shirt?") with pieces in stock and hands the chat
    // to staff for complaints, returns, payments or anything it is unsure of. At most dailyLimit replies
    // a chat in 24 hours, quiet for pauseMinutes after a staff reply and handoffHours after handing over.
    // notes: the owner's own lines for it (tone, what to push, what never to say).
    stylist: {
      enabled: { type: Boolean, default: false },
      dailyLimit: { type: Number, default: 15, min: 1, max: 100 },
      pauseMinutes: { type: Number, default: 120, min: 0, max: 1440 },
      handoffHours: { type: Number, default: 24, min: 1, max: 168 },
      notes: { type: String, default: "", maxlength: 1500 },
    },
    // Meta ads: whether purchases go to Meta's Conversions API (only when META_PIXEL_ID is set on the
    // server), and which channels' sales count.
    ads: {
      sendPurchases: { type: Boolean, default: true },
      channels: { type: [String], default: ["website", "whatsapp", "store"] },
    },
    // Instagram: automatic private replies to comments that contain a keyword ("PRICE", "LINK"), with an
    // optional short public reply under the comment.
    // The automatic replies (docs/MESSAGING_AUTOMATION.md): off per channel until the owner turns them
    // on. They answer the common questions from the shop's own data (price, sizes in stock, photos,
    // delivery, returns, the store, order status) and hand anything else to staff. welcome: the reply
    // to "hi" (with the menu buttons); storeHours: the store's opening hours in words; rules: the
    // owner's own answers to her own keywords, tried before anything else (optionally with pieces, or
    // handing over to staff). Quiet for pauseMinutes after a staff reply, handoffHours after handing
    // over, and at most dailyLimit replies a chat in 24 hours.
    replies: {
      whatsapp: { type: Boolean, default: false },
      instagram: { type: Boolean, default: false },
      welcome: { type: String, default: "Hi! Welcome to {brand}. Ask me the price, sizes in stock, delivery or anything about a piece, or tap a button below.", maxlength: 500 },
      storeHours: { type: String, default: "", maxlength: 120 },
      pauseMinutes: { type: Number, default: 120, min: 0, max: 1440 },
      handoffHours: { type: Number, default: 24, min: 1, max: 168 },
      dailyLimit: { type: Number, default: 20, min: 1, max: 100 },
      rules: {
        type: [{ _id: false, keywords: [String], reply: String, codes: [String], handoff: Boolean }],
        default: [],
      },
    },
    instagram: {
      // Staff replies up to 7 days after her last message (Meta's Human Agent tag). Only after Meta
      // approves the Human Agent permission for the app; until then Meta refuses such replies.
      humanAgent: { type: Boolean, default: false },
      // Under a comment answered because its post is tagged with pieces (no keyword rule matched).
      publicReply: { type: String, default: "Sent you the details in DM!", maxlength: 200 },
      commentReplies: { type: Boolean, default: false },
      // A photo she sends (a screenshot of a reel): the AI finds the piece in it (Gemini, about a rupee a
      // photo). Off until the owner turns it on.
      matchScreenshots: { type: Boolean, default: false },
      // Staff get a nudge when pieces were sent in a chat, no order came, and the reply window is closing.
      nudge: { type: Boolean, default: true },
      rules: {
        type: [{ _id: false, keyword: String, reply: String, publicReply: String }],
        default: [{ keyword: "price", reply: "Hi! Thank you for asking. Here are the details and sizes in stock: {link}", publicReply: "Sent you a DM!" }],
      },
    },
    // Saved replies: staff tap one in a chat (WhatsApp or Instagram) and it is put in the reply box, to
    // change before sending. {name}: her first name, {link}: the website.
    savedReplies: {
      type: [{ _id: false, title: { type: String, maxlength: 40 }, text: { type: String, maxlength: 1000 } }],
      default: [
        { title: "Hello", text: "Hi {name}! Thank you for writing to us. Which piece are you looking at? Send me the reel, a screenshot or the code." },
        { title: "Size?", text: "Which size would you like? I will check it is in stock for you." },
        { title: "How to order", text: "You can order on our website: {link}. Pay by UPI or card, or choose cash on delivery." },
        { title: "Thank you", text: "Thank you for shopping with us, {name}! Write to us here any time." },
      ],
    },
    // Approved Utility template for order updates outside WhatsApp's 24-hour window
    // (blanks: first name, order number, status words).
    templates: {
      orderUpdate: { name: { type: String, default: "" }, language: { type: String, default: "en" } },
    },
  },
  { timestamps: true },
);

settingsSchema.index({ tenantId: 1 }, { unique: true });

export const Settings = mongoose.models.Settings || mongoose.model("Settings", settingsSchema);

/** The brand's settings, created with defaults the first time. */
export async function getSettings(tenantId, session) {
  return Settings.findOneAndUpdate({ tenantId }, { $setOnInsert: { tenantId } }, { upsert: true, new: true, session });
}
