/**
 * Commands that change a bible's reference images, and the palette swatch as image models get it
 * (#925). The front matter is edited in place (comments and key order kept), the edited bible is
 * validated before anything is written, and `version` is never touched: bumping it is the caller's.
 */
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import parseLicense from "spdx-expression-parse";
import { isMap, isSeq, parseDocument } from "yaml";
import {
  biblePalette,
  bibleReferences,
  loadBible,
  parseBible,
  perspectiveReference,
  requireInsideProject,
  splitFrontMatter,
  type BibleDocument,
} from "./bible.ts";
import { fill, PREVIEW_MIN_PX } from "./contact.ts";
import { drawText, textWidth } from "./image/digits.ts";
import { createRaster, encodePng, parseHex } from "./image/raster.ts";
import { imagePreview } from "./previews.ts";
import { InputError } from "./errors.ts";
import { decodeAs } from "./image/decode.ts";
import { exifOrientation } from "./image/file-metadata.ts";
import { loadSourceReference, regionBox } from "./image/region.ts";
import { imageSize } from "./model3d/scene.ts";
import { REFERENCE_VIEWS } from "./model3d/views.ts";
import { paletteSwatch, sha256 } from "./request.ts";
import type { BibleReference } from "./types.ts";

/** A refused value of a bible command; `field` names the option (`image`, `view`, `license`...). */
export class BibleFieldError extends InputError {
  readonly field: string;
  /** The values `field` takes, when it takes one of a fixed set. */
  readonly allowed: readonly string[] | undefined;

  constructor(
    field: string,
    message: string,
    options?: ErrorOptions & { allowed?: readonly string[] },
  ) {
    super(message, options);
    this.name = "BibleFieldError";
    this.field = field;
    this.allowed = options?.allowed;
  }
}

/** The roles an anchor takes. */
export const ROLES = ["positive", "negative"] as const;
type AnchorRole = (typeof ROLES)[number];

async function load(biblePath: string): Promise<BibleDocument> {
  try {
    return await loadBible(biblePath);
  } catch (error) {
    if (error instanceof InputError && !(error instanceof BibleFieldError))
      throw new BibleFieldError("bible", error.message, { cause: error });
    throw error;
  }
}

/** Every anchor of the bible at `path`, positive then negative, as its path and role. */
async function anchorList(path: string) {
  const { anchors } = (await loadBible(path)).data;
  return ROLES.flatMap((role) => anchors[role].map((a) => ({ path: a.path, role })));
}

/** `value` as one POSIX shell word. */
export const shellWord = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** The `bible anchor remove` that unlists `path`, as a command line and as the bible tool's arguments. */
function removeCommand(biblePath: string, path: string) {
  const args = ["bible", "anchor", "remove", "--bible", biblePath, "--path", path, "--json"];
  return {
    command: ["assetgrove", ...args].map(shellWord).join(" "),
    mcp: { tool: "bible", arguments: { action: "anchor-remove", bible: biblePath, path } },
  };
}

/** What an anchor command says about the look and `version`. */
function lookNotice(document: BibleDocument, changed: boolean) {
  return {
    changed,
    lookChanged: changed,
    version: document.data.version,
    notice: changed
      ? `The bible's look changed. Its version is still ${document.data.version}: bumping version is the caller's to do.`
      : "Nothing changed: the bible already lists this anchor.",
  };
}

const PREVIEW_CELL = 192;
const PREVIEW_PAD = 16;
const PREVIEW_COLUMNS = 4;
const PREVIEW_LABEL_SCALE = 4;
const PREVIEW_LABEL_ROW = 5 * PREVIEW_LABEL_SCALE + PREVIEW_PAD;

