import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, can, type Me } from "../api";
import { clockTime, phone, rupees, shortTime, timeLeft, when } from "../format";
import { Dialog, EmptyState, Notice, Skeleton, useLoad, useRun } from "../ui";

// Instagram direct messages and comments. Instagram allows replies within 24 hours of her last
// message; after that, reply from the Instagram app. A thread can be linked to a customer by her
// phone, so her orders show here. Comments that matched a keyword rule (Settings > Instagram) got a
// private reply on their own.

interface Thread {
  id: string;
  username: string;
  name: string;
  phone: string;
  contactId: string | null;
  status: "open" | "closed";
  unread: number;
  lastMessageAt: string | null;
  windowOpen: boolean;
  windowEndsAt: string | null;
  humanAgentEndsAt: string | null;
  assistantOffUntil: string | null;
  assistantNote: string;
  contextCodes?: string[];
  last: { direction: "in" | "out"; text: string; kind: string } | null;
}
interface IgMessage {
  id: string;
  direction: "in" | "out";
  kind: string;
  text: string;
  attachments: { type: string; url: string; mediaId?: string }[];
  cards: { code: string; title: string; subtitle: string }[];
  buttons?: { title: string; url: string }[];
  status: string;
  error: string;
  sentBy: string;
  tag: string;
  // A photo she sent: the pieces the AI saw in it ("pending" while it looks).
  matchStatus?: string;
  matches?: { code: string; confidence: number }[];
  matchError?: string;
  at: string;
}
interface Piece { code: string; name: string; category: string; colour: string; pricePaise: number; image: string; sizes: string[]; inStock: string[] }
interface ThreadView { connected: boolean; humanAgent: boolean; thread: Thread; messages: IgMessage[]; orders: { id: string; number: number; status: string; totalPaise: number; at: string; channel: string }[] }
interface Post { mediaId: string; mediaType: string; permalink: string; caption: string; thumbnail: string; postedAt: string | null; codes: string[]; suggested?: string[]; suggestedBy?: string; suggestedAt?: string | null }
interface Stats { days: number; total: number; automatic: number; handedOver: number; notUnderstood: number; byChannel: Record<string, number>; byIntent: Record<string, number> }
interface Comment { id: string; username: string; text: string; at: string; keyword: string; privateReply: { status: string; error: string }; publicReply: { status: string; error: string } }

