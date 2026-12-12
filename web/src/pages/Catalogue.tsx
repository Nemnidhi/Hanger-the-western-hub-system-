import { useEffect, useMemo, useState } from "react";
import { api, can, type Me } from "../api";
import { uploadPhoto } from "../photos";
import { label, rupees } from "../format";
import { Dialog, EmptyState, Explain, Notice, Photo, Skeleton, toPaise, useLoad, useRun } from "../ui";
import { BulkUpload } from "./BulkUpload";
import { TagDialog, type TagLine } from "./Tags";
import type { Location, Style, Supplier } from "../types";

// The catalogue: every style with its sizes and stock at each location. A style is a draft until it
// has a photo and is put live; live styles go to the WhatsApp / Instagram catalogue.

const CATEGORIES = ["dresses", "tops", "shirts", "t-shirts", "jeans", "trousers", "skirts", "co-ords", "jumpsuits", "jackets", "knitwear", "accessories"];
const SIZE_SETS: Record<string, string[]> = { "XS-XL": ["XS", "S", "M", "L", "XL"], "S-XXL": ["S", "M", "L", "XL", "XXL"], Free: ["FREE"], "26-34": ["26", "28", "30", "32", "34"] };

export function Catalogue({ me }: { me: Me }) {
  const lowOnly = window.location.hash.includes("/low");
  const [status, setStatus] = useState<"" | "draft" | "live" | "archived">("");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Style | "new" | null>(null);
  const [tagging, setTagging] = useState<Style | null>(null);
  const [bulk, setBulk] = useState(false);
  // Tags for the pieces just added in the style dialog.
  const [printing, setPrinting] = useState<{ title: string; lines: TagLine[] } | null>(null);
  const styles = useLoad<{ styles: Style[] }>(`/api/styles${status ? `?status=${status}` : ""}`);
  const locations = useLoad<{ locations: Location[] }>("/api/locations");
  const suppliers = useLoad<{ suppliers: Supplier[] }>("/api/suppliers");
  const canWrite = can(me, "catalog:write");
  const locs = locations.data?.locations || [];
  // Ticked styles, to group as one design in several colours (or take out of a group).
  const [picked, setPicked] = useState<string[]>([]);
  const [grouped, setGrouped] = useState("");
  const grouping = useRun();
  const all = styles.data?.styles || [];
  const designCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const style of all) if (style.design) counts.set(style.design, (counts.get(style.design) || 0) + 1);
    return counts;
  }, [all]);
  const pick = (id: string) => setPicked((list) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]));
  const pickedStyles = picked.map((id) => all.find((style) => style._id === id)).filter((style): style is Style => Boolean(style));
  const groupPicked = () =>
    grouping.run(async () => {
      const result = await api<{ design: string; count: number }>("/api/styles/group", { method: "POST", body: { ids: picked } });
      const noColour = pickedStyles.filter((style) => !style.attributes?.colour).map((style) => style.code);
      setGrouped(`Grouped as one design (${result.design}): ${result.count} colours. The website shows them as colour choices of one piece.${noColour.length ? ` Add the colour on ${noColour.join(", ")} so each shows its own swatch.` : ""}`);
      setPicked([]);
      styles.reload();
    });
  const ungroupPicked = () =>
    grouping.run(async () => {
      const result = await api<{ removed: number }>("/api/styles/ungroup", { method: "POST", body: { ids: picked } });
      setGrouped(result.removed ? `Took ${result.removed} ${result.removed === 1 ? "style" : "styles"} out of ${result.removed === 1 ? "its" : "their"} group: each shows on its own again.` : "None of those were in a group.");
      setPicked([]);
      styles.reload();
    });

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (styles.data?.styles || []).filter((style) => {
      if (term && !`${style.code} ${style.name} ${style.category} ${style.attributes?.colour || ""} ${style.design || ""}`.toLowerCase().includes(term)) return false;
      if (lowOnly) return style.sizes.some((size) => size.stock.some((row) => row.onHand > 0 && row.available <= 1));
      return true;
    });
  }, [styles.data, q, lowOnly]);

  const [view, setView] = useState<"grid" | "list">(() => (localStorage.getItem("catalogue-view") === "list" ? "list" : "grid"));
  const chooseView = (next: "grid" | "list") => {
    setView(next);
    localStorage.setItem("catalogue-view", next);
  };
  const stockOf = (style: Style) => style.sizes.reduce((sum, size) => sum + size.stock.reduce((inner, row) => inner + row.onHand, 0), 0);
  const statusBadge = (style: Style) => <span className={`badge ${style.status === "live" ? "accent" : style.status === "draft" ? "warn" : ""}`}>{style.status}{style.preorder ? " · pre-order" : ""}</span>;

  return (
    <div className="page">
      <div className="detail-head">
        <h1>{lowOnly ? "Down to the last piece" : "Catalogue"}</h1>
        {canWrite && (
          <div className="toolbar-actions">
            <button className="btn" onClick={() => setBulk(true)}>
              Bulk upload
            </button>
            <button className="btn primary" onClick={() => setEditing("new")}>
              Add style
            </button>
          </div>
        )}
      </div>
      <div className="toolbar">
        <input className="input" type="search" placeholder="Search code, name, colour" value={q} onChange={(event) => setQ(event.target.value)} aria-label="Search styles" />
        <select className="input auto" value={status} onChange={(event) => setStatus(event.target.value as typeof status)} aria-label="Status">
          <option value="">All</option>
          <option value="live">Live</option>
          <option value="draft">Draft</option>
          <option value="archived">Archived</option>
        </select>
        {lowOnly && (
          <a className="btn" href="#catalogue">
            Show all
          </a>
        )}
        <div className="seg view-switch" role="group" aria-label="View">
          <button type="button" className={view === "grid" ? "on" : ""} aria-pressed={view === "grid"} onClick={() => chooseView("grid")}>
            Photos
          </button>
          <button type="button" className={view === "list" ? "on" : ""} aria-pressed={view === "list"} onClick={() => chooseView("list")}>
            List
          </button>
        </div>
      </div>
      <Notice>{styles.error}</Notice>
      {grouped && (
        <Notice tone="ok">
          {grouped}{" "}
          <button className="btn link" onClick={() => setGrouped("")}>
            OK
          </button>
        </Notice>
      )}
      {canWrite && !picked.length && all.length > 1 && view === "grid" && <Explain short="Same design in other colours? Tick them and group them.">Tick the box on each photo, then press &quot;Group as one design&quot;. The shop then shows them as one piece with a colour choice.</Explain>}
      {view === "list" && shown.length > 0 && (
        <div className="table-scroll">
          <table className="table style-table">
            <thead>
              <tr>
                <th>Piece</th>
                <th>Code</th>
                <th>Category</th>
                <th>Colour</th>
                <th className="num">Price</th>
                <th className="num">In stock</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((style) => (
                <tr key={style._id}>
                  <td>
                    <button className="style-row-name" onClick={() => canWrite && setEditing(style)} disabled={!canWrite}>
                      <Photo src={style.images[0]} code={style.code} className="style-thumb" />
                      <span>{style.name}</span>
                    </button>
                  </td>
                  <td className="nowrap">{style.code}</td>
                  <td>{label(style.category)}</td>
                  <td>
                    {label(style.attributes?.colour) || "—"}
                    {style.design && (
                      <button className="btn link design-link" onClick={() => setQ(style.design || "")} title="Show this design's colours">
                        {designCount.get(style.design) || 1} colours
                      </button>
                    )}
                  </td>
                  <td className="num">{rupees(style.pricePaise)}</td>
                  <td className="num">{stockOf(style)} pc</td>
                  <td>{statusBadge(style)}</td>
                  <td>
                    <button className="btn small" onClick={() => setTagging(style)}>
                      Price tags
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="style-grid" hidden={view === "list"}>
        {view === "grid" && shown.map((style) => {
          const total = style.sizes.reduce((sum, size) => sum + size.stock.reduce((inner, row) => inner + row.onHand, 0), 0);
          return (
            <article key={style._id} className={`style-card${picked.includes(style._id) ? " picked" : ""}`}>
              {canWrite && (
                <label className="style-pick" title="Tick to group with other colours">
                  <input type="checkbox" checked={picked.includes(style._id)} onChange={() => pick(style._id)} aria-label={`Tick ${style.code}`} />
                </label>
              )}
              <button className="style-photo" onClick={() => canWrite && setEditing(style)} aria-label={`Edit ${style.name}`} disabled={!canWrite}>
                <Photo src={style.images[0]} code={style.code} />
                {statusBadge(style)}
              </button>
              <div className="style-body">
                <div className="order-row-top">
                  <strong>{style.name}</strong>
                  <span>{rupees(style.pricePaise)}</span>
                </div>
                <div className="muted small-text">
                  {style.code} · {label(style.category)}
                  {style.attributes?.colour ? ` · ${style.attributes.colour}` : ""} · {total} pc
                </div>
                {style.design && (
                  <button className="btn link design-link" onClick={() => setQ(style.design || "")} title="Show this design's colours">
                    {designCount.get(style.design) || 1} colours · design {style.design}
                  </button>
                )}
                <button className="btn small tag-button" onClick={() => setTagging(style)}>
                  Price tags
                </button>
                <table className="size-table">
                  <thead>
                    <tr>
                      <th>Size</th>
                      {locs.map((location) => (
                        <th key={location._id} title={location.name}>
                          {location.code}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {style.sizes.map((size) => (
                      <tr key={size.code}>
                        <td>{size.size}</td>
                        {locs.map((location) => {
                          const row = size.stock.find((item) => item.locationId === location._id);
                          return (
                            <td key={location._id} className={row && row.onHand > 0 && row.available <= 1 ? "low" : ""} title={row?.reserved ? `${row.reserved} held in carts` : ""}>
                              {row?.available ?? 0}
                              {row?.reserved ? <span className="muted">+{row.reserved}</span> : null}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          );
        })}
      </div>
      {!styles.data && !styles.error && <Skeleton kind="cards" rows={8} />}
      {styles.data && !shown.length && <EmptyState icon="hanger" title="No styles here yet">Add a style, or make one from a photo in the Photo studio.</EmptyState>}
      {canWrite && picked.length > 0 && (
        <div className="pick-bar" role="region" aria-label="Ticked styles">
          <span>
            <strong>{picked.length}</strong> ticked{pickedStyles.length ? `: ${pickedStyles.map((style) => style.code).join(", ")}` : ""}
            {picked.length === 1 && <span className="muted"> · tick the other colours too</span>}
          </span>
          <div className="toolbar-actions">
            <button className="btn primary" onClick={groupPicked} disabled={grouping.busy || picked.length < 2}>
              Group as one design
            </button>
            {pickedStyles.some((style) => style.design) && (
              <button className="btn" onClick={ungroupPicked} disabled={grouping.busy}>
                Take out of group
              </button>
            )}
            <button className="btn" onClick={() => setPicked([])} disabled={grouping.busy}>
              Clear
            </button>
          </div>
          {grouping.error && <Notice>{grouping.error}</Notice>}
        </div>
      )}
      {bulk && <BulkUpload locations={locs} onClose={() => setBulk(false)} onDone={styles.reload} />}
      {tagging && (
        <TagDialog
          title={`Price tags · ${tagging.code} ${tagging.name}`}
          lines={tagging.sizes.map((size): TagLine => ({ item: { code: size.code, name: tagging.name, size: size.size, pricePaise: size.pricePaise }, qty: 1, stock: size.stock.reduce((sum, row) => sum + row.onHand, 0) }))}
          onClose={() => setTagging(null)}
        />
      )}
      {printing && <TagDialog title={printing.title} lines={printing.lines} onClose={() => setPrinting(null)} />}
      {editing && (
        <StyleDialog
          style={editing === "new" ? null : editing}
          suppliers={suppliers.data?.suppliers || []}
          locations={locs}
          canStock={can(me, "stock:write")}
          canWriteUp={can(me, "catalog:write") && can(me, "studio:use")}
          onClose={() => setEditing(null)}
          onSaved={(added) => {
            setEditing(null);
            styles.reload();
            if (added) setPrinting(added);
          }}
        />
      )}
    </div>
  );
}

type Added = { title: string; lines: TagLine[] };

// The shop's own uploads (…/media/<file>): the only photos the AI write-up reads.
const ownPhoto = (url: string) => /\/media\/[A-Za-z0-9_-]+\.(jpe?g|png|webp)$/i.test(url.split("?")[0]);

function StyleDialog({ style, suppliers, locations, canStock, canWriteUp = false, onClose, onSaved }: { style: Style | null; suppliers: Supplier[]; locations: Location[]; canStock: boolean; canWriteUp?: boolean; onClose: () => void; onSaved: (added: Added | null) => void }) {
  const { busy, error, run } = useRun();
  const [writeUpNotes, setWriteUpNotes] = useState("");
  // Pieces to add, per size, into one location (the store by default); received when the style is saved.
  const [qty, setQty] = useState<Record<string, number>>({});
  const [place, setPlace] = useState("");
  const into = place || (locations.find((location) => location.kind === "store") || locations[0])?.code || "";
  // A new style saved once (its pieces could not be added): later saves change it instead of making it again.
  const [madeId, setMadeId] = useState("");
  // Sizes to take off (only ones with no pieces anywhere; the server also refuses any with history).
  const [dropping, setDropping] = useState<string[]>([]);
  const [form, setForm] = useState(() => ({
    code: style?.code || "",
    name: style?.name || "",
    category: style?.category || "dresses",
    price: style ? String(style.pricePaise / 100) : "",
    cost: style?.costPaise ? String(style.costPaise / 100) : "",
    description: style?.description || "",
    colour: style?.attributes?.colour || "",
    fabric: style?.attributes?.fabric || "",
    fit: style?.attributes?.fit || "",
    pattern: style?.attributes?.pattern || "",
    occasion: (style?.attributes?.occasion || []).join(", "),
    outfitPart: style?.outfitPart || "",
    sizing: style?.sizing || "true",
    pairsWith: (style?.pairsWith || []).join(", "),
    design: style?.design || "",
    adsOff: Boolean(style?.adsOff),
    supplierId: style?.supplierId || "",
    supplierStyleRef: style?.supplierStyleRef || "",
    hsn: style?.hsn || "",
    sizes: style ? "" : SIZE_SETS["XS-XL"].join(" "),
    images: style?.images || [],
  }));
  const [barcodes, setBarcodes] = useState<Record<string, string>>(() => Object.fromEntries((style?.sizes || []).map((size) => [size.code, size.barcode])));
  const [uploading, setUploading] = useState(false);
  // A new style's code follows its category (DRS-015 for the 15th dress) until staff type their own.
  const [ownCode, setOwnCode] = useState(false);
  useEffect(() => {
    if (style || ownCode || form.category.trim().length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      api<{ code: string }>(`/api/styles/next-code?category=${encodeURIComponent(form.category.trim())}`)
        .then((result) => live && setForm((current) => ({ ...current, code: result.code })))
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [style, ownCode, form.category]);
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: event.target.value });
  const sizes = form.sizes.split(/[\s,]+/).map((size) => size.trim().toUpperCase()).filter(Boolean);
  const styleCode = (style?.code || form.code).trim().toUpperCase();
  const intoId = locations.find((location) => location.code === into)?._id;
  // Every size the style will have after saving: the ones it has, then the ones being added.
  const rows = [
    ...(style?.sizes || []).map((size) => ({ size: size.size, code: size.code, barcode: true, now: size.stock.find((row) => row.locationId === intoId)?.onHand ?? 0, empty: size.stock.every((row) => !row.onHand && !row.reserved) })),
    ...[...new Set(sizes)].filter((size) => !(style?.sizes || []).some((row) => row.size === size)).map((size) => ({ size, code: `${styleCode}-${size}`, barcode: false, now: 0, empty: false })),
  ];
  const adding = rows.map((row) => ({ ...row, qty: dropping.includes(row.size) ? 0 : qty[row.size] || 0 })).filter((row) => row.qty > 0);
  const pieces = adding.reduce((sum, row) => sum + row.qty, 0);

  function body() {
    const price = toPaise(form.price);
    if (!(price >= 100)) throw new Error("Enter the selling price in rupees (GST included).");
    const cost = form.cost ? toPaise(form.cost) : undefined;
    return {
      name: form.name.trim(),
      category: form.category.trim().toLowerCase(),
      description: form.description.trim(),
      price: price / 100,
      ...(cost !== undefined && cost >= 0 ? { cost: cost / 100 } : {}),
      attributes: { colour: form.colour.trim(), fabric: form.fabric.trim(), fit: form.fit.trim(), pattern: form.pattern.trim(), occasion: form.occasion.split(",").map((item) => item.trim()).filter(Boolean) },
      images: form.images,
      outfitPart: form.outfitPart,
      sizing: form.sizing,
      pairsWith: form.pairsWith.split(/[\s,]+/).map((code) => code.trim().toUpperCase()).filter(Boolean).slice(0, 12),
      design: form.design.trim().toUpperCase(),
      adsOff: form.adsOff,
      ...(form.supplierId ? { supplierId: form.supplierId } : {}),
      supplierStyleRef: form.supplierStyleRef.trim(),
      ...(form.hsn.trim() ? { hsn: form.hsn.trim() } : {}),
    };
  }

  const save = (status?: Style["status"]) =>
    run(async () => {
      if (pieces && !into) throw new Error("Add a store or warehouse in Settings before adding pieces.");
      if (style) {
        if (dropping.length && dropping.length >= rows.length) throw new Error("Keep at least one size: add the right size first, then remove the others.");
        const saved = await api<{ keptSizes?: string[] }>(`/api/styles/${style._id}`, { method: "PATCH", body: { ...body(), ...(status ? { status } : {}), ...(sizes.length ? { addSizes: sizes } : {}), ...(dropping.length ? { removeSizes: dropping } : {}) } });
        if (saved.keptSizes?.length) {
          setDropping([]);
          throw new Error(`Saved, but ${saved.keptSizes.join(", ")} stayed: it has had pieces or orders, so it is kept (shown as sold out).`);
        }
        for (const size of style.sizes) {
          if (dropping.includes(size.size)) continue;
          const barcode = (barcodes[size.code] || "").trim();
          if (barcode && barcode !== size.barcode) await api(`/api/skus/${size.code}`, { method: "PATCH", body: { barcode } });
        }
      } else if (madeId) {
        await api(`/api/styles/${madeId}`, { method: "PATCH", body: { ...body(), ...(status ? { status } : {}) } });
      } else {
        if (!sizes.length) throw new Error("Give at least one size.");
        const created = await api<{ style: { _id: string } }>("/api/styles", { method: "POST", body: { code: styleCode, sizes, ...body() } });
        setMadeId(created.style._id);
        if (status === "live") await api(`/api/styles/${created.style._id}`, { method: "PATCH", body: { status: "live" } });
      }
      if (pieces) {
        try {
          await api("/api/stock/receive", { method: "POST", body: { location: into, items: adding.map((row) => ({ skuCode: row.code, qty: row.qty })), note: "Added in the catalogue" } });
        } catch (problem) {
          throw new Error(`The style is saved, but the pieces were not added: ${(problem as Error).message}`);
        }
        const price = toPaise(form.price);
        onSaved({
          title: `Price tags · ${styleCode} ${form.name.trim()} · ${pieces} new piece${pieces > 1 ? "s" : ""}`,
          lines: adding.map((row) => ({ item: { code: row.code, name: form.name.trim(), size: row.size, pricePaise: price }, qty: row.qty })),
        });
        return;
      }
      onSaved(null);
    });

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    await run(async () => {
      const urls: string[] = [];
      for (const file of Array.from(files).slice(0, 10)) urls.push(await uploadPhoto(file));
      setForm((current) => ({ ...current, images: [...current.images, ...urls].slice(0, 20) }));
    });
    setUploading(false);
  }

  return (
    <Dialog title={style ? `${style.code} · ${style.name}` : "Add a style"} onClose={onClose} wide>
      <form onSubmit={(event) => (event.preventDefault(), save())}>
        <div className="photos">
          {form.images.map((url, index) => (
            <div key={url} className="photo">
              <img src={url} alt={`Photo ${index + 1}`} />
              <div className="photo-actions">
                {index > 0 && (
                  <button type="button" className="btn small" onClick={() => setForm({ ...form, images: [url, ...form.images.filter((item) => item !== url)] })} title="Make this the main photo">
                    Main
                  </button>
                )}
                <button type="button" className="btn small danger" onClick={() => setForm({ ...form, images: form.images.filter((item) => item !== url) })} aria-label="Remove photo">
                  ×
                </button>
              </div>
            </div>
          ))}
          <label className="photo add">
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(event) => onFiles(event.target.files)} />
            {uploading ? "Uploading…" : "+ Photo"}
          </label>
        </div>

        <div className="form-grid">
          {!style && (
            <div className="field">
              <label htmlFor="code">Style code</label>
              <input id="code" className="input" required value={form.code} onChange={(event) => (setOwnCode(true), set("code")(event))} placeholder="DRS-001" pattern="[A-Za-z0-9][A-Za-z0-9\-]{2,23}" />
              <span className="muted small-text">Category + number; each size becomes {form.code || "DRS-001"}-M on its tag.</span>
            </div>
          )}
          <div className="field span-2">
            <label htmlFor="name">Name</label>
            <input id="name" className="input" required minLength={2} value={form.name} onChange={set("name")} placeholder="Linen midi dress" />
          </div>
          <div className="field">
            <label htmlFor="category">Category</label>
            <input id="category" className="input" list="categories" required value={form.category} onChange={set("category")} />
            <datalist id="categories">
              {CATEGORIES.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
          <div className="field">
            <label htmlFor="price">Price (₹, incl. GST)</label>
            <input id="price" className="input" required inputMode="decimal" value={form.price} onChange={set("price")} placeholder="1999" />
          </div>
          <div className="field">
            <label htmlFor="cost">Buying cost (₹)</label>
            <input id="cost" className="input" inputMode="decimal" value={form.cost} onChange={set("cost")} placeholder="optional" />
          </div>
          <div className="field">
            <label htmlFor="colour">Colour</label>
            <input id="colour" className="input" value={form.colour} onChange={set("colour")} />
          </div>
          <div className="field">
            <label htmlFor="fabric">Fabric</label>
            <input id="fabric" className="input" value={form.fabric} onChange={set("fabric")} />
          </div>
          <div className="field">
            <label htmlFor="fit">Fit</label>
            <input id="fit" className="input" value={form.fit} onChange={set("fit")} placeholder="relaxed, bodycon…" />
          </div>
          <div className="field">
            <label htmlFor="pattern">Pattern</label>
            <input id="pattern" className="input" value={form.pattern} onChange={set("pattern")} placeholder="solid, floral…" />
          </div>
          <div className="field span-2">
            <label htmlFor="occasion">Occasions</label>
            <input id="occasion" className="input" value={form.occasion} onChange={set("occasion")} placeholder="brunch, office, party" />
          </div>
          <div className="field">
            <label htmlFor="part">Part of an outfit</label>
            <select id="part" className="input" value={form.outfitPart} onChange={set("outfitPart")}>
              <option value="">From the category</option>
              <option value="dress">Dress / co-ord (whole look)</option>
              <option value="top">Top</option>
              <option value="bottom">Bottom</option>
              <option value="layer">Layer (jacket, shrug)</option>
              <option value="other">Not in picks</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="sizing">Sizing</label>
            <select id="sizing" className="input" value={form.sizing} onChange={set("sizing")}>
              <option value="true">True to size</option>
              <option value="runs_small">Runs small</option>
              <option value="runs_large">Runs large</option>
            </select>
          </div>
          <div className="field span-2">
            <label htmlFor="pairs">Goes with (style codes, for outfit picks)</label>
            <input id="pairs" className="input" value={form.pairsWith} onChange={set("pairsWith")} placeholder="BTM-012, JKT-010" />
          </div>
          <div className="field">
            <label htmlFor="design">Same design, other colours</label>
            <input id="design" className="input" value={form.design} onChange={set("design")} placeholder="e.g. CRD-9" maxLength={24} />
            <small className="muted">Give every colour of this article the same code; the website shows them as colour tags.</small>
          </div>
          <div className="field span-2">
            <label className="check">
              <input type="checkbox" checked={form.adsOff} onChange={(event) => setForm({ ...form, adsOff: event.target.checked })} /> Keep out of Google Shopping and ads
            </label>
            <small className="muted">
              For a piece whose photo shows another brand's logo: Google and Meta reject those as trademark problems, and repeated rejections can suspend the whole account. It
              stays on the website and in Google search; it leaves the Google Shopping feed, and Meta's catalogue hides it from ads.
            </small>
          </div>
          <div className="field">
            <label htmlFor="supplier">Supplier</label>
            <select id="supplier" className="input" value={form.supplierId} onChange={set("supplierId")}>
              <option value="">—</option>
              {suppliers.map((supplier) => (
                <option key={supplier._id} value={supplier._id}>
                  {supplier.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ref">Supplier's style no.</label>
            <input id="ref" className="input" value={form.supplierStyleRef} onChange={set("supplierStyleRef")} />
          </div>
          <div className="field">
            <label htmlFor="hsn">HSN</label>
            <input id="hsn" className="input" value={form.hsn} onChange={set("hsn")} placeholder="default 6204" inputMode="numeric" />
          </div>
          <div className="field span-3">
            <label htmlFor="description">Description</label>
            <textarea id="description" className="input" rows={3} value={form.description} onChange={set("description")} />
          </div>
          {canWriteUp && <WriteUpPanel style={style} images={form.images} notes={writeUpNotes} setNotes={setWriteUpNotes} />}
          <div className="field span-3">
            <label htmlFor="sizes">{style ? "Add sizes" : "Sizes"}</label>
            <input id="sizes" className="input" value={form.sizes} onChange={set("sizes")} placeholder={style ? "e.g. XXL" : "XS S M L XL"} />
            {!style && (
              <div className="chips">
                {Object.entries(SIZE_SETS).map(([label, list]) => (
                  <button type="button" key={label} className="chip" onClick={() => setForm({ ...form, sizes: list.join(" ") })}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            {style && !(style.sizes.length === 1 && /^(FREE(SIZE)?|FS|ONESIZE|OS)$/i.test(style.sizes[0].size)) && (
              <div className="chips">
                {/* One tap: adds Free size and takes off the sizes that never had a piece (on Save). */}
                <button
                  type="button"
                  className="chip"
                  onClick={() => {
                    setForm({ ...form, sizes: "FREE" });
                    setDropping(style.sizes.filter((size) => size.size !== "FREE" && size.stock.every((row) => !row.onHand && !row.reserved)).map((size) => size.size));
                  }}
                >
                  Free size only
                </button>
              </div>
            )}
          </div>
        </div>

        {rows.length > 0 && (
          <div className="field">
            <div className="stock-head">
              <label>Pieces{canStock ? " (type how many you have of each size)" : ""}</label>
              {canStock && locations.length > 1 && (
                <select className="input auto" value={into} onChange={(event) => setPlace(event.target.value)} aria-label="Pieces go into">
                  {locations.map((location) => (
                    <option key={location._id} value={location.code}>
                      Into {location.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <table className="size-stock">
              <thead>
                <tr>
                  <th>Size</th>
                  <th>{style ? "Now" : ""}</th>
                  {canStock && <th>Add pieces</th>}
                  <th>Supplier's barcode (optional)</th>
                  {style && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.code} className={dropping.includes(row.size) ? "dropping" : ""}>
                    <td>
                      <strong>{row.size}</strong>
                    </td>
                    <td className="muted">{style ? row.now : ""}</td>
                    {canStock && (
                      <td>
                        <input
                          className="input qty-input"
                          type="number"
                          min={0}
                          max={500}
                          inputMode="numeric"
                          value={qty[row.size] || ""}
                          placeholder="0"
                          onChange={(event) => setQty({ ...qty, [row.size]: Math.min(500, Math.max(0, Math.floor(Number(event.target.value) || 0))) })}
                          onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
                          aria-label={`Pieces of ${row.size} to add`}
                        />
                      </td>
                    )}
                    <td>
                      {row.barcode ? (
                        <input className="input" value={barcodes[row.code] || ""} onChange={(event) => setBarcodes({ ...barcodes, [row.code]: event.target.value })} onKeyDown={(event) => event.key === "Enter" && event.preventDefault()} aria-label={`Supplier's barcode for ${row.code}`} placeholder="scan, only if it has one" />
                      ) : (
                        <span className="muted small-text">after saving</span>
                      )}
                    </td>
                    {style && (
                      <td>
                        {row.barcode && row.empty && (
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => setDropping(dropping.includes(row.size) ? dropping.filter((size) => size !== row.size) : [...dropping, row.size])}
                            title={dropping.includes(row.size) ? "Keep this size" : "Take this size off: it has no pieces anywhere"}
                            aria-label={dropping.includes(row.size) ? `Keep size ${row.size}` : `Remove size ${row.size}`}
                          >
                            {dropping.includes(row.size) ? "Keep" : "Remove"}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {dropping.length > 0 && <span className="small-text low-text">{dropping.join(", ")} will be taken off this piece when you save.</span>}
            <span className="muted small-text">
              {pieces
                ? `${pieces} piece${pieces > 1 ? "s" : ""} will be added${locations.length > 1 ? ` into ${locations.find((location) => location.code === into)?.name || into}` : ""} when you save, and their price tags open to print.`
                : "Our own price tags carry their barcode; scan a supplier's barcode only if the piece came with one."}
            </span>
          </div>
        )}

        <Notice>{error}</Notice>
        <div className="actions">
          {style?.status === "live" && (
            <button type="button" className="btn" disabled={busy} onClick={() => save("archived")}>
              Archive
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn" disabled={busy || uploading}>
            {style ? "Save" : "Save as draft"}
          </button>
          {style?.status !== "live" && (
            <button type="button" className="btn primary" disabled={busy || uploading || !form.images.length} onClick={() => save("live")} title={form.images.length ? "" : "Add a photo first"}>
              Save and put live
            </button>
          )}
        </div>
      </form>
      {style && <InstagramPanel style={style} />}
    </Dialog>
  );
}

/**
 * The studio's AI write-up for photos added here (not made in the studio): name, description, selling
 * points, colour, fabric look, fit, occasion, alt text and the Instagram caption, from the style's own
 * photos. It opens in the Photo studio, where staff check it and apply it to this style; nothing on the
 * style changes until then.
 */
function WriteUpPanel({ style, images, notes, setNotes }: { style: Style | null; images: string[]; notes: string; setNotes: (value: string) => void }) {
  const { busy, error, run } = useRun();
  const own = images.filter(ownPhoto);
  const unsaved = Boolean(style) && images.join("|") !== style!.images.join("|");
  const reason = !style ? "Save the style first, then write it up from its photos." : !own.length ? "Add a photo first (uploaded here: links to other sites cannot be read)." : unsaved ? "Save the photo changes first." : "";
  const start = () =>
    run(async () => {
      if (!style || reason) return;
      const { job } = await api<{ job: { _id: string } }>("/api/studio/jobs", {
        method: "POST",
        body: { images: own.slice(0, 4), notes: notes.trim(), styleId: style._id, plain: false, extras: { model: false, modelCount: 0, ghost: false, separates: false, detail: false, piece: false } },
      });
      window.location.hash = `#studio/${job._id}`;
    });
  return (
    <div className="field span-3 writeup-panel">
      <label htmlFor="writeup-notes">AI write-up from these photos</label>
      <span className="muted small-text">
        The same write-up the Photo studio makes: name, description, selling points, colour, fit, occasion and the Instagram caption. It opens in the Photo studio for you to check and apply; nothing here changes until you do.
      </span>
      <input id="writeup-notes" className="input" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={600} placeholder="Anything the photos don't show (optional), e.g. pure cotton, lined, stretchy waist" disabled={Boolean(reason)} />
      <div>
        <button type="button" className="btn" onClick={start} disabled={busy || Boolean(reason)} title={reason}>
          {busy ? "Starting…" : `✦ Write it up with AI${own.length > 1 ? ` (${Math.min(own.length, 4)} photos)` : ""}`}
        </button>
        {reason && <span className="muted small-text"> {reason}</span>}
      </div>
      {error && <Notice>{error}</Notice>}
    </div>
  );
}

type InstagramPostView = { id: string; status: "queued" | "posted" | "failed"; images: string[]; permalink: string; error: string; by: string; createdAt: string; postedAt: string | null };

/** Posts the style on the shop's Instagram: its photos as one post with the caption and shop link. */
function InstagramPanel({ style }: { style: Style }) {
  const info = useLoad<{ connected: boolean; caption: string; posts: InstagramPostView[] }>(`/api/styles/${style._id}/instagram-posts`);
  const { busy, error, run } = useRun();
  const [picked, setPicked] = useState<string[]>(style.images.slice(0, 10));
  const [caption, setCaption] = useState<string | null>(null);
  const posts = info.data?.posts || [];
  const waiting = posts.some((post) => post.status === "queued");
  const { reload } = info;
  // Follow a post while Instagram is taking it.
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(reload, 4000);
    return () => window.clearInterval(timer);
  }, [waiting, reload]);
  const text = caption ?? info.data?.caption ?? "";
  const toggle = (url: string) => setPicked((list) => (list.includes(url) ? list.filter((item) => item !== url) : list.length < 10 ? [...list, url] : list));
  const ordered = style.images.filter((url) => picked.includes(url));
  const post = () =>
    run(async () => {
      await api(`/api/styles/${style._id}/instagram-posts`, { method: "POST", body: { images: ordered, caption: text } });
      reload();
    });

  return (
    <section className="ig-post">
      <h3>Post on Instagram</h3>
      {info.data && !info.data.connected && <Notice tone="warn">Instagram is not connected on the server.</Notice>}
      {style.status !== "live" && <p className="muted small-text">Put the style live first, so the shop link in the post works.</p>}
      <p className="muted small-text">Tap photos to leave them out (up to 10, in this order). Each is posted as a 4:5 photo with the whole piece in frame. The post is tagged with {style.code}, so comments and DMs about it are answered with this piece.</p>
      <div className="shots">
        {style.images.map((url) => (
          <figure key={url} className={picked.includes(url) ? "" : "off"} onClick={() => toggle(url)} role="checkbox" aria-checked={picked.includes(url)} tabIndex={0} onKeyDown={(event) => (event.key === " " || event.key === "Enter") && (event.preventDefault(), toggle(url))}>
            <img src={url} alt="" />
            {picked.includes(url) && <figcaption>{ordered.indexOf(url) + 1}</figcaption>}
          </figure>
        ))}
      </div>
      <div className="field">
        <label htmlFor={`ig-caption-${style._id}`}>Caption</label>
        <textarea id={`ig-caption-${style._id}`} className="input" rows={8} maxLength={2200} value={text} onChange={(event) => setCaption(event.target.value)} />
        <span className="muted small-text">{text.length} / 2,200. Links in a caption can't be tapped on Instagram, so it points to the link in bio and the code.</span>
      </div>
      <Notice>{error}</Notice>
      <button type="button" className="btn primary" disabled={busy || waiting || !info.data?.connected || style.status !== "live" || !ordered.length || !text.trim()} onClick={post}>
        {waiting ? "Posting…" : `Post ${ordered.length} photo${ordered.length === 1 ? "" : "s"} on Instagram`}
      </button>
      {posts.length > 0 && (
        <ul className="ig-posts">
          {posts.map((item) => (
            <li key={item.id}>
              {item.status === "posted" ? (
                <>
                  Posted {item.postedAt ? new Date(item.postedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : ""}
                  {item.by ? ` by ${item.by}` : ""} · {item.permalink ? <a href={item.permalink} target="_blank" rel="noreferrer">Open on Instagram</a> : "link not available yet"}
                </>
              ) : item.status === "queued" ? (
                <>Posting {item.images.length} photo{item.images.length === 1 ? "" : "s"}…</>
              ) : (
                <span className="ig-failed">Not posted: {item.error}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
