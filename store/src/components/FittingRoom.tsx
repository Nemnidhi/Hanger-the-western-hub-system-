"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useBag } from "@/lib/bag";
import { errorText, shop } from "@/lib/client";
import { backdrop, occasionWords, rupees, sizeName, photo } from "@/lib/format";
import type { Account, FittingPick, LookPart, SavedLook, Style, StyledLook } from "@/lib/types";
import { FittingWheel } from "./FittingWheel";

// The fitting room: she puts a dress, or a top and a bottom, and a layer on the form, sees them
// together, and buys the whole look in one tap. The server suggests what goes with what is on (the
// same graded picks as the store's trial room, from the online stock); looks she saves are kept on
// her account (on this phone until she signs in), where the store's staff can see them too.

type Look = Partial<Record<LookPart, string>>;

const PARTS: LookPart[] = ["dress", "top", "bottom", "layer"];
const TABS: [LookPart, string][] = [
  ["dress", "Dresses & sets"],
  ["top", "Tops"],
  ["bottom", "Bottoms"],
  ["layer", "Layers"],
];
const ADD_WORDS: Record<LookPart, string> = { dress: "a dress", top: "a top", bottom: "a bottom", layer: "a layer" };
const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL", "FREE"];
const WAIST: Record<string, string> = { XXS: "24", XS: "26", S: "28", M: "30", L: "32", XL: "34", XXL: "36", "3XL": "38" };
const LOCAL_LOOKS = "hanger-fr-looks-v1";
const LOCAL_SIZE = "hanger-fr-size";

const isNumeric = (size: string) => /^\d+$/.test(size);
const rank = (size: string) => (isNumeric(size) ? Number(size) : SIZE_ORDER.indexOf(size));
const worn = (look: Look) => PARTS.map((part) => look[part]).filter((code): code is string => Boolean(code));
const lookKey = (codes: string[]) => [...codes].sort().join("+");

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeLocal(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
  } catch {
    // Private mode: kept for this visit only.
  }
}

/** One piece per part: a dress replaces a top and a bottom, and the other way round. */
function wearInto(look: Look, style: Style): Look {
  const part = style.part as LookPart;
  if (part === "layer") return { ...look, layer: style.code };
  if (part === "dress") return { dress: style.code, layer: look.layer };
  const next: Look = { ...look, [part]: style.code };
  delete next.dress;
  return next;
}

/** The size to offer in a piece: hers (or her waist), one up or down when it runs small or large, else the nearest left. Empty when her size is not known and there is a choice: she picks, as on the product page. */
function suggestSize(style: Style, letter: string): { size: string; note: string } {
  const all = style.sizes.map((row) => row.size).sort((a, b) => rank(a) - rank(b));
  const left = style.sizes.filter((row) => row.inStock).map((row) => row.size).sort((a, b) => rank(a) - rank(b));
  if (!left.length) return { size: "", note: "" };
  if (left.length === 1 && all.length === 1) return { size: left[0], note: "" };
  const want = letter ? (isNumeric(all[0]) ? WAIST[letter] || "" : letter) : "";
  if (!want) return { size: left.length === 1 ? left[0] : "", note: "" };
  let index = all.indexOf(want);
  let note = "";
  if (index >= 0 && !isNumeric(want)) {
    if (style.sizing === "runs_small" && all[index + 1]) { index += 1; note = "runs small, so one size up"; }
    if (style.sizing === "runs_large" && index > 0) { index -= 1; note = "runs large, so one size down"; }
  }
  const target = index >= 0 ? all[index] : want;
  if (left.includes(target)) return { size: target, note };
  const near = left.find((size) => rank(size) >= rank(target)) || left[left.length - 1];
  return { size: near, note: `${target} is sold out` };
}

