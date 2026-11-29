// Drawings of the demo shop's twelve pieces (our own artwork, used until real photos are added):
// each garment on its hanger, as an SVG on a 600 x 800 studio background.

const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));
const hex = (rgb) => `#${rgb.map((value) => clamp(value).toString(16).padStart(2, "0")).join("")}`;
const shade = (rgb, factor) => hex(rgb.map((value) => (factor < 1 ? value * factor : value + (255 - value) * (factor - 1))));

const line = (d, colour, width = 2, opacity = 1, extra = "") => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-opacity="${opacity}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
const shape = (d, colour, opacity = 1) => `<path d="${d}" fill="${colour}" fill-opacity="${opacity}"/>`;
const dot = (x, y, r, fill, stroke) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;

/** One piece of cloth: its colour, a light-to-shade wash over it, and a soft edge. */
const cloth = (d, rgb) => `${shape(d, hex(rgb))}<path d="${d}" fill="url(#wash)"/>${line(d, shade(rgb, 0.68), 2, 0.75)}`;

/** Folds where cloth hangs: a dark line with a light one beside it. */
const folds = (paths, rgb, strength = 1) => paths.map((d) => `${line(d, shade(rgb, 0.55), 5, 0.16 * strength)}<g transform="translate(6 0)">${line(d, "#ffffff", 4, 0.2 * strength)}</g>`).join("");

const HOOK = line("M300 122 V96 C300 82 320 84 320 68 C320 50 290 48 286 66", "#8d8a86", 5);
const HANGER = `${shape("M300 114 C262 128 214 142 188 158 C184 166 190 170 198 168 C236 152 270 142 300 140 C330 142 364 152 402 168 C410 170 416 166 412 158 C386 142 338 128 300 114 Z", "#b98d5e")}${line("M196 160 C238 144 272 132 300 122 C328 132 362 144 404 160", "#d9b68a", 3, 0.9)}`;
const CLIPS = (y, half) => `${line(`M${300 - half} ${y - 22} H${300 + half}`, "#b98d5e", 12)}${line(`M300 122 L300 ${y - 26}`, "#8d8a86", 5)}${[-half + 14, half - 14].map((x) => `<rect x="${300 + x - 9}" y="${y - 26}" width="18" height="34" rx="5" fill="#9b9893"/>`).join("")}`;

function linenDress(rgb) {
  const body = "M262 140 L300 206 L338 140 L398 160 L444 254 L400 272 L378 232 L372 344 L446 706 C362 732 238 732 154 706 L228 344 L222 232 L200 272 L156 254 L202 160 Z";
  return {
    hanger: HANGER,
    art: `${cloth(body, rgb)}${folds(["M262 372 C248 470 222 590 206 702", "M300 376 C300 490 296 610 300 718", "M338 372 C352 470 378 590 394 702"], rgb)}
      ${shape("M227 338 H373 L375 364 H225 Z", shade(rgb, 0.82))}${line("M330 360 C340 400 322 430 332 470 M342 360 C366 390 362 430 378 456", shade(rgb, 0.72), 7)}
      ${line("M262 140 L300 206 L338 140", shade(rgb, 0.7), 4)}${line("M163 248 L204 263 M396 263 L437 248", shade(rgb, 0.7), 2, 0.8)}`,
  };
}

function slipDress(rgb) {
  const body = "M238 232 C266 264 334 264 362 232 C370 300 352 336 348 378 C368 448 398 566 410 694 C344 718 256 718 190 694 C202 566 232 448 252 378 C248 336 230 300 238 232 Z";
  return {
    hanger: HANGER,
    art: `${line("M240 234 L222 154 M360 234 L378 154", shade(rgb, 0.9), 4)}${cloth(body, rgb)}
      ${line("M262 262 C284 286 318 286 340 260", shade(rgb, 0.6), 3, 0.6)}${line("M270 284 C290 302 312 302 330 282", shade(rgb, 0.6), 3, 0.45)}
      ${line("M268 390 C248 480 232 580 226 680", "#ffffff", 16, 0.13)}${line("M316 330 C322 470 346 590 362 690", "#ffffff", 9, 0.17)}
      ${folds(["M292 420 C286 520 278 620 272 704", "M334 470 C350 560 364 640 372 698"], rgb)}`,
  };
}

