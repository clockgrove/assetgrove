/**
 * The machine-wide cache of private media, `<stateDir>/storage/cache/sha256/<hex>`, shared by every
 * clone, and the machine-local pins beside it. Bytes are hashed before they are stored or served.
 * Every read-modify-write of the index or the pins holds `<stateDir>/storage/state.lock`, so two
 * clones on the machine never lose each other's entries. Folders are created 0700 and files 0600:
 * private media is readable only by its owner.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { LockWaitError, acquireLock } from "./runs/lock.ts";
import { StorageError } from "./storage.ts";

export interface CacheEntry {
  size: number;
  lastUsed: string;
}

const HEX = /^[0-9a-f]{64}$/;

export function cacheDir(stateDir: string): string {
  return join(stateDir, "storage", "cache");
}

function objectPath(stateDir: string, hex: string): string {
  if (!HEX.test(hex)) throw new StorageError("storage_failed", `not a sha256 digest: ${hex}`);
  return join(cacheDir(stateDir), "sha256", hex);
}

function writeAtomic(path: string, bytes: Uint8Array | string): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, bytes, { mode: 0o600 });
  renameSync(temp, path);
}

const LOCK_WAIT_MS = 30_000;

/**
 * Runs `fn` holding the state lock, waiting while another process holds it (up to 30 s, then
 * `run_in_progress`). Synchronous, so a cache write stays one step.
 */
export function withStateLock<T>(stateDir: string, fn: () => T): T {
  const path = join(stateDir, "storage", "state.lock");
  mkdirSync(join(stateDir, "storage"), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_WAIT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    let lock;
    try {
      lock = acquireLock(path, (pid) => new LockWaitError(path, pid));
    } catch (error) {
      if (!(error instanceof LockWaitError) || Date.now() >= deadline) throw error;
      Atomics.wait(pause, 0, 0, 10 + Math.floor(Math.random() * 20));
      continue;
    }
    try {
      return fn();
    } finally {
      lock.release();
    }
  }
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * A state file's JSON; undefined only when the file does not exist. A file that cannot be read or
 * parsed exits `storage_failed`: state that cannot be read is never taken for empty.
 */
function readJson(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new StorageError("storage_failed", `cannot read ${path}: ${(error as Error).message}`, [
      path,
    ]);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new StorageError(
      "storage_failed",
      `${path} is not valid JSON (${(error as Error).message}); fix or remove it`,
      [path],
    );
  }
}

function malformed(path: string): StorageError {
  return new StorageError(
    "storage_failed",
    `${path} is not in the expected form; fix or remove it`,
    [path],
  );
}

function indexPath(stateDir: string): string {
  return join(cacheDir(stateDir), "index.json");
}

/** The index of cached objects; a missing file is empty, an unreadable or malformed one exits `storage_failed`. */
export function cacheIndex(stateDir: string): Record<string, CacheEntry> {
  const path = indexPath(stateDir);
  const raw = readJson(path);
  if (raw === undefined) return {};
  const objects = (raw as { objects?: unknown }).objects;
  if (typeof raw !== "object" || raw === null || typeof objects !== "object" || objects === null) {
    throw malformed(path);
  }
  const out: Record<string, CacheEntry> = {};
  for (const [hex, e] of Object.entries(objects as Record<string, Partial<CacheEntry>>)) {
    if (!HEX.test(hex) || typeof e?.size !== "number" || typeof e.lastUsed !== "string") {
      throw malformed(path);
    }
    out[hex] = { size: e.size, lastUsed: e.lastUsed };
  }
  return out;
}

/** Records last use of each object, in one locked update of the index. */
function record(stateDir: string, used: ReadonlyMap<string, number>, now: Date): void {
  if (used.size === 0) return;
  withStateLock(stateDir, () => {
    const objects = cacheIndex(stateDir);
    for (const [hex, size] of used) objects[hex] = { size, lastUsed: now.toISOString() };
    writeAtomic(indexPath(stateDir), `${JSON.stringify({ objects }, null, 2)}\n`);
  });
}

/**
 * Brings the cache within `maxBytes`: the least recently used unpinned objects (by the index's
 * `lastUsed`) go first, and only those `holds` shows the store holds; an object whose presence it
 * cannot establish (false, or a throw) stays, even when the cache then stays over its limit.
 * Returns the objects removed.
 */
export async function cacheTrim(
  stateDir: string,
  maxBytes: number,
  holds: (hex: string) => Promise<boolean>,
): Promise<string[]> {
  const objects = cacheIndex(stateDir);
  const pins = readPins(stateDir);
  let total = Object.values(objects).reduce((sum, e) => sum + e.size, 0);
  const oldest = Object.entries(objects)
    .filter(([hex]) => !pins.has(hex))
    .sort((a, b) => a[1].lastUsed.localeCompare(b[1].lastUsed));
  const victims: string[] = [];
  for (const [hex, e] of oldest) {
    if (total <= maxBytes) break;
    const held = await holds(hex).catch(() => false);
    if (!held) continue;
    victims.push(hex);
    total -= e.size;
  }
  return cacheRelease(stateDir, victims);
}

