import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { clockTime, rupees, when } from "../format";
import { Dialog, Notice, useLoad, useRun } from "../ui";

// What both chat screens (WhatsApp and Instagram) share: picking pieces to send or an order link, the
// status of each link we sent (opened, ordered), and the shop's saved replies.

export interface ChatLinkView {
  id: string;
  messageId: string;
  kind: "pieces" | "order";
  codes: string[];
  sentBy: string;
  sentAt: string;
  expired: boolean;
  openedAt: string | null;
  lastOpenedAt: string | null;
  opens: number;
  order: { id: string; number: number; totalPaise: number; at: string } | null;
}

interface Piece { code: string; name: string; category: string; colour: string; pricePaise: number; image: string; sizes: string[]; inStock: string[] }

const today = (value: string) => new Date(value).toDateString() === new Date().toDateString();
const at = (value: string | null) => (!value ? "" : today(value) ? clockTime(value) : when(value));

/** Under a message that carried a website link: did she open it, did she order. */
export function LinkStatus({ link }: { link: ChatLinkView }) {
  const what = link.kind === "order" ? "Order link" : "Link";
  let state;
  if (link.order) {
    state = (
      <>
        {link.openedAt ? `opened ${at(link.openedAt)} · ` : ""}
        <a href={`#orders/${link.order.id}`}>
          ordered #{link.order.number} · {rupees(link.order.totalPaise)}
        </a>
      </>
    );
  } else if (link.openedAt) {
    state = `opened ${at(link.openedAt)}${link.opens > 1 ? ` (${link.opens} times, last ${at(link.lastOpenedAt)})` : ""} · no order yet`;
  } else state = link.expired ? "expired, never opened" : "not opened yet";
  return (
    <div className={`link-status ${link.order ? "ordered" : link.openedAt ? "opened" : ""}`}>
      {what}: {state}
    </div>
  );
}

/** The links of one chat, by the message that carried each. */
export const linksByMessage = (links: ChatLinkView[] | undefined) => {
  const map = new Map<string, ChatLinkView[]>();
  for (const link of links || []) {
    if (!link.messageId) continue;
    map.set(link.messageId, [...(map.get(link.messageId) || []), link]);
  }
  return map;
};

let savedCache: Promise<{ title: string; text: string }[]> | null = null;

/** The shop's saved replies as one-tap chips: the reply is put in the box, to change before sending. */
export function SavedReplies({ name, disabled, onPick }: { name: string; disabled?: boolean; onPick: (text: string) => void }) {
  const [replies, setReplies] = useState<{ title: string; text: string }[]>([]);
  useEffect(() => {
    savedCache ||= api<{ replies: { title: string; text: string }[] }>("/api/saved-replies").then((result) => result.replies).catch(() => ((savedCache = null), []));
    let live = true;
    savedCache.then((list) => live && setReplies(list));
    return () => {
      live = false;
    };
  }, []);
  if (!replies.length) return null;
  const first = name.replace(/^@/, "").trim().split(/\s+/)[0] || "";
  const fill = (text: string) => text.replaceAll("{name}", first).replace(/\s+([!,.?])/g, "$1").replace(/ {2,}/g, " ").trim();
  return (
    <div className="saved-replies" role="group" aria-label="Saved replies">
      {replies.map((reply) => (
        <button key={reply.title} type="button" className="chip" disabled={disabled} onClick={() => onPick(fill(reply.text))} title={fill(reply.text)}>
          {reply.title}
        </button>
      ))}
    </div>
  );
}

/** A new saved reply after a change in Settings shows without a reload. */
export const forgetSavedReplies = () => {
  savedCache = null;
};

/**
 * Staff pick pieces from the live catalogue. "send": up to 5 (a card each, with her size if she said it).
 * "order": pieces and sizes made into one Check out link that opens her bag on the website.
 * `chatPath`: the chat's API path; `extra`: more for the request (Instagram: the reel).
 */
