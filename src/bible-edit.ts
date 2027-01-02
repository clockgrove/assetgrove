/**
 * Commands that change a bible's reference images, and the palette swatch as image models get it. The front matter is edited in place (comments and key order kept), the edited bible is
 * validated before anything is written, and `version` is never touched: bumping it is the caller's.
 */
import { writtenBuild } from "./proportions.ts";
import { protectInputs } from "./file-identity.ts";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import parseLicense from "spdx-expression-parse";
import { type Document, isMap, isSeq, parseDocument } from "yaml";
import type { KindRequest } from "./confirm/index.ts";
import {
  type EditPlan,
  type ValueChange,
  editRequest,
  rebuildEdit,
  textHash,
} from "./confirmed-edit.ts";
import { applyTextEdits, changedLines, frontMatterEdits } from "./text-edit.ts";
import type { TextEdit } from "./text-edit.ts";
import {
  biblePalette,
  bibleReferences,
  describeBible,
  describedFeatures,
  loadBible,
  lockVersion,
  ownProportions,
  quotedDescription,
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
 * `<out without its extension>.preview.png`, a phone-sized picture of the same palette. Both are
 * overwritten on every run. No model call.
 */
export async function writeBibleSwatch(options: { biblePath: string; out: string }) {
  const document = await load(options.biblePath);
  const palette = biblePalette(document.data);
  const swatch = paletteSwatch(palette);
  const out = resolve(options.out);
  const preview = renderPaletteSwatch(palette);
  const previewPath = `${out.slice(0, out.length - extname(out).length)}.preview.png`;
  await protectInputs([document.path], [out, previewPath]);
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

/** The edits that make the bible's text, checked as `loadBible` checks a bible; a refusal names `field`. */
function editsOf(
  document: BibleDocument,
  source: string,
  field: string,
  change: (doc: Document.Parsed) => void,
): { text: string; edits: TextEdit[] } {
  let edits: TextEdit[];
  try {
    edits = frontMatterEdits(source, change);
  } catch (error) {
    if (error instanceof BibleFieldError) throw error;
    if (error instanceof InputError) throw new BibleFieldError(field, error.message);
    throw error;
  }
  const text = applyTextEdits(source, edits);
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
  return { text, edits };
}

/** Removes every anchor entry whose path `matches`, from both lists. */
function dropAnchors(doc: Document.Parsed, matches: (path: unknown) => boolean) {
  for (const role of ROLES) {
    const list = doc.getIn(["anchors", role]);
    if (isSeq(list))
      list.items = list.items.filter((item) => !(isMap(item) && matches(item.get("path"))));
  }
}

/** A change to a bible: a subject, the perspective, the moods, the content limits, the preset or an anchor. */
export type BibleChange =
  | { action: "perspective"; path: string }
  | { action: "add-subject"; subject: string; description: string }
  | { action: "subject"; subject: string; description: string }
  | { action: "moods"; moods: string[] }
  | { action: "content-limits"; limits: string[] }
  | { action: "preset"; preset: string }
  | {
      action: "anchor-add";
      image: string;
      role: string;
      subject?: string;
      look?: string;
      view?: string;
      license?: string;
      /** Where a relative `image` is read from. */
      cwd: string;
    }
  | { action: "anchor-remove"; path: string; cwd: string };

export interface BibleEditPlan extends EditPlan {
  bible: string;
}

function nonEmptyList(field: string, label: string, values: unknown): string[] {
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.some((v) => typeof v !== "string" || v.trim() === "")
  )
    throw new BibleFieldError(field, `${label} needs at least one nonempty value`);
  return values as string[];
}

/** The front matter's raw values, as the YAML says them (not `loadBible`'s annotated data). */
function rawFront(text: string): unknown {
  return parseDocument(splitFrontMatter(text).front).toJS();
}

function rawAt(root: unknown, path: readonly (string | number)[]): unknown {
  let at = root;
  for (const key of path) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) return null;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at ?? null;
}

type Path = (string | number)[];

/** What a change edits and what it adds to its plan (the part of `EditPlan` a change can set). */
interface Prepared {
  field: string;
  paths: Path[];
  apply: (doc: Document.Parsed) => void;
  extra?: Partial<
    Pick<
      EditPlan,
      "notes" | "points" | "covers" | "beforeWrite" | "holds" | "fields" | "describe" | "changed"
    >
  >;
}

