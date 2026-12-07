import { useMemo, useState } from "react";
import { api } from "../api";
import { uploadPhoto } from "../photos";
import { rupees } from "../format";
import { Dialog, Notice, useLoad } from "../ui";
import type { Location, StudioReady } from "../types";
import { studioEstimate } from "./Studio";

// Bulk upload: many pieces from one spreadsheet, with or without photos. Fill the template in Excel
// or Google Sheets, save it as CSV, choose it here with any photos, check, then upload. Every piece
// goes in as a draft; one with photos can go through the photo studio straight away, and goes live
// from the catalogue once its photos are chosen.

const COLUMNS = ["code", "name", "category", "price", "cost", "sizes", "stock", "colour", "design", "fabric", "occasion", "part", "pairs", "hsn", "description", "photos"] as const;
type Column = (typeof COLUMNS)[number];
const ALIASES: Record<string, Column> = {
  "style code": "code", sku: "code", "item code": "code", title: "name", "product name": "name", type: "category",
  mrp: "price", "selling price": "price", rate: "price", "price (rs)": "price", "cost price": "cost", "purchase price": "cost",
  size: "sizes", qty: "stock", quantity: "stock", color: "colour", "design code": "design", "same design": "design",
  material: "fabric", occasions: "occasion", "pairs with": "pairs", "hsn code": "hsn", details: "description", photo: "photos", images: "photos", image: "photos",
};

const TEMPLATE = [
  COLUMNS.join(","),
  ',Linen midi dress,dresses,1999,900,"S, M, L","S:2, M:3, L:1",sage,LMD-1,linen,"brunch, day out",dress,,6204,Easy linen midi with a tie waist,linen-sage-front.jpg | linen-sage-back.jpg',
  ',Linen midi dress,dresses,1999,900,"S, M",2,wine,LMD-1,linen,"brunch, date",dress,,6204,Easy linen midi with a tie waist,',
  'TOP-120,Satin wrap top,tops,1499,,FREE,FREE:4,champagne,,satin,party,top,JNS-030,,,',
].join("\r\n");

/** Reads CSV as Excel and Google Sheets save it: quotes, commas and line breaks inside quotes, a BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = text.replace(/^﻿/, "");
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (quoted) {
      if (char === '"' && body[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && body[index + 1] === "\n") index++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim()));
}

const list = (value: string) =>
  value
    .split(/[,|;/]/)
    .map((part) => part.trim())
    .filter(Boolean);
const amount = (value: string) => {
  const clean = value.replace(/rs\.?|₹|inr|,|\s/gi, "");
  return clean ? Number(clean) : NaN;
};

/** "S:2, M:3" (or S=2 / S-2), or one number for every size. */
function stockOf(value: string, sizes: string[]): Record<string, number> {
  const text = value.trim();
  if (!text) return {};
  if (/^\d+$/.test(text)) return Object.fromEntries(sizes.map((size) => [size, Number(text)]));
  const out: Record<string, number> = {};
  for (const part of text.split(/[,|;]|\s+(?=[A-Za-z0-9]+\s*[:=-])/)) {
    const match = part.trim().match(/^([A-Za-z0-9]+)\s*[:=-]\s*(\d+)$/);
    if (match) out[match[1].toUpperCase()] = Number(match[2]);
    else if (part.trim()) out[part.trim().toUpperCase()] = NaN;
  }
  return out;
}

interface SheetRow {
  row: number;
  code: string;
  name: string;
  category: string;
  price: number;
  cost?: number;
  sizes: string[];
  stock: Record<string, number>;
  colour: string;
  design: string;
  fabric: string;
  occasion: string[];
  part: string;
  pairsWith: string[];
  hsn: string;
  description: string;
  photoNames: string[];
}

