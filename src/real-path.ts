/** Real paths and containment, with no dependency on the settings or the storage modules. */
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

/** True when `child` is `parent` or inside it; case-insensitive on win32 and darwin. */
export function isInside(
  child: string,
  parent: string,
  platform: string = process.platform,
): boolean {
  const fold = (path: string) => {
    let normal = platform === "win32" || sep === "\\" ? path.replace(/\\/g, "/") : path;
    normal = normal.replace(/\/+$/, "");
    return platform === "win32" || platform === "darwin" ? normal.toLowerCase() : normal;
  };
  const c = fold(child);
  const p = fold(parent);
  return c === p || c.startsWith(`${p}/`) || (p === "" && c.startsWith("/"));
}

/**
 * The real path of `path` (resolved against the cwd), or of its nearest existing ancestor joined
 * with the rest, so that a symlink resolves to its target.
 */
export function realPathOf(path: string): string {
  return realIfExists(resolve(path));
}

/**
 * The real path of `path`, or of its nearest existing ancestor joined with the rest. The native
 * realpath expands Windows 8.3 short names, which the JavaScript one leaves as they are.
 */
export function realIfExists(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  if (parent === path) return path;
  return join(realIfExists(parent), path.slice(parent.length).replace(/^[\\/]+/, ""));
}
