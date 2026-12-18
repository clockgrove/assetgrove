/**
 * The contact sheet of a run (design section 10): `<run>/contact.png`, one numbered row per staged
 * candidate (and per filtered one `stage` kept, tinted and labelled with its filtering check). A still sits beside its references, a sprite strip shows a row of key frames (every
 * frame QA flagged, then frames spread evenly), a 3D character its turntable frames and an audio
 * candidate its waveform, one lane per channel. Numbers only: no text from any shared file or
 * request input is drawn (a filtered row's label is a check id fixed by code, in small type under
 * the row), so the sheet changes only when an image or a sample does. It reuses the raster code of
 * the sheet import (src/sheet/import.ts). Beside it, with references, each passing candidate gets
 * `compare-c<n>.png`: its images larger, the references on the row below, to read on a phone (#1079).
 */
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { animationQa } from "./animation/qa.ts";
import { splitStrip } from "./animation/strip.ts";
import { CORE_REGISTRY } from "./extensions/registry.ts";
import { frameLayoutOf, isStripKind } from "./frames.ts";
import type { KindTraits } from "./frames.ts";
import { waveformRaster } from "./audio/waveform.ts";
import { decodeWav, mediaOf } from "./media.ts";
import { drawDigits, drawText, textWidth } from "./image/digits.ts";
import { createRaster, decodeImage, encodePng } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import { resampleTo } from "./image/resample.ts";
import { blit } from "./sheet/import.ts";
import { TURNTABLE_VIEWS } from "./model3d/render.ts";
import { resolveStyle } from "./style.ts";
import type { AssetSpec, TargetProfile } from "./types.ts";

export const CONTACT_SHEET_FILE = "contact.png";

/** The edge of the square each image fits in on a candidate's comparison picture. */
export const COMPARE_CELL_PX = 256;

/** The least edge, in pixels, of every image preview a result lists: phone-sized (#1197). */
export const PREVIEW_MIN_PX = 256;

/** A staged 3D run's picture of its candidates side by side, one row per turntable angle. */
export const VIEWS_COMPARISON_FILE = "compare-views.png";
const COMPARE_DIGIT_SCALE = 8;

/**
 * The file name, in its run's directory, of candidate `number`'s comparison picture (#1079): the
 * candidate on top, beside nothing else, and below it the references or photos it was made from.
 */
export function comparisonFile(number: number): string {
  return `compare-c${number}.png`;
}

/** The edge of the square every image cell fits in, in pixels. */
export const CELL_PX = 96;
/** The most key frames shown for a strip. */
export const MAX_KEY_FRAMES = 6;
const PAD = 8;
const GAP = 16;
const DIGIT_SCALE = 3;

const BACKDROP = [236, 236, 236, 255];
const CELL = [248, 248, 248, 255];
const REFERENCE_CELL = [214, 220, 232, 255];
const INK = [30, 30, 36, 255];
const FILTERED_CELL = [246, 214, 214, 255];
const FILTERED_INK = [150, 30, 30, 255];

/** One candidate's row: its number, its images (the candidate, key frames or turntable frames). */
export interface ContactRow {
  number: number;
  images: Raster[];
  /** The check id of the candidate's first filtering reason; set for a filtered candidate. */
  filteredBy?: string;
}

export interface ContactCellBox {
  kind: "number" | "image" | "reference" | "filtered";
  /** The row's candidate number (0 for a reference row). */
  number: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContactSheet {
  raster: Raster;
  cells: ContactCellBox[];
}

/** The image scaled to fit an `edge` square: nearest neighbour, or a box filter when `smooth` shrinks it. */
export function fit(image: Raster, edge = CELL_PX, smooth = false): Raster {
  const scale = Math.min(edge / image.width, edge / image.height);
  const size = {
    width: Math.max(1, Math.round(image.width * scale)),
    height: Math.max(1, Math.round(image.height * scale)),
  };
  return resampleTo(
    image,
    scale,
    { x: 0, y: 0 },
    size,
    smooth && scale < 1 ? "antialiased" : "crisp",
  );
}

export function fill(r: Raster, x: number, y: number, w: number, h: number, rgba: number[]): void {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) r.data.set(rgba, (j * r.width + i) * 4);
}

/**
 * Renders the rows with the references repeated beside each: the number, then the row's images,
 * then the references in a tinted cell each. Returns the raster and where every cell is.
 */
