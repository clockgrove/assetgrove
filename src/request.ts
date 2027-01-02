import { FIGURES_ONLY, figureNotes, isFigureNote, styleFigureScope } from "./proportions.ts";
import { isLfsPointer } from "./library/lfs.ts";
import { createHash } from "node:crypto";
import { frameSize } from "./frames.ts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { READ_IMAGE_TYPES } from "./image/decode.ts";
import { checkPixelCount, checkStripSize, imageSize } from "./image/size.ts";
import { sentImage } from "./image/sent.ts";
import { createRaster, decodeImage, encodeModelPng, parseHex, setPixel } from "./image/raster.ts";
import { InputError } from "./errors.ts";
import { FIGURE_ROOM } from "./figure-margin.ts";
import { lfsPullCommand } from "./library/lfs.ts";
import { noteRead } from "./local-use.ts";
import { COMPOSITION_FRAME_LINE, compositionInstruction, compositionLabel } from "./composition.ts";
import type { LoadedComposition } from "./composition.ts";
import { appliedColors, pixelRendering } from "./style.ts";
import type {
  AssetSpec,
  BibleLook,
  LoadedReference,
  Size,
  StyleBible,
  StyleProfile,
  TargetProfile,
} from "./types.ts";
import type { LocalImage } from "./local-use.ts";

/**
 * The request line that replaces the still's subject-on-a-plain-background line. It lives
 * here, not in full-frame.ts, which imports the transform core: request.ts importing it closed a
 * cycle (material/engine → request → full-frame → transform/run → material/engine).
 */
export const FULL_FRAME_LINE =
  "A whole scene that fills the image edge to edge: every pixel opaque, no transparent, empty or plain background, no border.";

/**
 * Request building: model inputs come from the asset spec and the style bible, never from freehand
 * text. References (subject images, the perspective sample and a palette swatch) go as images.
 */

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The prompt with the author's note appended; the prompt itself when there is no note. */
export function withNote(prompt: string, note: string | undefined): string {
  return note !== undefined && note.trim() !== ""
    ? `${prompt}\nAuthor's note: ${note.trim()}`
    : prompt;
}

/** Media type from the file's own signature, so no list of formats or extensions is kept. */
export function sniffMediaType(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8) return "image/jpeg";
  if (head.subarray(0, 4).toString("latin1") === "RIFF") {
    return head.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp" : "audio/wav";
  }
  if (head.subarray(4, 8).toString("latin1") === "ftyp") {
    // An ISO base media file names what it holds in its brands: the major, then the compatible.
    const end = Math.min(head.readUInt32BE(0), bytes.length);
    const brands = [head.subarray(8, 12).toString("latin1")];
    for (let at = 16; at + 4 <= end; at += 4)
      brands.push(Buffer.from(bytes.subarray(at, at + 4)).toString("latin1"));
    if (brands.includes("heic") || brands.includes("heix")) return "image/heic";
    if (brands[0] === "mif1") return "image/heif";
  }
  return "application/octet-stream";
}

export { isLfsPointer };
/** A WebP whose RIFF container holds its declared length and starts with an image chunk. */
function wellFormedWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 20) return false;
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunk = view.subarray(12, 16).toString("latin1");
  return view.readUInt32LE(4) + 8 <= bytes.length && ["VP8 ", "VP8L", "VP8X"].includes(chunk);
}

/**
 * Why the bytes are not a usable reference image, or undefined when they are one: the signature
 * must name an image type and the image must decode. For WebP references, check the
 * container and declared pixel count without decoding.
 */
export function referenceImageProblem(bytes: Uint8Array, path?: string): string | undefined {
  if (isLfsPointer(bytes)) {
    return path === undefined
      ? "is a Git LFS pointer, not the image: fetch the LFS objects with `git lfs pull` and run again"
      : `is a Git LFS pointer, not the image: fetch it with \`${lfsPullCommand(path, "file")}\` and run again`;
  }
  const mediaType = sniffMediaType(bytes);
  if (!mediaType.startsWith("image/"))
    return `is not an image of a type Assetgrove reads (${READ_IMAGE_TYPES.join(", ")})`;
  try {
    if (mediaType === "image/webp") {
      checkPixelCount(imageSize(bytes));
      return wellFormedWebp(bytes) ? undefined : "is not a decodable image/webp";
    }
    decodeImage(bytes);
  } catch (error) {
    return `is not a decodable ${mediaType}: ${(error as Error).message}`;
  }
  return undefined;
}