function wrapTop(rgb) {
  const body = "M258 140 L302 266 L342 140 L400 160 C432 240 450 344 456 436 L420 444 C406 368 392 304 378 254 L374 398 C378 420 382 442 386 460 C330 478 270 478 214 460 C218 442 222 420 226 398 L222 254 C208 304 194 368 180 444 L144 436 C150 344 168 240 200 160 Z";
  return {
    hanger: HANGER,
    art: `${cloth(body, rgb)}${line("M342 140 C318 236 272 330 230 396", shade(rgb, 0.68), 4)}${line("M258 140 L302 266", shade(rgb, 0.68), 4)}
      ${shape("M224 392 C272 404 328 404 376 392 L378 418 C328 430 272 430 222 418 Z", shade(rgb, 0.86))}
      ${line("M232 410 C200 430 214 466 196 494 M238 414 C232 448 250 468 240 506", shade(rgb, 0.76), 9)}${dot(234, 410, 11, shade(rgb, 0.8), shade(rgb, 0.65))}
      ${folds(["M196 230 C188 300 178 370 170 430", "M404 230 C412 300 422 370 430 430", "M290 300 C276 340 262 366 250 386"], rgb)}
      ${line("M150 426 L184 434 M416 434 L450 426", shade(rgb, 0.65), 4, 0.7)}`,
  };
}

function printTop(rgb) {
  const body = "M254 142 C268 180 332 180 346 142 L408 162 L458 262 L406 288 L388 250 L394 470 C332 484 268 484 206 470 L212 250 L194 288 L142 262 L192 162 Z";
  const motif = `<pattern id="print" width="38" height="38" patternUnits="userSpaceOnUse"><g fill="#f4efe6" fill-opacity="0.85">${[0, 72, 144, 216, 288].map((turn) => `<ellipse cx="10" cy="4.5" rx="2.6" ry="4.4" transform="rotate(${turn} 10 10)"/>`).join("")}<circle cx="29" cy="29" r="2.4"/></g><circle cx="10" cy="10" r="2" fill="#d9a441"/></pattern>`;
  return {
    hanger: HANGER,
    defs: motif,
    art: `${cloth(body, rgb)}<path d="${body}" fill="url(#print)"/>${line(body, shade(rgb, 0.6), 2)}
      ${line("M254 142 C268 180 332 180 346 142", "#f4efe6", 7)}${line("M152 252 L199 277 M401 277 L448 252 M208 452 C268 466 332 466 392 452", "#f4efe6", 5, 0.9)}
      ${folds(["M236 300 C232 360 230 420 226 466", "M366 300 C370 360 372 420 376 466"], rgb)}`,
  };
}

function shirt(rgb) {
  const body = "M258 140 L300 166 L342 140 L402 160 C430 250 448 362 452 476 L416 482 C404 394 392 312 380 256 L388 504 C352 528 332 498 300 510 C268 498 248 528 212 504 L220 256 C208 312 196 394 184 482 L148 476 C152 362 170 250 198 160 Z";
  const seam = shade(rgb, 0.74);
  return {
    hanger: HANGER,
    art: `${cloth(body, rgb)}${line("M291 176 V506 M309 176 V506", seam, 1.6)}${[205, 258, 311, 364, 417, 470].map((y) => dot(300, y, 5, "#ffffff", seam)).join("")}
      ${shape("M258 140 L300 166 L276 208 L244 160 Z", shade(rgb, 1.35))}${line("M258 140 L300 166 L276 208 L244 160 Z", seam, 2)}
      ${shape("M342 140 L300 166 L324 208 L356 160 Z", shade(rgb, 1.35))}${line("M342 140 L300 166 L324 208 L356 160 Z", seam, 2)}
      ${line("M326 262 H370 V306 L348 318 L326 306 Z", seam, 1.8)}${line("M150 452 L186 458 M414 458 L450 452", seam, 2.5)}
      ${folds(["M248 300 C240 380 244 440 236 500", "M196 240 C186 320 176 400 168 468", "M404 240 C414 320 424 400 432 468"], rgb, 0.7)}`,
  };
}

