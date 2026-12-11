/**
 * A pack's setup (`Extension.setup`, docs/extensions.md#setup): `assetgrove extensions setup
 * <name>` hands it a `SetupContext` whose `download` is the only way it fetches a file. Every
 * download is pinned to a version and a sha256 or sha512 the pack ships, and checked before the file is used.
 */
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { InputError, ProviderError } from "../errors.ts";
import type { SearchSettings } from "../settings.ts";

/** One file a pack's setup downloads, pinned to a version and a sha256 or sha512 the pack ships. */
export interface PinnedDownload {
  /** Where the file is fetched from, tried in order when a host fails; a hash mismatch stops. */
  urls: string[];
  /** The version the hash pins (a release, a commit); never empty. */
  version: string;
  /** The file's sha256, 64 lower-case hex. Exactly one of `sha256` and `sha512` is given. */
  sha256?: string;
  /** The file's sha512, 128 lower-case hex. Exactly one of `sha256` and `sha512` is given. */
  sha512?: string;
  /** Where it lands, `/`-separated, relative to `SetupContext.dir`. */
  path: string;
}

/**
 * One setup download a pack's package.json declares under `assetgrove.downloads`, read before
 * anything is imported, so `assetgrove extensions` states its size before it is fetched.
 */
export interface DeclaredDownload {
  /** The `PinnedDownload.path` the pack's setup passes. */
  path: string;
  /** The file's size in bytes. */
  bytes: number;
  /** The `<platform>-<arch>` pairs it is fetched on; every one when absent. */
  platforms?: string[];
}

/** One file a setup has in place: what `extensions setup` and `extensions add` report. */
export interface SetupRecord {
  /** The download's `path`, relative to `<stateDir>/models`. */
  file: string;
  bytes: number;
  sha256: string;
  /** Its absolute path. */
  path: string;
  /** How long the download took; 0 when the file was already there with its pinned hash. */
  seconds: number;
}

/** How far a download has got: bytes received and its size, null when neither side states it. */
export interface DownloadProgress {
  file: string;
  downloaded: number;
  total: number | null;
}

/**
 * The declarations of a package.json's `assetgrove.downloads`, or a message naming what is wrong:
 * a list of `{path, bytes, platforms?}` with a non-empty path, a whole number of bytes and
 * `<platform>-<arch>` strings.
 */
export function declaredDownloads(value: unknown): DeclaredDownload[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return "assetgrove.downloads must be a list of {path, bytes}";
  const out: DeclaredDownload[] = [];
  for (const [i, entry] of value.entries()) {
    const e = entry as Record<string, unknown> | null;
    if (e === null || typeof e !== "object" || typeof e["path"] !== "string" || e["path"] === "")
      return `assetgrove.downloads[${i}] must name a path`;
    const bytes = e["bytes"];
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0)
      return `assetgrove.downloads[${i}].bytes must be a whole number of bytes, 0 or more`;
    const platforms = e["platforms"];
    if (
      platforms !== undefined &&
      (!Array.isArray(platforms) || platforms.some((p) => typeof p !== "string" || p === ""))
    )
      return `assetgrove.downloads[${i}].platforms must be a list of <platform>-<arch> names`;
    out.push({
      path: e["path"],
      bytes,
      ...(platforms !== undefined && { platforms: platforms as string[] }),
    });
  }
  return out;
}

/** This machine's `<platform>-<arch>`, as `DeclaredDownload.platforms` names it. */
export const THIS_PLATFORM = `${process.platform}-${process.arch}`;

/** The declared downloads fetched on `platform`, and their total bytes. */
export function downloadsOn(
  declared: readonly DeclaredDownload[],
  platform: string = THIS_PLATFORM,
): { downloads: DeclaredDownload[]; totalBytes: number } {
  const downloads = declared.filter(
    (d) => d.platforms === undefined || d.platforms.includes(platform),
  );
  return { downloads, totalBytes: downloads.reduce((sum, d) => sum + d.bytes, 0) };
}

/** What `assetgrove extensions setup <name>` hands the pack's `setup`. */
export interface SetupContext {
  /** The developer settings' state directory. */
  stateDir: string;
  /** Where downloads land: `<stateDir>/models`. */
  dir: string;
  /** The settings' search block, defaults filled (the search package reads its embedder). */
  search: SearchSettings;
  /**
   * Downloads one pinned file to `dir`/`path` and returns its absolute path. A file already there
   * with the pinned hash (sha256 or sha512) is not fetched again. The bytes are hashed before the file is moved into
   * place; a mismatch deletes the file and fails (exit 4 `provider_error`, `hash_mismatch`).
   */
  download(file: PinnedDownload): Promise<string>;
  /** One line to stderr, prefixed with the pack's name. */
  log(message: string): void;
}