export function renderContact(rows: ContactRow[], references: Raster[]): ContactSheet {
  const numberW = Math.max(...rows.map((r) => textWidth(String(r.number), DIGIT_SCALE)), 0);
  const columns = Math.max(0, ...rows.map((r) => r.images.length));
  const imageX = PAD + numberW + PAD;
  const referenceX = imageX + columns * (CELL_PX + PAD) + (references.length > 0 ? GAP : 0);
  const width =
    references.length > 0
      ? referenceX + references.length * (CELL_PX + PAD)
      : imageX + Math.max(columns, 1) * (CELL_PX + PAD);
  const rowH = CELL_PX + PAD;
  const out = createRaster(Math.max(width, 1), Math.max(PAD + rows.length * rowH, 1));
  for (let i = 0; i < out.data.length; i += 4) out.data.set(BACKDROP, i);
  const cells: ContactCellBox[] = [];
  const place = (
    image: Raster,
    kind: "image" | "reference",
    number: number,
    x: number,
    y: number,
    tint = CELL,
  ) => {
    fill(out, x, y, CELL_PX, CELL_PX, kind === "image" ? tint : REFERENCE_CELL);
    const scaled = fit(image);
    blit(
      out,
      scaled,
      x + Math.floor((CELL_PX - scaled.width) / 2),
      y + Math.floor((CELL_PX - scaled.height) / 2),
    );
    cells.push({ kind, number, x, y, width: CELL_PX, height: CELL_PX });
  };
  rows.forEach((row, index) => {
    const y = PAD + index * rowH;
    const label = String(row.number);
    const labelH = 5 * DIGIT_SCALE;
    drawDigits(out, label, PAD, y + Math.floor((CELL_PX - labelH) / 2), DIGIT_SCALE, INK);
    cells.push({
      kind: "number",
      number: row.number,
      x: PAD,
      y: y + Math.floor((CELL_PX - labelH) / 2),
      width: textWidth(label, DIGIT_SCALE),
      height: labelH,
    });
    row.images.forEach((image, i) =>
      place(
        image,
        "image",
        row.number,
        imageX + i * (CELL_PX + PAD),
        y,
        row.filteredBy === undefined ? CELL : FILTERED_CELL,
      ),
    );
    if (row.filteredBy !== undefined) {
      const fits = Math.max(0, Math.floor((out.width - imageX + 1) / 4));
      const text = row.filteredBy.slice(0, fits);
      const ty = y + CELL_PX + 1;
      drawText(out, text, imageX, ty, 1, FILTERED_INK);
      cells.push({
        kind: "filtered",
        number: row.number,
        x: imageX,
        y: ty,
        width: textWidth(text, 1),
        height: 5,
      });
    }
    references.forEach((reference, i) =>
      place(reference, "reference", row.number, referenceX + i * (CELL_PX + PAD), y),
    );
  });
  return { raster: out, cells };
}

/**
 * Where a comparison picture puts things: candidate `number`'s label, its `images` cells on the top
 * row, and its `references` cells on the row below, each COMPARE_CELL_PX square.
 */
export function comparisonLayout(
  number: number,
  images: number,
  references: number,
): { width: number; height: number; cells: ContactCellBox[] } {
  const label = String(number);
  const labelW = textWidth(label, COMPARE_DIGIT_SCALE);
  const labelH = 5 * COMPARE_DIGIT_SCALE;
  const imageX = PAD + labelW + PAD;
  const columns = Math.max(images, references, 1);
  const referenceY = PAD + COMPARE_CELL_PX + GAP;
  const cell = (kind: "image" | "reference", i: number): ContactCellBox => ({
    kind,
    number,
    x: imageX + i * (COMPARE_CELL_PX + PAD),
    y: kind === "image" ? PAD : referenceY,
    width: COMPARE_CELL_PX,
    height: COMPARE_CELL_PX,
  });
  return {
    width: imageX + columns * (COMPARE_CELL_PX + PAD),
    height: (references > 0 ? referenceY : PAD) + COMPARE_CELL_PX + PAD,
    cells: [
      {
        kind: "number",
        number,
        x: PAD,
        y: PAD + Math.floor((COMPARE_CELL_PX - labelH) / 2),
        width: labelW,
        height: labelH,
      },
      ...Array.from({ length: images }, (_, i) => cell("image", i)),
      ...Array.from({ length: references }, (_, i) => cell("reference", i)),
    ],
  };
}