function coordSet(rgb) {
  const top = "M262 140 C276 188 324 188 338 140 L374 156 C362 204 370 234 388 254 L382 352 C330 362 270 362 218 352 L212 254 C230 234 238 204 226 156 Z";
  const trousers = "M228 374 C276 382 324 382 372 374 L420 722 C390 732 354 734 324 732 L303 478 L297 478 L276 732 C246 734 210 732 180 722 Z";
  return {
    hanger: HANGER,
    art: `${cloth(top, rgb)}${line("M262 140 C276 188 324 188 338 140", shade(rgb, 0.72), 6)}${line("M300 180 V354", shade(rgb, 0.72), 1.6)}${[212, 250, 288, 326].map((y) => dot(300, y, 4.5, "#efe6d6", shade(rgb, 0.6))).join("")}
      ${cloth(trousers, rgb)}${shape("M228 374 C276 382 324 382 372 374 L376 400 C324 408 276 408 224 400 Z", shade(rgb, 0.86))}
      ${line("M296 398 C286 424 276 434 280 458 M304 398 C318 420 314 438 326 452", shade(rgb, 0.68), 5)}
      ${folds(["M248 420 C236 520 222 620 214 718", "M352 420 C364 520 378 620 386 718", "M268 480 C262 560 254 650 250 724"], rgb)}`,
  };
}

function jeans(rgb) {
  const body = "M216 178 L384 178 L394 302 L432 722 C398 732 356 734 322 730 L303 364 L297 364 L278 730 C244 734 202 732 168 722 L206 302 Z";
  const stitch = "#d9a45a";
  return {
    hanger: CLIPS(178, 98),
    art: `${cloth(body, rgb)}${line("M250 330 C232 430 222 560 214 700", "#ffffff", 26, 0.12)}${line("M350 330 C368 430 378 560 386 700", "#ffffff", 26, 0.12)}
      ${line("M216 206 H384", shade(rgb, 0.6), 2)}${line("M218 200 H382 M221 186 H379", stitch, 1.4, 0.9, 'stroke-dasharray="7 4"')}
      ${line("M220 210 C228 262 254 274 278 270 M380 210 C372 262 346 274 322 270", stitch, 1.8, 0.9, 'stroke-dasharray="7 4"')}
      ${line("M300 208 V362 M316 208 C318 290 314 320 301 334", stitch, 1.8, 0.9, 'stroke-dasharray="7 4"')}${dot(300, 192, 8, "#c79a54", "#7a5a2c")}
      ${line("M175 702 C210 712 244 714 279 710 M321 710 C356 714 390 712 425 702", stitch, 1.8, 0.9, 'stroke-dasharray="7 4"')}
      ${line("M284 366 C268 380 250 384 232 380 M316 366 C332 380 350 384 368 380", shade(rgb, 0.62), 3, 0.45)}`,
  };
}

function trousers(rgb) {
  const body = "M228 178 L372 178 L384 292 L380 722 L316 726 L303 344 L297 344 L284 726 L220 722 L216 292 Z";
  return {
    hanger: CLIPS(178, 88),
    art: `${cloth(body, rgb)}${shape("M228 178 L372 178 L374 202 L226 202 Z", shade(rgb, 0.85))}${[248, 284, 316, 352].map((x) => `<rect x="${x - 4}" y="174" width="8" height="34" rx="2" fill="${shade(rgb, 0.78)}"/>`).join("")}
      ${dot(300, 190, 6, shade(rgb, 0.65), shade(rgb, 0.45))}${line("M300 204 V342", shade(rgb, 0.62), 2)}${line("M226 214 L250 284 M374 214 L350 284", shade(rgb, 0.62), 2.2)}
      ${line("M256 260 L252 720", "#ffffff", 2.5, 0.38)}${line("M344 260 L348 720", "#ffffff", 2.5, 0.38)}${line("M260 260 L256 720 M348 260 L352 720", shade(rgb, 0.55), 2, 0.4)}`,
  };
}

