/**
 * H.264 MP4 for looping previews (#1079): the Claude iPhone app plays an MP4 (H.264, yuv420p, its
 * index first) when tapped, and no animated WebP, GIF or APNG. The encoder is `h264-mp4-encoder`
 * (MIT; minih264 and minimp4 in WebAssembly, no native binary, no WebCodecs), an optional peer
 * dependency, so the default install does not carry it.
 */
import { importPeer } from "../peer.ts";
import type { Raster } from "./raster.ts";

export const MP4_ENCODER = "h264-mp4-encoder";
export const MP4_MEDIA_TYPE = "video/mp4";

type Encoder = typeof import("h264-mp4-encoder");

type Load = () => Promise<{ default: Encoder }>;
const LOAD: Load = () => import("h264-mp4-encoder");

/**
 * The encoder, the installed one loaded once. Its Emscripten build adds process-wide
 * `uncaughtException` and `unhandledRejection` handlers that abort; they are removed, so a
 * long-running server keeps its own error handling.
 */
let loaded: Promise<Encoder> | undefined;
function encoder(load: Load): Promise<Encoder> {
  if (load === LOAD && loaded) return loaded;
  const loading = importPeer(MP4_ENCODER, "loop previews: their H.264 encoder", async () => {
    const crash = process.listeners("uncaughtException");
    const rejection = process.listeners("unhandledRejection");
    try {
      return (await load()).default;
    } finally {
      for (const l of process.listeners("uncaughtException"))
        if (!crash.includes(l)) process.off("uncaughtException", l);
      for (const l of process.listeners("unhandledRejection"))
        if (!rejection.includes(l)) process.off("unhandledRejection", l);
    }
  });
  if (load === LOAD) {
    loaded = loading;
    // A failed load is tried again next time; this handles the rejection, the caller gets it.
    loading.catch(() => {
      loaded = undefined;
    });
  }
  return loading;
}

/** `frame` with an even width and height (yuv420p halves both), its last column or row repeated. */
function even(frame: Raster, width: number, height: number): Uint8Array {
  if (frame.width === width && frame.height === height) return frame.data;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const from = (Math.min(y, frame.height - 1) * frame.width + Math.min(x, frame.width - 1)) * 4;
      out.set(frame.data.subarray(from, from + 4), (y * width + x) * 4);
    }
  return out;
}

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at);
const type = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at + 4, at + 8));
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl"]);
/** The boxes that carry a creation and a modification time. */
const TIMED = new Set(["mvhd", "tkhd", "mdhd"]);

/** The top-level boxes of `bytes` (32-bit sizes only: what minimp4 writes). */
function boxes(bytes: Uint8Array, from = 0, to = bytes.length) {
  const out: Array<{ type: string; at: number; size: number }> = [];
  for (let at = from; at < to; ) {
    const size = u32(bytes, at);
    if (size < 8 || at + size > to) throw new Error(`mp4: a box at ${at} has size ${size}`);
    out.push({ type: type(bytes, at), at, size });
    at += size;
  }
  return out;
}

/**
 * Adds `delta` to every chunk offset (`stco`, `co64`) in the box at `at`, and zeroes every creation
 * and modification time, which minimp4 takes from the clock: the same frames make the same bytes.
 */
function rewriteIndex(moov: Uint8Array, at: number, size: number, delta: number): void {
  const view = new DataView(moov.buffer, moov.byteOffset);
  for (const box of boxes(moov, at + 8, at + size)) {
    if (CONTAINERS.has(box.type)) rewriteIndex(moov, box.at, box.size, delta);
    // Both times follow the version and flags: 32 bits each in version 0, 64 in version 1.
    if (TIMED.has(box.type)) moov.fill(0, box.at + 12, box.at + (moov[box.at + 8] === 1 ? 28 : 20));
    const count = box.type === "stco" || box.type === "co64" ? u32(moov, box.at + 12) : 0;
    for (let i = 0; i < count; i++) {
      if (box.type === "stco") {
        const p = box.at + 16 + i * 4;
        view.setUint32(p, view.getUint32(p) + delta);
      } else {
        const p = box.at + 16 + i * 8;
        view.setBigUint64(p, view.getBigUint64(p) + BigInt(delta));
      }
    }
  }
}

/**
 * The file with its index (`moov`) before its media (`mdat`), so a player starts at once, and no
 * time of encoding in it.
 */
export function faststart(bytes: Uint8Array): Uint8Array {
  const top = boxes(bytes);
  const ftyp = top.find((b) => b.type === "ftyp");
  const moov = top.find((b) => b.type === "moov");
  const mdat = top.find((b) => b.type === "mdat");
  if (!ftyp || !moov || !mdat) throw new Error("mp4: no ftyp, moov or mdat box");
  const index = bytes.slice(moov.at, moov.at + moov.size);
  rewriteIndex(index, 0, index.length, ftyp.size + moov.size - mdat.at);
  const out = new Uint8Array(ftyp.size + moov.size + mdat.size);
  out.set(bytes.subarray(ftyp.at, ftyp.at + ftyp.size), 0);
  out.set(index, ftyp.size);
  out.set(bytes.subarray(mdat.at, mdat.at + mdat.size), ftyp.size + moov.size);
  return out;
}

/**
 * An H.264 MP4 of opaque `frames` at `fps`: Baseline, yuv420p (an odd edge repeated to make the
 * size even), index first. Exit 2 `not_ready` naming the install line when the encoder is missing.
 */
export async function encodeMp4(
  frames: Raster[],
  fps: number,
  load: Load = LOAD,
): Promise<Uint8Array> {
  const first = frames[0];
  if (!first) throw new Error("an MP4 needs at least one frame");
  const e = await (await encoder(load)).createH264MP4Encoder();
  try {
    e.width = first.width + (first.width % 2);
    e.height = first.height + (first.height % 2);
    e.frameRate = fps;
    e.quantizationParameter = 20;
    e.groupOfPictures = frames.length;
    e.initialize();
    for (const frame of frames) e.addFrameRgba(even(frame, e.width, e.height));
    e.finalize();
    const bytes = e.FS.readFile(e.outputFilename);
    e.FS.unlink(e.outputFilename);
    return faststart(bytes);
  } finally {
    e.delete();
  }
}