export function PiecePicker({ mode, channel, chatPath, extra = {}, initial, onClose, onSent }: { mode: "send" | "order"; channel: "instagram" | "whatsapp"; chatPath: string; extra?: Record<string, string>; initial: string[]; onClose: () => void; onSent: () => void }) {
  const loaded = useLoad<{ pieces: Piece[] }>("/api/instagram/pieces");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>(initial.slice(0, mode === "send" ? 5 : 8));
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const [size, setSize] = useState("");
  const [text, setText] = useState("");
  const { busy, error, run } = useRun();
  const pieces = loaded.data?.pieces || [];
  const words = query.trim().toLowerCase();
  const shown = pieces.filter((piece) => !words || `${piece.code} ${piece.name} ${piece.colour} ${piece.category}`.toLowerCase().includes(words)).slice(0, 60);
  const limit = mode === "send" ? 5 : 8;
  const toggle = (piece: Piece) => setPicked((current) => (current.includes(piece.code) ? current.filter((code) => code !== piece.code) : current.length < limit ? [...current, piece.code] : current));
  const chosen = picked.map((code) => pieces.find((piece) => piece.code === code)).filter((piece): piece is Piece => Boolean(piece));
  const allSizes = [...new Set(chosen.flatMap((piece) => piece.sizes))];
  const ready = chosen.length > 0 && (mode === "send" || chosen.every((piece) => sizes[piece.code]));
  const send = () =>
    run(async () => {
      if (mode === "send") await api(`${chatPath}/pieces`, { method: "POST", body: { codes: picked, size, text: text.trim(), ...extra } });
      else await api(`${chatPath}/order-link`, { method: "POST", body: { items: chosen.map((piece) => ({ code: piece.code, size: sizes[piece.code], qty: 1 })), text: text.trim(), ...extra } });
      onSent();
    });
  const sendHelp =
    channel === "whatsapp"
      ? "She gets a message for each piece: its photo, name, price and sizes in stock, with a Buy now button (her size picked, if you choose it)."
      : "She gets a card for each piece: photo, price, sizes in stock, Buy now (with her size) and Order on WhatsApp; with two or more, also Buy the whole look.";
  // On the page itself: inside the inbox's panes a dialog would sit under them.
  return createPortal(
    <Dialog title={mode === "send" ? "Send pieces" : "Send an order link"} onClose={onClose} wide>
      <p className="muted small-text" style={{ marginTop: 0 }}>
        {mode === "send"
          ? sendHelp
          : "She gets one Check out button: the website opens with these pieces in her bag, she adds her address and pays by UPI or card, or chooses cash on delivery. Stock is held once she places the order. You will see here when she opens it and orders."}
      </p>
      <input className="input" placeholder="Search code, name or colour" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search pieces" />
      <Notice>{loaded.error}</Notice>
      {!loaded.data && !loaded.error && <p className="muted">Loading pieces…</p>}
      <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", maxHeight: 320, overflow: "auto", margin: "10px 0" }}>
        {shown.map((piece) => {
          const on = picked.includes(piece.code);
          const soldOut = !piece.inStock.length;
          return (
            <button
              key={piece.code}
              type="button"
              className="card"
              onClick={() => toggle(piece)}
              disabled={mode === "order" && soldOut}
              aria-pressed={on}
              style={{ margin: 0, padding: 6, textAlign: "left", outline: on ? "2px solid var(--accent, #7a1f3d)" : "none", opacity: soldOut ? 0.5 : 1, display: "grid", gap: 4, alignContent: "start" }}
            >
              {piece.image ? <img src={piece.image} alt="" loading="lazy" style={{ width: "100%", aspectRatio: "4 / 5", objectFit: "cover", borderRadius: 6 }} /> : null}
              <strong className="small-text">{piece.code}</strong>
              <span className="small-text" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{piece.name}</span>
              <span className="muted small-text">
                {rupees(piece.pricePaise)} · {soldOut ? "sold out" : piece.inStock.join(" ")}
              </span>
            </button>
          );
        })}
      </div>
      {chosen.length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          <strong className="small-text">Chosen ({chosen.length} of up to {limit})</strong>
          {mode === "order" ? (
            chosen.map((piece) => (
              <label key={piece.code} className="composer-row" style={{ gap: 8, alignItems: "center" }}>
                <span className="small-text" style={{ flex: 1 }}>
                  {piece.code} · {piece.name}
                </span>
                <select className="input" style={{ width: 120 }} value={sizes[piece.code] || ""} onChange={(event) => setSizes({ ...sizes, [piece.code]: event.target.value })} aria-label={`Size for ${piece.code}`}>
                  <option value="">Size…</option>
                  {piece.inStock.map((entry) => (
                    <option key={entry} value={entry}>
                      {entry}
                    </option>
                  ))}
                </select>
              </label>
            ))
          ) : (
            <label className="composer-row" style={{ gap: 8, alignItems: "center" }}>
              <span className="small-text" style={{ flex: 1 }}>{chosen.map((piece) => piece.code).join(", ")}</span>
              <select className="input" style={{ width: 160 }} value={size} onChange={(event) => setSize(event.target.value)} aria-label="Her size">
                <option value="">Her size: not said</option>
                {allSizes.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      <textarea className="input" rows={2} maxLength={600} placeholder={mode === "send" ? "A line with the pieces (optional)" : "Your message (optional: a standard one is written for you)"} value={text} onChange={(event) => setText(event.target.value)} aria-label="Message" style={{ marginTop: 8 }} />
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="composer-row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!ready || busy} onClick={send}>
          {busy ? "Sending…" : mode === "send" ? `Send ${chosen.length || ""} piece${chosen.length === 1 ? "" : "s"}` : "Send the link"}
        </button>
      </div>
    </Dialog>,
    document.body,
  );
}
