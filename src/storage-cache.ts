/**
 * The machine-wide cache of private media, `<stateDir>/storage/cache/sha256/<hex>`, shared by every
 * clone, and the machine-local pins beside it. Bytes are hashed before they are stored or served.
 * Index and pin writes are read-modify-write without the library lock; concurrent writers can lose
 * an index entry or a pin, never object bytes.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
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
  mkdirSync(join(path, ".."), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, bytes);
  renameSync(temp, path);
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** The index of cached objects; a missing or malformed file is empty. */
export function cacheIndex(stateDir: string): Record<string, CacheEntry> {
  const raw = readJson(join(cacheDir(stateDir), "index.json")) as
    | { objects?: Record<string, Partial<CacheEntry>> }
    | undefined;
  const out: Record<string, CacheEntry> = {};
  const objects = raw && typeof raw.objects === "object" && raw.objects ? raw.objects : {};
  for (const [hex, e] of Object.entries(objects)) {
    if (HEX.test(hex) && typeof e?.size === "number" && typeof e.lastUsed === "string") {
      out[hex] = { size: e.size, lastUsed: e.lastUsed };
    }
  }
  return out;
}

function record(stateDir: string, hex: string, size: number, now: Date): void {
  const objects = cacheIndex(stateDir);
  objects[hex] = { size, lastUsed: now.toISOString() };
  writeAtomic(join(cacheDir(stateDir), "index.json"), `${JSON.stringify({ objects }, null, 2)}\n`);
}

/** Stores verified bytes; bytes that do not hash to `hex` exit 6 `storage_checksum`, writing nothing. */
export function cachePut(stateDir: string, hex: string, bytes: Uint8Array, now = new Date()): void {
  const path = objectPath(stateDir, hex);
  if (digest(bytes) !== hex) {
    throw new StorageError("storage_checksum", `the bytes do not match sha256 ${hex}`);
  }
  writeAtomic(path, bytes);
  record(stateDir, hex, bytes.byteLength, now);
}

/** The cached bytes, verified, with last use updated; undefined when absent. */
export function cacheGet(stateDir: string, hex: string, now = new Date()): Uint8Array | undefined {
  const path = objectPath(stateDir, hex);
  if (!existsSync(path)) return undefined;
  const bytes = readFileSync(path);
  if (digest(bytes) !== hex) {
    throw new StorageError(
      "storage_checksum",
      `the cached copy of sha256 ${hex} is corrupt: ${path}`,
    );
  }
  record(stateDir, hex, bytes.byteLength, now);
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

export function readPins(stateDir: string): Set<string> {
  const raw = readJson(pinsPath(stateDir)) as { objects?: unknown } | undefined;
  const list = Array.isArray(raw?.objects) ? raw.objects : [];
  return new Set(list.filter((h): h is string => typeof h === "string" && HEX.test(h)));
}

function writePins(stateDir: string, pins: Set<string>): void {
  const objects = [...pins].sort();
  writeAtomic(pinsPath(stateDir), `${JSON.stringify({ objects }, null, 2)}\n`);
}

/** Pins the objects; returns the ones newly pinned. */
export function pin(stateDir: string, hexes: readonly string[]): string[] {
  for (const h of hexes) objectPath(stateDir, h);
  const pins = readPins(stateDir);
  const added = [...new Set(hexes)].filter((h) => !pins.has(h));
  if (added.length > 0) writePins(stateDir, new Set([...pins, ...added]));
  return added;
}

/** Unpins the objects; returns the ones that were pinned. */
export function unpin(stateDir: string, hexes: readonly string[]): string[] {
  for (const h of hexes) objectPath(stateDir, h);
  const pins = readPins(stateDir);
  const removed = [...new Set(hexes)].filter((h) => pins.has(h));
  for (const h of removed) pins.delete(h);
  if (removed.length > 0) writePins(stateDir, pins);
  return removed;
}
