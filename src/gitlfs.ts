/**
 * Git and Git LFS for the library (design section 5): the marked `.gitattributes` block init
 * writes inside the library root, and the checks pick makes by asking Git. Nothing here parses
 * `.gitattributes`, runs `git add`, `git commit` or `git lfs install`.
 */
import { isGitMarker } from "./git-marker.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { gitDirSet } from "./env.ts";
import { InputError } from "./errors.ts";

export const LFS_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "glb",
  "ktx2",
  "wav",
  "ogg",
  "opus",
  "m4a",
] as const;
const MARKER = "# BEGIN assetgrove";
export const BLOCK_BEGIN = `${MARKER} (managed block: edits inside are replaced)`;
export const BLOCK_END = "# END assetgrove";

/** The rules inside the marked block, one per line. */
export const BLOCK_RULES: readonly string[] = [
  ...LFS_EXTENSIONS.map((ext) => `*.${ext} filter=lfs diff=lfs merge=lfs -text`),
  "*.md text eol=lf",
  "*.review.json text eol=lf",
  "*.provenance.json text eol=lf",
  "index.md merge=union",
  "log.md merge=union",
  "*.review.json merge=union",
];

export const BLOCK = `${[BLOCK_BEGIN, ...BLOCK_RULES, BLOCK_END].join("\n")}\n`;

/** A target outside a Git work tree (exit 2 `git_required`). */
export class GitRequiredError extends InputError {
  readonly code = "git_required";
  constructor(path: string) {
    super(
      `${path} is not inside a Git work tree; Assetgrove's library lives in a Git repository (run git init)`,
    );
    this.name = "GitRequiredError";
  }
}

/** Media Git would not send to LFS (exit 2 `lfs_required`). */
export class LfsRequiredError extends InputError {
  readonly code = "lfs_required";
  readonly paths: string[];
  constructor(paths: string[]) {
    super(
      `Git does not send ${paths.join(", ")} to LFS and .gitattributes sets no filter for them (git check-attr filter is unspecified); before picking, run init for the library or add the LFS rule to .gitattributes, or, where LFS objects cannot be pushed, unset the filter for them (-filter) to keep them in Git as ordinary files`,
    );
    this.name = "LfsRequiredError";
    this.paths = paths;
  }
}

