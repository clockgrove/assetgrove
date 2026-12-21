/**
 * The library reader core supplies to the search package (design section 7.1): every indexable
 * file of the project with its card fields, loaded on demand. Picks follow the library path rule
 * and LFS pointer handling; core never imports the search package.
 */
import { LABELS_PATH } from "../library/labels.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseBible, bibleReferences } from "../bible.ts";
import { InputError } from "../errors.ts";
import type {
  SearchLibrary,
  SearchLibraryItem,
  SearchLoadedItem,
  SearchSource,
} from "../extension/api.ts";
import { decodeImage } from "../image/raster.ts";
import { sentImage } from "../image/sent.ts";
import { BIBLE_PATH } from "../init.ts";
import { currentCommand, localMarkOf, localSends, noteLeftOut } from "../local-use.ts";
import { measureMedia } from "../library/media-metadata.ts";
import { currentVersion } from "../library/review.ts";
import { findGitDir, readMedia, MediaMissingError } from "../library/lfs.ts";
import type { SearchSettings } from "../settings.ts";
import { loadAssets, mediaPath, openProject, readAssetReview } from "../tree/project.ts";
import type { Project } from "../tree/project.ts";
import { runCandidateFiles, runIds } from "../tree/read.ts";

const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif)$/i;
const ALL: readonly SearchSource[] = ["pick", "reference", "candidate", "folder"];

export type LibraryReader = SearchLibrary & {
  game: string;
  /** The bytes of a path the reader lists; undefined for any other path or an unreadable file. */
  loadImageByPath(path: string): Promise<Uint8Array | undefined>;
  changedSince(commit: string): Promise<boolean>;
};

const slash = (path: string) => path.split(sep).join("/");

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function stat(path: string): { size: number; mtimeMs: number } | undefined {
  try {
    const s = statSync(path);
    return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : undefined;
  } catch {
    return undefined;
  }
}

function git(dir: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

function* walk(dir: string): Generator<string> {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* walk(path);
    else if (e.isFile()) yield path;
  }
}

/**
 * Opens the reader for the project at `dir`. An asset whose card path leaves the library root, or
 * whose media file is missing, is left out of `list()`, so `load()` refuses its path.
 */
