/**
 * Three.js load test: loads every item of a hand-off directory with Three.js's own loaders and
 * reports a result per item, as the Godot pack's headless import does for Godot.
 *
 * - `.glb` / `.gltf`: `GLTFLoader`, with `MeshoptDecoder` (EXT_meshopt_compression) and `KTX2Loader`
 *   (KHR_texture_basisu) from the pinned `three` package.
 * - An atlas index (TexturePacker's multi-pack JSON, `textures` an array, one sheet each): `FileLoader`, then every page
 *   each sheet names (`image`, `ktx2`, `repackSource`) with `ImageBitmapLoader` or `KTX2Loader`; every
 *   frame's rectangle must lie inside its page as loaded.
 * - A sprite strip (a PNG beside its `.atlas.json` or `.aseprite.json`): `ImageBitmapLoader`; every frame
 *   inside the image. Any other image or `.ktx2` is loaded as a texture.
 * - Audio: `AudioLoader`, decoded.
 * - Any other media file (`MEDIA`: WebP, GIF, video, other model formats) is an item no loader here
 *   loads, so it fails, named.
 *
 * Node has no browser, so what Three.js asks of one is supplied here (docs/decisions/reporting.md#the-threejs-load-test-runs-threejss-loaders-in-node-with-no-browser): a Web `Worker`
 * on `worker_threads` for the Basis transcoder, `createImageBitmap` from core's image decoder (pngjs,
 * jpeg-js) and Web Audio's `decodeAudioData` from `@audio/decode`. Files reach the loaders as `blob:`
 * URLs through the loading manager; any other URL is refused, so the run makes no network call.
 *
 * `node scripts/three-load.ts <dir>` prints one line per item and exits 1 when any fails.
 */
import { resolveObjectURL } from "node:buffer";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker as NodeWorker } from "node:worker_threads";
import decodeAudio from "@audio/decode";
import { AudioContext, AudioLoader, FileLoader, ImageBitmapLoader, LoadingManager } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { decodeImage } from "../src/image/raster.ts";

export interface ItemResult {
  /** The item's path relative to the hand-off directory, with `/`. */
  item: string;
  loader:
    | "GLTFLoader"
    | "atlas index"
    | "ImageBitmapLoader"
    | "KTX2Loader"
    | "AudioLoader"
    | "none";
  ok: boolean;
  /** The loader's error, or the frame or page that failed, when `ok` is false. */
  error?: string;
  /** What loaded: meshes, textures, pages, frames, size, samples. */
  detail?: Record<string, unknown>;
}

const TRANSCODER = pathToFileURL(
  join(dirname(createRequire(import.meta.url).resolve("three")), "../examples/jsm/libs/basis/"),
).href;
const ITEM_TIMEOUT_MS = 120_000;
const IMAGES = new Set([".png", ".jpg", ".jpeg"]);
const AUDIO = new Set([".wav", ".ogg", ".oga", ".opus", ".mp3", ".flac", ".m4a", ".aac"]);
/** Media no loader here handles: each such file is a failed item, not skipped. */
const MEDIA = new Set(
  [
    ".webp",
    ".gif",
    ".bmp",
    ".tga",
    ".tif",
    ".tiff",
    ".avif",
    ".exr",
    ".hdr",
    ".dds",
    ".basis",
  ].concat([".mp4", ".webm", ".mov", ".fbx", ".obj", ".dae", ".usdz", ".blend"]),
);

/** The Web Worker API on `worker_threads`, for KTX2Loader's transcoder pool (a `blob:` URL script). */
class BlobWorker extends EventTarget {
  readonly #worker: Promise<NodeWorker>;
  constructor(url: string) {
    super();
    const blob = resolveObjectURL(url);
    if (!blob) throw new Error(`no worker script at ${url}`);
    this.#worker = blob.text().then((source) => {
      const worker = new NodeWorker(
        `const { parentPort } = require("node:worker_threads");
globalThis.self = globalThis;
self.addEventListener = (type, listener) => parentPort.on(type, (data) => listener({ data }));
self.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
${source}`,
        { eval: true },
      );
      worker.on("message", (data) => this.dispatchEvent(new MessageEvent("message", { data })));
      worker.unref();
      return worker;
    });
  }
  postMessage(message: unknown, transfer: ArrayBuffer[] = []) {
    void this.#worker.then((w) => w.postMessage(message, transfer));
  }
  terminate() {
    void this.#worker.then((w) => w.terminate());
  }
}