/** A phone-sized picture of the palette: large squares in a grid, each with its hex below it. */
function renderPaletteSwatch(palette: string[]) {
  const hexes = palette.length === 0 ? [undefined] : palette;
  const columns = Math.min(PREVIEW_COLUMNS, hexes.length);
  const rows = Math.ceil(hexes.length / columns);
  const pitchX = PREVIEW_CELL + PREVIEW_PAD;
  const pitchY = PREVIEW_CELL + PREVIEW_LABEL_ROW;
  const raster = createRaster(
    Math.max(PREVIEW_MIN_PX, PREVIEW_PAD + columns * pitchX),
    Math.max(PREVIEW_MIN_PX, PREVIEW_PAD + rows * pitchY),
  );
  fill(raster, 0, 0, raster.width, raster.height, [245, 245, 240, 255]);
  hexes.forEach((hex, i) => {
    const x = PREVIEW_PAD + (i % columns) * pitchX;
    const y = PREVIEW_PAD + Math.floor(i / columns) * pitchY;
    fill(
      raster,
      x,
      y,
      PREVIEW_CELL,
      PREVIEW_CELL,
      hex ? [...parseHex(hex), 255] : [255, 255, 255, 255],
    );
    if (!hex) return;
    const label = hex.replace(/^#/, "").toLowerCase();
    const labelX = x + Math.floor((PREVIEW_CELL - textWidth(label, PREVIEW_LABEL_SCALE)) / 2);
    drawText(raster, label, labelX, y + PREVIEW_CELL + 8, PREVIEW_LABEL_SCALE, [30, 30, 30, 255]);
  });
  return encodePng(raster);
}

/**
 * Writes the palette swatch `stage` sends with its calls, byte for byte, to `out`, and beside it
 * `<out without its extension>.preview-<hash>.png`, a phone-sized picture of the same palette, named
 * by its contents' hash so it never replaces another file. No model call.
 */
export async function writeBibleSwatch(options: { biblePath: string; out: string }) {
  const document = await load(options.biblePath);
  const palette = biblePalette(document.data);
  const swatch = paletteSwatch(palette);
  const out = resolve(options.out);
  // The preview's name carries its contents' hash, so it never replaces a different file: a file
  // already there with other bytes is refused before either file is written.
  const preview = renderPaletteSwatch(palette);
  const previewPath = `${out.slice(0, out.length - extname(out).length)}.preview-${sha256(preview).slice(0, 12)}.png`;
  if (existsSync(previewPath)) {
    const existing = new Uint8Array(await readFile(previewPath));
    if (sha256(existing) !== sha256(preview))
      throw new InputError(
        `${previewPath} already exists with other contents; move it or choose another --out`,
      );
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, swatch.bytes);
  await writeFile(previewPath, preview);
  const colours = palette.map((hex) => hex.replace(/^#/, "").toLowerCase()).join(", ");
  const caption = `palette of ${basename(document.path)} v${document.data.version}: ${colours || "no colours"}, left to right, top to bottom`;
  return {
    previews: [imagePreview(previewPath, "palette", caption)],
    bible: document.path,
    out,
    palette,
    mediaType: swatch.mediaType,
    sha256: swatch.sha256,
    width: 16 * Math.max(palette.length, 1),
    height: 16,
  };
}

/** True when `license` is one SPDX license ID, a `LicenseRef-*` or `NOASSERTION`. */
function isLicenseId(license: string): boolean {
  if (license === "NOASSERTION") return true;
  try {
    const node = parseLicense(license);
    return "license" in node && node.plus === undefined && node.exception === undefined;
  } catch {
    return false;
  }
}

function insideDir(file: string, dir: string): string | undefined {
  const rel = relative(realpathSync.native(dir), realpathSync.native(file));
  return rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)
    ? undefined
    : rel.split(sep).join("/");
}

/** The edited bible's text, checked as `loadBible` checks a bible; a refusal names `field`. */
function edit(
  document: BibleDocument,
  source: string,
  field: string,
  change: (doc: ReturnType<typeof parseDocument>) => void,
): string {
  const { front, prose } = splitFrontMatter(source);
  const doc = parseDocument(front);
  change(doc);
  const text = `---\n${doc.toString({ lineWidth: 0 })}---\n${prose}`;
  try {
    const parsed = parseBible(text, "style-bible", document.path);
    requireInsideProject(
      [...bibleReferences(parsed.data), ...perspectiveReference(parsed.data)].map((r) => r.path),
      document.dir,
      document.path,
    );
  } catch (error) {
    if (error instanceof InputError) throw new BibleFieldError(field, error.message);
    throw error;
  }
  return text;
}

/** Removes every anchor entry whose path `matches`, from both lists. */
function dropAnchors(doc: ReturnType<typeof parseDocument>, matches: (path: unknown) => boolean) {
  for (const role of ROLES) {
    const list = doc.getIn(["anchors", role]);
    if (isSeq(list))
      list.items = list.items.filter((item) => !(isMap(item) && matches(item.get("path"))));
  }
}

export interface AnchorAddOptions {
  biblePath: string;
  /** The image, optionally with a region or `use=local` (`<file>#xywh=...`, src/image/region.ts). */
  image: string;
  role: string;
  subject?: string;
  look?: string;
  view?: string;
  license?: string;
  /** Where a relative `image` is read from; the working directory when absent. */
  cwd?: string;
}

/**
 * Copies the image (only the region, when one is named) into the bible's folder and lists it as an
 * anchor. Each refusal names its field and writes nothing; the same image and fields again change
 * nothing.
 */
export async function addBibleAnchor(options: AnchorAddOptions) {
  if (!(ROLES as readonly string[]).includes(options.role))
    throw new BibleFieldError("role", `role must be positive or negative, got "${options.role}"`, {
      allowed: ROLES,
    });
  const role = options.role as AnchorRole;
  const document = await load(options.biblePath);
  const data = document.data;
  const { subject, look, view, license } = options;
  if (
    subject !== undefined &&
    !Object.hasOwn(data.subjects ?? {}, subject) &&
    !Object.hasOwn(data.identities, subject)
  )
    throw new BibleFieldError(
      "subject",
      `subject "${subject}" is not defined in the bible's subjects or identities`,
      { allowed: [...Object.keys(data.subjects ?? {}), ...Object.keys(data.identities)] },
    );
  if (look !== undefined && !Object.hasOwn(data.looks ?? {}, look))
    throw new BibleFieldError("look", `look "${look}" is not defined in the bible's looks`, {
      allowed: Object.keys(data.looks ?? {}),
    });
  if (view !== undefined && !Object.hasOwn(REFERENCE_VIEWS, view))
    throw new BibleFieldError(
      "view",
      `view "${view}" is not one of ${Object.keys(REFERENCE_VIEWS).join(", ")}`,
      { allowed: Object.keys(REFERENCE_VIEWS) },
    );
  if (license !== undefined && !isLicenseId(license))
    throw new BibleFieldError(
      "license",
      `license "${license}" is not an SPDX license ID, LicenseRef-* or NOASSERTION`,
    );
  if (license === undefined && data.referenceLicense === undefined)
    throw new BibleFieldError(
      "license",
      "the bible has no referenceLicense: pass --license with the image's terms (an SPDX ID, LicenseRef-* or NOASSERTION)",
    );
  const cwd = options.cwd ?? process.cwd();
  let image;
  try {
    image = await loadSourceReference(options.image, "--image", `${role}:anchor`, cwd);
  } catch (error) {
    if (error instanceof InputError) throw new BibleFieldError("image", error.message);
    throw error;
  }
  const inPlace = image.region ? undefined : insideDir(resolve(cwd, image.path), document.dir);
  // Bytes that are not the file's (a region, or an image `sentImage` changed) are named by their type.
  const reencoded = { "image/jpeg": ".jpg", "image/webp": ".webp" }[image.mediaType] ?? ".png";
  const ext = image.region ? reencoded : extname(image.path).toLowerCase() || ".img";
  const path =
    inPlace ??
    `anchors/${basename(image.path, extname(image.path))}-${image.sha256.slice(0, 12)}${ext}`;
  const target = join(document.dir, ...path.split("/"));
  const entry: BibleReference = {
    path,
    role,
    ...(subject !== undefined && { subject }),
    ...(look !== undefined && { look }),
    ...(view !== undefined && { view }),
    ...(license !== undefined && data.referenceLicense !== undefined && { license }),
    // `#use=local` on --image (or a mark the bible already holds) stays on the entry (#939).
    ...(image.local !== undefined && { use: "local" as const }),
  };
  const listed = [...data.anchors.positive, ...data.anchors.negative].filter(
    (a) => a.path === path,
  );
  // An entry without `license` takes the bible's referenceLicense, so a repeat whose
  // --license equals it (the first add set it) is the same entry.
  const effective = (a: BibleReference) =>
    JSON.stringify(Object.entries({ ...a, license: a.license ?? data.referenceLicense }).sort());
  const same =
    listed.length === 1 &&
    data.anchors[role].includes(listed[0]!) &&
    effective(listed[0]!) === effective(entry);
  const fileThere =
    existsSync(target) && sha256(new Uint8Array(await readFile(target))) === image.sha256;
  const size = imageSize(image.bytes);
  let region = null;
  if (image.region?.selector !== undefined) {
    const file = new Uint8Array(await readFile(resolve(cwd, image.path)));
    // The displayed size: a HEIC, whose header `imageSize` does not read, and an image with an
    // EXIF orientation to apply are decoded for it.
    const type = image.region.mediaType;
    const original =
      (exifOrientation(file, type) === 1 ? imageSize(file) : undefined) ??
      (await decodeAs(file, type, image.path));
    const box = original && regionBox(image.region.selector, original.width, original.height);
    if (box) region = { x: box.x, y: box.y, w: box.width, h: box.height };
  }
  /** What was taken, the file the anchor lists, and the bible's anchors after `changed`. */
  const facts = async (changed: boolean) => ({
    source: options.image,
    region,
    width: size?.width ?? null,
    height: size?.height ?? null,
    mediaType: image.mediaType,
    bytes: image.bytes.length,
    sha256: image.sha256,
    undo: changed ? removeCommand(document.path, path) : null,
    anchors: await anchorList(document.path),
  });
  if (same && fileThere)
    return {
      bible: document.path,
      anchor: entry,
      image: target,
      copied: false,
      ...(await facts(false)),
      ...lookNotice(document, false),
    };
  const source = await readFile(document.path, "utf8");
  const text = edit(document, source, "image", (doc) => {
    dropAnchors(doc, (p) => p === path);
    const list = doc.getIn(["anchors", role]);
    if (!isSeq(list)) throw new BibleFieldError("bible", `anchors.${role} must be an array`);
    list.add(doc.createNode(entry));
    if (data.referenceLicense === undefined) doc.set("referenceLicense", license);
  });
  if (!fileThere) {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, image.bytes);
  }
  await writeFile(document.path, text);
  return {
    bible: document.path,
    anchor: entry,
    image: target,
    copied: !fileThere,
    ...(await facts(true)),
    ...(data.referenceLicense === undefined && { referenceLicense: license }),
    ...lookNotice(document, true),
  };
}

/** Unlists the anchor at `path` (as the bible writes it, or the same file from `cwd`); the file stays. */
export async function removeBibleAnchor(options: {
  biblePath: string;
  path: string;
  cwd?: string;
}) {
  const document = await load(options.biblePath);
  const real = (file: string) => {
    try {
      return realpathSync.native(file);
    } catch {
      return file;
    }
  };
  const wanted = real(resolve(options.cwd ?? process.cwd(), options.path));
  const matches = (path: unknown) =>
    typeof path === "string" &&
    (path === options.path || real(resolve(document.dir, path)) === wanted);
  const { positive, negative } = document.data.anchors;
  const removed = [...positive, ...negative].filter((a) => matches(a.path));
  if (!removed.length)
    throw new BibleFieldError("path", `${options.path} is not a listed anchor of the bible`);
  const named = (document.data.styleReferences ?? []).find(
    (s) => s.anchor !== undefined && removed.some((a) => a.path === s.anchor),
  );
  if (named)
    throw new BibleFieldError(
      "path",
      `styleReferences still names the anchor ${named.anchor}: remove that entry first`,
    );
  const source = await readFile(document.path, "utf8");
  const text = edit(document, source, "path", (doc) => dropAnchors(doc, matches));
  await writeFile(document.path, text);
  const kept = removed.map((a) => resolve(document.dir, a.path));
  return {
    bible: document.path,
    path: removed[0]!.path,
    role: positive.includes(removed[0]!) ? "positive" : "negative",
    fileKept: existsSync(kept[0]!),
    anchors: await anchorList(document.path),
    removed,
    kept,
    ...lookNotice(document, true),
  };
}