export async function createLibraryReader(options: {
  dir: string;
  stateDir: string;
  settings: Pick<SearchSettings, "folders" | "candidates">;
  /**
   * The hosted embedder's route (`provider:operation:model`) when what the reader lists is sent to
   * one: an image marked `use: local` is then left out of every list, and noted as left out.
   */
  sendsTo?: string;
  /**
   * The GroveIndex server (its origin) that embeds the shared index's media when settings say
   * `embeds: "server"`: a pick or reference image marked `use: local` is then left out of every
   * list, and each one's image view loads without its metadata, as a provider call sends it.
   */
  serverSendsTo?: string;
}): Promise<LibraryReader> {
  const project: Project = await openProject(options.dir, options.stateDir);
  const { game } = project.library;
  const known = new Map<string, string>();

  /** What receives an item's media: the hosted embedder, or for a pick or reference a server that embeds. */
  const sentTo = (source: SearchSource): string | undefined =>
    options.sendsTo ?? (sentToServer(source) ? options.serverSendsTo : undefined);
  const sentToServer = (source: SearchSource): boolean =>
    options.serverSendsTo !== undefined && (source === "pick" || source === "reference");
  /** Whether the file at `abs` is left out, as a local image a hosted embedder or a server would receive. */
  const leftOut = (abs: string, source: SearchSource): boolean => {
    const to = sentTo(source);
    if (to === undefined || localMarkOf(abs) === undefined) return false;
    const command = currentCommand() ?? "search";
    for (const image of localSends(command, [{ path: abs }], [to])) noteLeftOut(image);
    return true;
  };
  const base = (
    source: SearchSource,
    abs: string,
    path: string,
    id: string,
    address: string,
  ): SearchLibraryItem | undefined => {
    const s = stat(abs);
    if (!s || leftOut(abs, source)) return undefined;
    known.set(path, abs);
    return { path, size: s.size, mtimeMs: s.mtimeMs, source, id, address, origin: "unknown" };
  };
  const rel = (abs: string) => slash(relative(project.dir, abs));

  async function picks(): Promise<SearchLibraryItem[]> {
    const out: SearchLibraryItem[] = [];
    for (const asset of loadAssets(project).values()) {
      let abs: string;
      try {
        abs = mediaPath(project, asset);
      } catch (error) {
        if (error instanceof InputError) continue;
        throw error;
      }
      if (leftOut(abs, "pick")) continue;
      const item = base("pick", abs, rel(abs), asset.id, `asset://${game}/${asset.id}`) ?? {
        path: rel(abs),
        size: 0,
        mtimeMs: 0,
        source: "pick" as const,
        id: asset.id,
        address: `asset://${game}/${asset.id}`,
      };
      known.set(item.path, abs);
      const data = asset.card.data as Record<string, unknown>;
      const str = (k: string) =>
        typeof data[k] === "string" && data[k] !== "" ? (data[k] as string) : undefined;
      // Form and tempo are machine fields on a music card only; elsewhere they are a person's.
      const music = data["kind"] === "music";
      const form = music ? str("form") : undefined;
      const tempo = music && typeof data["tempo"] === "number" ? data["tempo"] : undefined;
      const declared = data["origin"];
      const record =
        declared && typeof declared === "object" ? (declared as Record<string, unknown>) : {};
      const origin =
        typeof record["kind"] === "string" &&
        ["unknown", "ai-generated", "human-made", "third-party"].includes(record["kind"])
          ? record["kind"]
          : "unknown";
      const evidence = (key: string) =>
        typeof record[key] === "string" ? (record[key] as string) : undefined;
      const declaredOrigin = evidence("declaredKind");
      const originEvidence = evidence("evidence");
      const originSource = evidence("source");
      const originLicense = evidence("license");
      const digitalSourceType = evidence("digitalSourceType");
      const title = str("title");
      const description = str("description");
      const text = [
        title,
        description,
        ...asset.tags,
        asset.kind,
        form,
        asset.subject,
        asset.card.body.trim(),
        origin,
        declaredOrigin,
        originEvidence,
        originSource,
        originLicense,
        digitalSourceType,
      ]
        .filter((t): t is string => typeof t === "string" && t !== "")
        .join("\n");
      const license = str("license");
      const lock = data["lock"] as { sha256?: string } | undefined;
      const review = readAssetReview(project, asset);
      const sha256 = review ? currentVersion(review)?.sha256 : lock?.sha256;
      const media = sha256 ? await measureMedia(abs, sha256) : undefined;
      out.push({
        ...item,
        ...(media
          ? {
              mediaSha256: media.sha256,
              mediaStatus: media.status,
              ...(media.status === "available"
                ? {
                    width: media.width,
                    height: media.height,
                    durationS: media.durationS,
                    mediaType: media.mediaType,
                  }
                : { mediaReason: media.reason }),
            }
          : { mediaStatus: "unavailable" as const, mediaReason: "version-unavailable" }),
        game,
        origin,
        declaredOrigin,
        originEvidence,
        originSource,
        originLicense,
        digitalSourceType,
        ...(form && { form }),
        ...(tempo !== undefined && { tempo }),
        ...(asset.kind && { kind: asset.kind }),
        ...(asset.subject && { subject: asset.subject }),
        tags: asset.tags,
        ...(asset.state && { state: asset.state }),
        ...(asset.bible && { bible: asset.bible }),
        ...(license && { license }),
        ...(title && { title }),
        ...(description && { description }),
        text,
      });
    }
    return out;
  }

  /** The bible's references inside the project, listed or not, each with its project path. */
  function bibleRefs(): { path: string; abs: string; role: string; subject?: string }[] {
    const biblePath = join(project.dir, BIBLE_PATH);
    if (!existsSync(biblePath)) return [];
    let refs;
    try {
      refs = bibleReferences(parseBible(readFileSync(biblePath, "utf8")).data);
    } catch {
      return [];
    }
    return refs.flatMap((ref) => {
      const abs = resolve(dirname(biblePath), ref.path);
      return inside(project.dir, abs) ? [{ ...ref, abs, path: rel(abs) }] : [];
    });
  }

  function references(): SearchLibraryItem[] {
    const out: SearchLibraryItem[] = [];
    const seen = new Set<string>();
    for (const ref of bibleRefs()) {
      const { abs, path } = ref;
      if (seen.has(path)) continue;
      const item = base("reference", abs, path, path, `asset://${game}/references/${path}`);
      if (!item) continue;
      seen.add(path);
      out.push({ ...item, game, text: [ref.role, ref.subject].filter(Boolean).join("\n") });
    }
    return out;
  }

  function candidates(): SearchLibraryItem[] {
    const out: SearchLibraryItem[] = [];
    for (const run of runIds(project)) {
      for (const c of runCandidateFiles(project, run)) {
        const item = base(
          "candidate",
          c.file,
          rel(c.file),
          `${run}/${c.id}`,
          `asset://${game}/runs/${run}/${c.id}`,
        );
        if (item) out.push({ ...item, game });
      }
    }
    return out;
  }

  function folders(): SearchLibraryItem[] {
    const out: SearchLibraryItem[] = [];
    for (const folder of options.settings.folders) {
      for (const abs of walk(folder)) {
        if (!IMAGE_EXTENSION.test(abs)) continue;
        const item = base("folder", abs, abs, abs, pathToFileURL(abs).href);
        if (item) out.push(item);
      }
    }
    return out;
  }

  async function list(sources: readonly SearchSource[] = ALL): Promise<SearchLibraryItem[]> {
    const want = new Set(sources);
    return [
      ...(want.has("pick") ? await picks() : []),
      ...(want.has("reference") ? references() : []),
      ...(want.has("candidate") && options.settings.candidates ? candidates() : []),
      ...(want.has("folder") ? folders() : []),
    ];
  }

  async function bytesOf(path: string): Promise<Uint8Array | { pointer: string } | undefined> {
    if (!known.has(path)) await list();
    const abs = known.get(path);
    if (abs === undefined) return undefined;
    let media;
    try {
      media = await readMedia(abs, { gitDir: findGitDir(dirname(abs)) });
    } catch (error) {
      if (error instanceof MediaMissingError) return undefined;
      throw error;
    }
    return media.kind === "lfs-pointer" ? { pointer: media.pointer.oid } : media.bytes;
  }

  async function load(item: SearchLibraryItem): Promise<SearchLoadedItem> {
    const got = await bytesOf(item.path);
    if (got === undefined && known.has(item.path) && item.mediaStatus === "unavailable") {
      return {
        bytes: new TextEncoder().encode(`unavailable:${item.mediaSha256 ?? ""}`),
        views: [],
      };
    }
    if (got === undefined) {
      throw new InputError(`${item.path} is not a file the library reader lists`);
    }
    if (!(got instanceof Uint8Array)) {
      return { bytes: new TextEncoder().encode(`lfs:${got.pointer}`), views: [] };
    }
    try {
      decodeImage(got);
    } catch {
      return { bytes: got, views: [] };
    }
    if (!sentToServer(item.source)) return { bytes: got, views: [{ view: "", image: got }] };
    // The view leaves for the server: without its metadata, drawn as stored. `bytes` stays the
    // file's own, so the index still knows the file by its hash. What cannot be cleaned is not sent.
    try {
      const sent = await sentImage(got, item.path, { asStored: true });
      return { bytes: got, views: [{ view: "", image: sent.bytes }] };
    } catch (error) {
      if (error instanceof InputError) return { bytes: got, views: [] };
      throw error;
    }
  }

  return {
    game,
    list,
    load,
    async head() {
      const r = git(project.dir, ["rev-parse", "HEAD"]);
      return r.ok ? r.out.trim() : "";
    },
    async origin() {
      const shallow = git(project.dir, ["rev-parse", "--is-shallow-repository"]);
      if (!shallow.ok || shallow.out.trim() !== "false") return "";
      const r = git(project.dir, ["rev-list", "--max-parents=0", "HEAD"]);
      return r.ok ? r.out.split(/\s+/).filter(Boolean).sort().join(" ") : "";
    },
    async clean() {
      const root = slash(relative(project.dir, project.library.root)) || ".";
      const r = git(project.dir, [
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        root,
        LABELS_PATH,
      ]);
      return r.ok && r.out.trim() === "";
    },
    async changedSince(commit) {
      // The shared index holds picks (under the library root) and the bible's references, so a
      // commit touching anything else, such as code, leaves it as fresh as it was.
      const head = git(project.dir, ["rev-parse", "HEAD"]);
      if (!head.ok || commit === "") return true;
      if (head.out.trim() === commit) return false;
      const paths = new Set([
        slash(relative(project.dir, project.library.root)) || ".",
        BIBLE_PATH,
        LABELS_PATH,
        ...bibleRefs().map((r) => r.path),
      ]);
      const r = spawnSync("git", ["diff", "--quiet", commit, "HEAD", "--", ...paths], {
        cwd: project.dir,
      });
      // 0: no difference; 1: a difference; anything else (an unknown commit): cannot tell.
      return r.status !== 0;
    },
    async loadImageByPath(path) {
      try {
        const got = await bytesOf(path);
        return got instanceof Uint8Array ? got : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
