/**
 * Reads media that may be a Git LFS pointer. A pointer counts as present: its oid is compared with
 * the expected sha256 and its bytes come from `.git/lfs/objects` when local. Nothing here runs
 * `git lfs`, fetches, or returns pointer text as media, so reads never touch the network or the
 * work tree.
 */
import { isGitMarker } from "../git-marker.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { withoutVariables } from "../env.ts";
import { InputError } from "../errors.ts";
/** The first line of a Git LFS pointer file (Git LFS spec v1), which stands in for an unfetched object. */
const LFS_POINTER_HEADER = "version https://git-lfs.github.com/spec/v1\n";
/** The Git LFS spec caps pointer files below this size. */
const LFS_POINTER_MAX_BYTES = 1024;

/** Whether the bytes are a Git LFS pointer file rather than the object it points to. */
export function isLfsPointer(bytes: Uint8Array): boolean {
  if (bytes.length >= LFS_POINTER_MAX_BYTES) return false;
  const head = Buffer.from(bytes.subarray(0, LFS_POINTER_HEADER.length)).toString("latin1");
  return head === LFS_POINTER_HEADER;
}

export interface LfsPointer {
  oid: string;
  size: number;
}

export type MediaRead =
  | { kind: "file"; bytes: Uint8Array; sha256: string; matches?: boolean }
  | {
      kind: "lfs-object";
      bytes: Uint8Array;
      sha256: string;
      pointer: LfsPointer;
      matches?: boolean;
    }
  | { kind: "lfs-pointer"; pointer: LfsPointer; sha256: string; matches?: boolean };

const VERSION = "version https://git-lfs.github.com/spec/v1";

/** The oid and size of a Git LFS spec v1 pointer file, or undefined when the bytes are anything else. */
export function parseLfsPointer(bytes: Uint8Array): LfsPointer | undefined {
  if (!isLfsPointer(bytes)) return undefined;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (!text.endsWith("\n")) return undefined;
  const lines = text.slice(0, -1).split("\n");
  if (lines[0] !== VERSION) return undefined;
  let oid: string | undefined;
  let size: number | undefined;
  for (const line of lines.slice(1)) {
    const space = line.indexOf(" ");
    if (space < 1) return undefined;
    const key = line.slice(0, space);
    const value = line.slice(space + 1);
    if (key === "oid") {
      const m = /^sha256:([0-9a-f]{64})$/.exec(value);
      if (!m) return undefined;
      oid = m[1];
    } else if (key === "size") {
      if (!/^\d+$/.test(value)) return undefined;
      size = Number(value);
    }
  }
  return oid !== undefined && size !== undefined ? { oid, size } : undefined;
}

function gitDirOf(dotGit: string): string | undefined {
  if (!isGitMarker(dotGit)) return undefined;
  let stat;
  try {
    stat = statSync(dotGit);
  } catch {
    return undefined;
  }
  let gitDir = dotGit;
  if (stat.isFile()) {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
    if (!m?.[1]) return undefined;
    gitDir = resolve(dirname(dotGit), m[1]);
  }
  const common = join(gitDir, "commondir");
  if (existsSync(common)) {
    const target = readFileSync(common, "utf8").trim();
    if (target) return resolve(gitDir, target);
  }
  return gitDir;
}

