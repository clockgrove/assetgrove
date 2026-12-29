/**
 * Images marked `use: local`: a person may look at and measure them, never send them to a
 * provider. A bible marks an anchor, a style reference or an identity lock; a source option marks
 * its image with the suffix `#use=local`. Assetgrove records the statement and enforces it; it
 * does not judge rights.
 *
 * The marks a command sees are those of its project's own bible (`runCommand` registers them when
 * it opens the command's scope, src/local-marks.ts) and of every bible it loads (`loadBible`),
 * held in that scope; outside a command, one process-wide scope is used. The readers (`loadReference`, `readSourceImage`, `loadSourceReference`) tag a local image
 * and note the read, so provenance can record it. A request that would send one is refused, exit 2
 * `invalid_input`: by its plan step before anything is reserved (src/runs/plan.ts), and by
 * `Caller.record` for any image a plan step did not declare (src/calls.ts). A frame, crop or
 * thumbnail made from an image keeps its mark (`partReference`, src/request.ts).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { InputError } from "./errors.ts";
import { pickedRecord, sideFileAsset } from "./library/picked.ts";
import { splitImageArg } from "./image/region.ts";

/** The uses an image can be marked with; unset, it may be sent. */
export const IMAGE_USES = ["local"] as const;
export type ImageUse = (typeof IMAGE_USES)[number];

/** The suffix part that marks a source option's image local. */
export const LOCAL_SUFFIX = "use=local";

/** Where an image's `use: local` came from: a bible entry, an option's suffix or a file's record. */
export type LocalSource =
  | { bible: string; entry: string }
  | { suffix: `#${typeof LOCAL_SUFFIX}`; option: string }
  /** The provenance or import record of a file made from a local image. */
  | { record: string };

/** A local image a command read: its path as written, the sha256 of its file, its use and its source. */
export interface LocalImage {
  path: string;
  sha256: string;
  use: ImageUse;
  from: LocalSource;
}

/** A local image a request would have sent: the image, the command and the route that would have received it. */
export interface RefusedLocalImage extends LocalImage {
  command: string;
  route: string;
}

interface Mark {
  path: string;
  from: LocalSource;
}

interface LocalScope {
  command?: string;
  /** Each loaded bible's marks, by the bible's path: a file's real path, or `asset:<id>`. */
  bibles: Map<string, Map<string, Mark>>;
  reads: Map<string, LocalImage>;
}

const storage = new AsyncLocalStorage<LocalScope>();
const processScope: LocalScope = { bibles: new Map(), reads: new Map() };

function current(): LocalScope {
  return storage.getStore() ?? processScope;
}

/** Runs `fn` as command `command`, with its own marks and reads. */
export function withLocalScope<T>(command: string, fn: () => Promise<T>): Promise<T> {
  return storage.run({ command, bibles: new Map(), reads: new Map() }, fn);
}

/** The command running, when one is. */
export function currentCommand(): string | undefined {
  return current().command;
}

/** A file's real path when it exists, else its absolute path, so a symlinked folder matches. */
function fileKey(file: string): string {
  const full = resolve(file);
  try {
    return realpathSync(full);
  } catch {
    return full;
  }
}

/** What `markBible` reads of a bible: its marked anchors, identity locks and style references. */
interface MarkableBible {
  anchors: {
    positive: { path: string; use?: string }[];
    negative: { path: string; use?: string }[];
  };
  identities: Record<string, { turnaround: string; references?: string[]; use?: string }>;
  styleReferences?: { anchor?: string; asset?: string; use?: string }[];
}

/**
 * Registers the local images of the bible at `path` (in folder `dir`), replacing its earlier marks.
 * A style reference naming a library asset is marked by its id and, when `assetFiles` resolves the
 * id, by its media file too, so a command that sends that file by path is refused as well.
 */