function pleatedSkirt(rgb) {
  const body = "M240 180 L360 180 L456 646 C406 676 194 676 144 646 Z";
  const count = 13;
  const pleats = Array.from({ length: count }, (_, i) => {
    const top = 240 + (120 / count) * i;
    const low = 144 + (312 / count) * i;
    const wide = 312 / count;
    const sag = (x) => 646 + 22 * (1 - Math.abs(x - 300) / 156);
    return `${shape(`M${top} 206 L${top + 4} 206 L${low + wide * 0.45} ${sag(low + wide * 0.45)} L${low} ${sag(low)} Z`, "#ffffff", 0.13)}${line(`M${top + 120 / count} 206 L${low + wide} ${sag(low + wide)}`, "#000000", 2.5, 0.45)}`;
  }).join("");
  return {
    hanger: CLIPS(180, 72),
    art: `${cloth(body, rgb)}${pleats}${shape("M240 180 L360 180 L365 206 L235 206 Z", shade(rgb, 0.8))}${line("M236 206 H364", "#ffffff", 1.5, 0.25)}`,
  };
}

function denimJacket(rgb) {
  const body = "M256 140 L300 162 L344 140 L406 162 C434 240 452 340 460 446 L418 454 C408 384 396 322 384 264 L390 430 L210 430 L216 264 C204 322 192 384 182 454 L140 446 C148 340 166 240 194 162 Z";
  const stitch = "#b98444";
  const pocket = (x) => `${shape(`M${x} 238 H${x + 52} V258 L${x + 26} 268 L${x} 258 Z`, shade(rgb, 0.9))}${line(`M${x} 238 H${x + 52} V258 L${x + 26} 268 L${x} 258 Z`, stitch, 1.6, 0.9, 'stroke-dasharray="6 3"')}${dot(x + 26, 255, 5, "#c79a54", "#7a5a2c")}`;
  return {
    hanger: HANGER,
    art: `${cloth(body, rgb)}${shape("M210 400 L390 400 L390 430 L210 430 Z", shade(rgb, 0.86))}${line("M210 400 H390 M212 424 H388", stitch, 1.6, 0.9, 'stroke-dasharray="6 3"')}
      ${line("M291 170 V430 M309 170 V430", stitch, 1.6, 0.9, 'stroke-dasharray="6 3"')}${[196, 244, 292, 340, 414].map((y) => dot(300, y, 6.5, "#c79a54", "#7a5a2c")).join("")}
      ${pocket(226)}${pocket(322)}${line("M240 268 L228 400 M360 268 L372 400 M212 214 C250 226 350 226 388 214", stitch, 1.4, 0.8, 'stroke-dasharray="6 3"')}
      ${shape("M256 140 L300 162 L268 202 L232 158 Z", shade(rgb, 1.12))}${line("M256 140 L300 162 L268 202 L232 158 Z", shade(rgb, 0.65), 2)}
      ${shape("M344 140 L300 162 L332 202 L368 158 Z", shade(rgb, 1.12))}${line("M344 140 L300 162 L332 202 L368 158 Z", shade(rgb, 0.65), 2)}
      ${line("M143 420 L183 428 M417 428 L457 420", shade(rgb, 0.62), 3)}`,
  };
}

function blazer(rgb) {
  const body = "M258 140 L300 160 L342 140 L408 160 C434 262 450 384 458 508 L418 514 C406 424 394 334 382 272 L394 526 C342 540 318 524 300 500 C282 524 258 540 206 526 L218 272 C206 334 194 424 182 514 L142 508 C150 384 166 262 192 160 Z";
  const seam = shade(rgb, 0.68);
  return {
    hanger: HANGER,
    art: `${cloth(body, rgb)}${shape("M262 142 L300 160 L338 142 L300 316 Z", shade(rgb, 0.72))}
      ${shape("M262 142 L300 316 L266 268 L276 252 L240 196 L250 170 L236 156 Z", shade(rgb, 1.25))}${line("M262 142 L300 316 L266 268 L276 252 L240 196 L250 170 L236 156 Z", seam, 2)}
      ${shape("M338 142 L300 316 L334 268 L324 252 L360 196 L350 170 L364 156 Z", shade(rgb, 1.25))}${line("M338 142 L300 316 L334 268 L324 252 L360 196 L350 170 L364 156 Z", seam, 2)}
      ${line("M300 316 V496", seam, 2)}${dot(308, 340, 7, "#a9835a", "#6f5335")}${dot(308, 388, 7, "#a9835a", "#6f5335")}
      ${line("M228 414 H278 M322 414 H372", seam, 4)}${line("M330 252 H368", seam, 3)}${line("M145 482 L185 488 M415 488 L455 482", seam, 2)}
      ${folds(["M240 300 C232 380 236 450 228 520", "M188 240 C178 330 168 420 162 500", "M412 240 C422 330 432 420 438 500"], rgb, 0.7)}`,
  };
}