/** The hex digests of the cached objects that are not pinned. */
export function cacheUnpinned(stateDir: string): string[] {
  const dir = join(cacheDir(stateDir), "sha256");
  const pins = readPins(stateDir);
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => HEX.test(n)) : [];
  return names.filter((n) => !pins.has(n)).sort();
}

/** Removes the objects (file and index entry) that are still unpinned, under the state lock; returns those removed. */
export function cacheRelease(stateDir: string, hexes: readonly string[]): string[] {
  if (hexes.length === 0) return [];
  return withStateLock(stateDir, () => {
    const pins = readPins(stateDir);
    const objects = cacheIndex(stateDir);
    const removed = hexes.filter((h) => !pins.has(h));
    for (const h of removed) {
      rmSync(objectPath(stateDir, h), { force: true });
      delete objects[h];
    }
    writeAtomic(indexPath(stateDir), `${JSON.stringify({ objects }, null, 2)}\n`);
    return removed;
  });
}

/**
 * Stores verified bytes and records their use; bytes that do not hash to their key exit 6
 * `storage_checksum`, writing nothing. `used` names cache hits read with `cacheGet` whose last use
 * is recorded in the same index update, so a batch touches the index only once it all verified.
 * The cache limit is applied apart from this, by `cacheTrim`.
 */
export function cachePut(
  stateDir: string,
  objects: ReadonlyMap<string, Uint8Array>,
  now = new Date(),
  used: ReadonlyMap<string, number> = new Map(),
): void {
  for (const [hex, bytes] of objects) {
    objectPath(stateDir, hex);
    if (digest(bytes) !== hex) {
      throw new StorageError("storage_checksum", `the bytes do not match sha256 ${hex}`);
    }
  }
  for (const [hex, bytes] of objects) writeAtomic(objectPath(stateDir, hex), bytes);
  record(
    stateDir,
    new Map([...used, ...[...objects].map(([hex, b]): [string, number] => [hex, b.byteLength])]),
    now,
  );
}

/**
 * The cached bytes, verified; undefined when absent. Writes nothing: the caller records the use
 * with `cachePut` once its whole batch verified.
 */
export function cacheGet(stateDir: string, hex: string): Uint8Array | undefined {
  const path = objectPath(stateDir, hex);
  if (!existsSync(path)) return undefined;
  const bytes = readFileSync(path);
  if (digest(bytes) !== hex) {
    throw new StorageError(
      "storage_checksum",
      `the cached copy of sha256 ${hex} is corrupt: ${path}`,
    );
  }
  return bytes;
}

export function cacheHas(stateDir: string, hex: string): boolean {
  return existsSync(objectPath(stateDir, hex));
}

/** Totals summed from the object files on disk. */
export function cacheStats(stateDir: string): { bytes: number; objects: number } {
  const dir = join(cacheDir(stateDir), "sha256");
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => HEX.test(n)) : [];
  return {
    bytes: names.reduce((sum, n) => sum + statSync(join(dir, n)).size, 0),
    objects: names.length,
  };
}

function pinsPath(stateDir: string): string {
  return join(stateDir, "storage", "pins.json");
}

/** The pinned objects; a missing file is none, an unreadable or malformed one exits `storage_failed`. */
export function readPins(stateDir: string): Set<string> {
  const path = pinsPath(stateDir);
  const raw = readJson(path);
  if (raw === undefined) return new Set();
  const list = (raw as { objects?: unknown } | null)?.objects;
  if (!Array.isArray(list) || !list.every((h) => typeof h === "string" && HEX.test(h))) {
    throw malformed(path);
  }
  return new Set(list as string[]);
}

function writePins(stateDir: string, pins: Set<string>): void {
  const objects = [...pins].sort();
  writeAtomic(pinsPath(stateDir), `${JSON.stringify({ objects }, null, 2)}\n`);
}

/** Pins the objects; returns the ones newly pinned. */
export function pin(stateDir: string, hexes: readonly string[]): string[] {
  for (const h of hexes) objectPath(stateDir, h);
  return withStateLock(stateDir, () => {
    const pins = readPins(stateDir);
    const added = [...new Set(hexes)].filter((h) => !pins.has(h));
    if (added.length > 0) writePins(stateDir, new Set([...pins, ...added]));
    return added;
  });
}

/** Unpins the objects; returns the ones that were pinned. */
export function unpin(stateDir: string, hexes: readonly string[]): string[] {
  for (const h of hexes) objectPath(stateDir, h);
  return withStateLock(stateDir, () => {
    const pins = readPins(stateDir);
    const removed = [...new Set(hexes)].filter((h) => pins.has(h));
    for (const h of removed) pins.delete(h);
    if (removed.length > 0) writePins(stateDir, pins);
    return removed;
  });
}