const KIND: Record<string, string> = { comment_reply: "Reply to a comment", story_reply: "Replied to your story", story_mention: "Mentioned you in a story" };
const selectedFromHash = () => window.location.hash.replace(/^#\/?/, "").split("/")[1] || "";
const who = (thread: Thread) => (thread.username ? `@${thread.username}` : thread.name || "Instagram user");

export function Instagram({ me }: { me: Me }) {
  const [tab, setTab] = useState<"open" | "closed" | "comments" | "posts">("open");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [connected, setConnected] = useState(true);
  const [demo, setDemo] = useState(false);
  const [error, setError] = useState("");
  const [listLoaded, setListLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState(selectedFromHash());

  const load = useCallback(async () => {
    if (tab === "comments" || tab === "posts") return;
    try {
      const result = await api<{ connected: boolean; demo?: boolean; threads: Thread[] }>(`/api/instagram/threads?status=${tab}`);
      setThreads(result.threads);
      setConnected(result.connected);
      setDemo(Boolean(result.demo));
      setError("");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not load Instagram messages.");
    } finally {
      setListLoaded(true);
    }
  }, [tab]);

  useEffect(() => {
    load();
    // No live connection for Instagram: the list refreshes every 20 seconds.
    const timer = window.setInterval(load, 20_000);
    const onHash = () => setSelectedId(selectedFromHash());
    window.addEventListener("hashchange", onHash);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("hashchange", onHash);
    };
  }, [load]);

  return (
    <div className={`inbox ${(selectedId && tab !== "comments" && tab !== "posts") || tab === "posts" ? "has-chat" : ""}`}>
      <section className="chat-list" aria-label="Instagram threads">
        <div className="tools">
          <div className="filters" role="group" aria-label="Show">
            {(["open", "closed", "comments", "posts"] as const).map((id) => (
              <button key={id} className={tab === id ? "on" : ""} aria-pressed={tab === id} onClick={() => setTab(id)}>
                {id === "open" ? "Open" : id === "closed" ? "Closed" : id === "comments" ? "Comments" : "Posts"}
              </button>
            ))}
          </div>
          {!connected && demo && <div className="notice" style={{ margin: 0 }}>Demo shop: sample Instagram messages and comments. Replies are not sent from here until the shop's Instagram account is connected.</div>}
          {!connected && !demo && <div className="notice warn" style={{ margin: 0 }}>Instagram is not connected on the server yet (INSTAGRAM_ACCOUNT_ID and INSTAGRAM_ACCESS_TOKEN).</div>}
        </div>
        {tab !== "comments" && tab !== "posts" && (
          <div className="chat-items">
            {error && <div className="notice error" style={{ margin: 12 }}>{error}</div>}
            {!listLoaded && !error && <div className="split-skeleton"><Skeleton kind="list" rows={6} /></div>}
            {listLoaded && !error && threads.length === 0 && <EmptyState icon="instagram" title="No Instagram messages here yet">Messages to the shop's Instagram show up here.</EmptyState>}
            {threads.map((thread) => (
              <button key={thread.id} className={`chat-item ${thread.id === selectedId ? "selected" : ""}`} onClick={() => (window.location.hash = `#instagram/${thread.id}`)}>
                <span className="name">{who(thread)}</span>
                <span className="muted" style={{ fontSize: 12 }}>{shortTime(thread.lastMessageAt)}</span>
                <span className="preview">
                  {thread.last?.direction === "out" ? "You: " : ""}
                  {thread.last?.text}
                </span>
                {thread.unread > 0 ? <span className="count" aria-label={`${thread.unread} unread`}>{thread.unread}</span> : <span />}
              </button>
            ))}
          </div>
        )}
      </section>
      <section className="chat" aria-label={tab === "comments" ? "Comments" : tab === "posts" ? "Posts" : "Thread"}>
        {tab === "comments" ? <Comments /> : tab === "posts" ? <Posts me={me} onBack={() => setTab("open")} /> : selectedId ? <ThreadPane key={selectedId} id={selectedId} me={me} onChanged={load} /> : <div className="empty">Choose a thread on the left.</div>}
      </section>
    </div>
  );
}

function ThreadPane({ id, me, onChanged }: { id: string; me: Me; onChanged: () => void }) {
  const [view, setView] = useState<ThreadView | null>(null);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [linking, setLinking] = useState(false);
  const [phoneText, setPhoneText] = useState("");
  const [picker, setPicker] = useState<{ mode: "send" | "order"; codes: string[] } | null>(null);
  const sending2 = useRun();
  const bottom = useRef<HTMLDivElement>(null);
  const writable = can(me, "inbox:write");

  const load = useCallback(async () => {
    try {
      const result = await api<ThreadView>(`/api/instagram/threads/${id}`);
      setView(result);
      setError("");
      if (result.thread.unread > 0) {
        await api(`/api/instagram/threads/${id}/read`, { method: "POST", body: {} });
        onChanged();
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not load this thread.");
    }
  }, [id, onChanged]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [view?.messages.length]);

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError("");
    try {
      await api(`/api/instagram/threads/${id}/messages`, { method: "POST", body: { text: body } });
      setText("");
      load();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not send.");
    } finally {
      setSending(false);
    }
  }
  async function patch(body: { status?: string; phone?: string; assistant?: "on" | "off" }) {
    try {
      await api(`/api/instagram/threads/${id}`, { method: "PATCH", body });
      setLinking(false);
      load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not save.");
    }
  }
  // The reel or post she shared last in this chat: an order from our links is counted for it.
  const reelId = [...(view?.messages || [])].reverse().flatMap((message) => (message.direction === "in" ? message.attachments : [])).find((attachment) => attachment.mediaId)?.mediaId || "";
  /** One tap on the AI's guess: the piece's card goes to her. */
  const sendPieces = (codes: string[]) =>
    sending2.run(async () => {
      await api(`/api/instagram/threads/${id}/pieces`, { method: "POST", body: { codes, mediaId: reelId } });
      load();
    });
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  if (!view) return error ? <Notice>{error}</Notice> : <div className="split-skeleton"><Skeleton kind="list" rows={4} /></div>;
  const { thread } = view;
  const humanAgentOpen = view.humanAgent && Boolean(thread.humanAgentEndsAt && new Date(thread.humanAgentEndsAt) > new Date());
  const canReply = thread.windowOpen || humanAgentOpen;
  const canSend = writable && canReply && view.connected;
  return (
    <>
      <header className="chat-head">
        <button className="btn small back-button" onClick={() => (window.location.hash = "#instagram")} aria-label="Back to threads">
          ←
        </button>
        <div className="title">
          <strong>{who(thread)}</strong>
          <span className="muted">{thread.name && thread.username ? thread.name : ""}{thread.phone ? ` · ${phone(thread.phone)}` : ""}</span>
        </div>
        {thread.windowOpen ? (
          <span className="badge accent">Replies open: {timeLeft(thread.windowEndsAt)}</span>
        ) : humanAgentOpen ? (
          <span className="badge accent">Human Agent: {timeLeft(thread.humanAgentEndsAt)}</span>
        ) : (
          <span className="badge warn">Reply from the Instagram app</span>
        )}
        {view.orders.map((order) => (
          <a key={order.id} className="btn small" href={`#orders/${order.id}`}>
            #{order.number} · {order.status.replace(/_/g, " ")} · {rupees(order.totalPaise)}
          </a>
        ))}
        {writable && (
          <>
            <button className="btn small" onClick={() => (setPhoneText(thread.phone ? thread.phone.replace(/^91/, "") : ""), setLinking(!linking))}>
              {thread.phone ? "Change customer" : "Link to a customer"}
            </button>
            <button className="btn small" onClick={() => patch({ assistant: thread.assistantOffUntil ? "on" : "off" })} title="The automatic replies in this thread">
              {thread.assistantOffUntil ? "Assistant: turn on" : "Assistant: turn off"}
            </button>
            <button className="btn small" onClick={() => patch({ status: thread.status === "open" ? "closed" : "open" })}>
              {thread.status === "open" ? "Close" : "Reopen"}
            </button>
          </>
        )}
      </header>
      {linking && (
        <form className="composer-row" style={{ padding: "8px 12px" }} onSubmit={(event) => (event.preventDefault(), patch({ phone: phoneText }))}>
          <input className="input" inputMode="tel" placeholder="Her mobile number" value={phoneText} onChange={(event) => setPhoneText(event.target.value)} aria-label="Her mobile number" />
          <button className="btn primary">Link</button>
          {thread.phone && (
            <button type="button" className="btn" onClick={() => patch({ phone: "" })}>
              Unlink
            </button>
          )}
        </form>
      )}
      {thread.assistantOffUntil && <div className="notice warn" style={{ margin: "8px 12px" }}>The assistant is quiet in this thread{thread.assistantNote ? ` (${thread.assistantNote})` : ""}. Reply here, or turn it back on.</div>}
      <div className="messages" aria-live="polite">
        {view.messages.map((message) => (
          <div key={message.id} className={`bubble ${message.direction}`}>
            {KIND[message.kind] && <div className="muted small-text">{KIND[message.kind]}</div>}
            {message.attachments.map((attachment, index) =>
              attachment.type === "image" && attachment.url ? (
                <a key={index} href={attachment.url} target="_blank" rel="noreferrer">
                  <img src={attachment.url} alt="Photo she sent" loading="lazy" />
                </a>
              ) : (
                <div key={index} className="muted">
                  [{attachment.type.replace(/_/g, " ")}]
                </div>
              ),
            )}
            {message.direction === "in" && message.matchStatus && <PhotoGuess message={message} canSend={canSend} busy={sending2.busy} onSend={sendPieces} onOrder={(codes) => setPicker({ mode: "order", codes })} />}
            {message.text && <div>{message.text}</div>}
            {message.buttons && message.buttons.length > 0 && message.direction === "out" && (
              <div className="small-text muted">
                {message.buttons.map((button) => (
                  <a key={button.url} href={button.url} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>
                    [{button.title}]
                  </a>
                ))}
              </div>
            )}
            {message.cards?.length > 0 && (
              <ul className="small-text" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {message.cards.map((card) => (
                  <li key={card.code}>
                    {card.title} · {card.subtitle}
                  </li>
                ))}
              </ul>
            )}
            {message.status === "failed" && <div className="failed">Not sent: {message.error}</div>}
            <span className="meta">
              {clockTime(message.at)}
              {message.direction === "out" ? ` · ${message.status === "queued" ? "Sending…" : message.status === "sent" ? "✓" : message.status}${message.sentBy ? ` · ${message.sentBy}` : ""}${message.tag === "HUMAN_AGENT" ? " · Human Agent" : ""}` : ""}
            </span>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      {picker && (
        <PiecePicker
          mode={picker.mode}
          threadId={id}
          mediaId={reelId}
          initial={picker.codes}
          onClose={() => setPicker(null)}
          onSent={() => {
            setPicker(null);
            load();
          }}
        />
      )}
      {writable && (
        <div className="composer">
          {error && <div className="notice error" style={{ margin: 0 }} role="alert">{error}</div>}
          {!thread.windowOpen && humanAgentOpen && <div className="notice" style={{ margin: 0 }}>More than 24 hours since her last message: your reply goes with Meta's Human Agent tag (up to 7 days).</div>}
          {!canReply && <div className="notice warn" style={{ margin: 0 }}>More than 24 hours since her last message: Instagram only allows a reply from the Instagram app now.</div>}
          {sending2.error && <div className="notice error" style={{ margin: 0 }} role="alert">{sending2.error}</div>}
          {canSend && (
            <div className="composer-row" style={{ gap: 8 }}>
              <button type="button" className="btn small" onClick={() => setPicker({ mode: "send", codes: thread.contextCodes || [] })} title="Send pieces as cards: photo, price, sizes, Buy now">
                Send piece
              </button>
              <button type="button" className="btn small" onClick={() => setPicker({ mode: "order", codes: thread.contextCodes || [] })} title="Her bag, ready at checkout: one link">
                Order link
              </button>
            </div>
          )}
          <div className="composer-row">
            <textarea className="input" rows={2} value={text} onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} disabled={!canReply || !view.connected} placeholder={canReply ? "Write a reply… (Enter to send)" : "Replies are closed here"} aria-label="Reply" />
            <button className="btn primary" onClick={send} disabled={!canReply || !view.connected || sending || !text.trim()}>
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Under a photo she sent: what the AI saw in it, each guess one tap away from her. */
function PhotoGuess({ message, canSend, busy, onSend, onOrder }: { message: IgMessage; canSend: boolean; busy: boolean; onSend: (codes: string[]) => void; onOrder: (codes: string[]) => void }) {
  const matches = message.matches || [];
  const fresh = Date.now() - new Date(message.at).getTime() < 5 * 60_000;
  if (message.matchStatus === "pending") return <div className="muted small-text">{fresh ? "Finding the piece in this photo…" : "The AI did not finish looking at this photo."}</div>;
  if (!matches.length) return <div className="muted small-text">{message.matchStatus === "failed" ? `The AI could not look at this photo${message.matchError ? ` (${message.matchError})` : ""}.` : "The AI did not find one of our pieces in this photo."}</div>;
  return (
    <div className="small-text" style={{ display: "grid", gap: 4, margin: "4px 0" }}>
      <span className="muted">{message.matchStatus === "sure" ? "The AI is sure this is:" : "The AI thinks this may be:"}</span>
      <span style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {matches.map((match) => (
          <button key={match.code} type="button" className="btn small" disabled={!canSend || busy} onClick={() => onSend([match.code])} title={canSend ? `Send ${match.code}'s card to her` : ""}>
            {match.code} · {Math.round(match.confidence * 100)}%{canSend ? " · Send" : ""}
          </button>
        ))}
        {canSend && (
          <button type="button" className="btn small" onClick={() => onOrder(matches.slice(0, 1).map((match) => match.code))}>
            Order link
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * Staff pick pieces from the live catalogue. "send": up to 5 as cards (with her size, if she said it).
 * "order": pieces and sizes made into one Check out link that opens her bag on the website.
 */
function PiecePicker({ mode, threadId, mediaId, initial, onClose, onSent }: { mode: "send" | "order"; threadId: string; mediaId: string; initial: string[]; onClose: () => void; onSent: () => void }) {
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
      if (mode === "send") await api(`/api/instagram/threads/${threadId}/pieces`, { method: "POST", body: { codes: picked, size, text: text.trim(), mediaId } });
      else await api(`/api/instagram/threads/${threadId}/order-link`, { method: "POST", body: { items: chosen.map((piece) => ({ code: piece.code, size: sizes[piece.code], qty: 1 })), text: text.trim(), mediaId } });
      onSent();
    });
  // On the page itself: inside the inbox's panes a dialog would sit under them.
  return createPortal(
    <Dialog title={mode === "send" ? "Send pieces" : "Send an order link"} onClose={onClose} wide>
      <p className="muted small-text" style={{ marginTop: 0 }}>
        {mode === "send"
          ? "She gets a card for each piece: photo, price, sizes in stock, Buy now (with her size) and Order on WhatsApp; with two or more, also Buy the whole look."
          : "She gets one Check out button: the website opens with these pieces in her bag, she adds her address and pays by UPI or card, or chooses cash on delivery. Stock is held once she places the order."}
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
      <textarea className="input" rows={2} maxLength={mode === "send" ? 1000 : 600} placeholder={mode === "send" ? "A line with the cards (optional)" : "Your message (optional: a standard one is written for you)"} value={text} onChange={(event) => setText(event.target.value)} aria-label="Message" style={{ marginTop: 8 }} />
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="composer-row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!ready || busy} onClick={send}>
          {busy ? "Sending…" : mode === "send" ? `Send ${chosen.length || ""} card${chosen.length === 1 ? "" : "s"}` : "Send the link"}
        </button>
      </div>
    </Dialog>,
    document.body,
  );
}

const REPLY: Record<string, string> = { queued: "sending", sent: "sent", failed: "failed" };

function Comments() {
  const loaded = useLoad<{ connected: boolean; comments: Comment[] }>("/api/instagram/comments");
  return (
    <div className="page" style={{ overflow: "auto" }}>
      <h2 className="section-title">Recent comments</h2>
      <p className="muted small-text">A comment with one of your keywords (Settings &gt; Instagram) gets a private reply in her messages, and the short public reply if you set one.</p>
      <Notice>{loaded.error}</Notice>
      {loaded.data && (loaded.data.comments.length ? (
        <div className="table-scroll">
          <table className="table plain">
            <thead>
              <tr>
                <th>From</th>
                <th>Comment</th>
                <th>Keyword</th>
                <th>Replies</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {loaded.data.comments.map((comment) => (
                <tr key={comment.id}>
                  <td>{comment.username ? `@${comment.username}` : "–"}</td>
                  <td>{comment.text}</td>
                  <td>{comment.keyword || <span className="muted">–</span>}</td>
                  <td>
                    {comment.privateReply.status ? `DM ${REPLY[comment.privateReply.status] || comment.privateReply.status}` : <span className="muted">none</span>}
                    {comment.publicReply.status ? ` · public ${REPLY[comment.publicReply.status] || comment.publicReply.status}` : ""}
                    {(comment.privateReply.error || comment.publicReply.error) && <div className="muted small-text">{comment.privateReply.error || comment.publicReply.error}</div>}
                  </td>
                  <td className="muted">{when(comment.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon="instagram" title="No comments yet" />
      ))}
    </div>
  );
}

const INTENT_NAMES: Record<string, string> = {
  price: "price",
  availability: "sizes in stock",
  photo: "photos",
  colours: "colours",
  fabric: "fabric",
  size_chart: "size chart",
  delivery: "delivery",
  returns_policy: "returns policy",
  store: "store address",
  order_status: "order status",
  how_to_buy: "how to buy",
  new_arrivals: "new arrivals",
  greeting: "hi",
  thanks: "thanks",
  rule: "your own answers",
};

/** The account's posts and reels: staff tag the pieces in each, and see what the assistant did. */
function Posts({ me, onBack }: { me: Me; onBack: () => void }) {
  const loaded = useLoad<{ connected: boolean; error: string; posts: Post[]; canSuggest?: boolean }>("/api/instagram/posts");
  const stats = useLoad<Stats>("/api/replies/stats?days=7");
  const writable = can(me, "catalog:write");
  const [only, setOnly] = useState<"all" | "untagged">("untagged");
  const asking = useRun();
  const [asked, setAsked] = useState("");
  const posts = loaded.data?.posts || [];
  const untagged = posts.filter((post) => !post.codes.length);
  const shownPosts = only === "untagged" ? untagged : posts;
  // The AI looks at the covers of untagged ones it has not looked at yet (12 at a time).
  const toAsk = untagged.filter((post) => post.thumbnail && !post.suggestedAt).slice(0, 12);
  const suggest = () =>
    asking.run(async () => {
      await api("/api/instagram/posts/suggest", { method: "POST", body: { posts: toAsk.map((post) => ({ mediaId: post.mediaId, mediaType: post.mediaType, permalink: post.permalink, caption: post.caption.slice(0, 300), thumbnail: post.thumbnail, postedAt: post.postedAt || undefined })) } });
      setAsked(`The AI is looking at ${toAsk.length} cover${toAsk.length === 1 ? "" : "s"}; its suggestions show here in about a minute.`);
      window.setTimeout(loaded.reload, 45_000);
    });
  return (
    <div className="page" style={{ overflow: "auto" }}>
      <button className="btn small back-button" onClick={onBack} aria-label="Back to threads">
        ←
      </button>
      {stats.data && (
        <section className="card">
          <h2 className="section-title">Automatic replies, last 7 days</h2>
          <p>
            <strong>{stats.data.automatic}</strong> answered on their own · <strong>{stats.data.handedOver}</strong> handed to staff · <strong>{stats.data.notUnderstood}</strong> left for staff
            {stats.data.total ? ` (${Math.round((stats.data.automatic / stats.data.total) * 100)}% answered on their own)` : ""}
          </p>
          {Object.keys(stats.data.byIntent).length > 0 && (
            <p className="muted small-text">
              {Object.entries(stats.data.byIntent)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 8)
                .map(([intent, count]) => `${INTENT_NAMES[intent] || intent.replace(/_/g, " ")} ${count}`)
                .join(" · ")}
            </p>
          )}
        </section>
      )}
      <h2 className="section-title">Posts and reels</h2>
      <p className="muted small-text">
        Type the style codes of the pieces in each post. A comment asking the price or size on that post then gets a private reply with them, and a message about the post gets them as cards with Buy now
        and Order on WhatsApp. For an ad, add its post here too.
      </p>
      <p className="muted small-text">
        A reel with several pieces: type every one of them. Her questions about it then get a card for each piece, and Buy the whole look. Suggestions (from the AI, or the caption) are
        not used until you tap Use or Save.
      </p>
      <Notice>{loaded.error || loaded.data?.error}</Notice>
      {loaded.data && !loaded.data.connected && <div className="notice warn">Instagram is not connected on the server yet.</div>}
      {loaded.data && (
        <div className="composer-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
          <div className="filters" role="group" aria-label="Show">
            <button className={only === "untagged" ? "on" : ""} aria-pressed={only === "untagged"} onClick={() => setOnly("untagged")}>
              Untagged ({untagged.length})
            </button>
            <button className={only === "all" ? "on" : ""} aria-pressed={only === "all"} onClick={() => setOnly("all")}>
              All ({posts.length})
            </button>
          </div>
          {writable && loaded.data.canSuggest && toAsk.length > 0 && (
            <button className="btn small" disabled={asking.busy} onClick={suggest} title="Gemini looks at each cover: about a rupee each">
              {asking.busy ? "Asking…" : `Suggest pieces with AI (${toAsk.length})`}
            </button>
          )}
        </div>
      )}
      {(asked || asking.error) && <div className={`notice ${asking.error ? "error" : ""}`}>{asking.error || asked}</div>}
      {loaded.data && (shownPosts.length ? (
        <div className="post-grid" style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
          {shownPosts.map((post) => (
            <PostCard key={post.mediaId} post={post} writable={writable} />
          ))}
        </div>
      ) : (
        <p className="muted">{only === "untagged" && posts.length ? "Every post is tagged." : "No posts yet."}</p>
      ))}
    </div>
  );
}

function PostCard({ post, writable }: { post: Post; writable: boolean }) {
  const [codes, setCodes] = useState(post.codes.join(", "));
  const [state, setState] = useState<{ busy: boolean; error: string; saved: boolean }>({ busy: false, error: "", saved: false });
  const [suggested, setSuggested] = useState(post.suggested || []);
  async function save(given?: string) {
    setState({ busy: true, error: "", saved: false });
    try {
      const list = (given ?? codes).split(/[,\s]+/).map((code) => code.trim().toUpperCase()).filter(Boolean);
      const result = await api<{ post: { codes: string[] } }>(`/api/instagram/posts/${post.mediaId}`, {
        method: "PUT",
        body: { codes: list, mediaType: post.mediaType, permalink: post.permalink, caption: post.caption.slice(0, 300), thumbnail: post.thumbnail, postedAt: post.postedAt || undefined },
      });
      setCodes(result.post.codes.join(", "));
      setSuggested([]);
      setState({ busy: false, error: "", saved: true });
    } catch (caught) {
      setState({ busy: false, error: caught instanceof ApiError ? caught.message : "Could not save.", saved: false });
    }
  }
  return (
    <div className="card" style={{ margin: 0, display: "grid", gap: 8, alignContent: "start" }}>
      {post.thumbnail ? (
        <a href={post.permalink || undefined} target="_blank" rel="noreferrer">
          <img src={post.thumbnail} alt={post.caption ? post.caption.slice(0, 80) : "Instagram post"} loading="lazy" style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 8 }} />
        </a>
      ) : (
        <div className="muted small-text">{post.mediaType || "Post"} {post.mediaId}</div>
      )}
      <div className="muted small-text" style={{ overflow: "hidden", textOverflow: "ellipsis", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
        {post.postedAt ? `${when(post.postedAt)} · ` : ""}
        {post.caption || "No caption"}
      </div>
      {suggested.length > 0 && !codes.trim() && (
        <div className="small-text" style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <span className="muted">{post.suggestedBy === "ai" ? "The AI thinks:" : "From the caption:"}</span>
          <strong>{suggested.join(", ")}</strong>
          {writable && (
            <button type="button" className="btn small" disabled={state.busy} onClick={() => (setCodes(suggested.join(", ")), save(suggested.join(", ")))}>
              Use
            </button>
          )}
        </div>
      )}
      <form className="composer-row" onSubmit={(event) => (event.preventDefault(), save())}>
        <input className="input" value={codes} onChange={(event) => (setCodes(event.target.value), setState({ ...state, saved: false }))} placeholder="DRS-015, TOP-004" aria-label="Style codes in this post" disabled={!writable} />
        {writable && (
          <button className="btn small" disabled={state.busy}>
            {state.saved ? "Saved" : "Save"}
          </button>
        )}
      </form>
      {state.error && <div className="notice error" style={{ margin: 0 }}>{state.error}</div>}
    </div>
  );
}
