# Messaging automation: one reply engine for Instagram and WhatsApp

6 December 2026. Goal: customers shop from Instagram DMs, comments and WhatsApp without a person,
except edge cases; AI is the last resort, not the first, so it stays cheap.

## What exists

| | The Hanger (this repo) | Nemnidhi Dashboard (C:\Projects\Dashboard-WhatsApp) |
|---|---|---|
| Instagram DMs | Thread per person, staff reply, 24-hour window | Same, plus Human Agent (7 days) in the reply box, the version Meta accepted on resubmission |
| Comments | Keyword rules: one private DM + one public reply | Same, plus guard rails: never its own comments or replies inside a thread, once per comment, once per person per post per 24 h, `*` wildcard |
| Automations | None | Flow engine: graph of nodes from a trigger (keyword, new chat, button reply, new lead, stage change), step and visit limits, delays and "wait for reply" resumed by a sweep; 28 node kinds |
| AI | WhatsApp stylist on Claude, stock-aware, hands off to staff | Generic CRM assistant (summary, intent, drafts); old models (gpt-4o-mini, gemini-1.5-flash, claude-3-5-haiku) |
| Commerce in chat | WhatsApp catalogue cart, address, COD / payment link, GST invoice | Product list / menu messages, order-status reply |
| Meta App Review | Not done | Done twice: 14 permissions approved 2 Oct; Human Agent and comments refused, then resubmitted with new scripts (docs/META_APP_REVIEW_*.md) |

## What to bring over

1. **Flow engine core** (automationEngine.js: graph normalising, `{{variable}}` filling, `advanceRun`
   with STEP_LIMIT / VISIT_LIMIT, delay and wait-for-reply resume sweep). It imports the Dashboard's
   models directly, so it is ported behind a small adapter (contact, conversation, send), not copied.
2. **Retail node kinds only**: send message (text / photo / product cards), ask a question with
   buttons, condition / if-else, delay, tag, assign to staff, office hours, call webhook, hand off.
   Not: Google Sheets, BillStack, meetings, email, SMS, loops, sub-workflows, and never `code_block`
   (runs owner-written code on the server).
3. **Comment guard rails** and the `*` rule from instagramCommentAutoReply.js.
4. **Human Agent** reply-box behaviour and Meta's code-10 handling from the Dashboard Inbox.
5. **Order-status reply** ("where is my order") from orderStatusReply.js, rewritten on our Order model.
6. **App Review documents and screencast lessons** (both refusals were about the recording, not the code).

Not brought over: the Dashboard AI assistant (generic, old models); the Hanger stylist is the better base.

## The reply engine (both channels)

Every incoming DM, comment and WhatsApp text goes through the same layers. Each layer answers if it
can; only what is left goes down to the next.

| Layer | What answers | Cost |
|---|---|---|
| 0. Owner's flows | Automations the owner draws: keyword or button triggers, welcome, office hours | Free |
| 1. Context | She replied to a reel, story or post that is tagged with styles, or shared a product link: the engine already knows the piece | Free |
| 2. Intent router | Hinglish-aware patterns for the common retail questions, answered from the database | Free |
| 3. AI (small model) | Only what layers 0-2 could not place: Claude Haiku, structured answer (intent, piece, size, colour, reply, hand off), stock list and rules cached between calls | Paise per message |
| 4. Staff | Complaints, returns, wholesale, custom work, anything unsure, "human" | Staff time |

Layer 2 intents, each answered from our own data:
price, available / in my size, send photo / video, colours, sizes and fit (size chart), delivery time
and COD (shipping note, pincode), returns and exchange (returns note), store address and hours,
where is my order (order status), how to order / buy, greeting, thanks, "human" / complaint (hand off).

Answers carry the piece as a product card: photo, name, price, sizes in stock, and two buttons,
**Buy now** (thehanger.in product page in her size; checkout with COD or Razorpay) and
**Order on WhatsApp** (wa.me link that opens the WhatsApp cart flow). Instagram cannot hold a cart.

Cost controls: answers cached per piece and question kind; AI daily budget and per-chat cap (exists
for WhatsApp); a counter on the Reports page of how many replies came from each layer and what the
AI cost that day, so the owner sees it working.

Safety: the first automated reply in a chat says it is The Hanger's assistant and that "human"
reaches the team; automated replies only inside Meta's 24-hour window; staff replies up to 7 days
with Human Agent; STOP respected; never takes an address or payment in an Instagram DM; stays quiet
in a chat once staff reply (as the WhatsApp stylist does).

## Reel and post tagging

Staff app > Instagram > Posts: the account's recent posts and reels with their pictures; staff pick
the styles in each. A comment ("price", "pp", "details", any comment when the rule is `*`) on a
tagged post gets a private DM with those pieces as cards and a short public reply. A DM that replies
to a tagged reel or story is answered about those pieces.

## Phases

1. Engine without AI: layers 0-2 and 4, both channels; reel tagging; product cards with the two
   buttons; comment guard rails; Human Agent; flows (list-based editor in Settings first; the
   Dashboard's drawing canvas later if wanted). Tests for each layer. Works today for the Instagram
   tester account and for WhatsApp.
2. AI layer: Claude Haiku with structured output and prompt caching; budget and counters. Needs the
   shop's Anthropic key on the server.
3. App Review: privacy page update (AI processing, retention), permissions text, reviewer login,
   screencast scripts from the Dashboard's lessons; submit for instagram_basic,
   instagram_manage_messages, instagram_manage_comments and Human Agent.
4. After approval: switch on for everyone; watch the first days; tune patterns from real chats.

## Phase 1: built (6 December 2026, not deployed)

- `server/src/replies/intents.js`: the intent router (English and Hinglish), sizes, style codes, our
  product links, order numbers, phones, pincodes.
- `server/src/replies/engine.js`: the layers (owner rules, context, intents, hand-over), product cards
  (Buy now on the website in her size, Order on WhatsApp as a wa.me link with the code and size), the
  intro line once in 30 days, the ReplyLog counters.
- `server/src/replies/handlers.js`: jobs `replies.whatsapp` and `replies.instagram` with the quiet
  rules (handed over, staff replied within the pause, daily limit per chat, older than 30 minutes, she
  wrote again, already answered). On WhatsApp, what the engine cannot place goes to the stylist when
  the stylist is on.
- Instagram: cards (generic template), extra photos, quick-reply menu, multi-part sends that resume
  without repeating, echoes of our own parts not mistaken for staff, Human Agent (Settings switch, only
  after Meta approves), comment guard rails (never inside a thread, once per person per post per 24 h,
  `*` rule), `{pieces}` in comment replies, a question on a tagged post answered without a keyword.
- Staff app: Settings > Automatic replies (channels, welcome, store hours, limits, own answers with
  pieces or hand-over); Instagram > Posts (tag style codes on posts and reels, 7-day counters);
  assistant on/off and the hand-over note in a thread; Human Agent replies in the composer.
- Not in phase 1: the Dashboard's drawing-canvas flow engine (delays, wait-for-reply, branches). The
  owner's own answers plus the menu buttons cover the retail flows for now; port the graph engine if a
  real multi-step flow is needed.
- Tests: `server/test/replies.e2e.test.js` (7 tests); full suite 109 of 109.
- To go live: deploy, then Settings > Automatic replies > tick WhatsApp (works now) and Instagram
  (customer DMs reach us only after App Review), tag the current reels in Instagram > Posts, and set
  the shop's WhatsApp number in Settings > Website so the Order on WhatsApp button appears.