function cardigan(rgb) {
  const body = "M264 140 L300 158 L336 140 L402 162 C436 252 452 372 456 494 L416 500 C406 404 394 322 380 266 L386 520 L214 520 L220 266 C206 322 194 404 184 500 L144 494 C148 372 164 252 198 162 Z";
  const knit = `<pattern id="knit" width="11" height="13" patternUnits="userSpaceOnUse"><path d="M1 1 L5.5 9 L10 1" fill="none" stroke="#ffffff" stroke-opacity="0.22" stroke-width="1.6"/></pattern>`;
  const rib = (x, y, width, height) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${shade(rgb, 0.88)}"/>${Array.from({ length: Math.floor(width / 8) }, (_, i) => line(`M${x + 4 + i * 8} ${y + 2} V${y + height - 2}`, shade(rgb, 0.65), 2, 0.6)).join("")}`;
  return {
    hanger: HANGER,
    defs: knit,
    art: `${cloth(body, rgb)}<path d="${body}" fill="url(#knit)"/>${shape("M264 142 L300 158 L336 142 L300 278 Z", shade(rgb, 0.68))}
      ${line("M264 140 L300 278 L336 140", shade(rgb, 0.85), 15)}${line("M300 276 V498", shade(rgb, 0.85), 18)}${[300, 350, 400, 450].map((y) => dot(300, y, 6.5, "#efe3d3", shade(rgb, 0.55))).join("")}
      ${rib(214, 496, 172, 24)}<g transform="rotate(-8 164 482)">${rib(145, 470, 40, 24)}</g><g transform="rotate(8 436 482)">${rib(415, 470, 40, 24)}</g>
      ${folds(["M240 320 C234 380 236 440 232 492", "M360 320 C366 380 364 440 368 492"], rgb, 0.7)}`,
  };
}

const PIECES = {
  "DRS-001": linenDress, "DRS-002": slipDress, "TOP-014": wrapTop, "TOP-021": printTop, "TOP-040": shirt, "COR-005": coordSet,
  "JNS-030": jeans, "BTM-012": trousers, "SKT-008": pleatedSkirt, "JKT-002": denimJacket, "JKT-010": blazer, "JKT-015": cardigan,
};

export const DEMO_CODES = Object.keys(PIECES);

// Short pieces are framed closer, so each fills its card about as much as a dress does.
const SHORT = new Set(["TOP-014", "TOP-021", "TOP-040", "JKT-002", "JKT-010", "JKT-015"]);

/** The drawing of one piece as SVG text. `closeUp` frames the neckline or waist and its details. */
export function garmentSvg(code, rgb, { closeUp = false } = {}) {
  const { hanger, art, defs = "" } = PIECES[code](rgb);
  const view = closeUp ? "187 150 226 301" : SHORT.has(code) ? "86 34 428 571" : "0 0 600 800";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200" viewBox="${view}">
<defs>
<radialGradient id="wall" cx="0.5" cy="0.38" r="0.8"><stop offset="0" stop-color="#fbf8f4"/><stop offset="1" stop-color="#e7ded4"/></radialGradient>
<linearGradient id="wash" x1="0" y1="0" x2="1" y2="0.15"><stop offset="0" stop-color="#000000" stop-opacity="0.14"/><stop offset="0.3" stop-color="#ffffff" stop-opacity="0.16"/><stop offset="0.65" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="0.2"/></linearGradient>
${defs}
</defs>
<rect width="600" height="800" fill="url(#wall)"/>
<ellipse cx="300" cy="756" rx="150" ry="13" fill="#5b4a3c" fill-opacity="0.13"/>
<g transform="translate(9 12)" opacity="0.09" style="filter:blur(6px)">${art.replace(/(fill|stroke)="(?!none)[^"]*"/g, '$1="#3a2c22"')}</g>
${HOOK}${hanger}
${art}
</svg>`;
}
