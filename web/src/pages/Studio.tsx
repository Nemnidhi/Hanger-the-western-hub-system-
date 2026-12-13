import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { api, can, type Me } from "../api";
import { uploadPhoto } from "../photos";
import { Notice, useLoad, useRun } from "../ui";
import type { ColourCheck, Style, StudioCopy, StudioJob, StudioKind, StudioReady } from "../types";

// The photo studio: staff take a plain photo of a piece (hanger, flat, on a person), and the system
// makes the shop's photos (clean white, the brand backdrop, and on request an AI model or ghost
// mannequin) and writes the website description and Instagram caption. Staff check, pick, edit and
// apply it to a style.

const KIND_LABEL: Record<StudioKind, string> = { white: "Clean white", studio: "Brand backdrop", model: "On a model (AI)", ghost: "Ghost mannequin (AI)", product: "Product photo (AI)" };
const DEFAULT_EXTRAS = { model: true, modelCount: 2, ghost: false, separates: false, detail: false, piece: false };

/** What a piece is: the model photos dress the model to suit, and the write-up's category follows. */
type PieceType = "top" | "bottom" | "dress" | "set" | "layer";
const PIECE_TYPES: { value: PieceType; label: string; hint: string }[] = [
  { value: "top", label: "Top / shirt / sweater", hint: "Sold alone: the model wears plain, quiet bottoms (or what you write in Styling) that don't look part of it." },
  { value: "bottom", label: "Jeans / trousers / skirt", hint: "A bottom sold alone: the model wears a plain, quiet top (or what you write in Styling)." },
  { value: "dress", label: "Dress / gown", hint: "One piece: the model wears just the dress." },
  { value: "set", label: "Co-ord set", hint: "Sold together: the model wears every part exactly as photographed. The top and the bottom alone are ticked below." },
  { value: "layer", label: "Jacket / layer", hint: "A jacket, shrug, cardigan or cape: worn over a plain top and trousers." },
];

/** One other colour of the piece on New piece: its name and a photo of it (uploaded). */
interface ColourRow {
  id: number;
  colour: string;
  url: string;
}
const CATEGORIES = ["dresses", "tops", "shirts", "t-shirts", "trousers", "jeans", "skirts", "shorts", "co-ords", "jumpsuits", "jackets", "cardigans", "shrugs", "other"];
const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
};

