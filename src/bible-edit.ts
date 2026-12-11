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
import { InputError } from "./errors.ts";
import { loadSourceReference } from "./image/region.ts";
import { REFERENCE_VIEWS } from "./model3d/views.ts";
import { paletteSwatch, sha256 } from "./request.ts";
import type { BibleReference } from "./types.ts";

/** A refused value of a bible command; `field` names the option (`image`, `view`, `license`...). */
export class BibleFieldError extends InputError {
  readonly field: string;

  constructor(field: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BibleFieldError";
    this.field = field;
  }
}

const ROLES = ["positive", "negative"] as const;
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

/** Writes the palette swatch `stage` sends with its calls, byte for byte, to `out`. No model call. */
export async function writeBibleSwatch(options: { biblePath: string; out: string }) {
  const document = await load(options.biblePath);
  const palette = biblePalette(document.data);
  const swatch = paletteSwatch(palette);
  const out = resolve(options.out);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, swatch.bytes);
  return {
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
    throw new BibleFieldError("role", `role must be positive or negative, got "${options.role}"`);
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
    );
  if (look !== undefined && !Object.hasOwn(data.looks ?? {}, look))
    throw new BibleFieldError("look", `look "${look}" is not defined in the bible's looks`);
  if (view !== undefined && !Object.hasOwn(REFERENCE_VIEWS, view))
    throw new BibleFieldError(
      "view",
      `view "${view}" is not one of ${Object.keys(REFERENCE_VIEWS).join(", ")}`,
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
  const ext = image.region ? ".png" : extname(image.path).toLowerCase() || ".img";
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
  if (same && fileThere)
    return {
      bible: document.path,
      anchor: entry,
      image: target,
      copied: false,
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
  return {
    bible: document.path,
    removed,
    kept: removed.map((a) => resolve(document.dir, a.path)),
    ...lookNotice(document, true),
  };
}