/** The git directory that holds `lfs/objects` for `start`, walking up to find `.git`; undefined when there is none. */
export function findGitDir(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const found = gitDirOf(join(dir, ".git"));
    if (found !== undefined) return found;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * `rel` as a Git LFS include or exclude pattern matching exactly that path: git-lfs reads these as
 * wildcard patterns, so `*`, `?`, `[`, `]` and `\` are escaped with a backslash.
 */
export function lfsLiteral(rel: string): string {
  return rel.replace(/[*?[\]\\]/g, (c) => `\\${c}`);
}

/**
 * The one command that fetches `target` (a file, or a folder pattern such as `bench/x/**`), named
 * relative to the Git work tree that holds it. Outside any work tree it names the path as given.
 * The work tree is found by walking up from `target` itself, so a symlinked prefix cannot skew
 * the relative path.
 */
export function lfsPullCommand(target: string, kind: "file" | "pattern"): string {
  const abs = resolve(target);
  let path = target;
  for (let dir = dirname(abs); ; dir = dirname(dir)) {
    if (isGitMarker(join(dir, ".git"))) {
      path = relative(dir, abs);
      break;
    }
    if (dirname(dir) === dir) break;
  }
  const posix = path.split(sep).join("/");
  // LFS splits on commas before matching. A single wildcard also matches the comma.
  const include = kind === "file" ? lfsLiteral(posix).replaceAll(",", "?") : posix;
  // In file mode only, a lone backslash is an LFS wildcard escape. The shell
  // preserves it inside double quotes. Pattern mode can contain any backslash.
  const quoted = include.replace(/\\\\|[\\"$`]/g, (part) => {
    if (part === "\\\\") return "\\\\\\\\";
    if (kind === "file" && part === "\\") return part;
    return `\\${part}`;
  });
  return `git lfs pull -I "${quoted}" -X ""`;
}

/**
 * The folder Git LFS keeps the objects of the work tree holding `start` in, as Git LFS resolves it:
 * `<lfs.storage>/objects` when `lfs.storage` is set (read in that work tree, so a linked worktree's
 * own `git config --worktree` value counts; kept verbatim; a relative path is inside the common
 * Git directory), else `<gitDir>/lfs/objects`. Undefined outside any Git repository.
 */
export function lfsMediaDir(start: string, gitDir = findGitDir(start)): string | undefined {
  if (gitDir === undefined) return undefined;
  let cwd = resolve(start);
  while (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    const parent = dirname(cwd);
    if (parent === cwd) break;
    cwd = parent;
  }
  const env = withoutVariables(["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"]);
  const set = spawnSync("git", ["config", "-z", "--get", "lfs.storage"], {
    cwd,
    env,
    encoding: "utf8",
  });
  // `-z` ends the value with NUL and leaves it as configured, spaces and all.
  const storage = set.status === 0 && set.stdout.endsWith("\0") ? set.stdout.slice(0, -1) : "";
  return join(storage === "" ? join(gitDir, "lfs") : resolve(gitDir, storage), "objects");
}

/** Where Git LFS keeps the object `oid` inside `gitDir`, or inside `mediaDir` (`lfsMediaDir`) when given. */
export function lfsObjectPath(
  gitDir: string,
  oid: string,
  mediaDir = join(gitDir, "lfs", "objects"),
): string {
  return join(mediaDir, oid.slice(0, 2), oid.slice(2, 4), oid);
}

/** Where Git LFS keeps `oid` for the work tree holding `start` (`lfsMediaDir`); undefined outside Git. */
export function localLfsObjectPath(start: string, oid: string): string | undefined {
  const media = lfsMediaDir(start);
  return media === undefined ? undefined : join(media, oid.slice(0, 2), oid.slice(2, 4), oid);
}

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A media file that is not there (or is a folder): told from an invalid one by type, not by wording. */
export class MediaMissingError extends InputError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MediaMissingError";
  }
}

async function readExisting(path: string): Promise<Uint8Array> {
  try {
    return await readFile(path);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === "ENOENT" ||
      (error as NodeJS.ErrnoException).code === "EISDIR"
    ) {
      throw new MediaMissingError(`media file ${path} does not exist`, { cause: error });
    }
    throw error;
  }
}

/**
 * Reads the media at `path`. A Git LFS pointer resolves to its local object when that object's size
 * and hash match the pointer, else stays a pointer with no bytes. `sha256`, when given, is compared
 * with the media hash (the oid for a pointer). Bytes that look like a pointer but fail the strict
 * parse are refused (InputError), so pointer text is never returned as media.
 */
export async function readMedia(
  path: string,
  options: { gitDir?: string; sha256?: string } = {},
): Promise<MediaRead> {
  const abs = isAbsolute(path) ? path : resolve(path);
  const bytes = await readExisting(abs);
  const expected = options.sha256?.toLowerCase();
  const withMatch = <T extends MediaRead>(read: T): T =>
    expected === undefined ? read : { ...read, matches: read.sha256 === expected };

  const pointer = parseLfsPointer(bytes);
  if (!pointer && isLfsPointer(bytes)) {
    throw new InputError(
      `media file ${path} looks like a Git LFS pointer but is not a valid spec v1 pointer`,
    );
  }
  if (!pointer) return withMatch({ kind: "file", bytes, sha256: sha256Of(bytes) });

  const media = lfsMediaDir(dirname(abs), options.gitDir ?? findGitDir(dirname(abs)));
  if (media !== undefined) {
    const object = await readFile(lfsObjectPath("", pointer.oid, media)).catch(() => undefined);
    if (object && object.length === pointer.size && sha256Of(object) === pointer.oid) {
      return withMatch({ kind: "lfs-object", bytes: object, sha256: pointer.oid, pointer });
    }
  }
  return withMatch({ kind: "lfs-pointer", pointer, sha256: pointer.oid });
}