function readSheet(text: string): { rows: SheetRow[]; problem: string } {
  const cells = parseCsv(text);
  if (cells.length < 2) return { rows: [], problem: "The file has no rows under the heading row." };
  const heads = cells[0].map((head) => {
    const key = head.trim().toLowerCase();
    return (COLUMNS as readonly string[]).includes(key) ? (key as Column) : ALIASES[key];
  });
  const missing = (["name", "category", "price", "sizes"] as Column[]).filter((column) => !heads.includes(column));
  if (missing.length) return { rows: [], problem: `The heading row needs these columns: ${missing.join(", ")}. Download the template to see them.` };
  const rows = cells.slice(1).map((values, index) => {
    const get = (column: Column) => (values[heads.indexOf(column)] ?? "").trim();
    const sizes = list(get("sizes")).map((size) => size.toUpperCase());
    const cost = amount(get("cost"));
    return {
      row: index + 2,
      code: get("code").toUpperCase(),
      name: get("name"),
      category: get("category"),
      price: amount(get("price")),
      ...(Number.isFinite(cost) ? { cost } : {}),
      sizes,
      stock: stockOf(get("stock"), sizes),
      colour: get("colour"),
      design: get("design").toUpperCase(),
      fabric: get("fabric"),
      occasion: list(get("occasion")),
      part: get("part").toLowerCase(),
      pairsWith: list(get("pairs")).map((code) => code.toUpperCase()),
      hsn: get("hsn"),
      description: get("description"),
      photoNames: list(get("photos")),
    };
  });
  return { rows, problem: "" };
}

const baseName = (name: string) => name.toLowerCase().replace(/\.[a-z0-9]+$/, "").trim();

/** A row's photos: the file names in its photos column, else the files named after its code (DRS-015, DRS-015-back). */
function photosFor(row: SheetRow, code: string, files: File[]): File[] {
  if (row.photoNames.length) {
    const wanted = row.photoNames.map(baseName);
    return wanted.map((name) => files.find((file) => baseName(file.name) === name)).filter((file): file is File => Boolean(file));
  }
  if (!code) return [];
  const key = code.toLowerCase();
  return files.filter((file) => {
    const name = baseName(file.name);
    return name === key || name.startsWith(`${key}-`) || name.startsWith(`${key}_`) || name.startsWith(`${key} `);
  });
}

interface CheckRow {
  row: number;
  code: string;
  name: string;
  ok: boolean;
  problems: string[];
  pieces: number;
}
interface Check {
  rows: CheckRow[];
  ready: number;
  problems: number;
  pieces: number;
  location: { code: string; name: string } | null;
}
interface Made {
  code: string;
  styleId: string;
  name: string;
  pieces: number;
}

const toBody = (row: SheetRow, images: string[] = []) => {
  const { photoNames, ...rest } = row;
  void photoNames;
  return { ...rest, images };
};

