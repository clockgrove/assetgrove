/**
 * Who declared something, as a record names them, and the machine's own identity, which no record
 * names (#768): records are committed beside the media, often in a public repository.
 */
import { hostname, userInfo } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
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