/** What a browser gives Three.js's loaders and Node lacks; installed once, only where missing. */
export function installBrowserServices() {
  const g = globalThis as Record<string, unknown>;
  g["self"] ??= globalThis; // GLTFLoader reads `self.URL`
  g["Worker"] ??= BlobWorker;
  g["ProgressEvent"] ??= class extends Event {
    constructor(
      type: string,
      init: { lengthComputable?: boolean; loaded?: number; total?: number },
    ) {
      super(type);
      Object.assign(this, init);
    }
  };
  g["createImageBitmap"] ??= async (blob: Blob) => {
    const raster = decodeImage(new Uint8Array(await blob.arrayBuffer()));
    return { ...raster, close() {} };
  };
  AudioContext.setContext({
    async decodeAudioData(bytes: ArrayBuffer, onDecoded?: (buffer: unknown) => void) {
      const { channelData, sampleRate } = await decodeAudio(new Uint8Array(bytes));
      const length = channelData[0]?.length ?? 0;
      if (length === 0) throw new Error("decoded no samples");
      const buffer = {
        sampleRate,
        length,
        duration: length / sampleRate,
        numberOfChannels: channelData.length,
        getChannelData: (i: number) => channelData[i],
      };
      onDecoded?.(buffer);
      return buffer;
    },
  } as never);
}