/**
 * One candidate's comparison picture, sized to read on a phone: its number and images on the top
 * row, and the references in tinted cells on the row below (`comparisonLayout`). Each image is
 * fitted to its cell and centred, smoothed when it shrinks.
 */
export function renderComparison(row: ContactRow, references: Raster[]): Raster {
  const layout = comparisonLayout(row.number, row.images.length, references.length);
  const out = createRaster(layout.width, layout.height);
  for (let i = 0; i < out.data.length; i += 4) out.data.set(BACKDROP, i);
  const images = { image: row.images, reference: references };
  const seen = { image: 0, reference: 0 };
  for (const box of layout.cells) {
    if (box.kind === "number") {
      drawDigits(out, String(row.number), box.x, box.y, COMPARE_DIGIT_SCALE, INK);
      continue;
    }
    const kind = box.kind as "image" | "reference";
    const image = images[kind][seen[kind]++] as Raster;
    fill(out, box.x, box.y, box.width, box.height, kind === "image" ? CELL : REFERENCE_CELL);
    const scaled = fit(image, COMPARE_CELL_PX, true);
    blit(
      out,
      scaled,
      box.x + Math.floor((box.width - scaled.width) / 2),
      box.y + Math.floor((box.height - scaled.height) / 2),
    );
  }
  return out;
}

/**
 * The picture of candidates side by side from the same angles: a column per candidate, headed by
 * its number, a row per turntable view labelled at its left; a candidate without a view leaves its
 * cell empty.
 */
export function renderViewsComparison(
  columns: Array<{ number: number; views: Array<Raster | undefined> }>,
): Raster {
  const labelW = Math.max(...TURNTABLE_VIEWS.map((v) => textWidth(v.name, DIGIT_SCALE)));
  const imageX = PAD + labelW + PAD;
  const headerH = 5 * COMPARE_DIGIT_SCALE + PAD;
  const rowH = COMPARE_CELL_PX + PAD;
  const out = createRaster(
    Math.max(imageX + columns.length * (COMPARE_CELL_PX + PAD), PREVIEW_MIN_PX),
    Math.max(PAD + headerH + TURNTABLE_VIEWS.length * rowH, PREVIEW_MIN_PX),
  );
  for (let i = 0; i < out.data.length; i += 4) out.data.set(BACKDROP, i);
  TURNTABLE_VIEWS.forEach((view, row) => {
    const y = PAD + headerH + row * rowH;
    drawText(
      out,
      view.name,
      PAD,
      y + Math.floor((COMPARE_CELL_PX - 5 * DIGIT_SCALE) / 2),
      DIGIT_SCALE,
      INK,
    );
    columns.forEach((column, col) => {
      const x = imageX + col * (COMPARE_CELL_PX + PAD);
      fill(out, x, y, COMPARE_CELL_PX, COMPARE_CELL_PX, CELL);
      const image = column.views[row];
      if (!image) return;
      const scaled = fit(image, COMPARE_CELL_PX, true);
      blit(
        out,
        scaled,
        x + Math.floor((COMPARE_CELL_PX - scaled.width) / 2),
        y + Math.floor((COMPARE_CELL_PX - scaled.height) / 2),
      );
    });
  });
  columns.forEach((column, col) =>
    drawDigits(
      out,
      String(column.number),
      imageX + col * (COMPARE_CELL_PX + PAD),
      PAD,
      COMPARE_DIGIT_SCALE,
      INK,
    ),
  );
  return out;
}

/**
 * The indexes of the key frames shown for `length` items: every `flagged` index (the frames a
 * check flagged, which the person must see to judge the strip), then the rest of `count` spread
 * evenly over the frames not flagged, first and last included. Sorted; more than `count` only when
 * more frames are flagged.
 */
export function keyIndexes(
  length: number,
  count = MAX_KEY_FRAMES,
  flagged: Iterable<number> = [],
): number[] {
  const shown = new Set([...flagged].filter((i) => Number.isInteger(i) && i >= 0 && i < length));
  const rest = Array.from({ length }, (_, i) => i).filter((i) => !shown.has(i));
  const slots = Math.max(0, count - shown.size);
  if (rest.length <= slots) rest.forEach((i) => shown.add(i));
  else if (slots === 1) shown.add(rest[0] as number);
  else
    for (let k = 0; k < slots; k++)
      shown.add(rest[Math.round((k * (rest.length - 1)) / (slots - 1))] as number);
  return [...shown].sort((a, b) => a - b);
}