const ANCHOR_PATHS: Path[] = [
  ["anchors", "positive"],
  ["anchors", "negative"],
  ["referenceLicense"],
];

/** `bible anchor add`: copies nothing yet; the copy is the plan's `beforeWrite`, done after the yes. */
async function anchorAdd(
  document: BibleDocument,
  change: Extract<BibleChange, { action: "anchor-add" }>,
): Promise<Prepared> {
  if (!(ROLES as readonly string[]).includes(change.role))
    throw new BibleFieldError("role", `role must be positive or negative, got "${change.role}"`, {
      allowed: ROLES,
    });
  const role = change.role as AnchorRole;
  const data = document.data;
  const { subject, look, view, license, cwd } = change;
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
  let image;
  try {
    image = await loadSourceReference(change.image, "--image", `${role}:anchor`, cwd);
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
    // `#use=local` on --image (or a mark the bible already holds) stays on the entry.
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
  const destination = async () =>
    existsSync(target) ? sha256(new Uint8Array(await readFile(target))) : null;
  const was = await destination();
  const fileThere = was === image.sha256;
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
  const apply = same
    ? () => undefined
    : (doc: Document.Parsed) => {
        dropAnchors(doc, (p) => p === path);
        const list = doc.getIn(["anchors", role]);
        if (!isSeq(list)) throw new BibleFieldError("bible", `anchors.${role} must be an array`);
        list.add(doc.createNode(entry));
        if (data.referenceLicense === undefined) doc.set("referenceLicense", license);
      };
  const fields = async (written: boolean) => ({
    bible: document.path,
    anchor: entry,
    image: target,
    copied: written && !fileThere,
    source: change.image,
    region,
    width: size?.width ?? null,
    height: size?.height ?? null,
    mediaType: image.mediaType,
    bytes: image.bytes.length,
    sha256: image.sha256,
    undo: written ? removeCommand(document.path, path) : null,
    anchors: await anchorList(document.path),
    ...(written && data.referenceLicense === undefined && { referenceLicense: license }),
    ...lookNotice(document, written),
  });
  return {
    field: "image",
    paths: ANCHOR_PATHS,
    apply,
    extra: {
      changed: !(same && fileThere),
      fields,
      describe: (f) => {
        const done = f["lookChanged"] === true;
        return `${done ? "Listed" : "Already listed"} ${entry.path} as a ${entry.role} anchor.\n${f["notice"]}`;
      },
      ...(!fileThere && {
        notes: [
          `copy the image (sha256 ${image.sha256}) to ${path}` +
            (was === null ? "" : `, replacing the file there (sha256 ${was})`),
        ],
        points: [
          was === null
            ? `Copy the ${role} anchor image beside the bible.`
            : `Copy the ${role} anchor image beside the bible, replacing a different file there.`,
        ],
        covers: { copy: { path, sha256: image.sha256, was } },
        holds: async () => (await destination()) === was,
        beforeWrite: async () => {
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, image.bytes);
        },
      }),
    },
  };
}

/** `bible anchor remove`: unlists the anchor at `path` (as the bible writes it, or the same file from `cwd`); the file stays. */
function anchorRemove(
  document: BibleDocument,
  change: Extract<BibleChange, { action: "anchor-remove" }>,
): Prepared {
  const real = (file: string) => {
    try {
      return realpathSync.native(file);
    } catch {
      return file;
    }
  };
  const bibleFile = (path: string) => real(resolve(document.dir, path));
  const wanted = real(resolve(change.cwd, change.path));
  const matches = (path: unknown) =>
    typeof path === "string" && (path === change.path || bibleFile(path) === wanted);
  const { positive, negative } = document.data.anchors;
  const removed = [...positive, ...negative].filter((a) => matches(a.path));
  if (!removed.length)
    throw new BibleFieldError("path", `${change.path} is not a listed anchor of the bible`);
  const named = (document.data.styleReferences ?? []).find(
    (s) => s.anchor !== undefined && removed.some((a) => a.path === s.anchor),
  );
  if (named)
    throw new BibleFieldError(
      "path",
      `styleReferences still names the anchor ${named.anchor}: remove that entry first`,
    );
  const { perspective } = document.data;
  const perspectiveFile = perspective === undefined ? undefined : bibleFile(perspective);
  if (
    perspectiveFile !== undefined &&
    removed.some((anchor) => bibleFile(anchor.path) === perspectiveFile)
  )
    throw new BibleFieldError(
      "path",
      `perspective still names the anchor ${perspective}. Choose another with bible perspective --path first`,
    );
  const kept = removed.map((a) => resolve(document.dir, a.path));
  return {
    field: "path",
    paths: ANCHOR_PATHS,
    apply: (doc) => dropAnchors(doc, matches),
    extra: {
      fields: async () => ({
        bible: document.path,
        path: removed[0]!.path,
        role: positive.includes(removed[0]!) ? "positive" : "negative",
        fileKept: existsSync(kept[0]!),
        anchors: await anchorList(document.path),
        removed,
        kept,
        ...lookNotice(document, true),
      }),
      describe: () =>
        `Removed the anchor ${removed.map((a) => a.path).join(", ")}; the file stays.\n${lookNotice(document, true).notice}`,
    },
  };
}