export function markBible(
  path: string,
  dir: string,
  bible: MarkableBible,
  assetFiles: ReadonlyMap<string, string> = new Map(),
): void {
  const marks = new Map<string, Mark>();
  const add = (file: string, entry: string) => {
    const key = fileKey(resolve(dir, file));
    if (!marks.has(key)) marks.set(key, { path: file, from: { bible: path, entry } });
  };
  for (const kind of ["positive", "negative"] as const)
    bible.anchors[kind].forEach((anchor, i) => {
      if (anchor.use === "local") add(anchor.path, `anchors.${kind}[${i}]`);
    });
  for (const [name, lock] of Object.entries(bible.identities))
    if (lock.use === "local")
      for (const file of [lock.turnaround, ...(lock.references ?? [])])
        add(file, `identities.${name}`);
  (bible.styleReferences ?? []).forEach((entry, i) => {
    if (entry.use !== "local") return;
    if (entry.anchor !== undefined) add(entry.anchor, `styleReferences[${i}]`);
    else if (entry.asset !== undefined && !marks.has(`asset:${entry.asset}`)) {
      const mark = { path: entry.asset, from: { bible: path, entry: `styleReferences[${i}]` } };
      marks.set(`asset:${entry.asset}`, mark);
      const file = assetFiles.get(entry.asset);
      if (file !== undefined && !marks.has(fileKey(file))) marks.set(fileKey(file), mark);
    }
  });
  const bibles = current().bibles;
  if (marks.size > 0) bibles.set(path, marks);
  else bibles.delete(path);
}

function markOf(key: string): Mark | undefined {
  for (const marks of current().bibles.values()) {
    const mark = marks.get(key);
    if (mark) return mark;
  }
  return undefined;
}

/**
 * The mark of the file at `file`: a loaded bible's, or that of an image it was made from, which
 * the record of the file names (`madeFrom`).
 */
export function localMarkOf(file: string): Mark | undefined {
  const key = fileKey(file);
  const mark = markOf(key);
  if (mark) return mark;
  for (const { record, from } of madeFrom(key)) {
    if (from.use === "local") return { path: file, from: { record } };
    const source =
      typeof from.path === "string"
        ? markOf(fileKey(resolve(dirname(record), from.path)))
        : undefined;
    if (source) return source;
  }
  return undefined;
}

/** What a record says of a file its media was made from. */
interface MadeFrom {
  path?: unknown;
  use?: unknown;
}

/** The parts of a record that name such files, whichever command wrote it. */
interface MediaRecord {
  sheet?: MadeFrom;
  sourceFile?: MadeFrom;
  editableSource?: MadeFrom;
  sources?: MadeFrom[];
  /** The direction an import holds, when it was rendered from a model. */
  render?: { editableSource?: MadeFrom };
  /** The sounds of a mixed scene. */
  parts?: MadeFrom[];
  outputs?: { path?: unknown }[];
  candidates?: StagedRecord[];
  rejections?: StagedRecord[];
}

/** One candidate in a run's record, staged or rejected. */
interface StagedRecord {
  file?: unknown;
  artifacts?: unknown;
  sidecars?: { file?: unknown }[];
  provenance?: MediaRecord;
}

/**
 * The files the media at `file` was made from, by its record: the provenance beside it or, for the
 * outputs of one transform or scene, in their folder; the import that holds it; the run that staged
 * it. A run's renders and side files are made from their candidate, and its other sheets from every
 * candidate. A picked asset's side files (`prop.lod1.glb`) are made from what the asset was.
 */