/**
 * Loads a reference image for a model call. Every reference reaches the model through here, so a
 * file that is not a decodable image (such as a Git LFS pointer) is refused as invalid input
 * before anything is spent. It goes on as `sentImage` gives it: as displayed, without its
 * metadata. When that is not the file itself, the file's own hash and type are in `region`, as a
 * source image's are (src/image/region.ts).
 */
export async function loadReference(
  path: string,
  role: string,
  baseDir: string,
): Promise<LoadedReference> {
  const full = resolve(baseDir, path);
  const name = `the ${role} image ${full}`;
  let file: Uint8Array;
  try {
    file = new Uint8Array(await readFile(full));
  } catch (error) {
    throw new InputError(`cannot read ${name}`, { cause: error });
  }
  const pointer = isLfsPointer(file) ? referenceImageProblem(file, full) : undefined;
  if (pointer) throw new InputError(`${name} ${pointer}`);
  const sent = await sentImage(file, name);
  const problem = referenceImageProblem(sent.bytes, full);
  if (problem) throw new InputError(`${name} ${problem}`);
  const local = noteRead(full, path, file);
  return { role, path, ...sent, sha256: sha256(sent.bytes), ...(local && { local }) };
}

/**
 * A reference that shows part of a picture, or the picture encoded again: a frame, a crop, a
 * thumbnail. It keeps the picture's `use: local`, so the picture's pixels are refused in any form
 * (`Caller.record`). `from` is the picture: a reference, or what `noteRead` gave for its file.
 */
export function partReference(
  part: { role: string; path: string; bytes: Uint8Array; mediaType?: string },
  from: { local?: LocalImage | undefined },
): LoadedReference {
  return {
    mediaType: "image/png",
    ...part,
    sha256: sha256(part.bytes),
    ...(from.local && { local: from.local }),
  };
}

/** A swatch image of the palette: one 16 px square per colour, in bible order. */
export function paletteSwatch(palette: string[]): LoadedReference {
  const cell = 16;
  const raster = createRaster(cell * Math.max(palette.length, 1), cell);
  palette.forEach((hex, i) => {
    const [r, g, b] = parseHex(hex);
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) setPixel(raster, i * cell + x, y, [r, g, b, 255]);
    }
  });
  const bytes = encodeModelPng(raster);
  return {
    role: "palette",
    path: "(palette swatch)",
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
}

export interface BibleInputs {
  /** References of the spec's subject (character sheets, turnarounds, props). */
  subject: LoadedReference[];
  perspective: LoadedReference;
  palette: LoadedReference;
  /** A still's composition reference, sent after the subject references; absent without one. */
  composition?: LoadedComposition;
  /** A full-frame still: asked as a whole opaque scene, edge to edge. */
  fullFrame?: boolean;
  /** Flat ground requested only when the cut-out route lacks native alpha. */
  ground?: string;
}

/** The references a still sends, in order: subject, composition (when given), perspective, palette. */
export function stillReferences(refs: BibleInputs): LoadedReference[] {
  return [
    ...refs.subject,
    ...(refs.composition !== undefined ? [refs.composition.reference] : []),
    refs.perspective,
    refs.palette,
  ];
}

export function subjectOf(spec: AssetSpec): string {
  return spec.subject ?? spec.assetId;
}

class LikenessError extends InputError {
  readonly reason: "animation" | "identity";

