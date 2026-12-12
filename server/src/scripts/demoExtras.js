// A month of life for the demo shop, so no screen is empty when a prospect looks: a month of counter,
// website and WhatsApp sales (some from ads, some with creator codes), returns, chats, Instagram DMs and
// comment replies, a finished broadcast, purchase orders, a markdown, a challan, photo studio results and
// saved looks. Everything goes through the shop's own functions where one exists, so totals, invoices,
// points and stock agree with each other. Called by seedDemo.js after the base data.
import mongoose from "mongoose";
import { withTransaction } from "../db.js";
import {
  Broadcast, Contact, Conversation, Creator, CreatorPayout, InstagramComment, InstagramMessage, InstagramThread,
  Job, Message, Order, Settings, Sku, StudioJob,
} from "../models/index.js";
import { choosePayment, confirmOrder, markDelivered, markPacked, markShipped, placeOnlineOrder, setAddress, storeSale } from "../commerce/orders.js";
import { placeWebsiteOrder } from "../commerce/shop.js";
import { returnPieces } from "../commerce/returns.js";
import { createPurchaseOrder, receivePurchaseOrder, startMarkdown } from "../commerce/buying.js";
import { createTransfer } from "../commerce/transfers.js";
import { saveLook } from "../commerce/fitting.js";

const DAY = 86_400_000;