/** The 0-based frames a strip's reasons flagged: every frame a failing reason names. */
export function flaggedFrames(reasons: ContactCandidate["reasons"]): number[] {
  return [...new Set((reasons ?? []).filter((r) => !r.passed).flatMap((r) => r.frames ?? []))].map(
    (f) => f - 1,
  );
}

/**
 * The 0-based frames animation QA's deterministic checks flag on a staged strip, under the run's
 * profile: the frames a person must see on the contact sheet. None when the checks cannot run
 * (no profile, or a profile whose animation thresholds are invalid). When the family's template
 * is undecided (no call is made here), its contact, footprint and loop-seam checks are pending, so
 * no frame they would flag can be ruled out: every frame is flagged, and the sheet shows them all.
 */
export function stripQaFlags(
  frames: Raster[],
  spec: AssetSpec,
  profile: TargetProfile | undefined,
): number[] {
  const first = frames[0];
  if (!profile || !first) return [];
  const frame = { width: first.width, height: first.height };
  try {
    const report = animationQa(
      {
        frames,
        frame,
        // The spec's anchor, else the bottom centre of the frame, as animation-qa takes it.
        anchor: spec.anchor ?? { x: Math.floor(frame.width / 2), y: frame.height - 1 },
        family: spec.animationFamily ?? "strip",
        ...((spec.frames?.durationMs ?? profile.frames?.durationMs) !== undefined && {
          durationMs: (spec.frames?.durationMs ?? profile.frames?.durationMs) as number,
        }),
        ...(spec.gait !== undefined && { gait: spec.gait }),
        ...(spec.template !== undefined && { template: spec.template }),
      },
      profile,
      // QA measures alpha only, so the palette rule plays no part.
      resolveStyle(profile.style && { ...profile.style, color: { rule: "full" } }),
    );
    if (report.pending?.length) return frames.map((_, i) => i);
    return flaggedFrames(report.reasons);
  } catch {
    return [];
  }
}

function tryDecode(bytes: Uint8Array): Raster | undefined {
  try {
    return decodeImage(bytes);
  } catch {
    return undefined;
  }
}

/** What a run's contact sheet needs of a staged candidate. */
export interface ContactCandidate {
  id: string;
  file: string;
  mediaType: string;
  fields: Record<string, unknown>;
  artifacts?: string[];
  /** The candidate's QA reasons; a failing one's 1-based `frames` are always shown for a strip. */
  reasons?: Array<{ passed: boolean; frames?: number[] }>;
  /** The check id of the first reason that filtered the candidate; marks its row. */
  filteredBy?: string;
}

