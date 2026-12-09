"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";
import { useBag } from "@/lib/bag";
import { errorText, shop } from "@/lib/client";
import { backdrop, photo, rupees, sizeName } from "@/lib/format";

// From an Instagram chat: an order link staff made (the pieces and her sizes), or "Buy the whole look"
// on a reel's cards. She checks the sizes, and one tap puts them in her bag and opens checkout.

interface QuickPiece {
  code: string;
  slug: string;
  name: string;
  colour: string;
  pricePaise: number;
  image: string;
  sizes: { size: string; label: string; skuCode: string; inStock: boolean }[];
  size: string;
  qty: number;
}

export function QuickBag({ path, title, lead }: { path: string; title: string; lead: string }) {
  const { lines, ready, add } = useBag();
  const router = useRouter();
  const [pieces, setPieces] = useState<QuickPiece[] | null>(null);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    shop<{ pieces: QuickPiece[] }>(path)
      .then((result) => {
        setPieces(result.pieces);
        setChosen(Object.fromEntries(result.pieces.map((piece) => [piece.code, piece.size])));
      })
      .catch((failure) => setError(errorText(failure)));
  }, [path]);

  const buyable = (pieces || []).filter((piece) => piece.sizes.some((size) => size.inStock));
  const missing = buyable.filter((piece) => !chosen[piece.code]);
  const total = buyable.reduce((sum, piece) => sum + piece.pricePaise * piece.qty, 0);

  const checkout = () => {
    if (!ready || missing.length || !buyable.length) return;
    setBusy(true);
    for (const piece of buyable) {
      const size = piece.sizes.find((entry) => entry.size === chosen[piece.code]);
      if (!size?.skuCode || !size.inStock) continue;
      // Opened twice: the piece is in her bag once, not twice.
      if (lines.some((line) => line.skuCode === size.skuCode)) continue;
      add({ skuCode: size.skuCode, slug: piece.slug, name: piece.name, size: size.size, colour: piece.colour, image: piece.image, pricePaise: piece.pricePaise }, piece.qty, true);
    }
    router.push("/checkout");
  };

  if (error)
    return (
      <div className="wrap empty">
        <h1 className="serif" style={{ fontSize: 40 }}>
          This link <em>did not open</em>
        </h1>
        <p>{error}</p>
        <Link className="btn dark" href="/shop?sort=new">
          Shop new in
        </Link>
      </div>
    );
  if (!pieces) return <div className="wrap empty">Getting your pieces ready…</div>;

  return (
    <div className="wrap" style={{ maxWidth: 720, paddingBottom: 60 }}>
      <section className="panel">
        <div className="eyebrow">From our Instagram chat</div>
        <h1 className="serif" style={{ fontSize: 34, margin: "6px 0 4px" }}>
          {title}
        </h1>
        <p className="muted small" style={{ marginTop: 0 }}>
          {lead}
        </p>
        <div>
          {pieces.map((piece) => {
            const soldOut = !piece.sizes.some((size) => size.inStock);
            return (
              <div key={piece.code} className="line-item" style={{ alignItems: "start" }}>
                <Link href={`/p/${piece.slug}`} style={{ "--bg": backdrop(piece.code) } as CSSProperties}>
                  {piece.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="mini" src={photo(piece.image, 320)} alt="" style={{ width: 72, height: 94 }} />
                  ) : (
                    <span className="mini" style={{ display: "block", width: 72, height: 94 }} />
                  )}
                </Link>
                <div style={{ minWidth: 0 }}>
                  <div className="serif" style={{ fontSize: 18 }}>
                    {piece.name}
                  </div>
                  <div className="small muted">
                    {rupees(piece.pricePaise)}
                    {piece.qty > 1 ? ` · ${piece.qty} pieces` : ""}
                    {piece.colour ? ` · ${piece.colour}` : ""}
                  </div>
                  {soldOut ? (
                    <div className="small low" style={{ marginTop: 8 }}>
                      Sold out right now: message us and we&apos;ll find you something similar.
                    </div>
                  ) : (
                    <div className="sizes" role="radiogroup" aria-label={`Size for ${piece.name}`}>
                      {piece.sizes.map((size) => (
                        <button
                          key={size.size}
                          role="radio"
                          aria-checked={chosen[piece.code] === size.size}
                          className={`size${chosen[piece.code] === size.size ? " on" : ""}`}
                          disabled={!size.inStock}
                          title={size.inStock ? "" : "Sold out in this size"}
                          onClick={() => setChosen((current) => ({ ...current, [piece.code]: size.size }))}
                        >
                          {sizeName(size.size)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {buyable.length > 0 ? (
          <div style={{ display: "grid", gap: 10, marginTop: 18 }}>
            <div className="small" style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">
                {buyable.length} piece{buyable.length > 1 ? "s" : ""}
              </span>
              <strong>{rupees(total)}</strong>
            </div>
            {missing.length > 0 && <div className="small low">Choose a size for {missing.map((piece) => piece.name).join(" and ")}.</div>}
            <button className="btn wine block" onClick={checkout} disabled={!ready || busy || missing.length > 0}>
              {busy ? "Opening checkout…" : "Continue to checkout"}
            </button>
            <p className="small muted" style={{ margin: 0 }}>
              Add your address on the next page, then pay by UPI or card, or choose cash on delivery.
            </p>
          </div>
        ) : (
          <Link className="btn dark" href="/shop?sort=new" style={{ marginTop: 16 }}>
            Shop new in
          </Link>
        )}
      </section>
    </div>
  );
}