function madeFrom(file: string): { record: string; from: MadeFrom }[] {
  const dir = dirname(file);
  const name = basename(file);
  const sources = (record: string, made?: MediaRecord) =>
    [
      made?.sheet,
      made?.sourceFile,
      made?.editableSource,
      made?.render?.editableSource,
      ...(Array.isArray(made?.parts) ? made.parts : []),
      ...(Array.isArray(made?.sources) ? made.sources : []),
    ].flatMap((from) => (from ? [{ record, from }] : []));
  const read = (record: string, pick: (r: MediaRecord) => MediaRecord | undefined) => {
    try {
      const made = pick(JSON.parse(readFileSync(record, "utf8")));
      return sources(record, made);
    } catch {
      // No record, or none that can be read: it names no file.
      return [];
    }
  };
  const staged = (record: string, path: string) => {
    let run: MediaRecord;
    try {
      run = JSON.parse(readFileSync(record, "utf8"));
    } catch {
      return [];
    }
    const all = [run?.candidates, run?.rejections].flatMap((c) => (Array.isArray(c) ? c : []));
    const own = all.filter(
      (c) =>
        c.file === path ||
        (Array.isArray(c.artifacts) && c.artifacts.includes(path)) ||
        (Array.isArray(c.sidecars) && c.sidecars.some((s) => s?.file === path)),
    );
    return (own.length > 0 ? own : all).flatMap((c) => sources(record, c.provenance));
  };
  let picked = pickedRecord(file);
  const asset = picked.record ? undefined : sideFileAsset(dir, name);
  if (asset !== undefined) picked = pickedRecord(file, asset);
  const importDir =
    name === "contact.png"
      ? dir
      : ["preview", "frames"].includes(basename(dir))
        ? dirname(dir)
        : undefined;
  return [
    ...sources(picked.path, picked.record),
    ...read(join(dir, "provenance.json"), (r) =>
      r.outputs?.some((o) => typeof o.path === "string" && basename(o.path) === name)
        ? r
        : undefined,
    ),
    ...(importDir === undefined ? [] : read(join(importDir, "import.json"), (r) => r)),
    ...[dir, dirname(dir), dirname(dirname(dir))].flatMap((runDir) => {
      const path = relative(runDir, file).split(sep).join("/");
      return staged(join(runDir, "run.json"), path);
    }),
  ];
}

/**
 * Keeps the mark on a sheet a command has written from `inputs` (paths, or images already read as
 * local): a record beside it names each local one. A sheet of other images has none.
 */
export function recordLocalSources(
  file: string,
  inputs: readonly (string | LocalImage | undefined)[],
): void {
  const sources = inputs.flatMap((input) => {
    const image = typeof input === "string" ? localImageAt(resolve(input)) : input;
    const path = typeof input === "string" ? resolve(input) : image?.path;
    return image ? [{ path, sha256: image.sha256, use: image.use }] : [];
  });
  const record = `${file}.provenance.json`;
  if (sources.length > 0) writeFileSync(record, `${JSON.stringify({ sources }, null, 2)}\n`);
  else rmSync(record, { force: true });
}

/** The mark of library asset `id`, when a loaded bible's style reference marks it local. */
export function localAssetMark(id: string): Mark | undefined {
  return markOf(`asset:${id}`);
}

/** The source of an option's `#use=local` suffix. */
export function suffixSource(option: string): LocalSource {
  return { suffix: `#${LOCAL_SUFFIX}`, option };
}