function git(cwd: string, args: string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

/** The nearest existing directory at or above `path`. */
function existingDir(path: string): string {
  let dir = resolve(path);
  while (!existsSync(dir)) dir = dirname(dir);
  return dir;
}

/**
 * The directory git runs from for `path`: the nearest one at or above it that holds a `.git`
 * entry, so a target deeper than Windows can enter (260 characters) never becomes the cwd; the
 * nearest existing directory when none does (outside Git, or GIT_DIR is set).
 */
function gitCwd(path: string): string {
  const start = existingDir(path);
  if (gitDirSet()) return start;
  for (let at = start; ; at = dirname(at)) {
    if (isGitMarker(join(at, ".git"))) return at;
    if (dirname(at) === at) return start;
  }
}

/** A git that could not be run at all is not "not a work tree": say so. */
function ran(result: ReturnType<typeof git>): ReturnType<typeof git> {
  if (result.error) throw new Error(`could not run git: ${result.error.message}`);
  return result;
}

/** Whether `path` (which may not exist yet) is inside a Git work tree. */
export function insideWorkTree(path: string): boolean {
  const result = ran(git(gitCwd(path), ["rev-parse", "--is-inside-work-tree"]));
  return result.status === 0 && result.stdout.trim() === "true";
}

/** Throws GitRequiredError unless `path` is inside a Git work tree. */
export function requireWorkTree(path: string): void {
  if (!insideWorkTree(path)) throw new GitRequiredError(path);
}

/**
 * The version line of `git lfs version`, or undefined when Git LFS is not installed. Like the two
 * readings below, it takes a directory that may not exist yet (init's preview of a new library).
 */
export function lfsVersion(cwd: string): string | undefined {
  const result = git(existingDir(cwd), ["lfs", "version"]);
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/**
 * What `.gitattributes` says of a path's filter: `lfs`; `unspecified`, nothing at all; or `other`,
 * an explicit choice such as `-filter` (unset), which keeps the file in Git as an ordinary file.
 */
export type LfsFilter = "lfs" | "unspecified" | "other";

/**
 * What `.gitattributes` says of the filter of each of `paths` (which may not exist yet), from one
 * `git check-attr` run in `cwd`; undefined when git cannot answer (not a work tree, or not runnable).
 */
export function lfsFilters(
  cwd: string,
  paths: readonly string[],
): Map<string, LfsFilter> | undefined {
  const mapped = new Map<string, LfsFilter>();
  if (paths.length === 0) return mapped;
  const asked = paths.map((path) => relative(cwd, resolve(cwd, path)));
  const input = `${asked.join("\0")}\0`;
  const result = spawnSync(
    "git",
    ["--literal-pathspecs", "check-attr", "-z", "--stdin", "filter"],
    {
      cwd,
      input,
      encoding: "utf8",
      // The answer repeats each path with its attribute and value: size the buffer to it, so a
      // large library is answered rather than cut off at Node's 1 MiB default.
      maxBuffer: 2 * Buffer.byteLength(input) + 256 * paths.length + 1024 * 1024,
    },
  );
  // A git that is not installed cannot answer; any other failure to run is an error, never
  // "not a work tree". A git that exits before reading every path (outside a work tree it stops at
  // once) closes its input early, so the write fails with EPIPE (EOF on Windows), at random under
  // load for a short list: it ran, and its exit status is its answer.
  const error = result.error as NodeJS.ErrnoException | undefined;
  if (error?.code === "ENOENT") return undefined;
  const exited =
    (error?.code === "EPIPE" || error?.code === "EOF") &&
    typeof result.status === "number" &&
    result.status !== 0;
  if (error && !exited) throw new Error(`could not run git check-attr: ${error.message}`);
  if (result.status !== 0) return undefined;
  // Each answer is path, attribute, value; they come back in the order asked.
  const fields = result.stdout.split("\0");
  paths.forEach((path, i) => {
    const value = fields[i * 3 + 2];
    mapped.set(path, value === "lfs" ? "lfs" : value === "unspecified" ? "unspecified" : "other");
  });
  return mapped;
}

/**
 * Throws unless `.gitattributes` decides the filter of each of `paths`: GitRequiredError outside a
 * work tree, else LfsRequiredError for a path whose filter is unspecified. A path it sends to LFS
 * passes, and so does one it keeps out explicitly (`-filter`): the game repository's own
 * `.gitattributes` decides, as where LFS objects cannot be pushed (a Claude cloud session,
 * docs/storage.md#without-git-lfs). Each path may not exist yet.
 */
export function requireLfsMedia(paths: readonly string[]): void {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const abs = resolve(path);
    const dir = gitCwd(dirname(abs));
    const group = groups.get(dir);
    if (group) group.push(abs);
    else groups.set(dir, [abs]);
  }
  const lfs = new Map<string, LfsFilter>();
  for (const [dir, group] of groups) {
    requireWorkTree(dir);
    const filters = lfsFilters(dir, group);
    if (!filters) throw new GitRequiredError(group[0] as string);
    for (const [path, mapped] of filters) lfs.set(path, mapped);
  }
  const refused = paths
    .map((path) => resolve(path))
    .filter((abs) => lfs.get(abs) === "unspecified");
  if (refused.length > 0) throw new LfsRequiredError(refused);
}

/**
 * `text` with the marked block put in: replaced in place when present, else appended after a
 * blank line. Everything outside the block is kept.
 */
export function withBlock(text: string): string {
  const start = text.search(/^# BEGIN assetgrove/m);
  const endAt = start === -1 ? -1 : text.indexOf(BLOCK_END, start);
  if (start !== -1 && endAt !== -1) {
    let end = endAt + BLOCK_END.length;
    if (text[end] === "\r") end += 1;
    if (text[end] === "\n") end += 1;
    return `${text.slice(0, start)}${BLOCK}${text.slice(end)}`;
  }
  if (text === "") return BLOCK;
  return `${text}${text.endsWith("\n") ? "" : "\n"}\n${BLOCK}`;
}

/** Whether the repository's pre-push hook runs Git LFS. */
export function lfsHooksInstalled(dir: string): boolean {
  const cwd = existingDir(dir);
  const result = git(cwd, ["rev-parse", "--git-path", "hooks/pre-push"]);
  if (result.status !== 0) return false;
  const hook = result.stdout.trim();
  try {
    const path = isAbsolute(hook) ? hook : join(cwd, hook);
    return existsSync(path) && /git[- ]lfs/.test(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
}

/** A pointer file's most bytes (the Git LFS specification): a larger blob is never read. */
const POINTER_MAX_BYTES = 1024;

/**
 * The bytes of the LFS objects committed under `dir`: the sizes the pointer files in HEAD's tree
 * name; 0 when none. It reads Git's own objects and never runs `git lfs ls-files`, which writes
 * `lfs.repositoryformatversion` into the repository's config: init changes nothing it does not list.
 */
export function lfsSize(dir: string): number {
  const cwd = existingDir(dir);
  // The part of `dir` that does not exist yet is appended as written: nothing there is a link.
  const rest = relative(cwd, resolve(dir)).split(sep).filter(Boolean);
  const prefix = `${git(cwd, ["rev-parse", "--show-prefix"]).stdout.trim()}${rest.join("/")}`;
  const tree = git(cwd, [
    ...["ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"],
    ...(prefix === "" ? [] : ["--", prefix.replace(/\/$/, "")]),
  ]);
  if (tree.status !== 0) return 0;
  const small = tree.stdout
    .split("\0")
    .map((entry) => /^\d+ blob ([0-9a-f]+) +(\d+)\t/.exec(entry))
    .filter((match) => match !== null && Number(match[2]) < POINTER_MAX_BYTES)
    .map((match) => match![1]!);
  if (small.length === 0) return 0;
  const blobs = spawnSync("git", ["cat-file", "--batch"], { cwd, input: small.join("\n") });
  if (blobs.status !== 0) return 0;
  let total = 0;
  for (let at = 0; at < blobs.stdout.length; ) {
    // Each object is `<oid> blob <bytes>`, a newline, its content and a newline.
    const end = blobs.stdout.indexOf(10, at);
    const bytes = Number(blobs.stdout.subarray(at, end).toString().split(" ")[2]);
    const text = blobs.stdout.subarray(end + 1, end + 1 + bytes).toString();
    const size = /^size (\d+)$/m.exec(text);
    if (text.startsWith("version https://git-lfs.github.com/spec/v1\n") && size)
      total += Number(size[1]);
    at = end + 1 + bytes + 1;
  }
  return total;
}