export function FittingRoom({ pieces, styled, start, whatsapp, brand }: { pieces: Style[]; styled: StyledLook[]; start: string[]; whatsapp: string; brand: string }) {
  const byCode = useMemo(() => new Map(pieces.map((style) => [style.code, style])), [pieces]);
  const firstLook = useMemo(() => {
    const from = (codes: string[]) => codes.map((code) => byCode.get(code)).filter((style): style is Style => Boolean(style)).reduce<Look>((look, style) => wearInto(look, style), {});
    const asked = from(start);
    if (worn(asked).length) return { look: asked, name: "Your look" };
    if (styled[0]) return { look: from(styled[0].pieces), name: occasionWords(styled[0].occasion).title };
    return { look: {}, name: "Your look" };
  }, [byCode, start, styled]);

  // Only the parts there is something in stock for: no empty tab, slot or "and a bottom" to promise.
  const stocked = useMemo(() => new Set(PARTS.filter((part) => pieces.some((style) => style.part === part))), [pieces]);
  const firstTab = (wanted: LookPart): LookPart => (stocked.has(wanted) ? wanted : PARTS.find((part) => stocked.has(part)) || "dress");

  const [look, setLook] = useState<Look>(firstLook.look);
  const [lookName, setLookName] = useState(firstLook.name);
  const [fresh, setFresh] = useState("");
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [letter, setLetter] = useState("");
  const [tab, setTab] = useState<LookPart>(firstTab(firstLook.look.dress ? "layer" : "dress"));
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const [picks, setPicks] = useState<{ complete: FittingPick[]; swap: FittingPick[] } | null>(null);
  const [picking, setPicking] = useState(false);
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [saved, setSaved] = useState<SavedLook[]>([]);
  const [notice, setNotice] = useState<{ text: string; tone?: "ok" | "warn"; bag?: boolean; signIn?: boolean } | null>(null);
  const { add } = useBag();
  const lookRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [showBar, setShowBar] = useState(false);

  // The bar at the bottom of the screen shows only while the look card and the footer are out of view.
  useEffect(() => {
    const card = cardRef.current;
    const footer = document.querySelector("footer");
    if (!card || typeof IntersectionObserver === "undefined") return;
    const seen = new Map<Element, boolean>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) seen.set(entry.target, entry.isIntersecting);
      setShowBar(![...seen.values()].some(Boolean));
    });
    observer.observe(card);
    if (footer) observer.observe(footer);
    return () => observer.disconnect();
  }, [pieces.length]);

  const codes = worn(look);
  const parts = new Set(PARTS.filter((part) => look[part]));
  const letters = useMemo(() => {
    const found = new Set(pieces.flatMap((style) => style.sizes.map((row) => row.size)).filter((size) => !isNumeric(size) && size !== "FREE" && SIZE_ORDER.includes(size)));
    return SIZE_ORDER.filter((size) => found.has(size));
  }, [pieces]);

  // Her size: from her account, else what she picked here last time.
  useEffect(() => {
    setLetter(readLocal<string>(LOCAL_SIZE, "").replace(/"/g, ""));
    shop<{ account: Account | null }>("/me")
      .then((result) => {
        setAccount(result.account);
        if (result.account?.usualSize && !readLocal<string>(LOCAL_SIZE, "")) setLetter(result.account.usualSize);
      })
      .catch(() => setAccount(null));
  }, []);

  // Saved looks: on her account when signed in (looks saved on this phone move there), else on this phone.
  useEffect(() => {
    if (account === undefined) return;
    const local = readLocal<SavedLook[]>(LOCAL_LOOKS, []);
    if (!account) {
      setSaved(local);
      return;
    }
    const load = local.length
      ? shop<{ looks: SavedLook[] }>("/looks/import", { method: "POST", body: { looks: local.map((row) => ({ name: row.name, pieces: row.pieces })) } }).then((result) => {
          writeLocal(LOCAL_LOOKS, []);
          return result;
        })
      : shop<{ looks: SavedLook[] }>("/looks");
    load.then((result) => setSaved(result.looks)).catch(() => setSaved(local));
  }, [account]);

  // The address carries the look, so it can be shared or opened again.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (codes.length) url.searchParams.set("look", codes.join(","));
    else url.searchParams.delete("look");
    window.history.replaceState(null, "", url.toString());
  }, [codes.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // Picks for what is on the form, a moment after it changes.
  useEffect(() => {
    if (!codes.length) {
      setPicks(null);
      return;
    }
    let live = true;
    setPicking(true);
    const timer = window.setTimeout(() => {
      shop<{ complete: FittingPick[]; swap: FittingPick[] }>("/fitting/picks", { method: "POST", body: { pieces: codes, size: letter, waist: letter ? WAIST[letter] || "" : "" } })
        .then((result) => live && setPicks({ complete: result.complete.filter((row) => byCode.has(row.styleCode)), swap: result.swap.filter((row) => byCode.has(row.styleCode)) }))
        .catch(() => live && setPicks(null))
        .finally(() => live && setPicking(false));
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [codes.join(","), letter, byCode]); // eslint-disable-line react-hooks/exhaustive-deps

  const sizeOf = useCallback(
    (style: Style) => {
      const mine = chosen[style.code];
      if (mine && style.sizes.some((row) => row.size === mine && row.inStock)) return { size: mine, note: "" };
      return suggestSize(style, letter);
    },
    [chosen, letter],
  );

  const priceOf = (style: Style, size: string) => style.sizes.find((row) => row.size === size)?.pricePaise ?? style.pricePaise;
  const total = codes.reduce((sum, code) => {
    const style = byCode.get(code);
    return style ? sum + priceOf(style, sizeOf(style).size) : sum;
  }, 0);

  const put = (style: Style, name = "Your look") => {
    setNotice(null);
    if (look[style.part as LookPart] === style.code) return takeOff(style.code);
    setLook((current) => wearInto(current, style));
    setLookName(name);
    setFresh(style.code);
    if (style.part === "top" && !look.bottom && stocked.has("bottom")) setTab("bottom");
    else if (style.part === "bottom" && !look.top && stocked.has("top")) setTab("top");
    else if ((style.part === "dress" || style.part === "top") && !look.layer && stocked.has("layer")) setTab("layer");
  };
  const takeOff = (code: string) => {
    setNotice(null);
    setLook((current) => {
      const next = { ...current };
      for (const part of PARTS) if (next[part] === code) delete next[part];
      return next;
    });
    setLookName("Your look");
    setFresh("");
  };
  const wearLook = (codesToWear: string[], name: string) => {
    const styles = codesToWear.map((code) => byCode.get(code)).filter((style): style is Style => Boolean(style));
    setNotice(styles.length < codesToWear.length ? { text: "A piece from this look is no longer in stock, so it is left off.", tone: "warn" } : null);
    setLook(styles.reduce<Look>((current, style) => wearInto(current, style), {}));
    setLookName(name);
    setFresh("");
    lookRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const shuffle = () => {
    const of = (part: LookPart) => pieces.filter((style) => style.part === part);
    const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)];
    const dresses = of("dress");
    const tops = of("top");
    const bottoms = of("bottom");
    const layers = of("layer");
    const useDress = dresses.length && (Math.random() < 0.45 || !tops.length || !bottoms.length);
    const next: Look = useDress ? { dress: pick(dresses).code } : { top: tops.length ? pick(tops).code : undefined, bottom: bottoms.length ? pick(bottoms).code : undefined };
    if (layers.length && Math.random() < 0.45) next.layer = pick(layers).code;
    setLook(next);
    setLookName("A shuffled look");
    setFresh("");
    setNotice(null);
  };
  const chooseLetter = (value: string) => {
    setNotice(null);
    const next = value === letter ? "" : value;
    setLetter(next);
    setChosen({});
    writeLocal(LOCAL_SIZE, next);
  };

  const addLook = () => {
    let added = 0;
    const unsized = codes.map((code) => byCode.get(code)).filter((style): style is Style => Boolean(style) && !sizeOf(style as Style).size);
    if (unsized.length) {
      setNotice({ text: `Choose a size for the ${unsized.map((style) => style.name.toLowerCase()).join(" and the ")}, or pick your usual size.`, tone: "warn" });
      setOpen(true);
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    const missing: string[] = [];
    for (const code of codes) {
      const style = byCode.get(code);
      if (!style) continue;
      const { size } = sizeOf(style);
      const row = style.sizes.find((item) => item.size === size && item.inStock);
      if (!row) {
        missing.push(style.name);
        continue;
      }
      add({ skuCode: row.code, slug: style.slug, name: style.name, size: row.size, colour: style.colour, image: style.images[0] || "", pricePaise: row.pricePaise }, 1, true);
      added += 1;
    }
    setNotice(
      added
        ? { text: `${added} piece${added === 1 ? "" : "s"} added to your bag${missing.length ? `. ${missing.join(", ")} is sold out in that size` : ""}.`, tone: "ok", bag: true }
        : { text: "None of these pieces is left in the sizes chosen. Try another size.", tone: "warn" },
    );
  };

  const saveLook = async () => {
    if (!codes.length) return;
    const piecesToSave = codes.map((code) => {
      const style = byCode.get(code);
      return { styleCode: code, size: style ? sizeOf(style).size : "" };
    });
    const name = ["Your look", "A shuffled look"].includes(lookName) ? "" : lookName;
    const key = lookKey(codes);
    if (account) {
      try {
        const result = await shop<{ look: SavedLook; already: boolean }>("/looks", { method: "POST", body: { name, pieces: piecesToSave } });
        setSaved((current) => [result.look, ...current.filter((row) => row._id !== result.look._id)]);
        setNotice({ text: result.already ? "This look was already saved. Its sizes are updated." : "Saved to your account. The store can keep it aside for you too.", tone: "ok" });
      } catch (failure) {
        setNotice({ text: errorText(failure), tone: "warn" });
      }
      return;
    }
    if (saved.some((row) => lookKey(row.pieces.map((piece) => piece.styleCode)) === key)) {
      setNotice({ text: "This look is already saved on this phone." });
      return;
    }
    const row: SavedLook = { _id: `local-${Date.now()}`, name: name || `Look ${saved.length + 1}`, pieces: piecesToSave, createdAt: new Date().toISOString() };
    const next = [row, ...saved].slice(0, 8);
    setSaved(next);
    writeLocal(LOCAL_LOOKS, next);
    setNotice({ text: "Saved on this phone.", tone: "ok", signIn: true });
  };

  const removeLook = async (row: SavedLook) => {
    if (account && !row._id.startsWith("local-")) {
      try {
        await shop(`/looks/${row._id}`, { method: "DELETE" });
      } catch (failure) {
        setNotice({ text: errorText(failure), tone: "warn" });
        return;
      }
    }
    const next = saved.filter((item) => item._id !== row._id);
    setSaved(next);
    if (!account) writeLocal(LOCAL_LOOKS, next);
  };

  const share = async () => {
    const url = `${window.location.origin}/fitting-room?look=${codes.join(",")}`;
    try {
      await navigator.clipboard.writeText(url);
      setNotice({ text: "Link copied. Send it to a friend, or to us on WhatsApp.", tone: "ok" });
    } catch {
      setNotice({ text: url });
    }
  };
  // The site's address is known only in the browser: read once after the first paint, so the server's
  // HTML and the browser's first render match (else React warned and kept links without the address).
  const lookUrl = origin ? `${origin}/fitting-room?look=${codes.join(",")}` : "";
  const shareText = encodeURIComponent(`My look from ${brand}: ${lookUrl}`);
  const askText = encodeURIComponent(`Hi! Can you keep this look aside for me to try at the store? ${lookUrl}`);
  const shopNumber = whatsapp.replace(/\D/g, "");

  // A styled look is named by its occasion; two for the same occasion take their lead piece's name too.
  const styledNames = styled.map((row, index) => {
    const title = occasionWords(row.occasion).title;
    const repeats = styled.filter((other) => other.occasion === row.occasion).length > 1;
    const lead = byCode.get(row.pieces[0])?.name.split(" ").slice(-1)[0]?.toLowerCase() || `${index + 1}`;
    return repeats ? `${title}: the ${lead}` : title;
  });
  const railPieces = pieces.filter((style) => style.part === tab);
  const tabs = TABS.filter(([part]) => stocked.has(part));
  const pickRows = picks ? [...picks.complete, ...picks.swap.slice(0, Math.max(0, 4 - picks.complete.length))] : [];
  const emptyParts: LookPart[] = (look.dress ? (["layer"] as LookPart[]) : (["top", "bottom", "layer"] as LookPart[])).filter((part) => !look[part] && stocked.has(part));
  // A piece with a see-through copy is worn on the form; the grey form itself then steps back.
  const wearing = codes.some((code) => Boolean(byCode.get(code)?.form));
  // "a dress, or a top and a bottom" only says what there is in stock today.
  const startWords = [stocked.has("dress") ? "a dress" : "", stocked.has("top") ? (stocked.has("bottom") ? "a top and a bottom" : "a top") : stocked.has("bottom") ? "a bottom" : ""].filter(Boolean).join(stocked.has("bottom") && stocked.has("top") ? ", or " : " or ") || "a piece";
  const addWords = codes.length === 1 ? "Add to bag" : "Add the whole look";

  if (!pieces.length) {
    return (
      <div className="wrap">
        <p className="empty">The fitting room opens when the new collection is on the rail. Come back soon.</p>
      </div>
    );
  }

  return (
    <div className="wrap fr">
      <div className="fr-intro">
        <div className="eyebrow">Fitting room · {pieces.length} pieces in stock</div>
        <h1>
          Dress the form, <em>buy the whole look.</em>
        </h1>
        <p className="muted">
          Pick {startWords}
          {stocked.has("layer") ? ", and a layer if you like" : ""}. See them together, then add the whole look in one tap.
        </p>
      </div>

      {/* The form and the look card stay pinned on the left on a wide screen; on a phone the wheel beside the form puts pieces on. */}
      <div className="fr-stage" ref={lookRef}>
        {tabs.length > 1 && (
          <div className="fr-wheel-tabs" role="tablist" aria-label="What to put on">
            {tabs.map(([part, label]) => (
              <button key={part} role="tab" aria-selected={tab === part} className={`chip${tab === part ? " on" : ""}`} onClick={() => setTab(part)}>
                {label.replace(" & sets", "")}
              </button>
            ))}
          </div>
        )}
        <div className="fr-try">
          <div className={`fr-board${look.dress ? " is-dress" : ""}${wearing ? " wearing" : ""}`} aria-label={`${lookName}: ${codes.map((code) => byCode.get(code)?.name).join(", ") || "nothing on the form yet"}`}>
            <svg className="fr-form" viewBox="0 0 200 260" aria-hidden="true">
              <ellipse cx="100" cy="16" rx="9" ry="7" />
              <path d="M92 22h16v10H92z" />
              <path d="M58 40c14-8 70-8 84 0 8 30 2 56-8 74 8 18 10 40 8 58H58c-2-18 0-40 8-58-10-18-16-44-8-74z" />
              <path d="M98 172h4v64h-4z" />
              <ellipse cx="100" cy="242" rx="34" ry="6" />
            </svg>
            {PARTS.map((part) => {
              const code = look[part];
              const style = code ? byCode.get(code) : undefined;
              if (!style) {
                if (!emptyParts.includes(part)) return null;
                return (
                  <button key={part} className={`fr-slot slot-${part} empty`} onClick={() => setTab(part)}>
                    <span>+ Add {ADD_WORDS[part]}</span>
                  </button>
                );
              }
              return (
                <figure key={part} className={`fr-slot slot-${part}${style.form ? " cut" : ""}${fresh === style.code ? " fresh" : ""}`} style={{ "--bg": backdrop(style.code) } as CSSProperties}>
                  {style.form || style.images[0] ? (
                    // On the form as a see-through copy of the piece alone, worn over what is under it; else its photo on a card.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={photo(style.form || style.images[0], 640)} alt={style.imageAlt || style.name} />
                  ) : (
                    <span className="none">{style.name.charAt(0)}</span>
                  )}
                  <figcaption>{style.name}</figcaption>
                  <button className="fr-off" aria-label={`Take off the ${style.name}`} onClick={() => takeOff(style.code)}>
                    ×
                  </button>
                </figure>
              );
            })}
            {!codes.length && <p className="fr-hint">Start with {startWords}.</p>}
          </div>
          {railPieces.length > 0 && <FittingWheel key={tab} pieces={railPieces} on={look[tab] || ""} onPut={(style) => put(style)} />}
        </div>

        <div className={`fr-look${open ? " open" : ""}`} ref={cardRef}>
          <div className="fr-look-head">
            <button className="fr-look-toggle" aria-expanded={open} disabled={!codes.length} onClick={() => setOpen((value) => !value)}>
              <h2>{lookName}</h2>
              {codes.length > 0 && (
                <span className="small muted">
                  {codes.length} piece{codes.length === 1 ? "" : "s"} <span className="fr-caret" aria-hidden="true">▾</span>
                </span>
              )}
            </button>
            <span className="fr-total">{rupees(total)}</span>
          </div>
          {codes.length ? (
            <ul className="fr-worn">
              {codes.map((code) => {
                const style = byCode.get(code);
                if (!style) return null;
                const { size, note } = sizeOf(style);
                const row = style.sizes.find((item) => item.size === size);
                const one = style.sizes.length === 1;
                return (
                  <li key={code}>
                    <Link href={`/p/${style.slug}`} className="fr-thumb" style={{ "--bg": backdrop(style.code) } as CSSProperties}>
                      {style.images[0] && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={photo(style.images[0], 320)} alt="" />
                      )}
                    </Link>
                    <div className="fr-worn-text">
                      <Link href={`/p/${style.slug}`} className="fr-worn-name">
                        {style.name}
                      </Link>
                      <span className="small muted">
                        {rupees(priceOf(style, size))}
                        {row?.few ? " · only a few left" : ""}
                        {note ? ` · ${note}` : ""}
                      </span>
                    </div>
                    {one ? (
                      <span className="small muted fr-one-size">{sizeName(style.sizes[0].size)}</span>
                    ) : (
                      <>
                        <label className="visually-hidden" htmlFor={`size-${code}`}>
                          Size for the {style.name}
                        </label>
                        <select id={`size-${code}`} className={`input fr-size${size ? "" : " ask"}`} value={size} onChange={(event) => {
                          setNotice(null);
                          setChosen((current) => ({ ...current, [code]: event.target.value }));
                        }}>
                          {!size && (
                            <option value="" disabled>
                              Size
                            </option>
                          )}
                          {[...style.sizes]
                            .sort((a, b) => rank(a.size) - rank(b.size))
                            .map((item) => (
                              <option key={item.code} value={item.size} disabled={!item.inStock}>
                                {sizeName(item.size)}
                                {item.inStock ? "" : " (sold out)"}
                              </option>
                            ))}
                        </select>
                      </>
                    )}
                    <button className="fr-x" aria-label={`Take off the ${style.name}`} onClick={() => takeOff(code)}>
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="small muted" style={{ margin: 0 }}>
              Nothing on the form yet. Pick a piece to put on.
            </p>
          )}
          <div className="fr-actions">
            <button className="btn wine" disabled={!codes.length} onClick={addLook}>
              {addWords} · {rupees(total)}
            </button>
            <button className="btn ghost small" disabled={!codes.length} onClick={saveLook}>
              Save
            </button>
            <button className="btn ghost small" disabled={!codes.length} onClick={share}>
              Share
            </button>
          </div>
          {notice && (
            <div className={`notice${notice.tone ? ` ${notice.tone}` : ""}`} role="status">
              {notice.text}{" "}
              {notice.bag && (
                <Link className="link" href="/bag">
                  View bag
                </Link>
              )}
              {notice.signIn && (
                <>
                  <Link className="link" href="/account">
                    Sign in
                  </Link>{" "}
                  to keep it on every phone, and so the store can keep it aside for you.
                </>
              )}
            </div>
          )}
          {codes.length > 0 && (
            <p className="small muted fr-share">
              <a href={`https://wa.me/?text=${shareText}`} target="_blank" rel="noopener noreferrer">
                Send this look on WhatsApp
              </a>
              {shopNumber && (
                <>
                  {" · "}
                  <a href={`https://wa.me/${shopNumber}?text=${askText}`} target="_blank" rel="noopener noreferrer">
                    Ask the store to keep it aside
                  </a>
                </>
              )}
            </p>
          )}
        </div>
      </div>

      {/* Only when there are letter sizes to choose between (every piece Free size: nothing to pick). */}
      {letters.length > 0 && (
        <section className="fr-block fr-size-block" aria-labelledby="fr-size">
          <h3 id="fr-size" className="eyebrow">
            Your usual size
          </h3>
          <div className="fr-pills">
            {letters.map((size) => (
              <button key={size} className={`chip${size === letter ? " on" : ""}`} aria-pressed={size === letter} onClick={() => chooseLetter(size)}>
                {size}
              </button>
            ))}
            {letter && WAIST[letter] && <span className="small muted">Jeans and trousers follow as waist {WAIST[letter]}</span>}
          </div>
        </section>
      )}

      {/* The clothes come first on the right: what she came to try on. */}
      <section className="fr-block fr-rail-block" aria-labelledby="fr-rail">
        <h3 id="fr-rail" className="visually-hidden">
          The rail
        </h3>
        <div className="fr-tabs" role="tablist" aria-label="Pieces">
          {tabs.map(([part, label]) => {
            const count = pieces.filter((style) => style.part === part).length;
            return (
              <button key={part} role="tab" aria-selected={tab === part} className={`fr-tab${tab === part ? " on" : ""}${parts.has(part) ? " has" : ""}`} onClick={() => setTab(part)}>
                {label} <span>{count}</span>
              </button>
            );
          })}
        </div>
        {railPieces.length ? (
          <div className="fr-rail" role="tabpanel">
            {railPieces.map((style) => {
              const on = codes.includes(style.code);
              const left = style.sizes.filter((row) => row.inStock).length;
              return (
                <button key={style.code} className={`fr-piece${on ? " on" : ""}`} aria-pressed={on} onClick={() => put(style)}>
                  <span className="fr-piece-frame" style={{ "--bg": backdrop(style.code) } as CSSProperties}>
                    {style.images[0] ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={photo(style.images[0], 640)} alt={style.imageAlt || style.name} loading="lazy" />
                    ) : (
                      <span className="none">{style.name.charAt(0)}</span>
                    )}
                    {on && <span className="tag fr-on-tag">On the form</span>}
                    {!on && left === 1 && <span className="tag">Last size</span>}
                  </span>
                  <span className="fr-piece-name">{style.name}</span>
                  <span className="small muted">
                    {style.listPaise > 0 && <s>{rupees(style.listPaise)}</s>} {rupees(style.pricePaise)}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="small muted">No {TABS.find(([part]) => part === tab)?.[1].toLowerCase()} in stock just now.</p>
        )}
      </section>

      {styled.length > 0 && (
        <section className="fr-block" aria-labelledby="fr-styled">
          <h3 id="fr-styled" className="eyebrow">
            Styled at the store
          </h3>
          <div className="fr-pills">
            {styled.map((row, index) => {
              const name = styledNames[index];
              const on = lookKey(row.pieces) === lookKey(codes);
              return (
                <button key={row.pieces.join("+")} className={`chip${on ? " on" : ""}`} onClick={() => wearLook(row.pieces, name)}>
                  {name} <span className="fr-chip-n">{row.pieces.length}</span>
                </button>
              );
            })}
            <button className="chip" onClick={shuffle}>
              ↻ Shuffle
            </button>
          </div>
        </section>
      )}

      {codes.length > 0 && (
        <section className="fr-block" aria-labelledby="fr-picks" aria-busy={picking}>
          <h3 id="fr-picks" className="eyebrow">
            {picks?.complete.length ? "Finish the look" : "Try instead"}
          </h3>
          {pickRows.length ? (
            <div className="fr-picks">
              {pickRows.map((row) => {
                const style = byCode.get(row.styleCode);
                if (!style) return null;
                return (
                  <button key={row.styleCode} className="fr-pick" onClick={() => {
                    if (letter) setChosen((current) => ({ ...current, [style.code]: row.size }));
                    put(style);
                  }}>
                    <span className="fr-thumb" style={{ "--bg": backdrop(style.code) } as CSSProperties}>
                      {style.images[0] && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={photo(style.images[0], 640)} alt="" />
                      )}
                    </span>
                    <span className="fr-pick-text">
                      <b>{style.name}</b>
                      <span className="small muted">
                        {rupees(style.pricePaise)} · {row.kind === "complete" ? `adds ${ADD_WORDS[row.part]}` : `swap for your ${row.part}`}
                      </span>
                      {row.reasons.length > 0 && <span className="fr-reasons">{row.reasons.join(" · ")}</span>}
                    </span>
                    <span className="fr-put" aria-hidden="true">
                      Put on
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="small muted">{picking ? "Finding what goes with it…" : "Nothing else in stock goes with this just now."}</p>
          )}
        </section>
      )}

      {saved.length > 0 && (
        <section className="fr-block" aria-labelledby="fr-saved">
          <h3 id="fr-saved" className="eyebrow">
            Your saved looks {account ? "" : "· on this phone"}
          </h3>
          <div className="fr-saved">
            {saved.map((row) => {
              const styles = row.pieces.map((piece) => byCode.get(piece.styleCode)).filter((style): style is Style => Boolean(style));
              const sum = styles.reduce((value, style) => value + style.pricePaise, 0);
              return (
                <div key={row._id} className="fr-saved-look">
                  <button className="fr-saved-open" onClick={() => {
                    setChosen((current) => ({ ...current, ...Object.fromEntries(row.pieces.filter((piece) => piece.size).map((piece) => [piece.styleCode, piece.size])) }));
                    wearLook(row.pieces.map((piece) => piece.styleCode), row.name);
                  }}>
                    <span className="fr-mini">
                      {styles.slice(0, 3).map((style) => (
                        <span key={style.code} style={{ "--bg": backdrop(style.code) } as CSSProperties}>
                          {style.images[0] && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={photo(style.images[0], 640)} alt="" />
                          )}
                        </span>
                      ))}
                    </span>
                    <b>{row.name}</b>
                    <span className="small muted">{styles.length < row.pieces.length ? `${row.pieces.length - styles.length} piece sold out` : rupees(sum)}</span>
                  </button>
                  <button className="fr-x" aria-label={`Remove ${row.name}`} onClick={() => removeLook(row)}>
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="fr-promise fr-block">
        <div>
          <b>Try it at the store</b>
          <span>Send us the look and we keep it aside for a day.</span>
        </div>
        <div>
          <b>Size exchange</b>
          <span>
            Within 2 working days of delivery. <a href="/refunds">How it works</a>
          </span>
        </div>
        <div>
          <b>Members&apos; points</b>
          <span>On every piece you keep.</span>
        </div>
      </div>

      {codes.length > 0 && showBar && (
        <div className="fr-bar">
          <div>
            <div className="small muted">
              {lookName} · {codes.length} piece{codes.length === 1 ? "" : "s"}
            </div>
            <b>{rupees(total)}</b>
          </div>
          <button className="btn wine small" onClick={addLook}>
            {codes.length === 1 ? "Add to bag" : "Add the look"}
          </button>
        </div>
      )}
    </div>
  );
}