/** A loading manager that reads local files only: a `file:` URL becomes a `blob:` URL of its bytes. */
export function offlineManager() {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith("blob:") || url.startsWith("data:")) return url;
    if (!url.startsWith("file:")) throw new Error(`refused a network URL: ${url}`);
    return URL.createObjectURL(new Blob([readFileSync(fileURLToPath(url))]));
  });
  return manager;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function withTimeout<T>(promise: Promise<T>, item: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${item} did not load within ${ITEM_TIMEOUT_MS / 1000} s`)),
      ITEM_TIMEOUT_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

interface Frame {
  filename?: string;
  frame: { x: number; y: number; w: number; h: number };
}

function framesOutside(frames: Frame[], width: number, height: number, page: string): string[] {
  return frames
    .filter(({ frame: f }) => f.x < 0 || f.y < 0 || f.x + f.w > width || f.y + f.h > height)
    .map(
      (f, i) =>
        `frame ${f.filename ?? i} (${f.frame.x},${f.frame.y} ${f.frame.w}x${f.frame.h}) is outside ${page} (${width}x${height})`,
    );
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter(
      (p) =>
        !relative(dir, p)
          .split(/[\\/]/)
          .some((part) => part.startsWith(".")),
    )
    .sort();
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Loads every item of `dir` with Three.js's loaders; one result per item, in path order. */
export async function loadHandoff(dir: string): Promise<ItemResult[]> {
  installBrowserServices();
  const root = resolve(dir);
  const manager = offlineManager();
  const ktx2 = new KTX2Loader(manager).setTranscoderPath(TRANSCODER);
  // No GPU here: every KTX2 is transcoded to uncompressed RGBA, the transcoder's full decode.
  ktx2.workerConfig = {
    astcSupported: false,
    astcHDRSupported: false,
    etc1Supported: false,
    etc2Supported: false,
    dxtSupported: false,
    bptcSupported: false,
    pvrtcSupported: false,
  };
  const gltf = new GLTFLoader(manager).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  const url = (path: string) => pathToFileURL(path).href;

  const texture = async (path: string): Promise<{ width: number; height: number }> => {
    if (extname(path).toLowerCase() === ".ktx2") {
      const t = await ktx2.loadAsync(url(path));
      return { width: t.image.width, height: t.image.height };
    }
    const bitmap = (await new ImageBitmapLoader(manager).loadAsync(url(path))) as unknown as {
      width: number;
      height: number;
    };
    return { width: bitmap.width, height: bitmap.height };
  };

  const files = listFiles(root);
  const consumed = new Set<string>();
  /** A strip's image path to its atlas-json or aseprite-json. */
  const stripFrames = new Map<string, string>();
  const items: {
    path: string;
    loader: ItemResult["loader"];
    load: () => Promise<Omit<ItemResult, "item" | "loader">>;
  }[] = [];

  for (const path of files.filter((p) => extname(p).toLowerCase() === ".json")) {
    const json = readJson(path) as {
      textures?: unknown;
      frames?: unknown;
      meta?: { image?: unknown };
    };
    if (Array.isArray(json?.textures)) {
      const sheets = json.textures as {
        image?: string;
        ktx2?: string;
        repackSource?: string;
        frames?: Frame[];
      }[];
      const pages = sheets.flatMap((s) =>
        [s.image, s.ktx2, s.repackSource].filter((p) => typeof p === "string"),
      );
      for (const page of pages) consumed.add(join(dirname(path), page));
      items.push({
        path,
        loader: "atlas index",
        load: async () => {
          const index = (await new FileLoader(manager)
            .setResponseType("json")
            .loadAsync(url(path))) as unknown as {
            textures: typeof sheets;
          };
          const outside: string[] = [];
          let frames = 0;
          for (const sheet of index.textures) {
            for (const page of [sheet.image, sheet.ktx2, sheet.repackSource]) {
              if (typeof page !== "string") continue;
              let size: { width: number; height: number };
              try {
                size = await texture(join(dirname(path), page));
              } catch (e) {
                return { ok: false, error: `page ${page}: ${message(e)}` };
              }
              outside.push(...framesOutside(sheet.frames ?? [], size.width, size.height, page));
            }
            frames += sheet.frames?.length ?? 0;
          }
          const detail = { sheets: index.textures.length, pages: pages.length, frames };
          return outside.length > 0
            ? { ok: false, error: outside.join("; "), detail }
            : { ok: true, detail };
        },
      });
    } else if (json?.frames !== undefined && typeof json.meta?.image === "string") {
      // A strip's atlas-json or aseprite-json: its PNG is loaded below with these frames.
      stripFrames.set(join(dirname(path), json.meta.image), path);
    }
  }

  for (const path of files) {
    const ext = extname(path).toLowerCase();
    if (consumed.has(path)) continue;
    if (ext === ".glb" || ext === ".gltf") {
      items.push({
        path,
        loader: "GLTFLoader",
        load: async () => {
          const { scene, animations, parser } = await gltf.loadAsync(url(path));
          // GLTFLoader resolves a scene without a texture that failed (it only logs), so every texture
          // the file declares must have loaded; the image loader's error is kept in its source cache.
          const declared = (parser.json as { textures?: unknown[] }).textures?.length ?? 0;
          const loaded = await Promise.all(
            Array.from({ length: declared }, (_, i) => parser.getDependency("texture", i)),
          );
          const missing = loaded.flatMap((t, i) => (t ? [] : [i]));
          if (missing.length > 0) {
            const cache = (parser as unknown as { sourceCache: Record<string, Promise<unknown>> })
              .sourceCache;
            const errors = (await Promise.allSettled(Object.values(cache))).flatMap((r) =>
              r.status === "rejected" ? [message(r.reason)] : [],
            );
            throw new Error(
              `texture ${missing.join(", ")} did not load: ${errors.join("; ") || "no error given"}`,
            );
          }
          let meshes = 0;
          const textures = new Set<unknown>();
          scene.traverse((o) => {
            const mesh = o as { isMesh?: boolean; material?: Record<string, unknown> };
            if (!mesh.isMesh) return;
            meshes++;
            for (const v of Object.values(mesh.material ?? {}))
              if ((v as { isTexture?: boolean })?.isTexture) textures.add(v);
          });
          if (meshes === 0) throw new Error("the scene holds no mesh");
          return {
            ok: true,
            detail: { meshes, textures: textures.size, animations: animations.length },
          };
        },
      });
    } else if (IMAGES.has(ext) || ext === ".ktx2") {
      const stripJson = stripFrames.get(path);
      const loader = ext === ".ktx2" ? "KTX2Loader" : "ImageBitmapLoader";
      items.push({
        path,
        loader,
        load: async () => {
          const size = await texture(path);
          if (!stripJson) return { ok: true, detail: size };
          const raw = (readJson(stripJson) as { frames: Frame[] | Record<string, Frame> }).frames;
          const frames = Array.isArray(raw)
            ? raw
            : Object.entries(raw).map(([filename, f]) => ({ ...f, filename }));
          const outside = framesOutside(frames, size.width, size.height, basename(path));
          const detail = { ...size, frames: frames.length };
          return outside.length > 0
            ? { ok: false, error: outside.join("; "), detail }
            : { ok: true, detail };
        },
      });
    } else if (AUDIO.has(ext)) {
      items.push({
        path,
        loader: "AudioLoader",
        load: async () => {
          const buffer = await new AudioLoader(manager).loadAsync(url(path));
          return {
            ok: true,
            detail: {
              channels: buffer.numberOfChannels,
              sampleRate: buffer.sampleRate,
              samples: buffer.length,
            },
          };
        },
      });
    } else if (MEDIA.has(ext)) {
      items.push({
        path,
        loader: "none",
        load: async () => ({ ok: false, error: `no Three.js loader here loads ${ext} files` }),
      });
    }
  }

  const results: ItemResult[] = [];
  try {
    for (const { path, loader, load } of items.sort((a, b) => (a.path < b.path ? -1 : 1))) {
      const item = relative(root, path).split(/[\\/]/).join("/");
      try {
        results.push({ item, loader, ...(await withTimeout(load(), item)) });
      } catch (e) {
        results.push({ item, loader, ok: false, error: message(e) });
      }
    }
  } finally {
    ktx2.dispose();
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node scripts/three-load.ts <hand-off directory>");
    process.exit(2);
  }
  const results = await loadHandoff(dir);
  for (const r of results)
    console.log(
      `${r.ok ? "ok  " : "FAIL"} ${r.item} (${r.loader})${r.ok ? ` ${JSON.stringify(r.detail)}` : `: ${r.error}`}`,
    );
  if (results.length === 0) console.error(`no item to load in ${dir}`);
  process.exit(results.length > 0 && results.every((r) => r.ok) ? 0 : 1);
}
