import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { projectRoot, requireInsideProject } from "../bible.ts";
import { InputError } from "../errors.ts";
import { findProvenance } from "../manifest.ts";
import { parseIndex } from "./folder.ts";
import { parseCard } from "./card.ts";
import { libraryPath } from "./paths.ts";
import { currentVersion, parseReview, targetVersion } from "./review.ts";

/** A target can be a plain folder without a Git checkout or project settings. */
function markedProject(dir: string) {
  const root = projectRoot(dir);
  return root !== realpathSync.native(dir) ||
    existsSync(join(root, ".git")) ||
    existsSync(join(root, ".assetgrove"))
    ? root
    : undefined;
}

/** The library root above `dir`: the nearest `index.md` with the root's OKF front matter. */
export function libraryRootOf(dir: string, address: string): { root: string; game: string } {
  const boundary = markedProject(dir);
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
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".md") || name === "index.md" || name === "log.md") continue;
    try {
      const card = parseCard(
        readFileSync(libraryPath(dir, dir, name, file), "utf8"),
        join(dir, name),
      );
      if (card.data["resource"] === file) return name.slice(0, -".md".length);
    } catch {
      // Not a card.
    }
  }
  return undefined;
}

/** A missing or unreadable card cannot remove restrictions on the picked file. */
function reviewedAsset(dir: string, file: string): string | undefined {
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".review.json")) continue;
    const path = libraryPath(dir, dir, name, file);
    const review = parseReview(readFileSync(path, "utf8"), path);
    const current = currentVersion(review);
    if (
      current?.provenancePath &&
      review.annotations.some(
        (a) =>
          typeof a.target !== "string" &&
          a.target.source === file &&
          targetVersion(a) === current.sha256,
      )
    )
      return name.slice(0, -".review.json".length);
  }
  return undefined;
}

/** Both recorded paths and pre-location layouts must stay inside the project. */
export function recordInTarget(dir: string, target: string, rel: string, source: string) {
  if (markedProject(dir)) requireInsideProject([target], dir, source);
  return libraryPath(target, target, rel, source);
}

/** Select the file without opening it, so plans hash even an optional sidecar. */
export function recordLocation(file: string, id?: string) {
  const dir = dirname(resolve(file));
  const asset =
    id ??
    (existsSync(file)
      ? (cardFor(dir, basename(file)) ?? reviewedAsset(dir, basename(file)))
      : undefined);
  const beside = () => ({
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
  if (!existsSync(cardPath)) return beside();
  const card = parseCard(readFileSync(cardPath, "utf8"), cardPath);
  const sources = (card.data["sources"] ?? []) as { id: string; resource: string }[];
  const named = sources.find((s) => s.id === "provenance");
  if (!named) return beside();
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

export function readPickedRecord({ path, kind }: ReturnType<typeof recordLocation>): {
  path: string;
  record?: Record<string, unknown>;
} {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    const record = findProvenance(value);
    if (record) return { path, record };
    // Loose sidecars can predate full hand-off records.
    if (kind === "beside" && value && typeof value === "object") return { path, record: value };
  } catch (cause) {
    if (kind === "stored") throw new InputError(`${path}: cannot read provenance`, { cause });
  }
  if (kind === "stored") throw new InputError(`${path} holds no provenance record`);
  return { path };
}
