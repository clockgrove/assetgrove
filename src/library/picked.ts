import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { markedProjectRoots, requireInsideProject } from "../bible.ts";
import { InputError } from "../errors.ts";
import { findProvenance } from "../manifest.ts";
import { parseIndex } from "./folder.ts";
import { parseCard } from "./card.ts";
import { libraryPath } from "./paths.ts";
import { currentVersion, parseReview, targetVersion } from "./review.ts";

/** The library root above `dir`: the nearest `index.md` with the root's OKF front matter. */
export function libraryRootOf(dir: string, address: string): { root: string; game: string } {
  const boundary = markedProjectRoots(dir).next().value;
  for (let folder = dir; ; folder = dirname(folder)) {
    const path = libraryPath(folder, folder, "index.md", address);
    if (existsSync(path)) {
      const index = parseIndex(readFileSync(path, "utf8"), path);
      if (index.root !== undefined && index.root.game !== "") {
        return { root: folder, game: index.root.game };
      }
    }
    if (dirname(folder) === folder || (boundary && realpathSync.native(folder) === boundary)) break;
  }
  throw new InputError(
    `${address} is not in an Assetgrove library: no index.md with the library's front matter (okf_version, type: Asset Library, game) above it`,
  );
}

/** The card id beside `dir` whose `resource` is `file`. */
export function cardFor(dir: string, file: string): string | undefined {
  return matchingCard(dir, file)?.id;
}

export function matchingCard(dir: string, file: string) {
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".md") || name === "index.md" || name === "log.md") continue;
    try {
      const card = parseCard(
        readFileSync(libraryPath(dir, dir, name, file), "utf8"),
        join(dir, name),
      );
      if (card.data["resource"] === file)
        return { id: name.slice(0, -".md".length), path: join(dir, name), data: card.data };
    } catch {
      // Not a card.
    }
  }
  return undefined;
}

/**
 * The asset in `dir` whose side file `file` is: side files are named after their asset
 * (`prop.lod1.glb`, `prop.normal.png`). None for a file with a card of its own.
 */
function sideFileAsset(dir: string, file: string) {
  const parts = file.split(".");
  for (let n = parts.length - 1; n > 0; n--) {
    const id = parts.slice(0, n).join(".");
    if (!id) continue;
    const path = libraryPath(dir, dir, `${id}.md`, file);
    if (existsSync(path)) {
      try {
        const resource = parseCard(readFileSync(path, "utf8"), path).data["resource"];
        if (typeof resource === "string")
          return cardFor(dir, file) === undefined ? { id, resource } : undefined;
      } catch {
        // A damaged card cannot hide the review's current pick.
      }
    }
    const review = libraryPath(dir, dir, `${id}.review.json`, file);
    if (!existsSync(review)) continue;
    if (cardFor(dir, file) !== undefined) return undefined;
    const media = reviewedMedia(review);
    if (!media) continue;
    if (media.size !== 1)
      throw new InputError(`${review}: cannot identify the current asset's media`);
    return { id, resource: media.values().next().value! };
  }
  return undefined;
}

/** A side file inherits restrictions, but only its own record can bind its bytes. */
export function sourceRecordInputs(file: string, strict: boolean) {
  const own = readRecordInput(recordLocation(file), strict);
  const dir = dirname(resolve(file));
  const asset = existsSync(file) && sideFileAsset(dir, basename(file));
  if (!asset) return [own];
  const media = libraryPath(dir, dir, asset.resource, file);
  const parent = recordLocation(media, asset.id);
  return parent.path === own.path ? [own] : [own, readRecordInput(parent, strict)];
}

/** Only targets of the current version identify the picked media. */
function reviewedMedia(path: string) {
  const review = parseReview(readFileSync(path, "utf8"), path);
  const current = currentVersion(review);
  if (!current) return undefined;
  const media = new Set<string>();
  for (const annotation of review.annotations) {
    if (typeof annotation.target !== "string" && targetVersion(annotation) === current.sha256)
      media.add(annotation.target.source);
  }
  return media;
}

/** A missing or unreadable card cannot remove restrictions on the picked file. */
function reviewedAsset(dir: string, file: string): string | undefined {
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".review.json")) continue;
    const path = libraryPath(dir, dir, name, file);
    if (reviewedMedia(path)?.has(file)) return name.slice(0, -".review.json".length);
  }
  return undefined;
}

