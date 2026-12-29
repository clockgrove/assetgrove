import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { requireInsideProject, projectRoot } from "../bible.ts";
import { InputError } from "../errors.ts";
import { findProvenance } from "../manifest.ts";
import { parseIndex } from "./folder.ts";
import { parseCard } from "./card.ts";
import { libraryPath } from "./paths.ts";
import { currentVersion, parseReview } from "./review.ts";

/** The library root above `dir`: the nearest `index.md` with the root's OKF front matter. */
export function libraryRootOf(dir: string, address: string): { root: string; game: string } {
  for (let folder = dir; ; folder = dirname(folder)) {
    const path = libraryPath(folder, folder, "index.md", address);
    if (existsSync(path)) {
      const index = parseIndex(readFileSync(path, "utf8"), path);
      if (index.root !== undefined && index.root.game !== "") {
        return { root: folder, game: index.root.game };
      }
    }
    if (dirname(folder) === folder) break;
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

/** Select the file without opening it, so plans hash even an optional sidecar. */
export function recordLocation(file: string, id?: string) {
  const dir = dirname(resolve(file));
  const asset = id ?? (existsSync(file) ? cardFor(dir, basename(file)) : undefined);
  const beside = () => ({
    path: libraryPath(dir, dir, basename(file) + ".provenance.json", file),
    loose: true,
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
    const project = projectRoot(dir);
    if (
      project !== realpathSync.native(dir) ||
      existsSync(join(project, ".git")) ||
      existsSync(join(project, ".assetgrove"))
    ) {
      requireInsideProject([target], dir, review);
    }
    return { path: libraryPath(target, target, version.provenancePath, review), loose: false };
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
  return { path: libraryPath(root, dir, named.resource, cardPath), loose: false };
}

/** Synchronous because local-use checks also run at the point of send. */
export function pickedRecord(
  file: string,
  id?: string,
): { path: string; record?: Record<string, unknown> } {
  const { path, loose } = recordLocation(file, id);
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    const record = findProvenance(value);
    if (record) return { path, record };
    // Loose sidecars can predate full hand-off records.
    if (loose && value && typeof value === "object") return { path, record: value };
  } catch (cause) {
    if (!loose) throw new InputError(`${path}: cannot read provenance`, { cause });
  }
  if (!loose) throw new InputError(`${path} holds no provenance record`);
  return { path };
}