// The same "random" month every time the demo is filled.
function prng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function addDemoExtras({ tenantId, store, online, surat, jaipur, city, base }) {
  const random = prng(2026);
  const pick = (list) => list[Math.floor(random() * list.length)];
  // A time `days` ago at an Indian shop hour (11:00-20:00 IST).
  const dayAt = (days, hour = 11 + Math.floor(random() * 9)) => {
    const date = new Date(Date.now() - days * DAY);
    date.setUTCHours(hour - 5, 30 - Math.floor(random() * 30), 0, 0);
    return date > new Date() ? new Date(Date.now() - 60_000) : date;
  };
  const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000);
  const skus = await Sku.find({ tenantId }).lean();
  const skuOf = (code) => skus.find((sku) => sku.code === code);
  const sizesOf = (style) => skus.filter((sku) => sku.code.startsWith(`${style}-`)).map((sku) => sku.code);
  const SURAT = ["DRS-001", "DRS-002", "TOP-014", "COR-005", "JNS-030", "BTM-012", "SKT-008", "JKT-002", "JKT-010"];
  const JAIPUR = ["TOP-021", "TOP-040", "JKT-015"];
  const anySize = (styles) => pick(sizesOf(pick(styles)));

  // --- Stock for the month: one order per supplier, received three weeks ago.
  for (const [supplier, styles] of [[surat, SURAT], [jaipur, JAIPUR]]) {
    await withTransaction(async (session) => {
      const po = await createPurchaseOrder({ tenantId, supplierId: supplier._id, locationId: store._id, items: styles.flatMap((style) => sizesOf(style).map((skuCode) => ({ skuCode, qty: 3 }))), note: "Festive restock", by: "Owner (demo)", session });
      po.status = "sent";
      po.sentAt = dayAt(26);
      po.expectedAt = dayAt(22);
      await po.save({ session });
      await receivePurchaseOrder({ tenantId, po, items: po.lines.map((line) => ({ skuCode: line.skuCode, qty: line.qty })), note: "All in, checked", by: "Riya (store)", session, now: dayAt(22) });
    });
  }
  await withTransaction(async (session) => {
    const items = [...SURAT, ...JAIPUR].flatMap((style) => sizesOf(style).map((code) => ({ sku: skuOf(code), qty: 1 })));
    const from = store;
    await createTransfer({ tenantId, from, to: online, items, note: "Restock for the website", by: "Aman (packing)", session, at: dayAt(21) });
  });

  // --- Customers and two creators with codes.
  const PEOPLE = [
    ["Aditi Mehta", "S", "452001"], ["Bhavna Patel", "M", "452010"], ["Charu Saxena", "L", "452018"], ["Divya Nair", "M", "462016"],
    ["Esha Kapoor", "XS", "452001"], ["Farah Khan", "M", "452009"], ["Gauri Deshmukh", "S", "411001"], ["Heena Shah", "L", "380009"],
    ["Juhi Agarwal", "M", "452001"], ["Kavya Iyer", "S", "560034"], ["Lavanya Rao", "M", "500034"], ["Mansi Trivedi", "S", "452016"],
  ];
  const people = [];
  for (const [index, [name, size, pincode]] of PEOPLE.entries()) {
    people.push(await Contact.create({ tenantId, waId: `9198000002${String(index + 10).padStart(2, "0")}`, name, profileName: name.split(" ")[0], fit: { usualSize: size }, lastAddress: { pincode }, consents: { offers: { given: index % 3 !== 2, at: dayAt(28 - index), source: index % 2 ? "whatsapp:button" : "store:Riya (store)" } } }));
  }
  const [ritika, diaries] = await Creator.create([
    { tenantId, name: "Ritika Sharma", code: "RITIKA10", instagram: "@ritika.styles", phone: "9800000301", upi: "ritika@okaxis", discountPct: 10, commissionPct: 12, tdsPct: 5, notes: "Reels every Friday; 18k followers in Indore" },
    { tenantId, name: `${city} Style Diaries`, code: "DIARIES", instagram: "@stylediaries", phone: "9800000302", upi: "diaries@okicici", discountPct: 10, commissionPct: 10, tdsPct: 5, notes: "Weekend lookbooks" },
  ]);
  const lastMonth = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 7);
  await CreatorPayout.create({ tenantId, creatorId: ritika._id, month: lastMonth, orders: 6, netSalesPaise: 14_870_00, commissionPaise: 1_784_40, tdsPaise: 89_22, paidPaise: 1_695_18, reference: "UPI 4471 2290 1183", paidAt: dayAt(3), by: "Owner (demo)" });

  const safely = async (work) => {
    try {
      return await withTransaction(work);
    } catch {
      return null; // a size that sold out in the "month" is simply skipped
    }
  };

  // --- Counter sales over the month, a few with a creator's code.
  for (let day = 29; day >= 1; day -= 1) {
    const sales = random() < 0.35 ? 2 : 1;
    for (let n = 0; n < sales; n += 1) {
      const person = random() < 0.6 ? pick(people) : null;
      const items = [{ skuCode: anySize([...SURAT, ...JAIPUR]), qty: 1 }];
      if (random() < 0.3) items.push({ skuCode: anySize([...SURAT, ...JAIPUR]), qty: 1 });
      const code = person && random() < 0.2 ? pick(["RITIKA10", "DIARIES"]) : "";
      await safely((session) => storeSale({ tenantId, locationId: store._id, items, method: pick(["store_upi", "store_upi", "store_card", "store_cash"]), customer: person ? { name: person.name, phone: person.waId.slice(2) } : { name: "Walk-in" }, code, by: "Riya (store)", session, now: dayAt(day) }));
    }
  }

  // --- Website orders: from the Meta and Google ads, Instagram bio link and direct.
  const SOURCES = [
    { source: "facebook", medium: "paid", campaign: "Festive edit", fbclid: "demo-fb" },
    { source: "instagram", medium: "paid", campaign: "New arrivals", fbclid: "demo-ig" },
    { source: "google", medium: "cpc", campaign: "Search - brand", gclid: "demo-g1" },
    { source: "google", medium: "cpc", campaign: "Performance Max - dresses", gclid: "demo-g2" },
    { source: "instagram", medium: "bio", campaign: "" },
    null,
  ];
  const deliver = async (orderId, days, session) => {
    const order = await Order.findById(orderId).session(session);
    if (order.status !== "confirmed") await confirmOrder({ tenantId, order, by: "Riya (store)", session, now: dayAt(days) });
    if (days < 1) return;
    await markPacked({ tenantId, order, by: "Aman (packing)", session, now: dayAt(days, 15) });
    await markShipped({ tenantId, order, courier: pick(["Delhivery", "Shiprocket", "Blue Dart"]), awb: String(1490000000000 + Math.floor(random() * 99999999)), by: "Aman (packing)", notify: false, session, now: dayAt(days, 17) });
    if (days > 3) await markDelivered({ tenantId, order, by: "Courier update", session, now: dayAt(days - 3) });
  };
  const websiteOrders = [];
  for (const days of [27, 24, 21, 19, 16, 14, 12, 9, 7, 6, 4, 2, 1, 0]) {
    const person = pick(people);
    const attribution = pick(SOURCES);
    const items = [{ skuCode: anySize(SURAT), qty: 1 }];
    if (random() < 0.35) items.push({ skuCode: anySize([...SURAT, ...JAIPUR]), qty: 1 });
    const order = await safely(async (session) => {
      const placed = await placeWebsiteOrder({ tenantId, contact: person, items, address: { name: person.name, address: `${person.name}, ${10 + Math.floor(random() * 80)} ${pick(["Vijay Nagar", "Palasia", "Saket", "Bhawarkua", "Rajendra Nagar"])}, ${city} ${person.lastAddress.pincode}`, pincode: person.lastAddress.pincode }, method: "cod", attribution: attribution ? { ...attribution, landedAt: dayAt(days + 1) } : null, razorpayReady: false, session, now: dayAt(days) });
      await deliver(placed._id, days, session);
      return placed;
    });
    if (order) websiteOrders.push(order);
  }

  // --- WhatsApp orders from the Click-to-WhatsApp ad.
  for (const days of [20, 11, 5]) {
    const person = pick(people);
    await safely(async (session) => {
      let order = await placeOnlineOrder({ tenantId, channel: "whatsapp", contact: person, conversationId: null, items: [{ skuCode: anySize(SURAT), qty: 1 }], session, now: dayAt(days) });
      order = await setAddress({ tenantId, order, address: `${person.name}, ${20 + Math.floor(random() * 60)} Sudama Nagar, ${city} ${person.lastAddress.pincode}`, razorpayReady: false, session, now: dayAt(days) });
      order = await choosePayment({ tenantId, order, method: "cod", razorpayReady: false, session, now: dayAt(days) });
      order.attribution = { adId: "demo-ad-31", ctwaClid: "demo-ctwa", campaign: "Click to WhatsApp", landedAt: dayAt(days) };
      await order.save({ session });
      await deliver(order._id, days, session);
    });
  }

  // --- Two returns: a size exchange on the website, a change of mind at the counter.
  const delivered = await Order.find({ tenantId, status: "delivered", channel: "website" }).sort({ createdAt: 1 }).limit(2);
  if (delivered[0]) await safely((session) => returnPieces({ tenantId, order: delivered[0], items: [{ skuCode: delivered[0].lines[0].skuCode, qty: 1, reason: "too_small", condition: "resell" }], note: "Wants one size up", refund: { method: "original" }, by: "Riya (store)", session, now: dayAt(12) }));
  const counterBill = await Order.findOne({ tenantId, channel: "store", status: "delivered", contactId: mongoose.trusted({ $ne: null }) }).sort({ createdAt: 1 });
  if (counterBill) await safely((session) => returnPieces({ tenantId, order: counterBill, items: [{ skuCode: counterBill.lines[0].skuCode, qty: 1, reason: "looks_different", condition: "resell" }], note: "Colour looked different at home", refund: { method: "upi" }, by: "Riya (store)", session, now: dayAt(18) }));

  // --- Buying desk: an order with Jaipur half in, a test buy waiting to go, a slow style marked down.
  await withTransaction(async (session) => {
    const po = await createPurchaseOrder({ tenantId, supplierId: jaipur._id, locationId: store._id, items: [...sizesOf("TOP-040"), ...sizesOf("JKT-015")].map((skuCode) => ({ skuCode, qty: 2 })), note: "Winter layers", expectedAt: dayAt(-3), by: "Owner (demo)", session });
    po.status = "sent";
    po.sentAt = dayAt(6);
    await po.save({ session });
    await receivePurchaseOrder({ tenantId, po, items: sizesOf("TOP-040").map((skuCode) => ({ skuCode, qty: 2 })), note: "Shirts in; cardigans next week", by: "Riya (store)", session, now: dayAt(2) });
    await createPurchaseOrder({ tenantId, supplierId: surat._id, locationId: store._id, items: sizesOf("DRS-002").map((skuCode) => ({ skuCode, qty: 2 })), trial: true, note: "Test buy: slip dress in emerald", by: "Owner (demo)", session });
  });
  await safely((session) => startMarkdown({ tenantId, styleCode: "TOP-021", kind: "public", pct: 20, reason: "70 days on the rail, sizes M and L left", by: "Owner (demo)", session, now: dayAt(5) }));

  // --- WhatsApp chats, as they would read in the inbox.
  const chat = async (contact, lines, unread = 0) => {
    const [conversation] = await Conversation.create([{ tenantId, contactId: contact._id, status: unread ? "open" : "waiting", unread }]);
    let last = { in: null, out: null, any: null };
    for (const [direction, text, ago, purpose = "chat"] of lines) {
      const at = minutesAgo(ago);
      await Message.create({ tenantId, conversationId: conversation._id, contactId: contact._id, direction, type: "text", text, status: direction === "in" ? "received" : "read", statusAt: at, sentAt: direction === "out" ? at : null, at, purpose });
      last[direction] = at;
      last.any = at;
    }
    await Conversation.updateOne({ _id: conversation._id }, { lastInboundAt: last.in, lastOutboundAt: last.out, lastMessageAt: last.any });
    await Order.updateMany({ tenantId, contactId: contact._id, conversationId: null }, { conversationId: conversation._id });
    return conversation;
  };
  const byWa = async (waId) => Contact.findOne({ tenantId, waId });
  await chat(await byWa("919800000105"), [
    ["in", "Hi, are the wide-leg jeans available in 28?", 18],
    ["out", "Hi Ananya! Yes, 28 is in stock in mid blue. Shall I add it to an order for you?", 16],
    ["in", "Yes please", 12],
    ["out", "Done. Send your full address with pincode and we will confirm the delivery date.", 11, "order"],
  ], 1);
  await chat(await byWa("919800000103"), [
    ["in", "Hello, I saw the linen co-ord on Instagram. Is the fabric soft?", 60 * 3],
    ["out", "Hi Kritika! It's a soft washed linen, not stiff. M fits bust 36, waist 30.", 60 * 3 - 5],
    ["in", "Ok and the satin slip dress, does it run small?", 60 * 2],
    ["out", "A little, yes. If you're between sizes take one up. I've put both in your order in M.", 60 * 2 - 4, "order"],
    ["in", "Perfect, cash on delivery to Bhopal", 50],
  ]);
  await chat(await byWa("919800000102"), [
    ["in", "Can I come and try the pleated skirt before buying?", 60 * 5],
    ["out", "Of course, Pooja. We are open 11 to 8 on MG Road. Want me to keep an S aside for today?", 60 * 5 - 6],
    ["in", "Actually please just send it with the wrap top", 100],
  ]);
  await chat(people[3], [
    ["in", "Do you have anything for a sangeet next week? Budget around 3000", 35],
    ["out", "Hi Divya! The satin slip dress in wine (Rs 2,499) with the linen blazer looks lovely for evening. Sending photos.", 30],
    ["in", "Send photos of the blazer in M please", 8],
  ], 1);
  await chat(people[0], [
    ["in", "Order reached, thank you! The dress is so pretty", 60 * 24 * 2],
    ["out", "So glad you like it, Aditi! Do tag us when you wear it.", 60 * 24 * 2 - 20],
  ]);
  await chat(people[5], [
    ["in", "What's the return policy if the size is wrong?", 60 * 26],
    ["out", "Exchange or refund within 7 days if the tags are on. We pick it up from your address.", 60 * 26 - 9],
  ]);

  // --- Instagram: DMs and keyword replies under posts.
  await Settings.updateOne({ tenantId }, { $set: {
    "instagram.commentReplies": true,
    "instagram.rules": [
      { keyword: "price", reply: "Hi! Thank you for asking. Here are the price and sizes in stock: {link}", publicReply: "Sent you a DM!" },
      { keyword: "size", reply: "Hi! Sizes in stock and the size chart are here: {link}", publicReply: "Check your DMs" },
      { keyword: "link", reply: "Here you go: {link}", publicReply: "" },
    ],
    "stylist.enabled": true,
    "brief.enabled": true,
    "brief.phones": ["919800000001"],
  } });
  const igThread = async (igsid, username, name, lines, unread = 0) => {
    const [thread] = await InstagramThread.create([{ tenantId, igsid, username, name, unread }]);
    let lastIn = null;
    let last = null;
    for (const [direction, text, ago, kind = "dm"] of lines) {
      const at = minutesAgo(ago);
      await InstagramMessage.create({ tenantId, threadId: thread._id, direction, kind, text, status: direction === "in" ? "received" : "sent", sentBy: direction === "out" ? "Riya (store)" : "", at });
      if (direction === "in") lastIn = at;
      last = at;
    }
    await InstagramThread.updateOne({ _id: thread._id }, { lastInboundAt: lastIn, lastMessageAt: last });
  };
  await igThread("demo-ig-1", "shreya.wears", "Shreya", [
    ["in", "Hiii is the blazer in the reel available in S?", 90, "story_reply"],
    ["out", "Hi Shreya! Yes, the linen blazer in ivory is in S. Rs 3,499. Want the link?", 80],
    ["in", "Yes!! And do you deliver to Ujjain?", 20],
  ], 1);
  await igThread("demo-ig-2", "nidhi_ootd", "Nidhi", [
    ["in", "price", 60 * 6, "comment_reply"],
    ["out", "Hi! Thank you for asking. Here are the price and sizes in stock: hanger link", 60 * 6, "comment_reply"],
    ["in", "Thanks, ordered the co-ord", 60 * 4],
  ]);
  await igThread("demo-ig-3", "ritika.styles", "Ritika Sharma", [
    ["in", "Shooting Friday's reel at the store at 4, okay?", 60 * 22],
    ["out", "Perfect, see you at 4. The new satin pieces will be steamed and ready.", 60 * 21],
  ]);
  const COMMENTS = [
    ["kanika.j", "Price please", "price", 45], ["meghaa_", "Size chart?", "size", 120], ["sonal.s", "Link 😍", "link", 300],
    ["anjali_r", "Love this colour", "", 400], ["pihu.k", "What is the price of the skirt?", "price", 600],
  ];
  for (const [index, [username, text, keyword, ago]] of COMMENTS.entries()) {
    const at = minutesAgo(ago);
    await InstagramComment.create({ tenantId, commentId: `demo-c-${index}`, mediaId: "demo-post-1", fromId: `demo-u-${index}`, username, text, at, keyword, privateReply: keyword ? { status: "sent", at } : {}, publicReply: keyword && keyword !== "link" ? { status: "sent", at } : {} });
  }

  // --- A broadcast that went out ten days ago, and one planned for the weekend.
  const audience = await Contact.find({ tenantId, "consents.offers.given": true }).lean();
  const [drop] = await Broadcast.create([{ tenantId, name: "Festive drop", template: { name: "new_arrivals", language: "en" }, params: ["{first_name}", "festive pieces"], audience: { lastBoughtWithinDays: 90 }, status: "done", startedAt: dayAt(10, 11), finishedAt: dayAt(10, 12), recipients: audience.map((contact) => contact._id), counts: { audience: audience.length + 2, queued: audience.length, skipped: 2 }, note: "Two skipped: had an offer in the last 7 days", createdBy: "Owner (demo)" }]);
  for (const [index, contact] of audience.entries()) {
    const at = dayAt(10, 11);
    const status = index % 4 === 3 ? "delivered" : "read";
    let conversation = await Conversation.findOne({ tenantId, contactId: contact._id });
    if (!conversation) [conversation] = await Conversation.create([{ tenantId, contactId: contact._id, status: "closed", lastOutboundAt: at, lastMessageAt: at }]);
    await Message.create({ tenantId, conversationId: conversation._id, contactId: contact._id, direction: "out", type: "template", text: `Hi ${contact.name.split(" ")[0]}, new festive pieces just landed. Come try them on, or reply here and we'll send photos in your size.`, template: { name: "new_arrivals", language: "en" }, status, statusAt: at, sentAt: at, at, purpose: "offer", offerId: drop._id });
  }
  await Broadcast.create({ tenantId, name: "Weekend: winter layers", template: { name: "new_arrivals", language: "en" }, params: ["{first_name}", "cardigans and blazers"], audience: { categories: ["jackets", "cardigans"], lastBoughtWithinDays: 180 }, status: "draft", note: "Send Saturday 11 am", createdBy: "Owner (demo)" });

  // --- Photo studio: two finished jobs, one already used on its style.
  const photo = (code) => `${base}/media/demo-${code.toLowerCase()}.svg`;
  await StudioJob.create([
    { tenantId, sources: [photo("JKT-010")], notes: "Ivory linen blazer, new drop", outputs: [{ kind: "white", status: "done", url: photo("JKT-010") }, { kind: "studio", status: "done", url: photo("JKT-010") }], copyStatus: "done", copy: { name: "Linen blazer", category: "jackets", outfitPart: "layer", colour: "ivory", fabricLooksLike: "linen", fit: "relaxed", occasion: ["work", "date"], websiteDescription: "A relaxed linen blazer in soft ivory. Throw it over a slip dress for evening or straight trousers for work.", highlights: ["Breathable linen", "Relaxed fit", "Two front pockets"], instagramCaption: "The only blazer you need this season. Ivory linen, relaxed fit, endless outfits.", hashtags: ["linenblazer", "workwear", "newdrop"], altText: "Ivory linen blazer on a wooden hanger", toCheck: ["Confirm the fabric is pure linen"], writtenBy: "demo stand-in" }, createdBy: "Riya (store)", createdAt: dayAt(4) },
    { tenantId, sources: [photo("DRS-002")], notes: "Wine satin slip dress", outputs: [{ kind: "white", status: "done", url: photo("DRS-002") }], copyStatus: "done", copy: { name: "Satin slip dress", category: "dresses", outfitPart: "one_piece", colour: "wine", fabricLooksLike: "satin", fit: "slim", occasion: ["date", "party"], websiteDescription: "A bias-cut satin slip dress in deep wine, made for evenings out.", highlights: ["Adjustable straps", "Midi length"], instagramCaption: "Wine satin for every party on the calendar.", hashtags: ["slipdress", "partywear"], altText: "Wine satin slip dress on a hanger", toCheck: ["Runs small: say so on the page"], writtenBy: "demo stand-in" }, createdBy: "Riya (store)", createdAt: dayAt(9) },
  ]);

  // --- Saved looks on a regular's record.
  const meera = await byWa("919800000110");
  if (meera) {
    await saveLook({ tenantId, contactId: meera._id, name: "Office Monday", pieces: [{ styleCode: "TOP-040", size: "M" }, { styleCode: "BTM-012", size: "30" }, { styleCode: "JKT-010", size: "M" }] }).catch(() => null);
    await saveLook({ tenantId, contactId: meera._id, name: "Brunch", pieces: [{ styleCode: "TOP-014", size: "M" }, { styleCode: "SKT-008", size: "M" }] }).catch(() => null);
  }

  // The month's records carry their own dates, not the minute the demo was filled: an order is dated
  // when it was placed, a customer by her last order.
  await Order.collection.updateMany({ tenantId, "history.0.at": { $exists: true } }, [{ $set: { createdAt: { $arrayElemAt: ["$history.at", 0] }, updatedAt: { $arrayElemAt: ["$history.at", -1] } } }]);
  const lastOrders = await Order.collection.aggregate([{ $match: { tenantId, contactId: { $ne: null } } }, { $group: { _id: "$contactId", at: { $max: "$createdAt" } } }]).toArray();
  for (const row of lastOrders) await Contact.collection.updateOne({ _id: row._id }, { $set: { updatedAt: row.at } });

  // No worker runs on a demo: messages the month "sent" read as delivered, and nothing waits in the queue.
  await Message.updateMany({ tenantId, status: mongoose.trusted({ $in: ["queued", "sending"] }) }, { $set: { status: "delivered", sentAt: new Date() } });
  await Job.deleteMany({});
}