export function Studio({ me }: { me: Me }) {
  const list = useLoad<{ jobs: StudioJob[]; ready: StudioReady }>("/api/studio/jobs");
  const styles = useLoad<{ styles: Style[] }>("/api/styles");
  const [openId, setOpenId] = useState(() => window.location.hash.split("/")[1] || "");
  const canWrite = can(me, "catalog:write") || can(me, "studio:use");
  const canEditStyles = can(me, "catalog:write");
  const jobs = list.data?.jobs || [];
  const ready = list.data?.ready;
  const working = jobs.some((job) => job.status === "working");

  // Follow jobs while any part is still being made.
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(list.reload, 2500);
    return () => clearInterval(timer);
  }, [working, list.reload]);

  const open = jobs.find((job) => job._id === openId) || null;
  const choose = (id: string) => {
    setOpenId(id);
    history.replaceState(null, "", id ? `#studio/${id}` : "#studio");
  };

  return (
    <div className="page studio">
      <div className="detail-head">
        <h1>Photo studio</h1>
        <span className="muted small-text">A plain photo in; shop photos and the write-up out.</span>
      </div>
      <Notice>{list.error}</Notice>
      {ready && !ready.images && !ready.cutout && !ready.gemini && <Notice tone="warn">Photos are not connected: the photo services (Photoroom, Gemini) need their API keys on the server. Write-ups still work.</Notice>}
      {ready && !ready.copy && <Notice tone="warn">Write-ups are not connected: they need the Gemini (Google) or Claude (Anthropic) API key on the server. Photos still work.</Notice>}
      {(ready?.images === "stand-in" || ready?.copy === "stand-in") && <Notice tone="warn">Demo mode: a stand-in returns the photo unchanged and a template write-up. Connect Photoroom and Gemini for the real thing.</Notice>}

      <div className="studio-grid">
        <div className="studio-side">
          {canWrite && <NewPiece styles={styles.data?.styles || []} ready={ready} onStarted={(job) => (list.reload(), choose(job._id))} />}
          {canWrite && <SupplierImport ready={ready} onStarted={list.reload} />}
          {canWrite && <AddColours styles={styles.data?.styles || []} ready={ready} onStarted={list.reload} />}
          <section className="card">
            <h2>Recent</h2>
            {jobs.length === 0 && <p className="muted small-text">Nothing yet. Start with a photo of a piece.</p>}
            <ul className="studio-list">
              {jobs.map((job) => {
                const thumb = job.outputs.find((output) => output.kind === "white" && output.url)?.url || job.outputs.find((output) => output.kind === "model" && output.url)?.url || job.sources[0];
                return (
                  <li key={job._id}>
                    <button className={job._id === openId ? "on" : ""} onClick={() => choose(job._id)}>
                      <img src={thumb} alt="" />
                      <span>
                        <strong>{job.recolour ? `${job.recolour.fromCode} in ${job.draft?.colour || "a new colour"}` : job.copy?.name || "New piece"}</strong>
                        <span className="muted small-text">
                          {ago(job.createdAt)} · {job.status === "working" ? "making…" : job.draft?.state === "made" ? "draft piece made" : job.draft?.state === "failed" ? "draft not made" : job.appliedTo ? "applied" : "ready to check"}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
        <div className="studio-main">
          {open ? <JobView key={open._id} job={open} usdInr={ready?.usdInr || 88} styles={styles.data?.styles || []} canWrite={canWrite} canEditStyles={canEditStyles} onChanged={list.reload} /> : <div className="empty-card card muted">Upload a photo, or open a piece on the left.</div>}
        </div>
      </div>
    </div>
  );
}

/** Rupees per AI model photo by `engine`, with the services connected now. */
function shotPrice(ready: StudioReady | undefined, engine: Engine) {
  const prices = ready?.prices;
  if (!prices) return 0;
  if (engine === "photoroom") return prices.photoroom ?? 0;
  if (engine === "compare") return (prices.gemini ?? 0) + (prices.photoroom ?? 0);
  return prices.gemini ?? prices.photoroom ?? 0;
}

/** What a piece should cost in the studio, in rupees: one cut-out per photo, the model photos, the write-up. */
export function studioEstimate(ready: StudioReady | undefined, { photos, shots, engine }: { photos: number; shots: number; engine: Engine }) {
  const prices = ready?.prices;
  if (!prices) return 0;
  const basics = Math.max(1, Math.min(2, photos)) * (ready?.cutout ? prices.cutout : prices.photoroom ?? 0) + (ready?.cutout ? 0 : prices.photoroom ?? 0) + prices.copy;
  const models = engine === "compare" ? shotPrice(ready, "compare") : shots * shotPrice(ready, engine);
  return basics + models;
}

/**
 * Model photos for a piece from what it can sell for: about a quarter of one percent of price x pieces
 * goes on photos (Rs 799 x 2: none; Rs 1,499 x 4: two; Rs 2,499 x 8: four).
 */
export function suggestShots(ready: StudioReady | undefined, { price, pieces, photos, engine }: { price: number; pieces: number; photos: number; engine: Engine }) {
  const each = shotPrice(ready, engine === "compare" ? "gemini" : engine);
  if (!price || !pieces || !each) return null;
  const budget = price * pieces * 0.0025 - studioEstimate(ready, { photos, shots: 0, engine: "gemini" });
  return Math.max(0, Math.min(4, Math.floor(budget / each)));
}

type Engine = "gemini" | "photoroom" | "compare";
const rs = (value: number) => `₹${value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString("en-IN")}`;

/**
 * Crops a piece out of a photo (a supplier's collage, or the front and the back side by side): drag a box
 * over the piece. "Use, and cut another" keeps the photo open for the next piece (the back). The crop is
 * made at the photo's full size, so nothing is blurred more than it has to be.
 */
function CropDialog({ file, onDone, onCancel, onMore, heading, hint, moreLabel }: { file: File; onDone: (file: File) => void; onCancel: () => void; onMore?: (file: File) => void; heading?: string; hint?: string; moreLabel?: string }) {
  // The photo shown while cropping: a blob: address (the staff app's CSP allows blob: images for this).
  const [url, setUrl] = useState("");
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  const image = useRef<HTMLImageElement>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [failed, setFailed] = useState("");

  const point = (event: ReactPointerEvent) => {
    const rect = image.current!.getBoundingClientRect();
    return { x: Math.min(Math.max(event.clientX - rect.left, 0), rect.width), y: Math.min(Math.max(event.clientY - rect.top, 0), rect.height) };
  };
  const down = (event: ReactPointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = point(event);
    setBox({ ...start.current, w: 0, h: 0 });
  };
  const move = (event: ReactPointerEvent) => {
    if (!start.current) return;
    const now = point(event);
    setBox({ x: Math.min(start.current.x, now.x), y: Math.min(start.current.y, now.y), w: Math.abs(now.x - start.current.x), h: Math.abs(now.y - start.current.y) });
  };
  const up = () => (start.current = null);

  const [cut, setCut] = useState(0);
  async function use(whole: boolean, more = false) {
    const img = image.current!;
    const scale = img.naturalWidth / img.getBoundingClientRect().width;
    const area = whole || !box || box.w < 20 || box.h < 20 ? { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight } : { x: box.x * scale, y: box.y * scale, w: box.w * scale, h: box.h * scale };
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(area.w);
    canvas.height = Math.round(area.h);
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, area.x, area.y, area.w, area.h, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) return setFailed("Could not crop this photo; try another.");
    const piece = new File([blob], `crop-${cut + 1}.jpg`, { type: "image/jpeg" });
    if (more && onMore) {
      onMore(piece);
      setCut((value) => value + 1);
      setBox(null);
      return;
    }
    onDone(piece);
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <div className="dialog crop-dialog" role="dialog" aria-modal="true" aria-label="Crop the piece">
        <h2>{heading || (cut ? `Crop piece ${cut + 1}` : "Crop the piece")}</h2>
        <p className="muted small-text">
          {hint || (
            <>
              Drag a box around the piece. Leave out logos, text and other pieces. Front and back in one picture? Box the front, choose <b>Use, and cut another</b>, then box the back.
            </>
          )}
          {cut ? ` ${cut} cut so far.` : ""}
        </p>
        <div className="crop-area" onPointerDown={down} onPointerMove={move} onPointerUp={up}>
          {url && <img ref={image} src={url} alt="The photo to crop" draggable={false} />}
          {box && box.w > 0 && <div className="crop-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
        </div>
        <Notice>{failed}</Notice>
        <div className="row-actions">
          <button className="btn primary" onClick={() => use(false)} disabled={!box || box.w < 20 || box.h < 20}>
            {cut ? "Use this part, done" : "Use this part"}
          </button>
          {onMore && (
            <button className="btn" onClick={() => use(false, true)} disabled={!box || box.w < 20 || box.h < 20}>
              {moreLabel || "Use, and cut another"}
            </button>
          )}
          {!cut && (
            <button className="btn" onClick={() => use(true)}>
              Use the whole photo
            </button>
          )}
          <button className="btn" onClick={onCancel}>
            {cut ? "Done" : "Cancel"}
          </button>
        </div>
      </div>
    </div>
  );
}

function NewPiece({ styles, ready, onStarted }: { styles: Style[]; ready: StudioReady | undefined; onStarted: (job: StudioJob) => void }) {
  const [photos, setPhotos] = useState<string[]>([]);
  const [pieceType, setPieceType] = useState<PieceType | "">("");
  const [colours, setColours] = useState<ColourRow[]>([]);
  const nextColour = useRef(1);
  const [colourCrop, setColourCrop] = useState<{ file: File; id: number } | null>(null);
  const [colourBusy, setColourBusy] = useState(0);
  const [notes, setNotes] = useState("");
  const [styling, setStyling] = useState("");
  const [styleId, setStyleId] = useState("");
  const [extras, setExtras] = useState(DEFAULT_EXTRAS);
  const [price, setPrice] = useState("");
  const [pieces, setPieces] = useState("");
  const [engine, setEngine] = useState<Engine | "">("");
  const chosenEngine: Engine = engine || ready?.modelEngine || (ready?.gemini ? "gemini" : "photoroom");
  const shots = extras.model ? extras.modelCount : 0;
  const suggested = suggestShots(ready, { price: Number(price) || 0, pieces: Number(pieces) || 0, photos: photos.length, engine: chosenEngine });
  const productShots = (extras.separates ? 2 : 0) + (extras.detail ? 1 : 0) + (extras.piece ? 1 : 0);
  // Each other colour remakes the piece's whole-piece photos (model photos, the piece alone, a ghost; up to 6) by Gemini, plus its write-up.
  const colourPhotos = Math.min(6, shots + (extras.piece ? 1 : 0) + (extras.ghost ? 1 : 0));
  const namedColours = colours.filter((row) => row.url && row.colour.trim());
  const colourCost = namedColours.length * (colourPhotos * (ready?.prices?.gemini ?? 0) + (ready?.prices?.copy ?? 0));
  const estimate = studioEstimate(ready, { photos: photos.length || 1, shots, engine: chosenEngine }) + productShots * (ready?.prices?.gemini ?? 0) + colourCost;
  const limit = ready?.monthlyLimit || 0;
  const spent = ready?.spentThisMonth || 0;
  const pickStyle = (id: string) => {
    setStyleId(id);
    const style = styles.find((item) => item._id === id);
    if (style) {
      setPrice(String(style.pricePaise / 100));
      const onHand = style.sizes.reduce((sum, size) => sum + size.stock.reduce((total, row) => total + row.onHand, 0), 0);
      if (onHand) setPieces(String(onHand));
    }
  };
  const [uploading, setUploading] = useState(false);
  const { busy, error, run, setError } = useRun();
  const input = useRef<HTMLInputElement>(null);
  // From a supplier's catalogue photo: the piece is cropped out of the collage before upload.
  const [preorder, setPreorder] = useState(false);
  // Any photo can be cropped: the one being cropped (index = the photo it replaces; -1 = a new one).
  const [cropping, setCropping] = useState<{ file: File; index: number } | null>(null);
  // The photos as chosen (before shrinking), so a crop is cut from the full-size original.
  const originals = useRef(new Map<string, File>());

  async function add(files: File[] | FileList | null) {
    if (!files?.length) return;
    if (preorder) {
      setCropping({ file: files[0], index: -1 });
      if (input.current) input.current.value = "";
      return;
    }
    await upload([...files]);
  }

  async function upload(files: File[]) {
    setUploading(true);
    setError("");
    try {
      const urls: string[] = [];
      for (const file of files.slice(0, 4 - photos.length)) {
        const url = await uploadPhoto(file);
        originals.current.set(url, file);
        urls.push(url);
      }
      setPhotos((list) => [...list, ...urls].slice(0, 4));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  /** A cropped piece in place of photo `index`, or as a new photo. */
  async function placeCrop(file: File, index: number) {
    setUploading(true);
    setError("");
    try {
      const url = await uploadPhoto(file);
      originals.current.set(url, file);
      setPhotos((list) => (index >= 0 && index < list.length ? list.map((item, at) => (at === index ? url : item)) : [...list, url].slice(0, 4)));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setUploading(false);
    }
  }

  async function cropPhoto(index: number) {
    const url = photos[index];
    let file = originals.current.get(url);
    if (!file) {
      const blob = await fetch(url, { credentials: "same-origin" }).then((response) => (response.ok ? response.blob() : null)).catch(() => null);
      if (!blob) return setError("Could not open this photo to crop it.");
      file = new File([blob], "photo.jpg", { type: blob.type || "image/jpeg" });
    }
    setCropping({ file, index });
  }

  const choosePieceType = (value: PieceType) => {
    setPieceType(value);
    // A co-ord set: its top and its bottom each on their own too (Gemini), unless staff untick it.
    if (ready?.prices?.gemini != null) setExtras((now) => ({ ...now, separates: value === "set" }));
  };

  const changeColour = (id: number, change: Partial<ColourRow>) => setColours((list) => list.map((row) => (row.id === id ? { ...row, ...change } : row)));
  const colourFiles = useRef(new Map<number, File>());
  async function colourPhoto(id: number, file: File | undefined) {
    if (!file) return;
    setColourBusy((count) => count + 1);
    setError("");
    try {
      colourFiles.current.set(id, file);
      changeColour(id, { url: await uploadPhoto(file) });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setColourBusy((count) => count - 1);
    }
  }

  const start = () =>
    run(async () => {
      if (!pieceType) throw new Error("Choose what the piece is first (top, bottom, dress, co-ord set or jacket).");
      const unnamed = colours.find((row) => row.url && !row.colour.trim());
      if (unnamed) throw new Error("Type the name of each other colour (like black or navy), or remove it.");
      const body = {
        images: photos,
        notes: notes.trim(),
        extras: { model: shots > 0 || chosenEngine === "compare", modelCount: shots, modelEngine: chosenEngine, ghost: extras.ghost, separates: extras.separates, detail: extras.detail, piece: extras.piece },
        preorder,
        pieceType,
        styling: styling.trim(),
        colours: namedColours.map((row) => ({ colour: row.colour.trim(), image: row.url })),
        ...(styleId ? { styleId } : {}),
      };
      const { job } = await api<{ job: StudioJob }>("/api/studio/jobs", { method: "POST", body });
      setPhotos([]);
      setNotes("");
      setStyling("");
      setStyleId("");
      setExtras(DEFAULT_EXTRAS);
      setPrice("");
      setPieces("");
      setPreorder(false);
      setPieceType("");
      setColours([]);
      onStarted(job);
    });

  return (
    <section className="card">
      <h2>New piece</h2>
      <div className="field">
        <label>What is this piece?</label>
        <div className="chips" role="radiogroup" aria-label="What is this piece?">
          {PIECE_TYPES.map((type) => (
            <button key={type.value} type="button" role="radio" aria-checked={pieceType === type.value} className={`chip${pieceType === type.value ? " on" : ""}`} onClick={() => choosePieceType(type.value)}>
              {type.label}
            </button>
          ))}
        </div>
        <p className="muted small-text">{PIECE_TYPES.find((type) => type.value === pieceType)?.hint || "Choose one: the model photos and the write-up follow it."}</p>
      </div>
      <div className="field">
        <label htmlFor="studio-styling">Styling for the model photos (optional)</label>
        <input id="studio-styling" className="input" maxLength={300} value={styling} onChange={(event) => setStyling(event.target.value)} placeholder="e.g. blue straight jeans and white sneakers" />
        <p className="muted small-text">What she wears with this piece. Left empty, the shop&apos;s styling guide in Settings › Photo studio decides.</p>
      </div>
      <label className="check">
        <input type="checkbox" checked={preorder} onChange={(event) => setPreorder(event.target.checked)} disabled={Boolean(styleId)} /> From a supplier&apos;s photo (pre-order, before the pieces arrive)
      </label>
      {preorder && (
        <Notice tone="warn">
          Pick the supplier&apos;s photo and crop out the one piece. The style shows on the website as &quot;Coming soon &ndash; DM to reserve&quot; and cannot be bought until you receive its stock. Use it only with the supplier&apos;s OK, never for pieces with another brand&apos;s logo (Chanel, Gucci&hellip;), and reshoot the real piece when it comes.
        </Notice>
      )}
      {cropping && (
        <CropDialog
          file={cropping.file}
          onCancel={() => setCropping(null)}
          onDone={(file) => {
            const { index } = cropping;
            setCropping(null);
            void placeCrop(file, index);
          }}
          // The first cut replaces the photo; each further cut is added after it (the back, a detail).
          onMore={(file) => {
            const { index } = cropping;
            void placeCrop(file, index);
            setCropping({ ...cropping, index: -1 });
          }}
        />
      )}
      <div className="shots">
        {photos.map((url, index) => (
          <figure key={url}>
            <img src={url} alt="" />
            <figcaption className="muted small-text">{index === 0 ? "Front" : index === 1 ? "Back" : `Detail ${index - 1}`}</figcaption>
            <button className="btn small" onClick={() => setPhotos((list) => list.filter((item) => item !== url))} aria-label="Remove photo">
              ×
            </button>
            <button className="btn small crop-btn" onClick={() => void cropPhoto(index)} aria-label={`Crop the ${index === 0 ? "front" : index === 1 ? "back" : "detail"} photo`} title="Crop: cut the piece out, or the front and back out of one picture">
              Crop
            </button>
          </figure>
        ))}
        {photos.length < 4 && (
          <div className="shot-add shot-add-two">
            <span>{uploading ? "Uploading…" : photos.length === 0 ? "Front photo" : photos.length === 1 ? "Back photo" : "A detail"}</span>
            {!preorder && (
              <label className="btn small">
                <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => (void add(event.target.files ? [...event.target.files] : null), (event.target.value = ""))} />
                Take photo
              </label>
            )}
            <label className="btn small">
              <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple={!preorder} onChange={(event) => (void add(event.target.files ? [...event.target.files] : null), (event.target.value = ""))} />
              From gallery
            </label>
          </div>
        )}
      </div>
      {photos.length >= 2 && (
        <button type="button" className="btn small" onClick={() => setPhotos((list) => [list[1], list[0], ...list.slice(2)])}>
          Swap front and back
        </button>
      )}
      <p className="muted small-text">Two photos: the front, then the back (take them now, or pick both from the gallery at once). Plain light, the whole piece in frame; a hanger or a flat surface is fine. You get a clean white photo of each, the brand backdrop, and the model shots below.</p>
      <div className="field">
        <label htmlFor="studio-notes">Notes for the write-up</label>
        <textarea id="studio-notes" className="input" rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Fabric, lining, stretch, price, anything the photo can't show" maxLength={600} />
      </div>
      <div className="field">
        <label htmlFor="studio-style">For a style already in the catalogue (optional)</label>
        <select id="studio-style" className="input" value={styleId} onChange={(event) => pickStyle(event.target.value)}>
          <option value="">New piece</option>
          {styles.map((style) => (
            <option key={style._id} value={style._id}>
              {style.code} · {style.name}
            </option>
          ))}
        </select>
      </div>
      <div className="row wrap">
        <div className="field">
          <label htmlFor="studio-price">Price (₹)</label>
          <input id="studio-price" className="input" inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value.replace(/[^\d.]/g, ""))} placeholder="1499" />
        </div>
        <div className="field">
          <label htmlFor="studio-pieces">Pieces</label>
          <input id="studio-pieces" className="input" inputMode="numeric" value={pieces} onChange={(event) => setPieces(event.target.value.replace(/\D/g, ""))} placeholder="4" />
        </div>
      </div>
      <div className="row wrap">
        <label htmlFor="studio-shots">Model photos (AI)</label>
        <select id="studio-shots" className="input auto" value={shots} onChange={(event) => setExtras({ ...extras, model: Number(event.target.value) > 0, modelCount: Number(event.target.value) })} disabled={chosenEngine === "compare"}>
          {[0, 1, 2, 3, 4, 5, 6].map((count) => (
            <option key={count} value={count}>
              {count === 0 ? "None" : `${count} photo${count > 1 ? "s" : ""}`}
            </option>
          ))}
        </select>
        <select className="input auto" value={chosenEngine} onChange={(event) => setEngine(event.target.value as Engine)} aria-label="Who makes the model photos">
          {ready?.prices?.gemini != null && <option value="gemini">by Gemini ({rs(ready.prices.gemini)} each)</option>}
          {ready?.prices?.photoroom != null && <option value="photoroom">by Photoroom ({rs(ready.prices.photoroom)} each)</option>}
          {ready?.prices?.gemini != null && ready?.prices?.photoroom != null && <option value="compare">Compare: 1 of each</option>}
        </select>
        {suggested !== null && suggested !== shots && chosenEngine !== "compare" && (
          <button type="button" className="btn small" onClick={() => setExtras({ ...extras, model: suggested > 0, modelCount: suggested })}>
            Use suggested: {suggested}
          </button>
        )}
      </div>
      <p className="muted small-text">
        {suggested !== null ? `Suggested for ${rs(Number(price))} x ${pieces}: ${suggested} model photo${suggested === 1 ? "" : "s"}. ` : "Type the price and pieces for a suggestion. "}
        {shots > 1 && chosenEngine !== "compare" ? "Each in a different pose; with a back photo, the last shows the back. " : ""}
        This piece: about <strong>{rs(estimate)}</strong>.{" "}
        {limit > 0 ? `This month: ${rs(spent)} of ${rs(limit)}.` : `This month so far: ${rs(spent)}.`}
      </p>
      <label className="check">
        <input type="checkbox" checked={extras.ghost} onChange={(event) => setExtras({ ...extras, ghost: event.target.checked })} /> Also as a ghost mannequin (AI)
      </label>
      {ready?.prices?.gemini != null && (
        <>
          <label className="check">
            <input type="checkbox" checked={extras.separates} onChange={(event) => setExtras({ ...extras, separates: event.target.checked })} /> Co-ord set: the top and the bottom each on its own, no model ({rs(2 * ready.prices.gemini)})
          </label>
          <label className="check">
            <input type="checkbox" checked={extras.detail} onChange={(event) => setExtras({ ...extras, detail: event.target.checked })} /> Close-up of the design and fabric ({rs(ready.prices.gemini)})
          </label>
          <label className="check">
            <input type="checkbox" checked={extras.piece} onChange={(event) => setExtras({ ...extras, piece: event.target.checked })} /> The piece alone, no model, for the website&apos;s rail ({rs(ready.prices.gemini)})
          </label>
        </>
      )}
      {ready?.prices?.gemini != null && !styleId && (
        <div className="field">
          <label>Other colours of this piece (optional)</label>
          <p className="muted small-text">
            The same design in more colours? Add each: its name and a photo of it (one picture showing several colours is fine: crop the one). When you apply this piece, each colour gets its own photos made from this piece&apos;s model and piece-alone photos (same model and pose) and becomes a draft at this piece&apos;s price and sizes, shown on the website as colour choices.
          </p>
          {colourCrop && (
            <CropDialog
              file={colourCrop.file}
              heading="Crop this colour"
              hint="Drag a box round this colour of the piece only (nothing of the other colours)."
              onCancel={() => setColourCrop(null)}
              onDone={(file) => {
                const { id } = colourCrop;
                setColourCrop(null);
                void colourPhoto(id, file);
              }}
            />
          )}
          {colours.map((row) => (
            <div key={row.id} className="row wrap colour-row">
              {row.url ? <img className="colour-thumb" src={row.url} alt={`The ${row.colour || "new"} colour`} /> : <span className="colour-thumb empty" />}
              <input className="input auto" value={row.colour} onChange={(event) => changeColour(row.id, { colour: event.target.value.replace(/[^\p{L} -]/gu, "") })} placeholder="Colour, like black" maxLength={40} aria-label="Colour name" />
              <label className="btn small">
                <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => (void colourPhoto(row.id, event.target.files?.[0]), (event.target.value = ""))} />
                Take photo
              </label>
              <label className="btn small">
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => (void colourPhoto(row.id, event.target.files?.[0]), (event.target.value = ""))} />
                From gallery
              </label>
              {row.url && colourFiles.current.get(row.id) && (
                <button type="button" className="btn small" onClick={() => setColourCrop({ file: colourFiles.current.get(row.id)!, id: row.id })}>
                  Crop
                </button>
              )}
              <button type="button" className="btn small" onClick={() => setColours((list) => list.filter((item) => item.id !== row.id))} aria-label="Remove this colour">
                ×
              </button>
            </div>
          ))}
          {colours.length < 8 && (
            <button type="button" className="btn small" onClick={() => setColours((list) => [...list, { id: nextColour.current++, colour: "", url: "" }])}>
              + Add a colour
            </button>
          )}
          {namedColours.length > 0 && (
            <p className="muted small-text">
              {namedColours.length} colour{namedColours.length === 1 ? "" : "s"}: about {rs(colourCost)} ({colourPhotos} photo{colourPhotos === 1 ? "" : "s"} each{colourPhotos === 0 ? ": choose model photos or the piece alone, or none can be made" : ""}), included in the total above.
            </p>
          )}
        </div>
      )}
      <Notice>{error}</Notice>
      <button className="btn primary" onClick={start} disabled={busy || uploading || colourBusy > 0 || !photos.length || !pieceType}>
        Make photos and write-up
      </button>
    </section>
  );
}