/** Both recorded paths and pre-location layouts must stay inside the project. */
export function recordInTarget(dir: string, target: string, rel: string, source: string) {
  const path = libraryPath(target, target, rel, source);
  // The library can be a submodule with its record in the enclosing project.
  const project = Array.from(markedProjectRoots(dir)).at(-1);
  if (project) requireInsideProject([path], project, source);
  return path;
}

/** Select the file without opening it, so plans hash even an optional sidecar. */
export function recordLocation(file: string, id?: string) {
  const dir = dirname(resolve(file));
  const asset =
    id ??
    (existsSync(file)
      ? (cardFor(dir, basename(file)) ?? reviewedAsset(dir, basename(file)))
      : undefined);
  const beside = (reviewed = false) => ({
    ...(reviewed && { reviewed }),
    path: libraryPath(dir, dir, basename(file) + ".provenance.json", file),
    kind: "beside" as const,
  });
  if (!asset) return beside();
  const review = libraryPath(dir, dir, asset + ".review.json", file);
  const version = existsSync(review)
    ? currentVersion(parseReview(readFileSync(review, "utf8"), review))
    : undefined;
  if (version?.provenancePath !== undefined) {
    const { root } = libraryRootOf(dir, file);
    // Profile-free readers know the library root from its index. Verify the stored
    // suffix against that root before using the target as a path boundary.
    const suffix = version.libraryRoot ?? "";
    const parts = suffix ? suffix.split("/") : [];
    const target = resolve(root, ...parts.map(() => ".."));
    if (
      parts.some((p) => !p || p === "." || p === "..") ||
      relative(libraryPath(target, target, suffix || ".", review), root)
    )
      throw new InputError(`${review}: invalid library root for ${version.provenancePath}`);
    return {
      path: recordInTarget(dir, target, version.provenancePath, review),
      kind: "stored" as const,
    };
  }
  const cardPath = libraryPath(dir, dir, asset + ".md", file);
  if (!existsSync(cardPath)) return beside(version !== undefined);
  const card = parseCard(readFileSync(cardPath, "utf8"), cardPath);
  const sources = (card.data["sources"] ?? []) as { id: string; resource: string }[];
  const named = sources.find((s) => s.id === "provenance");
  if (!named) return beside(version !== undefined);
  let root = dir;
  try {
    root = libraryRootOf(dir, file).root;
  } catch {
    /* A standalone card has no index. */
  }
  return { path: libraryPath(root, dir, named.resource, cardPath), kind: "card" as const };
}

/** Synchronous because local-use checks also run at the point of send. */
export function pickedRecord(
  file: string,
  id?: string,
): { path: string; record?: Record<string, unknown> } {
  return readPickedRecord(recordLocation(file, id));
}

export function readPickedRecord(location: ReturnType<typeof recordLocation>) {
  const { path, record } = readRecordInput(location, false);
  return record ? { path, record } : { path };
}

/** Transforms need the exact container bytes and cannot ignore a broken optional sidecar. */
export function readRecordInput(
  location: ReturnType<typeof recordLocation>,
  strict = true,
):
  | { path: string; record?: undefined; bytes?: undefined }
  | { path: string; record: Record<string, unknown>; bytes: Uint8Array } {
  const { path, kind } = location;
  // Older reviews can establish a pick without recording its external provenance path.
  const optional = kind === "beside" && !(strict && location.reviewed);
  try {
    const bytes = readFileSync(path);
    const value = JSON.parse(bytes.toString("utf8"));
    // A rendition can contain its own source's generation record.
    if (kind === "beside" && value?.generator === "transform")
      return { path, record: value, bytes };
    const record = findProvenance(value);
    if (record) return { path, record, bytes };
    // Loose sidecars can predate full hand-off records.
    if (optional && value && typeof value === "object" && !Array.isArray(value))
      return { path, record: value, bytes };
  } catch (cause) {
    if (optional && (cause as NodeJS.ErrnoException).code === "ENOENT") return { path };
    if (strict || kind === "stored")
      throw new InputError(`${path}: cannot read provenance`, { cause });
  }
  if (strict || kind === "stored") throw new InputError(`${path} holds no provenance record`);
  return { path };
}