/** Whether an option's value carries the `use=local` suffix part (`x.png#use=local`, `x.png#xywh=…&use=local`). */
export function hasLocalSuffix(value: string): boolean {
  const at = value.lastIndexOf("#");
  return (
    at >= 0 &&
    value
      .slice(at + 1)
      .split("&")
      .includes(LOCAL_SUFFIX)
  );
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The sha256 of a file, or empty when it cannot be read. */
function fileSha256(file: string): string {
  try {
    return sha256Hex(readFileSync(file));
  } catch {
    return "";
  }
}

/**
 * The local image a read of `file` (as `path`) is, when it is one: marked by `source` (an option's
 * suffix), named as `path`, or by a loaded bible, named as the bible writes it. The read is noted
 * for provenance.
 */
export function noteRead(
  file: string,
  path: string,
  bytes: Uint8Array,
  source?: LocalSource,
): LocalImage | undefined {
  const mark = source ? { path, from: source } : localMarkOf(file);
  if (mark === undefined) return undefined;
  const image: LocalImage = {
    path: mark.path,
    sha256: sha256Hex(bytes),
    use: "local",
    from: mark.from,
  };
  current().reads.set(`${image.sha256}\0${image.path}`, image);
  return image;
}

/** The local image at `file`, when it is marked (`localMarkOf`), for pixels taken from it earlier. */
export function localImageAt(file: string): LocalImage | undefined {
  const mark = localMarkOf(file);
  return mark && { path: mark.path, sha256: fileSha256(file), use: "local", from: mark.from };
}

/** The local image a call's reference names by path: a file, or a part of one (`walk.png#frame-2`). */
export function localImageNamed(path: string): LocalImage | undefined {
  const at = path.lastIndexOf("#");
  return localImageAt(path) ?? (at < 0 ? undefined : localImageAt(path.slice(0, at)));
}

/** Notes a local image read elsewhere (a library asset's file). */
export function noteLocalImage(image: LocalImage): void {
  current().reads.set(`${image.sha256}\0${image.path}`, image);
}

/** Every local image the command has read, in the order read. */
export function localReads(): LocalImage[] {
  return [...current().reads.values()];
}

/** An image a request would send: a file (resolved against `baseDir`), or an option's value as given. */
export interface ImageSend {
  path: string;
  baseDir?: string;
  /** The option the value came from, when it is one: its `#use=local` suffix marks it. */
  option?: string;
  /** The routes that would receive it; the request's image routes when absent. */
  routes?: readonly string[];
}

/**
 * The local images among `sends`, as refusals naming `command` and each one's route (`routes`
 * when the send names none). An option's value is read without its suffix.
 */
export function localSends(
  command: string,
  sends: readonly ImageSend[],
  routes: readonly string[],
): RefusedLocalImage[] {
  const refused: RefusedLocalImage[] = [];
  const seen = new Set<string>();
  for (const send of sends) {
    // An option's value may carry a region, a mask and `use=local`: the file is its path alone, so
    // a file a bible marks is found whatever suffix it is given with.
    let path = send.path;
    let marked = false;
    if (send.option !== undefined) {
      try {
        const arg = splitImageArg(send.path, send.option, send.baseDir);
        path = arg.path;
        marked = arg.use === "local";
      } catch {
        // A malformed suffix: the command reports it when it reads the value.
        marked = hasLocalSuffix(send.path);
        if (send.path.includes("#")) path = send.path.slice(0, send.path.lastIndexOf("#"));
      }
    }
    const file = resolve(send.baseDir ?? process.cwd(), path);
    const mark = marked ? { path, from: suffixSource(send.option as string) } : localMarkOf(file);
    if (mark === undefined) continue;
    const route = (send.routes ?? routes).join(", ");
    const key = `${fileKey(file)}\0${route}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refused.push({
      path: mark.path,
      sha256: fileSha256(file),
      use: "local",
      from: mark.from,
      command,
      route,
    });
  }
  return refused;
}

/** How a refusal names where the mark came from. */
export function sourceText(from: LocalSource): string {
  return "bible" in from
    ? `${from.bible} (${from.entry})`
    : "record" in from
      ? `the record ${from.record} of the local image it was made from`
      : `the ${from.option} suffix ${from.suffix}`;
}

/** A request that would send a local image: exit 2 `invalid_input`, naming each one. */
export class LocalImageRefusedError extends InputError {
  readonly localImages: RefusedLocalImage[];

  constructor(images: RefusedLocalImage[]) {
    super(
      images
        .map(
          (i) =>
            `${i.command} would send ${i.path} (sha256 ${i.sha256}) to ${i.route}, but it is marked use: ${i.use} by ${sourceText(i.from)}`,
        )
        .join("; "),
    );
    this.name = "LocalImageRefusedError";
    this.localImages = images;
  }
}

/** Throws `LocalImageRefusedError` when `images` names any. */
export function refuseLocal(images: RefusedLocalImage[]): void {
  if (images.length > 0) throw new LocalImageRefusedError(images);
}