/** A candidate's number: the digits of its id (`c3` is 3). */
export function candidateNumber(id: string, fallback: number): number {
  const n = Number.parseInt(id.replace(/\D/g, ""), 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * The images of one staged candidate, by its kind's media trait: a model kind's turntable, a strip
 * kind's key frames, an image, an audio kind's waveform (one lane per channel; none when the
 * file does not decode).
 */
async function candidateImages(
  runDir: string,
  spec: AssetSpec,
  candidate: ContactCandidate,
  profile: TargetProfile | undefined,
  traits: KindTraits,
): Promise<Raster[]> {
  const media = mediaOf(spec.kind, traits);
  if (media === "audio") {
    try {
      const audio = decodeWav(new Uint8Array(await readFile(join(runDir, candidate.file))));
      return [waveformRaster(audio, CELL_PX)];
    } catch {
      return [];
    }
  }
  if (media === "model") {
    // Turntable frames are the view renders; the clip frames are not part of the turntable.
    const views = (candidate.artifacts ?? []).filter(
      (a) =>
        a.endsWith(".png") &&
        !basename(a).startsWith("clip-") &&
        !basename(a).endsWith("-frames.png"),
    );
    const images = await Promise.all(
      views.map(async (a) => tryDecode(new Uint8Array(await readFile(join(runDir, a))))),
    );
    return images.filter((i): i is Raster => i !== undefined);
  }
  if (!candidate.mediaType.startsWith("image/")) return [];
  const image = tryDecode(new Uint8Array(await readFile(join(runDir, candidate.file))));
  if (!image) return [];
  if (!isStripKind(spec.kind, traits)) return [image];
  // The frame layout the strip kind's output carries; a record without one is cut by its spec.
  const layout = frameLayoutOf(candidate.fields);
  const width = layout?.width ?? spec.frames?.width;
  const height = layout?.height ?? spec.frames?.height ?? image.height;
  if (width === undefined || height !== image.height || image.width % width !== 0) return [image];
  const all = splitStrip(image, { width, height });
  const flagged = [...flaggedFrames(candidate.reasons), ...stripQaFlags(all, spec, profile)];
  return keyIndexes(all.length, MAX_KEY_FRAMES, flagged).map((i) => all[i] as Raster);
}

/**
 * Writes `<runDir>/contact.png` for rows and references, and, when there are references, each
 * row's comparison picture but a filtered row's (`comparisonFile`): none when `comparisons` is
 * false, only the rows it holds the numbers of when it is a set. Returns the sheet's file name and
 * layout, and the comparison files written.
 */
export async function writeContactRows(
  runDir: string,
  rows: ContactRow[],
  references: Raster[],
  options: { comparisons?: boolean | ReadonlySet<number> } = {},
): Promise<{ file: string; cells: ContactCellBox[]; comparisons: string[] } | undefined> {
  if (rows.length === 0) return undefined;
  const sheet = renderContact(rows, references);
  await writeFile(join(runDir, CONTACT_SHEET_FILE), encodePng(sheet.raster));
  const comparisons: string[] = [];
  const compared = options.comparisons ?? true;
  if (compared !== false && references.length > 0)
    for (const row of rows) {
      if (row.filteredBy !== undefined || (compared !== true && !compared.has(row.number)))
        continue;
      const file = comparisonFile(row.number);
      await writeFile(join(runDir, file), encodePng(renderComparison(row, references)));
      comparisons.push(file);
    }
  return { file: CONTACT_SHEET_FILE, cells: sheet.cells, comparisons };
}

/** Writes `VIEWS_COMPARISON_FILE` for the unfiltered candidates that have a view image. */
async function writeViewsComparison(runDir: string, candidates: ContactCandidate[]): Promise<void> {
  const columns = await Promise.all(
    candidates
      .filter((c) => c.filteredBy === undefined)
      .map(async (c, index) => {
        const views = await Promise.all(
          TURNTABLE_VIEWS.map(async (view) => {
            const artifact = (c.artifacts ?? []).find((a) => basename(a) === `${view.name}.png`);
            return artifact
              ? tryDecode(new Uint8Array(await readFile(join(runDir, artifact))))
              : undefined;
          }),
        );
        return { number: candidateNumber(c.id, index + 1), views };
      }),
  );
  if (columns.some((c) => c.views.some((v) => v)))
    await writeFile(join(runDir, VIEWS_COMPARISON_FILE), encodePng(renderViewsComparison(columns)));
}

/**
 * Writes the contact sheet of a run's staged candidates: stills beside `references` (image
 * bytes), a row of key frames per strip, turntable frames per 3D character; and with references,
 * each passing candidate's comparison picture, but an audio kind's. Returns the sheet's file name, or undefined when no
 * candidate has an image to show.
 */
export async function writeContact(
  runDir: string,
  spec: AssetSpec,
  candidates: ContactCandidate[],
  references: Uint8Array[],
  /** The run's profile: a staged strip's row then always shows the frames animation QA flags. */
  profile?: TargetProfile,
  /** The kinds' `media` and `frames` traits: a strip kind's candidate is shown as its key frames. */
  traits: KindTraits = CORE_REGISTRY,
): Promise<string | undefined> {
  const rows: ContactRow[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const images = await candidateImages(runDir, spec, candidate, profile, traits);
    if (images.length > 0)
      rows.push({
        number: candidateNumber(candidate.id, index + 1),
        images,
        ...(candidate.filteredBy !== undefined && { filteredBy: candidate.filteredBy }),
      });
  }
  const refs = references.map(tryDecode).filter((r): r is Raster => r !== undefined);
  if (mediaOf(spec.kind, traits) === "model") await writeViewsComparison(runDir, candidates);
  // A waveform beside pictures compares nothing: an audio candidate's preview is its master.
  return (
    await writeContactRows(runDir, rows, refs, {
      comparisons: mediaOf(spec.kind, traits) !== "audio",
    })
  )?.file;
}