export interface PinnedDownloadOptions {
  fetch?: typeof fetch;
  /** How long a host may send no byte before it is given up; default 60 seconds. */
  stallMs?: number;
  log?: (message: string) => void;
  /** The file's size when known beforehand (its declaration); else the response's length. */
  total?: number;
  /** Receives each chunk's progress, and the last with `downloaded` equal to the file's size. */
  onProgress?: (progress: DownloadProgress) => void;
}

function validate(file: PinnedDownload): void {
  const bad = (why: string): never => {
    throw new InputError(`pinned download ${JSON.stringify(file.path)}: ${why}`);
  };
  if (!Array.isArray(file.urls) || file.urls.length === 0) bad("urls must be a non-empty list");
  for (const url of file.urls) {
    let protocol = "";
    try {
      protocol = new URL(url).protocol;
    } catch {
      /* reported below */
    }
    if (protocol !== "http:" && protocol !== "https:") bad(`${String(url)} is not an http(s) URL`);
  }
  if (typeof file.version !== "string" || file.version.trim() === "")
    bad("version must be a non-empty string");
  if (file.sha256 !== undefined && file.sha512 !== undefined)
    bad("give exactly one of sha256 and sha512, not both");
  if (file.sha256 === undefined && file.sha512 === undefined)
    bad("give exactly one of sha256 and sha512");
  if (file.sha512 !== undefined) {
    if (typeof file.sha512 !== "string" || !/^[0-9a-f]{128}$/.test(file.sha512))
      bad("sha512 must be 128 lower-case hex characters");
  } else if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256))
    bad("sha256 must be 64 lower-case hex characters");
  const path = file.path;
  if (
    typeof path !== "string" ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path) ||
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  )
    bad("path must be a relative `/`-separated path without empty, . or .. parts");
}

type Algorithm = "sha256" | "sha512";

/** The pin's algorithm and expected digest; `validate` has made sure exactly one is given. */
function pinOf(file: PinnedDownload): { algorithm: Algorithm; want: string } {
  return file.sha512 !== undefined
    ? { algorithm: "sha512", want: file.sha512 }
    : { algorithm: "sha256", want: file.sha256 as string };
}

/** The file's pinned digest, its sha256 and size; undefined when it cannot be read. */
async function digestOf(
  path: string,
  algorithm: Algorithm,
): Promise<{ digest: string; sha256: string; bytes: number } | undefined> {
  try {
    const data = await readFile(path);
    const sha256 = createHash("sha256").update(data).digest("hex");
    const digest =
      algorithm === "sha256" ? sha256 : createHash(algorithm).update(data).digest("hex");
    return { digest, sha256, bytes: data.length };
  } catch {
    return undefined;
  }
}

/**
 * Streams one URL to `partial` and returns its pinned digest, its sha256 and size, reporting
 * progress as chunks arrive; a host silent for `stallMs` is given up.
 */
