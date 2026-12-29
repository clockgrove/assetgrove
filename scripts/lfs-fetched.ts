/**
 * Stops a benchmark script before any spend when a bench file it reads is still a Git LFS pointer
 * (a default clone fetches only what `.lfsconfig` includes).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lfsPullCommand } from "../src/library/lfs.ts";
import { isLfsPointer } from "../src/request.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function pointersUnder(path: string, found: string[]): void {
  const info = statSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (info.isDirectory()) {
    for (const name of readdirSync(path).sort()) pointersUnder(join(path, name), found);
  } else if (info.isFile() && info.size < 1024 && isLfsPointer(readFileSync(path))) {
    found.push(path);
  }
}

/** Exits 2 naming the first pointer file and the command that fetches `paths` (relative to `root`). */
export function requireFetched(...paths: string[]): void {
  requireFetchedIn(ROOT, ...paths);
}

export function requireFetchedIn(root: string, ...paths: string[]): void {
  for (const path of paths) {
    const full = resolve(root, path);
    const found: string[] = [];
    pointersUnder(full, found);
    if (found.length === 0) continue;
    const folder = statSync(full).isDirectory();
    console.error(
      `${found[0]} is a Git LFS pointer, not the file (${found.length} under ${path}). ` +
        `Fetch it with \`${folder ? lfsPullCommand(join(full, "**"), "pattern") : lfsPullCommand(full, "file")}\` and run again.`,
    );
    process.exit(2);
  }
}