/** The preset's look and tone, set key by key so the bible's comments and the palette stay. */
async function presetChange(document: BibleDocument, preset: string): Promise<Prepared> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(preset))
    throw new InputError("preset must be a lowercase slug");
  const selected = await loadBible(join(document.dir, "presets", `${preset}.md`), "style-preset");
  const tokens = Object.keys(selected.data.tokens).filter((key) => key !== "palette");
  const keys = ["axes", "tone", "adjustable"] as const;
  const previous = document.data.axes.proportions;
  const inherited = Object.entries(document.data.identities)
    .filter(
      ([name, lock]) =>
        previous !== selected.data.axes.proportions &&
        lock.proportions === previous &&
        !ownProportions(document.data, name).proportions,
    )
    .map(([name]) => ["identities", name, "inheritedProportions"]);
  return {
    field: "preset",
    paths: [...inherited, ["preset"], ...keys.map((k) => [k]), ...tokens.map((k) => ["tokens", k])],
    apply: (doc) => {
      doc.set("preset", preset);
      for (const path of inherited) doc.setIn(path, previous);
      for (const key of keys) doc.set(key, doc.createNode(structuredClone(selected.data[key])));
      for (const key of tokens)
        doc.setIn(["tokens", key], doc.createNode(structuredClone(selected.data.tokens[key])));
    },
    extra: { fields: () => describeBible(document.path) },
  };
}