async function fetchTo(
  doFetch: typeof fetch,
  url: string,
  partial: string,
  stallMs: number,
  algorithm: Algorithm,
  progress: (downloaded: number, length: number | null) => void,
): Promise<{ digest: string; sha256: string; bytes: number }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new Error(`no data from ${new URL(url).host} for ${stallMs} ms`)),
      stallMs,
    );
  };
  arm();
  try {
    const res = await doFetch(url, { redirect: "follow", signal: controller.signal });
    if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
    if (!res.body) throw new Error(`no body from ${new URL(url).host}`);
    const hash = createHash(algorithm);
    const sha256 = algorithm === "sha256" ? hash : createHash("sha256");
    const header = Number(res.headers.get("content-length"));
    const length = Number.isSafeInteger(header) && header > 0 ? header : null;
    let bytes = 0;
    const source = Readable.fromWeb(res.body as never);
    source.on("data", (chunk: Buffer) => {
      hash.update(chunk);
      if (sha256 !== hash) sha256.update(chunk);
      bytes += chunk.length;
      progress(bytes, length);
      arm();
    });
    await pipeline(source, createWriteStream(partial), { signal: controller.signal });
    const digest = hash.digest("hex");
    return { digest, sha256: sha256 === hash ? digest : sha256.digest("hex"), bytes };
  } catch (error) {
    throw controller.signal.aborted && controller.signal.reason instanceof Error
      ? controller.signal.reason
      : error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads one pinned file to `dir`/`file.path` and returns its absolute path. The bytes are
 * streamed to a sibling partial file and hashed; only a match is renamed into place. A hash
 * mismatch fails at once, without trying another host. Partial files of `dest` left by a setup
 * that was killed mid-download are removed first.
 */
export async function pinnedDownload(
  dir: string,
  file: PinnedDownload,
  options: PinnedDownloadOptions = {},
): Promise<string> {
  return (await recordedDownload(dir, file, options)).path;
}

/** `pinnedDownload`, returning the file's record: its size, sha256, path and the seconds taken. */
export async function recordedDownload(
  dir: string,
  file: PinnedDownload,
  options: PinnedDownloadOptions = {},
): Promise<SetupRecord> {
  validate(file);
  const started = performance.now();
  const dest = resolve(dir, ...file.path.split("/"));
  await mkdir(dirname(dest), { recursive: true });
  const prefix = `${basename(dest)}.partial-`;
  for (const name of await readdir(dirname(dest)))
    if (name.startsWith(prefix))
      await rm(join(dirname(dest), name), { force: true, recursive: true });
  const { algorithm, want } = pinOf(file);
  const record = (got: { sha256: string; bytes: number }, seconds: number): SetupRecord => ({
    file: file.path,
    bytes: got.bytes,
    sha256: got.sha256,
    path: dest,
    seconds,
  });
  const present = await digestOf(dest, algorithm);
  if (present?.digest === want) return record(present, 0);
  const doFetch = options.fetch ?? fetch;
  const stallMs = options.stallMs ?? 60_000;
  const failures: string[] = [];
  for (const url of file.urls) {
    const partial = `${dest}.partial-${randomBytes(6).toString("hex")}`;
    options.log?.(`${file.path} ${file.version} from ${new URL(url).host}`);
    let got: { digest: string; sha256: string; bytes: number };
    const report = (downloaded: number, length: number | null) =>
      options.onProgress?.({ file: file.path, downloaded, total: options.total ?? length });
    try {
      got = await fetchTo(doFetch, url, partial, stallMs, algorithm, report);
    } catch (error) {
      await rm(partial, { force: true });
      failures.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (got.digest !== want) {
      await rm(partial, { force: true });
      throw new ProviderError(
        `hash_mismatch: ${file.path} (version ${file.version}) from ${url} has ${algorithm} ${got.digest}, expected ${want}`,
      );
    }
    try {
      await rename(partial, dest);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    return record(got, Math.round((performance.now() - started) / 10) / 100);
  }
  throw new ProviderError(
    `setup_failed: ${file.path} (version ${file.version}) could not be downloaded: ${failures.join("; ")}`,
  );
}

const MB = 1_000_000;
const mb = (bytes: number) => `${(bytes / MB).toFixed(1)} MB`;

/**
 * A progress reporter that passes on the first chunk, each tenth of the file (each 10 MB when its
 * size is unknown) and its end, so a terminal gets a few lines per file, not one per chunk.
 */
export function throttledProgress(
  report: (progress: DownloadProgress) => void,
): (progress: DownloadProgress) => void {
  const last = new Map<string, number>();
  return (p) => {
    const step = p.total !== null ? Math.max(1, Math.floor(p.total / 10)) : 10 * MB;
    const bucket = Math.floor(p.downloaded / step);
    const done = p.total !== null && p.downloaded >= p.total;
    if (!done && last.get(p.file) === bucket) return;
    last.set(p.file, done ? Number.POSITIVE_INFINITY : bucket);
    report(p);
  };
}

/** A progress line for a terminal: the file, its bytes so far against its size, and a percentage. */
export function progressLine(p: DownloadProgress): string {
  return p.total !== null
    ? `${p.file} ${mb(p.downloaded)} of ${mb(p.total)} (${Math.floor((100 * p.downloaded) / Math.max(p.total, 1))}%)`
    : `${p.file} ${mb(p.downloaded)}`;
}

/**
 * The context `assetgrove extensions setup <name>` hands a pack's `setup`. Each file it has in
 * place is pushed to `records`; a download's size comes from the pack's declarations, else the
 * response's length; `onProgress` receives its progress.
 */
export function setupContext(input: {
  stateDir: string;
  search: SearchSettings;
  name: string;
  log?: (line: string) => void;
  fetch?: typeof fetch;
  stallMs?: number;
  declared?: readonly DeclaredDownload[];
  records?: SetupRecord[];
  onProgress?: (progress: DownloadProgress) => void;
}): SetupContext {
  const dir = join(input.stateDir, "models");
  const write = input.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const log = (message: string) => write(`[${input.name}] ${message}`);
  return {
    stateDir: input.stateDir,
    dir,
    search: input.search,
    download: async (file) => {
      const total = input.declared?.find((d) => d.path === file.path)?.bytes;
      const record = await recordedDownload(dir, file, {
        ...(input.fetch && { fetch: input.fetch }),
        ...(input.stallMs !== undefined && { stallMs: input.stallMs }),
        ...(total !== undefined && { total }),
        ...(input.onProgress && { onProgress: input.onProgress }),
        log,
      });
      input.records?.push(record);
      return record.path;
    },
    log,
  };
}