  constructor(reason: LikenessError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

export function checkLikeness(spec: AssetSpec, still: boolean, locked = false): void {
  if (spec.likeness === undefined || spec.likeness === "exact") return;
  if (spec.likeness !== "concept") throw new InputError("likeness must be exact or concept");
  if (!still)
    throw new LikenessError(
      "animation",
      "likeness concept requires a still and cannot be used for animation frames",
    );
  if (locked)
    throw new LikenessError(
      "identity",
      `likeness concept conflicts with the identity lock for "${subjectOf(spec)}"`,
    );
}

export const PERSPECTIVE_ONLY =
  "The perspective sample shows only eye height, angle and distance, and no thing, person, place or light from it belongs in this picture.";

export function pictureDirection(description: string): string {
  return `For this picture, the following description overrides any conflicting bible subject details: ${description}`;
}

export const CONCEPT_DIRECTION =
  "Keep what the subject is and its named features. Compose the image, pose the subject and draw it anew without copying the subject references.";

export function subjectReferences(spec: AssetSpec, bible: StyleBible) {
  const subject = subjectOf(spec);
  return bible.references.filter(
    (r) =>
      r.subject === subject &&
      r.role !== "perspective" &&
      (r.look === undefined || r.look === spec.look),
  );
}

export function missingSubject(subject: string): string {
  return `the style bible has no reference images for subject "${subject}": use \`bible anchor add --bible <BIBLE.md> --role positive --subject <id> --image <file>\` (define a new subject with \`bible add-subject\` first). To design a new subject, use \`plan\` then \`apply\``;
}

export const MISSING_PERSPECTIVE =
  "the style bible names no perspective sample: set `perspective` with `bible perspective --bible <BIBLE.md> --path <positive-anchor-path>`";

export function bibleInputPaths(spec: AssetSpec, bible: StyleBible) {
  lookOf(spec, bible);
  const refs = subjectReferences(spec, bible);
  if (refs.length === 0) throw new InputError(missingSubject(subjectOf(spec)));
  if (bible.perspective === undefined) throw new InputError(MISSING_PERSPECTIVE);
  return { subject: refs, perspective: bible.perspective };
}

export async function loadBibleInputs(
  spec: AssetSpec,
  bible: StyleBible,
  bibleDir: string,
): Promise<BibleInputs> {
  const paths = bibleInputPaths(spec, bible);
  return {
    subject: await Promise.all(paths.subject.map((r) => loadReference(r.path, r.role, bibleDir))),
    perspective: await loadReference(paths.perspective, "perspective", bibleDir),
    palette: paletteSwatch(bible.palette),
  };
}

export interface FrameGrid {
  frame: Size;
  count: number;
  durationMs?: number;
  /** The asked art height in art pixels, set only under pixel rendering. */
  artHeight?: number;
  /**
   * A full-frame still with no frame size from the spec or the profile: it keeps the
   * model's own size, so its request names none. `frame` is a placeholder until the image returns.
   */
  unsized?: true;
}

/**
 * The still prompt asks pixel art this many times the asked art height, so a model's size miss is
 * finer than asked and can be resampled onto the asked grid (docs/decisions/stills.md#pixel-art-comes-out-at-the-asked-art-height).
 */
export const PIXEL_ASK_FACTOR = 2;

export function frameGrid(
  spec: AssetSpec,
  profile: TargetProfile,
  defaultCount: number,
): FrameGrid {
  const frame = frameSize(spec, profile);
  const count = spec.frames?.count ?? defaultCount;
  const max = profile.frames?.maxEdge;
  if (max !== undefined && (frame.width > max || frame.height > max)) {
    throw new InputError(
      `frame ${frame.width}x${frame.height} exceeds the profile's ${max} px frame edge`,
    );
  }
  if (!Number.isInteger(count) || count < 1) throw new InputError(`invalid frame count: ${count}`);
  checkStripSize(frame, count);
  const artHeight = spec.frames?.artHeight;
  if (
    artHeight !== undefined &&
    (!Number.isInteger(artHeight) || artHeight < 1 || artHeight > frame.height)
  ) {
    throw new InputError(
      `frames.artHeight ${artHeight} must be a whole number from 1 to the frame height ${frame.height}`,
    );
  }
  const durationMs = spec.frames?.durationMs ?? profile.frames?.durationMs;
  const grid: FrameGrid =
    durationMs === undefined ? { frame, count } : { frame, count, durationMs };
  if (artHeight !== undefined && pixelRendering(profile.style)) grid.artHeight = artHeight;
  return grid;
}

function lookOf(spec: AssetSpec, bible: StyleBible): BibleLook | undefined {
  if (spec.look === undefined) return undefined;
  const look = bible.looks?.[spec.look];
  if (!look) throw new InputError(`the style bible declares no look "${spec.look}"`);
  return look;
}

/** The bible's shared style notes, then the notes of the spec's look, if it has one. */
export function styleNotes(
  spec: AssetSpec,
  bible: StyleBible,
  context?: "frame" | "pieces" | "piece",
): string[] {
  const notes = [...(bible.notes ?? []), ...(lookOf(spec, bible)?.notes ?? [])];
  if (context === "pieces") return notes.filter((note) => !isFigureNote(note));
  const subject = subjectOf(spec);
  const entry = bible.subjects?.[subject];
  const scope =
    context === "piece" && spec.fields?.["kind"] === "character"
      ? "figure"
      : styleFigureScope(bible, subject, spec.kind);
  if (scope === "none" || (context === "piece" && scope === "unknown"))
    return notes.filter((note) => !isFigureNote(note));
  const scoped = figureNotes(
    notes,
    [entry?.description, spec.description].filter(Boolean).join("; "),
    context === "frame",
  );
  if (scope === "figure") return scoped;
  return scoped.map((note, i) => (isFigureNote(notes[i]!) ? `${FIGURES_ONLY} ${note}` : note));
}

const FULL_COLOUR =
  "the world's leading colours. Paint each colour named in a description as named, even outside this palette.";

export const FULL_COLOUR_CHECK =
  "The palette sets the mood. A named colour outside it is correct. A different hue in its place, such as grey or brown instead of yellow-green, is a fault.";

export function paletteLine(
  source: Pick<StyleBible, "palette" | "colorRule">,
  color?: StyleProfile["color"],
): string {
  const bible = appliedColors(source, color);
  const colours = bible.palette.join(", ");
  return bible.colorRule === "full"
    ? `Palette (${colours}): ${FULL_COLOUR}`
    : `Palette, use only these colours: ${colours}.`;
}

function styleLines(spec: AssetSpec, bible: StyleBible, context?: "frame" | "pieces"): string[] {
  const lines = [paletteLine(bible)];
  if (bible.mood?.length) lines.push(`Mood: ${bible.mood.join(", ")}.`);
  for (const note of styleNotes(spec, bible, context)) lines.push(`Style note: ${note}`);
  return lines;
}

export function subjectLine(spec: AssetSpec, bible: StyleBible): string {
  const subject = subjectOf(spec);
  const description = bible.subjects?.[subject]?.description;
  const line = description ? `Subject: ${subject}, ${description}.` : `Subject: ${subject}.`;
  return spec.description ? `${line}\n${pictureDirection(spec.description)}` : line;
}

function lettering(spec: AssetSpec): string[] {
  return spec.paintedWords
    ? [
        `Paint exactly these words in order, preserving case and punctuation, with no other text: ${JSON.stringify(spec.paintedWords)}`,
      ]
    : [];
}

export function groundLine(hex: string): string {
  return `Use one flat, uniform ${hex} background outside the subject only, exempt from the palette. No shadow, gradient or reflected background colour on the subject.`;
}

/** The key pose (or a still): a text-and-reference generation. */
export function buildStillPrompt(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  refs: BibleInputs,
): string {
  const match =
    spec.likeness === "concept"
      ? `${CONCEPT_DIRECTION} Match the camera angle to the perspective sample.`
      : "Match the subject's identity to the subject references and the camera angle to the perspective sample.";
  const pose = spec.animationFamily
    ? `Key pose for the "${spec.animationFamily}" animation.`
    : refs.composition !== undefined
      ? COMPOSITION_FRAME_LINE
      : refs.fullFrame === true
        ? "A still scene."
        : "A still sprite.";
  return [
    `Game ${refs.fullFrame ? "scene" : "sprite"} for the style bible version ${bible.version}.`,
    subjectLine(spec, bible),
    pose,
    ...(grid.frame.width ? [compositionLine(grid.frame)] : []),
    ...lettering(spec),
    ...(refs.fullFrame === true ? [FULL_FRAME_LINE] : refs.composition ? [] : [FIGURE_ROOM]),
    ...(refs.fullFrame || grid.unsized === true
      ? []
      : grid.artHeight === undefined
        ? [
            `It will be scaled to a ${grid.frame.width}x${grid.frame.height} px frame, so keep the silhouette readable.`,
          ]
        : pixelAskLines(grid)),
    `Reference images, in order: ${[...refs.subject.map((r) => r.role), ...(refs.composition !== undefined ? ["composition reference"] : []), "perspective sample", "palette swatch"].join(", ")}. ${match}`,
    PERSPECTIVE_ONLY,
    ...(refs.composition !== undefined
      ? [`Composition reference: ${compositionInstruction(refs.composition)}`]
      : []),
    ...styleLines(spec, bible),
    ...(refs.ground ? [groundLine(refs.ground)] : []),
  ].join("\n");
}

/** One animation frame: a reference-guided edit of the key pose. */
export function buildFramePrompt(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  index: number,
): string {
  return [
    `Edit this key pose into frame ${index + 1} of ${grid.count} of the "${spec.animationFamily ?? "animation"}" animation loop.`,
    subjectLine(spec, bible),
    "Keep the same character, proportions, colours, camera angle, scale and background; change only the pose for this point in the motion.",
    ...styleLines(spec, bible, "frame"),
  ].join("\n");
}

/**
 * The labelled layout of an image request, used only on a route to a Gemini image model
 * (`Route.imageModel`): the look and style text first, then each image with its role beside it,
 * then the subject and pose text. `Caller.image` puts the chosen style references, each with
 * `STYLE_REFERENCE_LABEL`, before the call's own references. Its own words never ask for pixel art
 * or a sprite; the bible's, the look's and the author's text pass through as written.
 */
export interface PromptLayout {
  /** The look and style instruction, sent first. */
  style: string;
  /**
   * One label per reference the call sends, in the same order, each sent just before its image; a
   * pair is chosen by whether the call sends style references.
   */
  labels: LayoutLabel[];
  /** The subject and pose text, sent last. */
  subject: string;
}

/** A label, or one with style references sent and one without. */
export type LayoutLabel = string | { styled: string; plain: string };

/** Sent before each style reference image on the labelled layout. */
export const STYLE_REFERENCE_LABEL =
  "Style reference, the game's approved art: copy its rendering, line, shading and texture exactly. Do not copy its subject.";

/** Added to the style text on the labelled layout when the call sends style references. */
export const STYLE_REFERENCE_LEAD =
  "The style reference images that follow show this look: the new image must look as if it were drawn by the same hand.";

/**
 * Closes the labelled layout's text when the call sends style references: the rendering
 * comes from the style references alone, whatever the other references look like.
 */
export const STYLE_REFERENCE_CLOSE =
  "Draw it exactly as the style reference images are drawn: their line weight, fills, shading and texture. The other reference images give only shape, identity, camera angle or colours, never the rendering.";

/** `STYLE_REFERENCE_LEAD` for a layout with no style text of its own (`plainLayout`). */
export const STYLE_REFERENCE_PLAIN_LEAD =
  "The style reference images that follow show the game's look: the new image must look as if it were drawn by the same hand.";

/** The label of one of the bible's inputs on the labelled layout, by its role. */
export function referenceLabel(
  ref: LoadedReference,
  bible: StyleBible,
  likeness?: AssetSpec["likeness"],
): LayoutLabel {
  if (ref.role === "perspective")
    return `Perspective sample: match only its camera angle${bible.perspectiveDescription ? ` (${bible.perspectiveDescription})` : ""}, nothing else. ${PERSPECTIVE_ONLY}`;
  if (ref.role === "palette" && bible.colorRule === "full") {
    const plain = `Palette swatch: ${FULL_COLOUR}`;
    return { plain, styled: `${plain} Follow the rendering of the style references.` };
  }
  if (ref.role === "palette")
    return {
      styled: "Palette swatch: use only these colours, in the style the style references show.",
      plain: "Palette swatch: use only these colours.",
    };
  if (likeness === "concept")
    return `Subject reference (${ref.role}): use only the idea and named features. Leave its pose, composition and rendering behind.`;
  return `Subject reference (${ref.role}): take only the subject's shape, proportions and identity from it, never its rendering, shading, lighting, colours or texture.`;
}

/**
 * The labelled layout of an image call that brings none of its own : its prompt last,
 * each reference after a label naming its role.
 */
export function plainLayout(prompt: string, references: LoadedReference[]): PromptLayout {
  return {
    style: "",
    labels: references.map(
      (r) => `Reference image (${r.role}): use it as the instructions below describe.`,
    ),
    subject: prompt,
  };
}

/** The look and style text of the labelled layout: the palette, mood and style notes. */
export function styleText(
  spec: AssetSpec,
  bible: StyleBible,
  extra: string[] = [],
  context?: "frame" | "pieces",
): string {
  return ["Look and style of the image:", ...styleLines(spec, bible, context), ...extra].join("\n");
}

export function compositionLine({ width, height }: Size): string {
  const shape = width === height ? "square" : width > height ? "wide landscape" : "tall portrait";
  return `Compose for a ${shape} frame (${width}:${height}). Stretch nothing and keep every important detail clear of the edges.`;
}

export function scaledLine(grid: FrameGrid, what = "The image"): string {
  return `${what} will be scaled down to ${grid.frame.width}x${grid.frame.height} px, so keep the silhouette clear and readable.`;
}

/**
 * Under pixel rendering with an asked art height, the size lines that replace the frame-size line:
 * the subject's own height in art pixels, `PIXEL_ASK_FACTOR` times the asked height, measured from
 * its top to its bottom whatever its width, since models otherwise size a wide subject by its width.
 */
export function pixelAskLines(grid: FrameGrid, sheet = false): string[] {
  if (grid.artHeight === undefined) return [];
  const tall = grid.artHeight * PIXEL_ASK_FACTOR;
  const subject = sheet ? "each figure" : "the subject itself";
  const fills = sheet ? "most of its cell's height" : "most of the image's height";
  return [
    `Detailed pixel art on a fine grid: ${subject} measures about ${tall} art pixels from its top to its bottom, whatever its width (a wide subject is wider than ${tall} art pixels, never shorter), and fills ${fills}.`,
    "Every art pixel is one crisp square block of image pixels, all the same size; no smoothing, blur or anti-aliasing.",
  ];
}

/** The still's labelled layout (`buildStillPrompt`'s counterpart on a Gemini image route). */
export function stillLayout(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  refs: BibleInputs,
  note?: string,
): PromptLayout {
  const pose = spec.animationFamily
    ? `Draw the key pose for the "${spec.animationFamily}" animation.`
    : "Draw a single still image of the subject.";
  return {
    style: styleText(spec, bible),
    labels: [
      ...refs.subject.map((r) => referenceLabel(r, bible, spec.likeness)),
      ...(refs.composition !== undefined ? [compositionLabel(refs.composition)] : []),
      ...[refs.perspective, refs.palette].map((r) => referenceLabel(r, bible)),
    ],
    subject: withNote(
      [
        subjectLine(spec, bible),
        pose,
        ...(grid.frame.width ? [compositionLine(grid.frame)] : []),
        ...(spec.likeness === "concept" ? [CONCEPT_DIRECTION] : []),
        ...lettering(spec),
        ...(refs.composition !== undefined
          ? [COMPOSITION_FRAME_LINE]
          : refs.fullFrame === true
            ? []
            : [FIGURE_ROOM, ...(refs.ground ? [] : ["Use a plain background."])]),
        ...(refs.fullFrame === true ? [FULL_FRAME_LINE] : []),
        ...(refs.fullFrame || grid.unsized === true
          ? []
          : grid.artHeight === undefined
            ? [scaledLine(grid)]
            : pixelAskLines(grid)),
        // The palette restated beside the subject: Nano Banana 3 drew the subject's own
        // colours when the palette was named only in the look text before the images.
        bible.colorRule === "full"
          ? paletteLine(bible)
          : `Colour it only in the palette's colours (${bible.palette.join(", ")}), even where the subject's real colours differ.`,
        ...(refs.ground ? [groundLine(refs.ground)] : []),
      ].join("\n"),
      note,
    ),
  };
}

/** One animation frame's labelled layout: the key pose to edit, labelled as such. */
export function frameLayout(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  index: number,
  note?: string,
): PromptLayout {
  return {
    style: styleText(spec, bible, [], "frame"),
    labels: [
      "The approved key pose to edit: keep its character, proportions, colours, rendering, camera angle, scale and background.",
    ],
    subject: withNote(
      [
        `Edit the key pose into frame ${index + 1} of ${grid.count} of the "${spec.animationFamily ?? "animation"}" animation loop.`,
        subjectLine(spec, bible),
        "Change only the pose for this point in the motion.",
      ].join("\n"),
      note,
    ),
  };
}

/** One piece of text that came from a shared file (the style bible), with where it came from. */
export interface SharedText {
  source: string;
  text: string;
}

/** The bible fields that hold free text. */
export interface SharedTextSource {
  notes?: string[];
  mood?: string[];
  perspectiveDescription?: string;
  subjects?: Record<string, { description: string }>;
  looks?: Record<string, { notes?: string[] } | object>;
}

/** The bible's free text: shared notes, mood, subject descriptions and look notes. */
export function sharedTexts(bible: SharedTextSource): SharedText[] {
  const out: SharedText[] = [];
  const add = (source: string, text: string | undefined) => {
    if (text !== undefined && text.trim().length > 0) out.push({ source, text });
  };
  (bible.notes ?? []).forEach((t, i) => add(`bible.notes[${i}]`, t));
  (bible.mood ?? []).forEach((t, i) => add(`bible.mood[${i}]`, t));
  add("bible.perspectiveDescription", bible.perspectiveDescription);
  for (const [name, subject] of Object.entries(bible.subjects ?? {}))
    add(`bible.subjects.${name}.description`, subject.description);
  for (const [name, look] of Object.entries(bible.looks ?? {}))
    ((look as { notes?: string[] }).notes ?? []).forEach((t, i) =>
      add(`bible.looks.${name}.notes[${i}]`, t),
    );
  return out;
}

/** The result fields that carry free text, where bible prose can appear. */
const PROSE_FIELDS: ReadonlySet<string> = new Set(["prompt", "reason", "message", "text"]);

/**
 * A tool result's fields with shared-file text moved under `sharedText: [{source, text}]` (design
 * section 10): every occurrence in a prose field (`prompt`, `reason`, `message`, `text`) is replaced
 * by `[sharedText:<n>]`, n the entry's index, and only the entries that occurred are listed. Paths,
 * ids and enum values are structure and are never rewritten. The records on disk are not changed.
 */
export function withSharedText<T extends Record<string, unknown>>(
  fields: T,
  shared: SharedText[],
): T & { sharedText: SharedText[] } {
  const found = new Map<number, SharedText>();
  // Longest first, so a text that contains another is replaced whole.
  const order = shared
    .map((_s, i) => i)
    .sort((a, b) => shared[b]!.text.length - shared[a]!.text.length);
  const walk = (value: unknown, prose: boolean): unknown => {
    if (typeof value === "string") {
      if (!prose) return value;
      let out = value;
      for (const i of order) {
        const entry = shared[i]!;
        if (!out.includes(entry.text)) continue;
        found.set(i, entry);
        out = out.split(entry.text).join(`[sharedText:${i}]`);
      }
      return out;
    }
    if (Array.isArray(value)) return value.map((v) => walk(v, prose));
    if (value !== null && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, walk(v, PROSE_FIELDS.has(k))]),
      );
    return value;
  };
  const walked = walk(fields, false) as T;
  const sharedText = [...found.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => e);
  return { ...walked, sharedText };
}