/** The change a person asks for, with its refusals, as a field and a function over the YAML document. */
async function changeOf(document: BibleDocument, change: BibleChange): Promise<Prepared> {
  const doc0 = document.data;
  if (change.action === "anchor-add") return anchorAdd(document, change);
  if (change.action === "anchor-remove") return anchorRemove(document, change);
  if (change.action === "preset") return presetChange(document, change.preset);
  if (change.action === "perspective") {
    const allowed = doc0.anchors.positive.map((anchor) => anchor.path);
    if (!allowed.includes(change.path))
      throw new BibleFieldError("path", "choose a positive anchor's path from bible describe", {
        allowed,
      });
    return {
      field: "path",
      paths: [["perspective"]],
      apply: (doc) => doc.set("perspective", change.path),
    };
  }
  if (change.action === "subject" || change.action === "add-subject") {
    const { subject } = change;
    if (change.description.trim() === "")
      throw new BibleFieldError("description", "a subject's description cannot be empty");
    const known = [...Object.keys(doc0.subjects ?? {}), ...Object.keys(doc0.identities)];
    if (change.action === "add-subject") {
      if (known.includes(subject))
        throw new BibleFieldError(
          "subject",
          `subject "${subject}" already exists; edit it with bible subject`,
        );
      return {
        field: "subject",
        paths: [["subjects", subject, "description"]],
        apply: (doc) => doc.setIn(["subjects", subject, "description"], change.description),
      };
    }
    if (!known.includes(subject))
      throw new BibleFieldError(
        "subject",
        `subject "${subject}" is not defined in the bible's subjects or identities`,
        { allowed: [...new Set(known)] },
      );
    const lock = doc0.identities[subject];
    const features =
      lock &&
      describedFeatures(
        lock.signatureFeatures,
        change.description,
        quotedDescription(lock) ?? doc0.subjects?.[subject]?.description,
      );
    const own = ownProportions(doc0, subject).proportions;
    const previous = writtenBuild(doc0.subjects?.[subject]?.description);
    const character = (doc0.subjects?.[subject]?.kind ?? lock?.kind ?? "character") === "character";
    const proportions =
      !character || (own && own !== previous) ? own : writtenBuild(change.description);
    const relocked =
      lock !== undefined &&
      (lock.proportions !== proportions ||
        lock.inheritedProportions !== undefined ||
        JSON.stringify(features) !== JSON.stringify(lock.signatureFeatures));
    return {
      field: "description",
      paths: [
        ["subjects", subject, "description"],
        ...(relocked
          ? [
              ["identities", subject, "signatureFeatures"],
              ["identities", subject, "proportions"],
              ["identities", subject, "inheritedProportions"],
              ["identities", subject, "version"],
            ]
          : []),
      ] as Path[],
      apply: (doc: Document.Parsed) => {
        doc.setIn(["subjects", subject, "description"], change.description);
        if (!relocked) return;
        if (lock.inheritedProportions !== undefined)
          doc.deleteIn(["identities", subject, "inheritedProportions"]);
        if (proportions) doc.setIn(["identities", subject, "proportions"], proportions);
        else if (lock.proportions) doc.deleteIn(["identities", subject, "proportions"]);
        doc.setIn(["identities", subject, "signatureFeatures"], doc.createNode(features));
        // A changed fingerprint is a new lock version (docs/generation-knobs.md, identity lock scoring).
        doc.setIn(
          ["identities", subject, "version"],
          lockVersion(
            lock.version,
            proportions ? [...(features ?? []), proportions] : (features ?? []),
          ),
        );
      },
    };
  }
  if (change.action === "moods") {
    const moods = nonEmptyList("mood", "moods", change.moods);
    return {
      field: "mood",
      paths: [
        ["tone", "moodRange"],
        ["adjustable", "mood"],
      ] as Path[],
      apply: (doc: Document.Parsed) => {
        doc.setIn(["tone", "moodRange"], doc.createNode(moods));
        const kept = doc0.adjustable.mood.filter((m) => moods.includes(m));
        if (kept.length !== doc0.adjustable.mood.length)
          doc.setIn(["adjustable", "mood"], doc.createNode(kept));
      },
    };
  }
  const limits = nonEmptyList("limit", "content limits", change.limits);
  return {
    field: "limit",
    paths: [["tone", "contentLimits"]] as Path[],
    apply: (doc: Document.Parsed) => doc.setIn(["tone", "contentLimits"], doc.createNode(limits)),
  };
}

/** What `change` does to the bible at `biblePath`, with nothing written. */
export async function planBibleEdit(
  biblePath: string,
  change: BibleChange,
): Promise<BibleEditPlan> {
  const document = await load(biblePath);
  const source = await readFile(document.path, "utf8");
  const { field, paths, apply, extra } = await changeOf(document, change);
  const { text, edits } = editsOf(document, source, field, apply);
  const was = rawFront(source);
  const now = rawFront(text);
  const changes = paths
    .map((path) => ({
      path: path.join("."),
      before: rawAt(was, path),
      after: rawAt(now, path),
    }))
    .filter((c) => JSON.stringify(c.before) !== JSON.stringify(c.after));
  return {
    bible: document.path,
    path: document.path,
    changed: text !== source,
    text,
    before: textHash(source),
    after: textHash(text),
    changes,
    diff: changedLines(source, edits),
    ...extra,
  };
}

/** The write request that asks a person to confirm `plan`: each changed line, before and after. */
export const bibleEditRequest = (plan: BibleEditPlan, change: BibleChange): KindRequest =>
  editRequest(
    plan,
    "bible edit",
    "bible",
    change,
    `edit ${plan.bible}: change ${plan.changes.map((c) => c.path).join(", ") || "anchors"}`,
  );

/** The request again from a saved body, for `assetgrove confirm`; undefined when it no longer holds. */
export const rebuildBibleEditRequest = (body: Record<string, unknown>) =>
  rebuildEdit(body, "bible", planBibleEdit, bibleEditRequest);