/** One supplier picture in the bulk import: the picture, the parts cut from it (none = the whole picture). */
interface ImportItem {
  id: number;
  file: File;
  preview: string;
  cuts: File[];
  /** What the piece is (the model photos are dressed to suit); "set" also makes the top and bottom alone. */
  piece: PieceType | "";
  /** What the model wears with it ("" = the shop's styling guide). */
  styling: string;
  /** The colours this picture shows the design in ("" = one piece): each becomes its own piece. */
  colours: string;
  /** How many of its pieces were started (one per colour). */
  done: number;
  state: "" | "starting" | "started" | "failed";
  error: string;
}

/**
 * Many pieces at once from a supplier's catalogue pictures (unzip the WhatsApp export, choose them all).
 * Each picture becomes its own studio job with AI model photos and the write-up, and, when done, a draft
 * piece in the catalogue at a Rs 1 placeholder price; staff set the price, quantity, sizes and colour
 * there before it goes live. The supplier's picture itself is never put on the piece.
 */
function SupplierImport({ ready, onStarted }: { ready: StudioReady | undefined; onStarted: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ImportItem[]>([]);
  const [shots, setShots] = useState(2);
  const [detail, setDetail] = useState(false);
  // The piece on its own (no model): the website's rail hangs only that, never a model photo.
  const [alone, setAlone] = useState(true);
  const [sizes, setSizes] = useState("S, M, L, XL");
  const [preorder, setPreorder] = useState(false);
  const [cropping, setCropping] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const nextId = useRef(1);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => items.forEach((item) => URL.revokeObjectURL(item.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const gemini = ready?.prices?.gemini ?? null;
  const waiting = items.filter((item) => item.state !== "started");
  const each = gemini == null ? 0 : (shots + (detail ? 1 : 0)) * gemini + (ready?.prices?.copy ?? 0);
  const pieceCount = (item: ImportItem) => Math.max(1, colourList(item.colours).length) - item.done;
  const pieces = waiting.reduce((sum, item) => sum + pieceCount(item), 0);
  const total = waiting.reduce((sum, item) => sum + pieceCount(item) * (each + (gemini != null ? (item.piece === "set" ? 2 : alone ? 1 : 0) * gemini : 0)), 0);
  const limit = ready?.monthlyLimit || 0;
  const spent = ready?.spentThisMonth || 0;
  const sizeList = [...new Set(sizes.split(/[\s,]+/).map((size) => size.trim().toUpperCase()).filter(Boolean))];
  const badSize = sizeList.find((size) => !/^[A-Z0-9]{1,12}$/.test(size));

  async function add(files: FileList | null) {
    const chosen = [...(files || [])].filter((file) => ["image/jpeg", "image/png", "image/webp"].includes(file.type));
    if (input.current) input.current.value = "";
    if (!chosen.length) return;
    // Read each picture now: a phone's file picker can take back access to a picked file later, and
    // then the upload fails with no reply ("Failed to fetch"). A copy in memory is always there.
    const kept: File[] = [];
    let unreadable = 0;
    for (const file of chosen) {
      try {
        kept.push(new File([await file.arrayBuffer()], file.name, { type: file.type }));
      } catch {
        unreadable += 1;
      }
    }
    setError(unreadable ? `${unreadable} picture${unreadable > 1 ? "s" : ""} could not be read; choose ${unreadable > 1 ? "them" : "it"} again.` : "");
    setItems((list) => [...list, ...kept.map((file) => ({ id: nextId.current++, file, preview: URL.createObjectURL(file), cuts: [], piece: "" as PieceType | "", styling: "", colours: "", done: 0, state: "" as const, error: "" }))].slice(0, 100));
  }
  const change = (id: number, patch: Partial<ImportItem>) => setItems((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  const remove = (id: number) =>
    setItems((list) => {
      const gone = list.find((item) => item.id === id);
      if (gone) URL.revokeObjectURL(gone.preview);
      return list.filter((item) => item.id !== id);
    });

  async function startAll() {
    if (badSize) return setError(`"${badSize}" is not a size: use letters and digits, like S, M, XL, 32 or FREE.`);
    if (!sizeList.length) return setError("Give at least one size (FREE for free size).");
    const unknown = items.filter((item) => item.state !== "started" && !item.piece).length;
    if (unknown) return setError(`Choose what ${unknown === 1 ? "one picture's piece is" : `${unknown} pictures' pieces are`} (top, jeans or trousers, dress, co-ord set or jacket): the model is dressed to suit it.`);
    if (limit > 0 && spent + total > limit) return setError(`This would pass this month's studio limit (${rs(spent)} spent of ${rs(limit)}, these about ${rs(total)}). Fewer model photos, fewer pictures, or raise the limit in Settings.`);
    setError("");
    setRunning(true);
    try {
      for (const item of items) {
        if (item.state === "started") continue;
        change(item.id, { state: "starting", error: "" });
        try {
          const images: string[] = [];
          for (const file of (item.cuts.length ? item.cuts : [item.file]).slice(0, 2)) images.push(await uploadPhoto(file));
          // Several colours of one design: one piece each, sharing a design code so the website shows
          // them as colour choices of one piece.
          const colours = colourList(item.colours);
          const design = colours.length > 1 ? `SUP-${Date.now().toString(36).toUpperCase()}${item.id}`.slice(0, 24) : "";
          let done = item.done;
          for (const colour of (colours.length ? colours : [""]).slice(item.done)) {
            const notes = colour
              ? `This is the ${colour} one of this design; the picture may show it in other colours too.`
              : item.cuts.length
                ? ""
                : "This is a supplier's catalogue collage that may show the same design several times and in several colours: use the main, largest piece only, in its colour.";
            await api<{ job: StudioJob }>("/api/studio/jobs", {
              method: "POST",
              body: { images, notes, preorder, plain: false, pieceType: item.piece, styling: item.styling.trim(), extras: { model: shots > 0, modelCount: shots, modelEngine: "gemini", ghost: false, separates: item.piece === "set", detail, piece: alone && item.piece !== "set" }, draft: { sizes: sizeList, colour, design } },
            });
            done += 1;
            change(item.id, { done });
          }
          change(item.id, { state: "started" });
        } catch (failure) {
          change(item.id, { state: "failed", error: failure instanceof Error ? failure.message : String(failure) });
          // The monthly limit stops the rest too.
          if (failure instanceof Error && /limit/i.test(failure.message)) break;
        }
      }
    } finally {
      setRunning(false);
      onStarted();
    }
  }

  if (!open) {
    return (
      <section className="card">
        <h2>Many pieces from supplier pictures</h2>
        <p className="muted small-text">Unzip the supplier&apos;s catalogue, choose all the pictures: each becomes a draft piece with AI model photos, the write-up and the Instagram caption. Set the price, quantity, sizes and colour later in Catalogue.</p>
        <button className="btn" onClick={() => setOpen(true)} disabled={gemini == null}>
          {gemini == null ? "Needs Gemini connected" : "Start a bulk import"}
        </button>
      </section>
    );
  }

  const cropItem = items.find((item) => item.id === cropping);
  return (
    <section className="card supplier-import">
      <div className="detail-head">
        <h2>Many pieces from supplier pictures</h2>
        <button className="btn small" onClick={() => setOpen(false)} disabled={running}>
          Close
        </button>
      </div>
      <Notice tone="warn">Use only pictures the supplier allows you to use, never pieces with another brand&apos;s logo (Chanel, Gucci&hellip;). The AI photos are made from the picture: check each matches the real piece before putting it live.</Notice>
      {cropItem && (
        <CropDialog
          file={cropItem.file}
          onCancel={() => setCropping(null)}
          onDone={(file) => {
            change(cropItem.id, { cuts: [...cropItem.cuts.slice(0, 1), file].slice(-2), state: cropItem.state === "failed" ? "" : cropItem.state });
            setCropping(null);
          }}
          // The first cut is the front, the next the back.
          onMore={(file) => {
            setItems((list) => list.map((item) => (item.id === cropItem.id ? { ...item, cuts: [...item.cuts, file].slice(0, 2) } : item)));
          }}
        />
      )}
      <ul className="import-rows">
        {items.map((item) => {
          const locked = item.state === "started" || running || item.done > 0;
          return (
            <li key={item.id} className={item.state === "started" ? "off" : ""}>
              <img src={item.cuts.length ? cutPreview(item) : item.preview} alt="" />
              <div className="import-row-body">
                <input
                  className="input"
                  value={item.colours}
                  onChange={(event) => change(item.id, { colours: event.target.value })}
                  placeholder="Colours, if several: white, grey, black"
                  aria-label="The colours this picture shows the piece in"
                  disabled={locked}
                />
                <div className="row wrap import-piece">
                  <select className="input auto" value={item.piece} onChange={(event) => change(item.id, { piece: event.target.value as PieceType | "", state: item.state === "failed" ? "" : item.state })} aria-label="What this piece is" disabled={locked}>
                    <option value="">What is it?</option>
                    {PIECE_TYPES.map((type) => (
                      <option key={type.value} value={type.value}>
                        {type.label}
                      </option>
                    ))}
                  </select>
                  <input className="input" value={item.styling} maxLength={300} onChange={(event) => change(item.id, { styling: event.target.value })} placeholder="Styling (optional): blue jeans, white sneakers" aria-label="What the model wears with it" disabled={locked} />
                </div>
                <span className="muted small-text">
                  {item.state === "started" ? `Started: ${Math.max(1, colourList(item.colours).length)} piece${colourList(item.colours).length > 1 ? "s" : ""}` : item.state === "starting" ? "Starting…" : item.state === "failed" ? `Failed: ${item.error}` : `${Math.max(1, colourList(item.colours).length)} piece${colourList(item.colours).length > 1 ? "s" : ""}`}
                  {item.cuts.length ? ` · ${item.cuts.length} cut${item.cuts.length > 1 ? "s" : ""}` : " · whole picture"}
                </span>
              </div>
              {!locked && (
                <div className="import-row-actions">
                  <button className="btn small" onClick={() => (change(item.id, { cuts: [] }), setCropping(item.id))} title="Box the one piece (front; then 'Use, and cut another' for the back)">
                    Crop
                  </button>
                  <button className="btn small" onClick={() => remove(item.id)} aria-label="Leave this picture out">
                    ×
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {items.some((item) => item.state !== "started") && (
        <div className="field">
          <label>Set every picture to</label>
          <div className="chips">
            {PIECE_TYPES.map((type) => (
              <button key={type.value} type="button" className="chip" disabled={running} onClick={() => setItems((list) => list.map((item) => (item.state === "started" || item.done > 0 ? item : { ...item, piece: type.value })))}>
                {type.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <label className="shot-add import-add">
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(event) => void add(event.target.files)} />
        <span>{items.length ? "+ More pictures" : "+ Choose the pictures"}</span>
      </label>
      <p className="muted small-text">
        <b>Colours</b>: the same piece in several colours in one picture? Type them (white, grey, black): each colour becomes its own piece, shown on the website as colour choices of one design. <b>Crop</b> the one piece if the picture mixes different designs. <b>What is it</b>: the model is dressed to suit (a co-ord set also gets its top and bottom on their own). <b>Styling</b>: what she wears with it; empty, the shop&apos;s styling guide decides. × leaves a picture out.
      </p>
      <div className="row wrap">
        <div className="field">
          <label htmlFor="import-shots">Model photos each</label>
          <select id="import-shots" className="input auto" value={shots} onChange={(event) => setShots(Number(event.target.value))}>
            {[1, 2, 3, 4].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="import-sizes">Sizes (change later)</label>
          <input id="import-sizes" className="input" value={sizes} onChange={(event) => setSizes(event.target.value)} placeholder="S, M, L, XL or FREE" />
          <div className="chips">
            {[["Free size", "FREE"], ["S-XL", "S, M, L, XL"], ["XS-XL", "XS, S, M, L, XL"], ["S-XXL", "S, M, L, XL, XXL"]].map(([label, list]) => (
              <button type="button" key={label} className={`chip${sizes === list ? " on" : ""}`} onClick={() => setSizes(list)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <label className="check">
        <input type="checkbox" checked={alone} onChange={(event) => setAlone(event.target.checked)} /> The piece alone, no model (the website&apos;s rail hangs only this; sets get their top and bottom instead)
      </label>
      <label className="check">
        <input type="checkbox" checked={detail} onChange={(event) => setDetail(event.target.checked)} /> Also a close-up of the design and fabric
      </label>
      <label className="check">
        <input type="checkbox" checked={preorder} onChange={(event) => setPreorder(event.target.checked)} /> The pieces are not in the shop yet (pre-order: &quot;Coming soon&quot; on the website)
      </label>
      <p className="muted small-text">
        {waiting.length} picture{waiting.length === 1 ? "" : "s"}, {pieces} piece{pieces === 1 ? "" : "s"}: about <strong>{rs(total)}</strong> ({rs(each)} a piece{items.some((item) => item.piece === "set") ? ", sets more" : ""}). {limit > 0 ? `This month: ${rs(spent)} of ${rs(limit)}.` : `This month so far: ${rs(spent)}.`} Pieces appear in Catalogue as drafts as they finish.
      </p>
      <Notice>{error}</Notice>
      <button className="btn primary" onClick={() => void startAll()} disabled={running || !waiting.length}>
        {running ? `Starting… ${items.filter((item) => item.state === "started").length} of ${items.length} pictures` : `Make ${pieces} draft piece${pieces === 1 ? "" : "s"}`}
      </button>
      {items.some((item) => item.state === "failed") && <Notice>{items.filter((item) => item.state === "failed").map((item) => item.error).filter((value, index, all) => all.indexOf(value) === index).join(" ")}</Notice>}
    </section>
  );
}

interface ColourBox {
  id: number;
  file: File;
  preview: string;
  colour: string;
  make: boolean;
}

/**
 * New colours of a piece (live, or a draft made in the studio or uploaded in the catalogue): the supplier's
 * picture shows the same design in several colours on hangers. Staff box each colour and name it; for each
 * ticked colour the AI recolours the
 * piece's own photos (same model, pose and light) to match the box, the colour check compares each new
 * photo with the box, and a draft piece is made at that piece's price and sizes in the same design
 * group (the website shows them as colour choices). Staff add stock and put each colour live.
 */
function AddColours({ styles, ready, onStarted }: { styles: Style[]; ready: StudioReady | undefined; onStarted: () => void }) {
  const [open, setOpen] = useState(false);
  const [styleId, setStyleId] = useState("");
  const [options, setOptions] = useState<{ style: { code: string; name: string; colour: string; pricePaise: number; sizes: string[] }; photos: { url: string; kind: string; part: string; model: boolean; suggested: boolean }[] } | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [picture, setPicture] = useState<File | null>(null);
  const [boxes, setBoxes] = useState<ColourBox[]>([]);
  const [cropping, setCropping] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [started, setStarted] = useState("");
  const nextId = useRef(1);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => boxes.forEach((box) => URL.revokeObjectURL(box.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Live pieces first, then drafts: a new design can get its colours before any of them goes live.
  const live = useMemo(
    () => styles.filter((style) => (style.status === "live" || style.status === "draft") && style.images.length).sort((a, b) => (a.status === b.status ? a.code.localeCompare(b.code) : a.status === "live" ? -1 : 1)),
    [styles],
  );
  const gemini = ready?.prices?.gemini ?? null;
  const chosen = boxes.filter((box) => box.make);
  const each = gemini == null ? 0 : photos.length * gemini + (ready?.prices?.copy ?? 0);
  const total = each * chosen.length;
  const limit = ready?.monthlyLimit || 0;
  const spent = ready?.spentThisMonth || 0;

  async function pickStyle(id: string) {
    setStyleId(id);
    setOptions(null);
    setPhotos([]);
    setError("");
    if (!id) return;
    try {
      const found = await api<NonNullable<typeof options>>(`/api/studio/colours/${id}`);
      setOptions(found);
      const suggested = found.photos.filter((photo) => photo.suggested).map((photo) => photo.url);
      setPhotos((suggested.length ? suggested : found.photos.map((photo) => photo.url)).slice(0, 6));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function choosePicture(files: FileList | null) {
    const file = files?.[0];
    if (input.current) input.current.value = "";
    if (!file) return;
    try {
      // A copy in memory: a phone's file picker can take back access to a picked file later.
      setPicture(new File([await file.arrayBuffer()], file.name, { type: file.type }));
      setCropping(true);
    } catch {
      setError("The picture could not be read; choose it again.");
    }
  }

  const addBox = (file: File) => setBoxes((list) => [...list, { id: nextId.current++, file, preview: URL.createObjectURL(file), colour: "", make: true }].slice(0, 8));
  const change = (id: number, patch: Partial<ColourBox>) => setBoxes((list) => list.map((box) => (box.id === id ? { ...box, ...patch } : box)));
  const remove = (id: number) =>
    setBoxes((list) => {
      const gone = list.find((box) => box.id === id);
      if (gone) URL.revokeObjectURL(gone.preview);
      return list.filter((box) => box.id !== id);
    });
  const togglePhoto = (url: string) => setPhotos((list) => (list.includes(url) ? list.filter((item) => item !== url) : [...list, url].slice(0, 6)));

  async function start() {
    if (!styleId || !options) return setError("Choose the piece first.");
    if (!photos.length) return setError("Tick at least one of the piece's photos to make in the new colours.");
    if (!chosen.length) return setError("Box at least one colour in the supplier's picture and tick it.");
    const unnamed = chosen.find((box) => !/^[\p{L} -]{2,40}$/u.test(box.colour.trim()));
    if (unnamed) return setError("Name each ticked colour in words (black, camel, dark brown).");
    if (chosen.some((box) => box.colour.trim().toLowerCase() === options.style.colour.toLowerCase())) return setError(`${options.style.code} is already ${options.style.colour}: untick that colour.`);
    if (limit > 0 && spent + total > limit) return setError(`This would pass this month's studio limit (${rs(spent)} spent of ${rs(limit)}, these about ${rs(total)}). Fewer photos or colours, or raise the limit in Settings.`);
    setError("");
    setRunning(true);
    try {
      const colours = [];
      for (const box of chosen) colours.push({ colour: box.colour.trim().toLowerCase(), image: await uploadPhoto(box.file) });
      const result = await api<{ jobs: StudioJob[] }>("/api/studio/colours", { method: "POST", body: { styleId, colours, photos } });
      setStarted(`${result.jobs.length} colour${result.jobs.length === 1 ? "" : "s"} of ${options.style.code} started: they appear under Recent, and as drafts in Catalogue when done.`);
      setBoxes((list) => list.filter((box) => !box.make));
      onStarted();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setRunning(false);
    }
  }

  if (!open) {
    return (
      <section className="card">
        <h2>Add colours to a piece</h2>
        <p className="muted small-text">The supplier&apos;s picture shows a piece in more colours? Box each colour: the AI makes the piece&apos;s own photos in that colour (same model, pose and light), checks the colour, and makes a draft of each. A brand-new design: make or upload the first colour as a draft (New piece here, or Catalogue), set its price and sizes, then add the other colours to it.</p>
        <button className="btn" onClick={() => setOpen(true)} disabled={gemini == null}>
          {gemini == null ? "Needs Gemini connected" : "Add colours"}
        </button>
      </section>
    );
  }

  return (
    <section className="card add-colours">
      <div className="detail-head">
        <h2>Add colours to a piece</h2>
        <button className="btn small" onClick={() => setOpen(false)} disabled={running}>
          Close
        </button>
      </div>
      {cropping && picture && (
        <CropDialog
          file={picture}
          heading={`Box colour ${boxes.length + 1}`}
          hint="Drag a box round one colour of the piece on its hanger (the whole set of that colour, nothing of the next one). Then Box the next colour, until all are done."
          moreLabel="Box the next colour"
          onCancel={() => setCropping(false)}
          onMore={addBox}
          onDone={(file) => {
            addBox(file);
            setCropping(false);
          }}
        />
      )}
      <div className="field">
        <label htmlFor="colours-style">1. The piece (live, or a draft)</label>
        <select id="colours-style" className="input" value={styleId} onChange={(event) => void pickStyle(event.target.value)} disabled={running}>
          <option value="">Choose…</option>
          {live.map((style) => (
            <option key={style._id} value={style._id}>
              {style.code} · {style.name}
              {style.attributes?.colour ? ` (${style.attributes.colour})` : ""}
              {style.status === "draft" ? " · draft" : ""}
            </option>
          ))}
        </select>
      </div>
      {options && options.style.pricePaise <= 100 && (
        <div className="notice warn">
          {options.style.code} has no real price yet ({rs(options.style.pricePaise / 100)}). Every colour copies its price and sizes, so set them in <a href="#catalogue">Catalogue</a> first, then come back.
        </div>
      )}
      {options && (
        <>
          <p className="muted small-text">
            2. Its photos to make in each new colour ({photos.length} ticked): {options.photos.some((photo) => photo.suggested) ? "its model photos and the piece alone are ticked." : "photos added by hand: tick the ones to recolour."}
          </p>
          <div className="colour-photos">
            {options.photos.map((photo) => (
              <label key={photo.url} className={photos.includes(photo.url) ? "on" : ""}>
                <img src={photo.url} alt="" />
                <span className="check">
                  <input type="checkbox" checked={photos.includes(photo.url)} onChange={() => togglePhoto(photo.url)} disabled={running} /> {photo.model ? "Model" : photo.kind === "product" || photo.kind === "ghost" ? "Alone" : "Photo"}
                </span>
              </label>
            ))}
          </div>
          <p className="muted small-text">3. The supplier&apos;s picture of the colours, and a box round each colour.</p>
          <ul className="import-rows">
            {boxes.map((box) => (
              <li key={box.id} className={box.make ? "" : "off"}>
                <img src={box.preview} alt="" />
                <div className="import-row-body">
                  <input className="input" value={box.colour} onChange={(event) => change(box.id, { colour: event.target.value })} placeholder="Colour: black, camel, dark brown" aria-label="This box's colour" disabled={running} />
                </div>
                <div className="import-row-actions">
                  <label className="check">
                    <input type="checkbox" checked={box.make} onChange={(event) => change(box.id, { make: event.target.checked })} disabled={running} /> Make
                  </label>
                  <button className="btn small" onClick={() => remove(box.id)} aria-label="Leave this colour out" disabled={running}>
                    ×
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="row wrap">
            <label className="shot-add import-add">
              <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => void choosePicture(event.target.files)} />
              <span>{picture ? "+ Another picture" : "+ Choose the supplier's picture"}</span>
            </label>
            {picture && (
              <button className="btn small" onClick={() => setCropping(true)} disabled={running}>
                Box more colours
              </button>
            )}
          </div>
          <p className="muted small-text">
            {chosen.length} colour{chosen.length === 1 ? "" : "s"} × {photos.length} photo{photos.length === 1 ? "" : "s"}: about <strong>{rs(total)}</strong> ({rs(each)} a colour). {limit > 0 ? `This month: ${rs(spent)} of ${rs(limit)}.` : `This month so far: ${rs(spent)}.`} Each becomes a draft at {rs(options.style.pricePaise / 100)}, sizes {options.style.sizes.join(", ") || "FREE"}, beside {options.style.code} on the website once live. Check each photo&apos;s colour against its box before you use it.
          </p>
        </>
      )}
      <Notice>{error}</Notice>
      {started && <Notice tone="">{started}</Notice>}
      <button className="btn primary" onClick={() => void start()} disabled={running || !options || !chosen.length}>
        {running ? "Starting…" : `Make ${chosen.length || ""} colour${chosen.length === 1 ? "" : "s"}`.replace("  ", " ")}
      </button>
    </section>
  );
}

/** "white, grey / Black" -> ["white", "grey", "black"]. */
const colourList = (text: string) => [...new Set(text.split(/[,/;]+/).map((colour) => colour.trim().toLowerCase()).filter(Boolean))].slice(0, 8);

// A thumbnail of a picture's first cut, made once per file.
const cutUrls = new WeakMap<File, string>();
function cutPreview(item: ImportItem) {
  const file = item.cuts[0];
  if (!cutUrls.has(file)) cutUrls.set(file, URL.createObjectURL(file));
  return cutUrls.get(file)!;
}

interface Draft {
  name: string;
  category: string;
  outfitPart: string;
  colour: string;
  fabric: string;
  pattern: string;
  fit: string;
  neckline: string;
  sleeve: string;
  occasion: string;
  description: string;
  highlights: string;
  caption: string;
  hashtags: string;
  altText: string;
}

function draftFrom(copy: StudioCopy | null, style?: Style): Draft {
  return {
    name: copy?.name || style?.name || "",
    category: copy?.category && copy.category !== "other" ? copy.category : style?.category || "dresses",
    outfitPart: copy?.outfitPart && copy.outfitPart !== "other" ? copy.outfitPart : style?.outfitPart || "",
    colour: copy?.colour || style?.attributes?.colour || "",
    fabric: style?.attributes?.fabric || copy?.fabricLooksLike || "",
    pattern: copy?.pattern || style?.attributes?.pattern || "",
    fit: copy?.fit || style?.attributes?.fit || "",
    neckline: copy?.neckline || style?.attributes?.neckline || "",
    sleeve: copy?.sleeve || style?.attributes?.sleeve || "",
    occasion: (copy?.occasion?.length ? copy.occasion : style?.attributes?.occasion || []).join(", "),
    description: copy?.websiteDescription || style?.description || "",
    highlights: (copy?.highlights || []).join("\n"),
    caption: copy?.instagramCaption || "",
    hashtags: (copy?.hashtags || []).map((tag) => `#${tag}`).join(" "),
    altText: copy?.altText || "",
  };
}

function JobView({ job, styles, canWrite, canEditStyles, onChanged, usdInr }: { job: StudioJob; styles: Style[]; canWrite: boolean; canEditStyles: boolean; onChanged: () => void; usdInr: number }) {
  const linked = styles.find((style) => style._id === job.styleId);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(job.copy, linked));
  const [seenCopy, setSeenCopy] = useState(Boolean(job.copy));
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState<"existing" | "new">((job.appliedTo || job.styleId) && canEditStyles ? "existing" : "new");
  const [styleId, setStyleId] = useState(job.appliedTo || job.styleId || "");
  const [fresh, setFresh] = useState({ code: "", sizes: "S M L", price: "" });
  const [checked, setChecked] = useState(false);
  const [done, setDone] = useState("");
  const [copied, setCopied] = useState("");
  const { busy, error, run } = useRun();

  // The write-up arrives after the job opened: fill the form once.
  useEffect(() => {
    if (job.copy && !seenCopy) {
      setDraft(draftFrom(job.copy, linked));
      setSeenCopy(true);
    }
  }, [job.copy, seenCopy, linked]);

  // Every photo is picked as it is made (model shots first, they lead on the website and Instagram)
  // until staff change the picks themselves.
  const [touched, setTouched] = useState(false);
  const madeUrls = useMemo(
    () => [...job.outputs].filter((output) => output.status === "done").sort((a, b) => Number(b.kind === "model") - Number(a.kind === "model")).map((output) => output.url),
    [job.outputs],
  );
  useEffect(() => {
    if (!touched) setPicked(madeUrls);
  }, [madeUrls, touched]);

  const set = (key: keyof Draft) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setDraft({ ...draft, [key]: event.target.value });
  const toggle = (url: string) => {
    setTouched(true);
    setPicked((list) => (list.includes(url) ? list.filter((item) => item !== url) : [...list, url]));
  };
  const toCheck = job.copy?.toCheck || [];
  const canRetry = job.outputs.some((output) => output.status === "failed" || output.status === "skipped") || job.copyStatus === "failed" || job.copyStatus === "skipped" || (job.draft?.state === "failed" && !job.appliedTo);
  const tags = draft.hashtags.split(/[\s,]+/).map((tag) => tag.replace(/^#/, "").trim()).filter(Boolean);

  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(`${label} copied.`);
    } catch {
      setCopied("Copy did not work here: select the text and copy it.");
    }
  }

  const retry = () => run(async () => (await api(`/api/studio/jobs/${job._id}/retry`, { method: "POST", body: {} }), onChanged()));
  // The website's rail hangs only a photo of the piece alone: a piece with only model photos is left off.
  const hasAlone = job.outputs.some((output) => output.status !== "failed" && (output.kind === "ghost" || output.kind === "white" || (output.kind === "product" && output.part !== "detail")));
  const makeAlone = () => run(async () => (await api(`/api/studio/jobs/${job._id}/piece`, { method: "POST", body: {} }), onChanged()));

  const apply = () =>
    run(async () => {
      if (toCheck.length && !checked) throw new Error("Tick that you checked the points above first.");
      const price = Number(fresh.price.replace(/[, ]/g, ""));
      if (target === "new" && !(price > 0)) throw new Error("Give the new style's selling price in rupees.");
      const body = {
        ...(target === "existing" ? { styleId } : { newStyle: { code: fresh.code.trim().toUpperCase(), sizes: fresh.sizes.split(/[\s,]+/).filter(Boolean), price } }),
        images: picked,
        name: draft.name.trim() || undefined,
        category: draft.category,
        description: draft.description.trim(),
        outfitPart: draft.outfitPart,
        highlights: draft.highlights.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 6),
        altText: draft.altText.trim(),
        instagramCaption: draft.caption.trim(),
        hashtags: tags.slice(0, 30),
        attributes: { colour: draft.colour.trim(), fabric: draft.fabric.trim(), pattern: draft.pattern.trim(), fit: draft.fit.trim(), neckline: draft.neckline.trim(), sleeve: draft.sleeve.trim(), occasion: draft.occasion.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 6) },
      };
      const result = await api<{ style: { code: string; status: string }; colours?: { started: number; error: string } }>(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body });
      const colourNote = result.colours?.started
        ? ` Its ${result.colours.started} other colour${result.colours.started === 1 ? " is" : "s are"} being made: each becomes a draft piece in its design group (see the jobs list).`
        : result.colours?.error
          ? ` The other colours were not started: ${result.colours.error}`
          : "";
      setDone(`Applied to ${result.style.code}${result.style.status === "draft" ? " (a draft: add stock and put it live in the catalogue)" : ""}.${colourNote}`);
      onChanged();
    });

  const jobCost = job.outputs.reduce((sum, output) => sum + (output.costUsd || 0), 0) + (job.copyCostUsd || 0);
  const photos = [
    ...job.sources.map((url, index) => ({ key: url, url, label: job.recolour ? "The supplier's box (the colour to match)" : index === 0 ? "Your photo" : `Your photo ${index + 1}`, status: "done" as const, generated: false, error: "", check: null as ColourCheck | null, remakable: false })),
    ...job.outputs.map((output) => ({ key: output.key || output.kind, url: output.url, label: output.label || KIND_LABEL[output.kind], status: output.status, generated: output.generated, error: output.error, check: output.colourCheck || null, remakable: Boolean(job.recolour && output.ref) })),
  ];
  const remake = (key: string) => run(async () => (await api(`/api/studio/jobs/${job._id}/remake`, { method: "POST", body: { key } }), onChanged()));

  return (
    <div className="studio-job">
      {job.recolour && job.draft?.state === "made" && (
        <Notice tone="warn">
          New colour of {job.recolour.fromCode}: a draft piece{styles.find((style) => style._id === job.draft?.styleId) ? ` (${styles.find((style) => style._id === job.draft?.styleId)!.code} · ${styles.find((style) => style._id === job.draft?.styleId)!.name})` : ""} at its piece&apos;s price and sizes, in its design group. Check each photo&apos;s colour against the supplier&apos;s box (first), make again any that is off, then in <a href="#catalogue">Catalogue</a> add the stock and put it live.
        </Notice>
      )}
      {job.recolour && job.status === "working" && <Notice tone="">Making {job.recolour.fromCode}&apos;s photos in {job.draft?.colour || "the new colour"}; the draft piece is made when they are done.</Notice>}
      {!job.recolour && job.draft?.state === "made" && (
        <Notice tone="warn">
          From the bulk import: this made a draft piece{job.copy?.name ? ` (${job.copy.name})` : ""} at a ₹1 placeholder price. In <a href="#catalogue">Catalogue</a>, set its selling price, quantity, sizes and colour, check the AI photos match the real piece, then put it live.
        </Notice>
      )}
      {job.draft?.state === "failed" && <Notice>The draft piece was not made: {job.draft.error} Try again, or make it from the photos below.</Notice>}
      {job.outputs.length === 0 && linked && (
        <Notice tone="">
          Write-up only, from {linked.code}&apos;s own photos. Applying it keeps the style&apos;s photos as they are (tick one only to make it the main photo).
        </Notice>
      )}
      {job.preorder && (
        <Notice tone="warn">
          Pre-order from a supplier&apos;s photo: the style it makes shows &quot;Coming soon &ndash; DM to reserve&quot; on the website and cannot be bought until its stock is received. Check the AI photos match what the supplier will send.
        </Notice>
      )}
      <section className="card">
        <div className="detail-head">
          <h2>Photos</h2>
          <span className="muted small-text">Tick the ones to use, in order: the first ticked is the main photo.{jobCost > 0 ? ` Cost so far: ${rs(jobCost * usdInr)}.` : ""}</span>
          {canWrite && canRetry && job.status === "ready" && (
            <button className="btn small" onClick={retry} disabled={busy}>
              Try failed parts again
            </button>
          )}
          {canWrite && !hasAlone && job.status === "ready" && (
            <button className="btn small" onClick={makeAlone} disabled={busy} title="One Gemini photo of the piece on an invisible mannequin, no model. The website's rail hangs only this kind of photo.">
              Make the piece alone (for the rail)
            </button>
          )}
        </div>
        <div className="studio-photos">
          {photos.map((photo) => {
            const order = picked.indexOf(photo.url);
            return (
              <figure key={photo.key} className={order >= 0 ? "on" : ""}>
                <div className="frame">
                  {photo.status === "done" && photo.url ? <img src={photo.url} alt={photo.label} /> : <div className={`placeholder ${photo.status}`}>{photo.status === "queued" ? "Making…" : photo.status === "skipped" ? "Not connected" : "Failed"}</div>}
                  {order >= 0 && <span className="order">{order + 1}</span>}
                </div>
                <figcaption>
                  <strong>{photo.label}</strong>
                  {photo.generated && photo.status === "done" && <span className="badge warn">AI: check it matches the real piece</span>}
                  {photo.check && photo.status === "done" && (
                    <span className={`colour-check ${photo.check.verdict}`} title={`Colour distance ${photo.check.deltaE}${photo.check.accentDeltaE != null ? `, stripes/trims ${photo.check.accentDeltaE}` : ""} (about 2 is just visible)`}>
                      <img src={job.sources[0]} alt="The supplier's box" />
                      <i style={{ background: photo.check.swatch }} aria-label="Box colour" />
                      <i style={{ background: photo.check.found }} aria-label="Colour in this photo" />
                      {photo.check.verdict === "close" ? "Colour matches" : photo.check.verdict === "check" ? "Check the colour" : "Colour looks off"}
                    </span>
                  )}
                  {photo.error && photo.status !== "done" && <span className="muted small-text">{photo.error}</span>}
                  {photo.status === "done" && photo.url && (
                    <a className="small-text" href={photo.url} download={`${(job.copy?.name || "piece").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${String(photo.key).replace(/[^a-z0-9-]+/gi, "").slice(-24) || "photo"}.${photo.url.split(".").pop()}`}>
                      Download full size
                    </a>
                  )}
                  {photo.remakable && canWrite && (photo.status === "done" || photo.status === "failed") && (
                    <button className="btn small" onClick={() => remake(String(photo.key))} disabled={busy} title="Gemini makes this photo again (about one photo's cost); the new one replaces it, also on the draft piece">
                      Make again
                    </button>
                  )}
                  {photo.status === "done" && photo.url && canWrite && (
                    <label className="check">
                      <input type="checkbox" checked={order >= 0} onChange={() => toggle(photo.url)} /> Use
                    </label>
                  )}
                </figcaption>
              </figure>
            );
          })}
        </div>
      </section>

      <section className="card">
        <div className="detail-head">
          <h2>Write-up</h2>
          <span className="muted small-text">{job.copyStatus === "queued" ? "Writing…" : job.copy ? `Written by ${job.copy.writtenBy}. Edit anything.` : ""}</span>
        </div>
        {job.copyStatus === "failed" && <Notice>{job.copyError}</Notice>}
        {job.copyStatus === "skipped" && <Notice tone="warn">{job.copyError}. Fill it in by hand, or connect Gemini or Claude and try again.</Notice>}
        {toCheck.length > 0 && (
          <div className="notice warn" role="status">
            <strong>Check before it goes out:</strong>
            <ul>
              {toCheck.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <label className="check">
              <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} /> I checked these and fixed the words below
            </label>
          </div>
        )}
        <fieldset disabled={!canWrite || job.copyStatus === "queued"}>
          <div className="form-grid">
            <div className="field span-2">
              <label htmlFor="d-name">Name</label>
              <input id="d-name" className="input" value={draft.name} onChange={set("name")} />
            </div>
            <div className="field">
              <label htmlFor="d-cat">Category</label>
              <select id="d-cat" className="input" value={draft.category} onChange={set("category")}>
                {CATEGORIES.map((category) => (
                  <option key={category}>{category}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="d-colour">Colour</label>
              <input id="d-colour" className="input" value={draft.colour} onChange={set("colour")} />
            </div>
            <div className="field">
              <label htmlFor="d-fabric">Fabric (confirm it)</label>
              <input id="d-fabric" className="input" value={draft.fabric} onChange={set("fabric")} />
            </div>
            <div className="field">
              <label htmlFor="d-part">Part of an outfit</label>
              <select id="d-part" className="input" value={draft.outfitPart} onChange={set("outfitPart")}>
                <option value="">From the category</option>
                <option value="dress">Dress / co-ord</option>
                <option value="top">Top</option>
                <option value="bottom">Bottom</option>
                <option value="layer">Layer</option>
                <option value="other">Not in picks</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="d-pattern">Pattern</label>
              <input id="d-pattern" className="input" value={draft.pattern} onChange={set("pattern")} />
            </div>
            <div className="field">
              <label htmlFor="d-fit">Fit</label>
              <input id="d-fit" className="input" value={draft.fit} onChange={set("fit")} />
            </div>
            <div className="field">
              <label htmlFor="d-occ">Occasions</label>
              <input id="d-occ" className="input" value={draft.occasion} onChange={set("occasion")} />
            </div>
            <div className="field span-3">
              <label htmlFor="d-desc">Website description</label>
              <textarea id="d-desc" className="input" rows={4} value={draft.description} onChange={set("description")} />
            </div>
            <div className="field span-3">
              <label htmlFor="d-high">Selling points (one per line)</label>
              <textarea id="d-high" className="input" rows={3} value={draft.highlights} onChange={set("highlights")} />
            </div>
            <div className="field span-3">
              <label htmlFor="d-cap">Instagram caption</label>
              <textarea id="d-cap" className="input" rows={4} value={draft.caption} onChange={set("caption")} />
            </div>
            <div className="field span-3">
              <label htmlFor="d-tags">Hashtags</label>
              <input id="d-tags" className="input" value={draft.hashtags} onChange={set("hashtags")} />
            </div>
            <div className="field span-3">
              <label htmlFor="d-alt">Photo description for screen readers (alt text)</label>
              <input id="d-alt" className="input" value={draft.altText} onChange={set("altText")} />
            </div>
          </div>
        </fieldset>
        <div className="studio-copy-actions">
          <button className="btn small" onClick={() => copyText("Caption", `${draft.caption.trim()}\n\n${tags.map((tag) => `#${tag}`).join(" ")}`)} disabled={!draft.caption.trim()}>
            Copy Instagram caption
          </button>
          <button className="btn small" onClick={() => copyText("Description", draft.description.trim())} disabled={!draft.description.trim()}>
            Copy description
          </button>
          <span className="muted small-text">{copied}</span>
        </div>
      </section>

      {canWrite && (
        <section className="card">
          <h2>Apply</h2>
          {job.appliedTo && <Notice tone="ok">Already applied to a style {job.appliedAt ? ago(job.appliedAt) : ""}.{canEditStyles ? " Choose it below to update it." : ""}</Notice>}
          {canEditStyles ? (
            <div className="chips">
              <button className={`chip${target === "existing" ? " on" : ""}`} onClick={() => setTarget("existing")}>
                A style in the catalogue
              </button>
              <button className={`chip${target === "new" ? " on" : ""}`} onClick={() => setTarget("new")}>
                A new draft style
              </button>
            </div>
          ) : (
            <p className="muted small-text">This makes a new draft style. A manager checks it, adds stock and puts it live; to change a style already in the catalogue, ask a manager.</p>
          )}
          {target === "existing" ? (
            <div className="field">
              <label htmlFor="apply-style">Style</label>
              <select id="apply-style" className="input" value={styleId} onChange={(event) => setStyleId(event.target.value)}>
                <option value="">Choose a style</option>
                {styles.map((style) => (
                  <option key={style._id} value={style._id}>
                    {style.code} · {style.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="form-grid">
              <div className="field">
                <label htmlFor="new-code">Style code</label>
                <input id="new-code" className="input" value={fresh.code} onChange={(event) => setFresh({ ...fresh, code: event.target.value })} placeholder="DRS-014" />
              </div>
              <div className="field">
                <label htmlFor="new-sizes">Sizes</label>
                <input id="new-sizes" className="input" value={fresh.sizes} onChange={(event) => setFresh({ ...fresh, sizes: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="new-price">Selling price (₹, GST included)</label>
                <input id="new-price" className="input" inputMode="decimal" value={fresh.price} onChange={(event) => setFresh({ ...fresh, price: event.target.value })} />
              </div>
            </div>
          )}
          <p className="muted small-text">{picked.length ? `${picked.length} photo${picked.length === 1 ? "" : "s"} chosen.` : "No photos chosen: only the words will change."}{" "}
            {target === "new" ? "The new style starts as a draft: nobody sees it until it has stock and is put live in the catalogue." : "The style stays as it is (draft or live); a live style's changes reach the WhatsApp and Instagram catalogue within minutes."}</p>
          <Notice>{error}</Notice>
          <Notice tone="ok">{done}</Notice>
          <button className="btn primary" onClick={apply} disabled={busy || job.status === "working" || (target === "existing" ? !styleId : !fresh.code.trim())}>
            Apply to {target === "existing" ? "this style" : "a new draft style"}
          </button>
        </section>
      )}
    </div>
  );
}