export function BulkUpload({ locations, onClose, onDone }: { locations: Location[]; onClose: () => void; onDone: () => void }) {
  const [fileName, setFileName] = useState("");
  const [sheet, setSheet] = useState<SheetRow[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [location, setLocation] = useState(locations[0]?.code || "");
  const [check, setCheck] = useState<Check | null>(null);
  const [studio, setStudio] = useState(true);
  const [shots, setShots] = useState(2);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ made: Made[]; failed: { code: string; name: string; problem: string }[]; studio: number; studioFailed: string[] } | null>(null);
  const ready = useLoad<{ jobs: unknown[]; ready: StudioReady }>("/api/studio/jobs");
  const studioReady = ready.data?.ready;
  const canStudio = Boolean(studioReady && (studioReady.gemini || studioReady.images));

  const byRow = useMemo(() => new Map((check?.rows || []).map((row) => [row.row, row])), [check]);
  const photoCount = (row: SheetRow) => photosFor(row, byRow.get(row.row)?.code || row.code, files).length;
  const withPhotos = sheet.filter((row) => byRow.get(row.row)?.ok && photoCount(row) > 0).length;
  const each = studioEstimate(studioReady, { photos: 2, shots, engine: studioReady?.modelEngine || "gemini" });

  const chooseSheet = async (file: File | undefined) => {
    setCheck(null);
    setDone(null);
    setError("");
    if (!file) return;
    setFileName(file.name);
    if (!/\.csv$/i.test(file.name)) {
      setSheet([]);
      setError("Choose the sheet saved as CSV: in Excel, File > Save As > CSV UTF-8; in Google Sheets, File > Download > CSV.");
      return;
    }
    const { rows, problem } = readSheet(await file.text());
    setSheet(rows);
    setError(problem);
  };

  const runCheck = async () => {
    setBusy("Checking…");
    setError("");
    try {
      setCheck(await api<Check>("/api/styles/import", { method: "POST", body: { rows: sheet.map((row) => toBody(row)), location, dryRun: true } }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy("");
    }
  };

  const upload = async () => {
    if (!check) return;
    setError("");
    try {
      // The photos first, for the rows that will go in.
      const images = new Map<number, string[]>();
      const toSend = sheet.filter((row) => byRow.get(row.row)?.ok);
      let sent = 0;
      const total = toSend.reduce((sum, row) => sum + photoCount(row), 0);
      for (const row of toSend) {
        const urls: string[] = [];
        for (const file of photosFor(row, byRow.get(row.row)?.code || row.code, files)) {
          setBusy(`Uploading photos: ${++sent} of ${total}`);
          urls.push(await uploadPhoto(file));
        }
        images.set(row.row, urls);
      }
      setBusy("Making the pieces…");
      const result = await api<{ made: Made[]; failed: { code: string; name: string; problem: string }[] }>("/api/styles/import", {
        method: "POST",
        body: { rows: toSend.map((row) => toBody({ ...row, code: byRow.get(row.row)?.code || row.code }, images.get(row.row) || [])), location, dryRun: false },
      });
      // Then the photo studio, one piece at a time (front first, then the back; at most four photos).
      let started = 0;
      const studioFailed: string[] = [];
      if (studio && canStudio) {
        const going = result.made.filter((made) => (images.get(toSend.find((row) => (byRow.get(row.row)?.code || row.code) === made.code)?.row || 0) || []).length);
        for (const made of going) {
          setBusy(`Sending to the photo studio: ${started + studioFailed.length + 1} of ${going.length}`);
          const row = toSend.find((entry) => (byRow.get(entry.row)?.code || entry.code) === made.code);
          try {
            await api("/api/studio/jobs", { method: "POST", body: { images: (images.get(row?.row || 0) || []).slice(0, 4), styleId: made.styleId, notes: row?.description || "", extras: { model: shots > 0, modelCount: shots } } });
            started++;
          } catch (failure) {
            studioFailed.push(`${made.code}: ${failure instanceof Error ? failure.message : String(failure)}`);
          }
        }
      }
      setDone({ ...result, studio: started, studioFailed });
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy("");
    }
  };

  const template = `data:text/csv;charset=utf-8,${encodeURIComponent(`﻿${TEMPLATE}`)}`;

  return (
    <Dialog title="Bulk upload" onClose={onClose} wide>
      {done ? (
        <div className="bulk">
          <Notice tone="ok">
            {done.made.length} {done.made.length === 1 ? "piece" : "pieces"} added as drafts
            {done.made.some((row) => row.pieces) ? `, ${done.made.reduce((sum, row) => sum + row.pieces, 0)} in stock at ${check?.location?.name || location}` : ""}
            {done.studio ? `; ${done.studio} sent to the photo studio` : ""}.
          </Notice>
          {done.failed.length > 0 && <Notice>{done.failed.map((row) => `${row.code} ${row.name}: ${row.problem}`).join(" · ")}</Notice>}
          {done.studioFailed.length > 0 && <Notice tone="warn">Not sent to the studio: {done.studioFailed.join(" · ")}</Notice>}
          <p className="muted">
            Next: in the <a href="#studio">Studio</a>, tick <b>Use</b> on the photos that match each piece. Pieces without photos stay as drafts; photograph them any time and they can go live from the
            catalogue.
          </p>
          <div className="actions">
            <button className="btn primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <div className="bulk">
          <ol className="bulk-steps muted">
            <li>
              <a className="btn" href={template} download="hanger-bulk-upload.csv">
                Download the template
              </a>{" "}
              and fill one row per colour of a piece. Leave <b>code</b> blank to number it by category. <b>sizes</b>: S, M, L. <b>stock</b>: S:2, M:3 (or one number for every size).
              Same design in other colours: one <b>design</b> code on each.
            </li>
            <li>Save it as CSV (Excel: File &gt; Save As &gt; CSV UTF-8) and choose it below.</li>
            <li>
              Photos are optional. Name them after the code (DRS-015.jpg, DRS-015-back.jpg) or list the file names in the <b>photos</b> column.
            </li>
          </ol>
          <div className="field-row">
            <div className="field">
              <label htmlFor="bulk-sheet">The sheet (CSV)</label>
              <input id="bulk-sheet" className="input" type="file" accept=".csv,text/csv" onChange={(event) => chooseSheet(event.target.files?.[0])} />
            </div>
            <div className="field">
              <label htmlFor="bulk-photos">Photos (optional, many at once)</label>
              <input id="bulk-photos" className="input" type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(event) => setFiles([...(event.target.files || [])])} />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="bulk-location">Stock goes into</label>
              <select
                id="bulk-location"
                className="input"
                value={location}
                onChange={(event) => {
                  setLocation(event.target.value);
                  setCheck(null);
                }}
              >
                {locations.map((row) => (
                  <option key={row.code} value={row.code}>
                    {row.name} ({row.code})
                  </option>
                ))}
              </select>
            </div>
            <div className="field end">
              <button className="btn primary" disabled={!sheet.length || Boolean(busy)} onClick={runCheck}>
                {busy === "Checking…" ? busy : check ? "Check again" : `Check ${sheet.length || ""} ${sheet.length === 1 ? "row" : "rows"}`}
              </button>
            </div>
          </div>
          {fileName && !sheet.length && !error && <p className="muted">Reading {fileName}…</p>}
          <Notice>{error}</Notice>

          {check && (
            <>
              <Notice tone={check.problems ? "warn" : "ok"}>
                {check.ready} ready{check.pieces ? `, ${check.pieces} pieces of stock` : ""}
                {files.length ? `, ${withPhotos} with photos` : ""}
                {check.problems ? `. ${check.problems} ${check.problems === 1 ? "row needs" : "rows need"} fixing in the sheet and will be left out.` : "."}
              </Notice>
              <div className="table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Code</th>
                      <th>Piece</th>
                      <th>Price</th>
                      <th>Sizes</th>
                      <th>Stock</th>
                      <th>Photos</th>
                      <th>Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.map((row) => {
                      const result = byRow.get(row.row);
                      return (
                        <tr key={row.row}>
                          <td>{row.row}</td>
                          <td>
                            <b>{result?.code || row.code || "—"}</b>
                            {!row.code && result?.code ? <span className="muted small-text">new</span> : null}
                          </td>
                          <td>
                            {row.name}
                            <span className="muted small-text">{[row.category, row.colour, row.design && `design ${row.design}`].filter(Boolean).join(" · ")}</span>
                          </td>
                          <td>{Number.isFinite(row.price) ? rupees(Math.round(row.price * 100)) : "—"}</td>
                          <td>{row.sizes.join(", ") || "—"}</td>
                          <td>{result?.pieces || "—"}</td>
                          <td>{photoCount(row) || "—"}</td>
                          <td className={result && !result.ok ? "bad" : ""}>{result ? (result.ok ? "Ready" : result.problems.join("; ")) : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {withPhotos > 0 && (
                <div className="bulk-studio card">
                  <label className="check">
                    <input type="checkbox" checked={studio && canStudio} disabled={!canStudio} onChange={(event) => setStudio(event.target.checked)} />
                    <span>
                      Send the {withPhotos} {withPhotos === 1 ? "piece" : "pieces"} with photos to the photo studio: a write-up, catalogue photos and{" "}
                      <select className="input auto" value={shots} onChange={(event) => setShots(Number(event.target.value))} aria-label="Model photos per piece">
                        {[0, 1, 2, 3, 4].map((count) => (
                          <option key={count} value={count}>
                            {count}
                          </option>
                        ))}
                      </select>{" "}
                      model {shots === 1 ? "photo" : "photos"} each
                      {each ? ` (about Rs ${Math.round(each * withPhotos).toLocaleString("en-IN")} in all)` : ""}.
                    </span>
                  </label>
                  {!canStudio && <span className="muted small-text">The photo studio is not connected, so the photos go on the pieces as they are.</span>}
                </div>
              )}
              <div className="actions">
                <button className="btn primary" disabled={!check.ready || Boolean(busy)} onClick={upload}>
                  {busy && busy !== "Checking…" ? busy : `Add ${check.ready} ${check.ready === 1 ? "piece" : "pieces"} as drafts`}
                </button>
                <button className="btn" onClick={onClose} disabled={Boolean(busy)}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
