/**
 * Who declared something, as a record names them, and the machine's own identity, which no record
 * names (#768): records are committed beside the media, often in a public repository.
 */
import { realpathSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadSettings } from "./settings.ts";

/** The declarer a record names: the settings' headless operator, else `human:unknown`. */
export function declarer(): string {
  try {
    const operator = loadSettings().headless?.operator;
    if (operator !== undefined) return `process:headless:${operator}`;
  } catch {
    // Settings the command could not load name no one; the command's own load reports why.
  }
  return "human:unknown";
}

/** The OS account's user name, home path and host name; each absent when the system has none. */
export interface MachineIdentity {
  user?: string;
  home?: string;
  host?: string;
}

export function machineIdentity(): MachineIdentity {
  const out: MachineIdentity = {};
  try {
    const info = userInfo();
    if (info.username) out.user = info.username;
    if (info.homedir && info.homedir.length > 1) out.home = info.homedir;
  } catch {
    // No account entry (a container's numeric user): nothing to look for.
  }
  const host = hostname();
  if (host) out.host = host;
  return out;
}

/**
 * Whether a parsed record holds the machine's identity: a string equal to the user or host name,
 * the card evidence form `… by <name>`, or one holding the home path. Names are matched whole, so a
 * short account name does not flag ordinary words.
 */
export function holdsMachineIdentity(value: unknown, identity: MachineIdentity): boolean {
  if (typeof value === "string") {
    const { user, host, home } = identity;
    for (const name of [user, host])
      if (name !== undefined && (value === name || value.endsWith(` by ${name}`))) return true;
    return home !== undefined && value.includes(home);
  }
  if (value !== null && typeof value === "object")
    return Object.entries(value).some(
      ([key, item]) => holdsMachineIdentity(key, identity) || holdsMachineIdentity(item, identity),
    );
  return false;
}

/** `path` relative to `dir` with `/` separators, when absolute; a relative one is kept. */
export function portablePath(path: string, dir: string): string {
  return isAbsolute(path) ? relative(dir, path).split(sep).join("/") || "." : path;
}

/**
 * `text` (an argument, a command's output, a failure message) with each of `dirs` named relative to
 * `base` wherever it begins a path, and the home path as `~`, so a written record quotes no machine
 * path even where a path is embedded in a longer string (`--output=/home/…/a.ktx2`).
 */
export function portableText(text: string, base: string, dirs: string[]): string {
  const home = machineIdentity().home;
  const swaps: [string, string][] = dirs
    .filter((dir) => isAbsolute(dir) && dir.length > 1)
    .map((dir): [string, string] => [dir, relative(base, dir).split(sep).join("/") || "."]);
  if (home !== undefined) swaps.push([home, "~"]);
  swaps.sort(([a], [b]) => b.length - a.length);
  let out = text;
  for (const [dir, name] of swaps) {
    const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // The rest of the path after the directory takes `/` too, so a Windows path is written `../x`, never `..\x`.
    out = out.replace(
      new RegExp(`${escaped}((?:[\\\\/][^\\s'"\`]*)?)(?![\\w.-])`, "g"),
      (_match, tail: string) => name + tail.replace(/\\/g, "/"),
    );
  }
  return out;
}

/**
 * A record as written beside its files: each absolute `path` value made relative to `dir`, the
 * record's own directory, so a committed record carries no home path. Relative values are kept.
 */
export function portablePaths<T>(value: T, dir: string): T {
  if (Array.isArray(value)) return value.map((item) => portablePaths(item, dir)) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "path" && typeof item === "string"
        ? portablePath(item, dir)
        : portablePaths(item, dir),
    ]),
  ) as T;
}

/** A path by its real path: its deepest existing folder's, with the rest as typed. */
function real(path: string): string {
  const resolved = resolve(path);
  try {
    return realpathSync.native(resolved);
  } catch {
    const parent = dirname(resolved);
    return parent === resolved ? resolved : join(real(parent), basename(resolved));
  }
}

/** Whether `rel` (from `relative`) climbs out of its base. */
const climbs = (rel: string) => rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);

/** Whether the absolute `path` lies outside `root`, compared as typed and by real path. */
function outside(path: string, root: string): boolean {
  return climbs(relative(root, path)) && climbs(relative(real(root), real(path)));
}

/** Keys whose relative `path` has a base a hand-off cannot place: a legacy import's working directory, a bible's folder. */
const UNPLACED = new Set(["sheet", "referenceLicenses"]);

/**
 * A record as written into a target (#802): each absolute `path` inside `root` relative to `dir`,
 * the record's own directory, as `portablePaths` does; one outside `root` would climb out of the
 * target and spell the machine's folders, so its object names the file by `name` instead, beside
 * the `sha256` it carries, as `stage-source` records a file. A relative `path` under `sheet` or
 * `referenceLicenses` was written relative to a folder the record does not name, so it is named
 * by file name too; other relative values are kept.
 */
export function targetPaths<T>(value: T, dir: string, root: string, unplaced = false): T {
  if (Array.isArray(value)) return value.map((item) => targetPaths(item, dir, root, unplaced)) as T;
  if (value === null || typeof value !== "object") return value;
  const path = (value as Record<string, unknown>)["path"];
  const leaves = typeof path === "string" && (isAbsolute(path) ? outside(path, root) : unplaced);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]): [string, unknown] => {
      if (key !== "path" || typeof item !== "string")
        return [key, targetPaths(item, dir, root, UNPLACED.has(key))];
      if (leaves) return ["name", basename(item)];
      // A path typed through a link to the target is named from the target's real folder.
      const typed = portablePath(item, dir);
      return [key, isAbsolute(item) && climbs(typed) ? portablePath(real(item), real(dir)) : typed];
    }),
  ) as T;
}

/** Each `path` value in a record at `dir` that is absolute or resolves outside `root`. */
export function leavingPaths(value: unknown, dir: string, root: string): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => leavingPaths(item, dir, root));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === "path" && typeof item === "string"
      ? isAbsolute(item) || outside(resolve(dir, item), root)
        ? [item]
        : []
      : leavingPaths(item, dir, root),
  );
}
