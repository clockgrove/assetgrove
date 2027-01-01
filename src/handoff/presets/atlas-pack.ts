/**
 * The `atlas-pack` preset (design section 14): every sprite strip and still the target has handed
 * off through it, packed onto shared PNG atlas pages no larger than the profile's `maxSize`, with
 * one index in TexturePacker's JSON multi-pack format (what Phaser's `multiatlas` loader reads).
 * Frames are named `<id>_<nnn>`, a still `<id>`; the packing is maxrects-packer's, the pixels are
 * copied unchanged (no trim, rotation or resampling) and the JSON writer is hand-written
 * (docs/decisions/handoff.md#atlas-writers-are-hand-written, atlas writers). A hand-off recovers the earlier sprites from the index and
 * pages already in the target, each frame verified against the pixel hash the index keeps,
 * replaces its own, and repacks them all. A page holding other hand-offs' sprites carries their
 * source types combined and their models (`PresetFile.mark`), from the index's `meta.sources`.
 * `meta.sprites` gives each sprite's asset id and animation family, so a consumer never splits
 * the name (Phaser and PixiJS ignore it); an index written without it recovers sprites without.
 * The check reads the index and the pages back.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { MaxRectsPacker } from "maxrects-packer";
import type { Rectangle } from "maxrects-packer";
import { z } from "zod";
import {
  frameDurationMs,
  frameLayoutOf,
  playback,
  PLAYBACK_DIRECTION,
  type FrameLayout,
} from "../../frames.ts";
import { atlasFrameMs } from "./atlas-json.ts";
import { InputError } from "../../errors.ts";
import { decodeImage, decodePng, createRaster, encodePng } from "../../image/raster.ts";
import type { Raster } from "../../image/raster.ts";
import {
  combineDigitalSourceTypes,
  embedDigitalSourceType,
  modelText,
  parseDigitalSourceType,
  readDigitalSourceType,
  readMarkedModels,
} from "../../metadata.ts";
import type { DigitalSourceType } from "../../metadata.ts";
import { ktx2Problem, ktx2Texture, texturesOf } from "../../image/ktx2.ts";
import type { Ktx2Settings } from "../../image/ktx2.ts";
import { callsSha256, sha256Hex } from "../../library/canonical.ts";
import { lookup } from "../../template.ts";
import type { Provenance } from "../../types.ts";
import type { HandoffPreset, PresetContext, PresetFile, TargetRead } from "./index.ts";

const options = z.strictObject({
  index: z
    .string()
    .default("atlas/sprites.json")
    .refine(
      (p) =>
        p.endsWith(".json") &&
        !p.startsWith("/") &&
        !p.includes("\\") &&
        !p.split("/").includes(".."),
      { message: 'must be a relative path with "/" that ends in .json and has no ".." segment' },
    ),
  maxSize: z.number().int().positive().default(2048),
  padding: z.number().int().nonnegative().default(2),
  formats: z
    .array(z.enum(["png", "ktx2"]))
    .min(1)
    .refine((f) => new Set(f).size === f.length, { message: "must not repeat a format" })
    .default(["png"]),
});
export type AtlasPackOptions = z.infer<typeof options>;
type Options = AtlasPackOptions;

export interface Frame {
  name: string;
  pixels: Raster;
  duration?: number;
  drawHeight?: number;
}
/** The mark of the hand-off a sprite came from. */
interface Source {
  digitalSourceType: DigitalSourceType;
  models: string[];
}
interface SpriteNames {
  assetId: string;
  animationFamily?: string;
  direction?: FrameLayout["direction"];
}
/** A strip (animated, listed in `animations`) or a still of one frame. */
interface Sprite {
  id: string;
  strip: boolean;
  frames: Frame[];
  source: Source;
  names?: SpriteNames;
}

/** The sha256 of a frame's pixels, as core's pixel hash (src/transform/run.ts) takes it. */
const pixelHash = (r: Raster) =>
  createHash("sha256").update(`rgba8 ${r.width}x${r.height}\n`).update(r.data).digest("hex");
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const frameName = (id: string, i: number) => `${id}_${String(i).padStart(3, "0")}`;
const pageOf = (index: string, n: number) => `${index.slice(0, -".json".length)}-${n}.png`;
const ktx2PageOf = (index: string, n: number) => pageOf(index, n).replace(/\.png$/, ".ktx2");
/** The page the index's `image` names: the PNG when delivered, else the KTX2. */
const imageOf = (index: string, n: number, formats: readonly string[]) =>
  posix.basename(formats.includes("png") ? pageOf(index, n) : ktx2PageOf(index, n));

export function crop(src: Raster, x: number, y: number, w: number, h: number): Raster {
  const out = createRaster(w, h);
  for (let row = 0; row < h; row++) {
    const from = ((y + row) * src.width + x) * 4;
    out.data.set(src.data.subarray(from, from + w * 4), row * w * 4);
  }
  return out;
}

function paste(page: Raster, src: Raster, x: number, y: number): void {
  for (let row = 0; row < src.height; row++) {
    page.data.set(
      src.data.subarray(row * src.width * 4, (row + 1) * src.width * 4),
      ((y + row) * page.width + x) * 4,
    );
  }
}

/** The sprite this hand-off adds, from the context; anything that cannot be packed is invalid input. */
function spriteOf(ctx: PresetContext): Sprite {
  const spec = (lookup(ctx.context, "spec") ?? {}) as Record<string, unknown>;
  const output = lookup(ctx.context, "output") as Record<string, unknown> | undefined;
  const assetId = spec["assetId"];
  const family = spec["animationFamily"];
  if (typeof assetId !== "string" || assetId === "") {
    throw new InputError('preset "atlas-pack" needs the spec\'s assetId');
  }
  if (output?.["mediaType"] !== "image/png" && output?.["mediaType"] !== "image/jpeg") {
    throw new InputError('preset "atlas-pack" packs only PNG and JPEG media');
  }
  if (ctx.mediaBytes === undefined) throw new InputError('preset "atlas-pack" has no media bytes');
  const id = typeof family === "string" && family !== "" ? `${assetId}-${family}` : assetId;
  const provenance = lookup(ctx.context, "provenance") as Provenance | undefined;
  const names: SpriteNames = {
    assetId,
    ...(typeof family === "string" && family !== "" && { animationFamily: family }),
  };
  const source: Source = {
    digitalSourceType: provenance?.digitalSourceType ?? "undeclared",
    models: [...(provenance?.models ?? [])],
  };
  const image = decodeImage(ctx.mediaBytes);
  if (ctx.frames !== "strip") {
    const drawHeight = output["drawHeight"];
    return {
      id,
      strip: false,
      frames: [
        {
          name: id,
          pixels: image,
          ...(output["pieceFoot"] !== undefined &&
            typeof drawHeight === "number" && { drawHeight }),
        },
      ],
      source,
      names,
    };
  }
  const g = output["frames"] as Record<string, unknown> | undefined;
  if (!g || !posInt(g["width"]) || !posInt(g["height"]) || !posInt(g["count"])) {
    throw new InputError(
      'preset "atlas-pack" needs a sprite strip with frame width, height and count',
    );
  }
  const { width, height, count } = { width: g["width"], height: g["height"], count: g["count"] };
  if (image.width < width * count || image.height < height) {
    throw new InputError(
      `preset "atlas-pack": the strip is smaller than its ${count} frames of ${width}x${height}`,
    );
  }
  const layout = frameLayoutOf(output);
  if (layout?.direction) names.direction = layout.direction;
  const timing = {
    durationsMs: layout?.durationsMs,
    durationMs: frameDurationMs(layout, ctx.profile),
  };
  return {
    id,
    strip: true,
    source,
    names,
    frames: Array.from({ length: count }, (_, i) => ({
      name: frameName(id, i),
      pixels: crop(image, i * width, 0, width, height),
      duration: atlasFrameMs(timing, i),
    })),
  };
}

const rect = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});
const indexDoc = z.object({
  textures: z.array(
    z.object({
      image: z.string(),
      ktx2: z.string().optional(),
      repackSource: z.string().optional(),
      // The sha256 of each page file as written (signed), by file name.
      checksums: z.record(z.string(), z.string()),
      size: z.object({ w: z.number().int(), h: z.number().int() }),
      frames: z.array(
        z.object({
          filename: z.string(),
          frame: rect,
          duration: z.number().optional(),
          drawHeight: z.number().positive().optional(),
          sha256: z.string().optional(),
        }),
      ),
    }),
  ),
  animations: z.record(z.string(), z.array(z.string())).default({}),
  meta: z
    .object({
      sources: z
        .record(
          z.string(),
          z.object({
            // A source type core knows, as the mark writes it (the full IPTC term, or undeclared).
            digitalSourceType: z
              .string()
              .refine((v) => v === "undeclared" || parseDigitalSourceType(v) === v)
              .transform((v) => v as DigitalSourceType),
            models: z.array(z.string()),
          }),
        )
        .default({}),
      sprites: z
        .record(
          z.string(),
          z.object({
            assetId: z.string().min(1),
            animationFamily: z.string().min(1).optional(),
            direction: PLAYBACK_DIRECTION.optional(),
          }),
        )
        .default({}),
    })
    .default({ sources: {}, sprites: {} }),
});
export type IndexDoc = z.infer<typeof indexDoc>;

/** Reverse the playback ordering for pixel checks and repacking, keeping each cell once. */
export function stripCells(names: string[], direction: FrameLayout["direction"]) {
  const cells = direction?.startsWith("pingpong") ? [...new Set(names)] : names;
  return direction === "reverse" || direction === "pingpong_reverse" ? cells.toReversed() : cells;
}

const animationOf = (s: Sprite) =>
  playback(
    s.frames.map((f) => f.name),
    s.names?.direction,
  );

async function readIndex(index: string, read: TargetRead): Promise<IndexDoc | undefined> {
  const bytes = await read(index);
  if (bytes === undefined) return undefined;
  const parsed = indexDoc.safeParse(safeJson(bytes));
  if (!parsed.success)
    throw new InputError(`the atlas-pack index ${index} cannot be read as an atlas index`);
  return parsed.data;
}

function safeJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/**
 * The pixels of every frame of the index, by frame name, read from its pages. A frame whose pixels
 * no longer hash to what the index recorded (a page replaced or edited without its index) is refused
 * rather than repacked as the earlier sprite, and so is a page whose mark is not its sprites'
 * `meta.sources` combined (an index edited without its pages), so the sources a repacked page is
 * marked with are the ones its pages were signed with.
 */
async function recover(index: string, doc: IndexDoc, read: TargetRead): Promise<Sprite[]> {
  const byName = new Map<string, Frame>();
  const pages: Array<{ path: string; bytes: Uint8Array; names: string[] }> = [];
  for (const [n, texture] of doc.textures.entries()) {
    const path = pageOf(index, n);
    const bytes = await read(path, "media");
    let page: Raster;
    try {
      if (bytes === undefined) throw new Error("missing");
      page = decodePng(bytes);
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError(
        `the atlas-pack index ${index} names the page ${path}, which cannot be read as a PNG`,
      );
    }
    pages.push({ path, bytes, names: texture.frames.map((f) => f.filename) });
    for (const f of texture.frames) {
      const { x, y, w, h } = f.frame;
      if (x + w > page.width || y + h > page.height) {
        throw new InputError(
          `the atlas-pack index ${index} has the frame ${f.filename} outside its page ${path}`,
        );
      }
      const pixels = crop(page, x, y, w, h);
      if (f.sha256 !== pixelHash(pixels)) {
        throw new InputError(
          `the atlas-pack index ${index} records other pixels for the frame ${f.filename} than its page ${path} holds; hand off the page and index together, or remove both and hand off every sprite again`,
        );
      }
      byName.set(f.filename, {
        name: f.filename,
        pixels,
        ...(f.drawHeight !== undefined && { drawHeight: f.drawHeight }),
        ...(f.duration !== undefined && { duration: f.duration }),
      });
    }
  }
  const sourceOf = (id: string): Source => {
    const known = doc.meta.sources[id];
    if (!known)
      throw new InputError(`the atlas-pack index ${index} has no meta.sources entry for ${id}`);
    return { digitalSourceType: known.digitalSourceType, models: known.models };
  };
  const namesOf = (id: string): { names?: SpriteNames } => {
    const known = doc.meta.sprites[id];
    if (!known) return {};
    const joined =
      known.animationFamily === undefined
        ? known.assetId
        : `${known.assetId}-${known.animationFamily}`;
    if (joined !== id)
      throw new InputError(
        `the atlas-pack index ${index} has a meta.sprites entry for ${id} that names ${joined}; hand off the page and index together, or remove both and hand off every sprite again`,
      );
    return { names: known };
  };
  const sprites: Sprite[] = [];
  const inAnimation = new Set<string>();
  for (const [id, names] of Object.entries(doc.animations)) {
    const direction = doc.meta.sprites[id]?.direction;
    const cells = stripCells(names, direction);
    const expected = playback(cells, direction);
    if (names.length !== expected.length || names.some((n, i) => n !== expected[i]))
      throw new InputError(`the atlas-pack index ${index} has inconsistent playback for ${id}`);
    const frames = cells.map((n) => {
      const frame = byName.get(n);
      if (!frame)
        throw new InputError(
          `the atlas-pack index ${index} lists ${n} in ${id} but has no such frame`,
        );
      inAnimation.add(n);
      return frame;
    });
    sprites.push({ id, strip: true, frames, source: sourceOf(id), ...namesOf(id) });
  }
  for (const [name, frame] of byName) {
    if (!inAnimation.has(name))
      sprites.push({
        id: name,
        strip: false,
        frames: [frame],
        source: sourceOf(name),
        ...namesOf(name),
      });
  }
  const spriteOfFrame = new Map(sprites.flatMap((s) => s.frames.map((f) => [f.name, s] as const)));
  for (const page of pages) {
    const on = [...new Set(page.names.map((n) => spriteOfFrame.get(n)!))];
    const want = combineDigitalSourceTypes(on.map((s) => s.source.digitalSourceType));
    const wantModels = modelText(on.flatMap((s) => s.source.models))?.split("; ") ?? [];
    const gotModels = readMarkedModels(page.bytes, "image/png")?.split("; ") ?? [];
    if (
      readDigitalSourceType(page.bytes, "image/png") !== want ||
      wantModels.length !== gotModels.length ||
      wantModels.some((m) => !gotModels.includes(m))
    ) {
      throw new InputError(
        `the atlas-pack index ${index} records other sources in meta.sources than its page ${page.path} is marked with; hand off the page and index together, or remove both and hand off every sprite again`,
      );
    }
  }
  return sprites;
}

/** The KTX2 page of page `n`, when `formats` delivers KTX2. */
const ktx2Pages = (opts: Options, n: number) =>
  opts.formats.includes("ktx2") ? [ktx2PageOf(opts.index, n)] : [];

/** A problem found reading an atlas back: the file it is in, a code, and the frame it names. */
export interface AtlasProblem {
  /** The file, relative to the target, with `/`. */
  file: string;
  code:
    | "index_missing"
    | "index_invalid"
    | "page_missing"
    | "page_invalid"
    | "page_checksum_missing"
    | "page_checksum_mismatch"
    | "ktx2_missing"
    | "ktx2_invalid"
    | "frame_outside_page"
    | "frame_hash_mismatch";
  /** The frame the problem is about, when it is about one. */
  reference?: string;
  problem: string;
}

/** An atlas-pack index read back with its pages. */
export interface AtlasRead {
  /** The index; undefined when it is missing or not an atlas-pack index. */
  doc?: IndexDoc;
  /** Each frame's pixels and duration as its page holds them, by frame name. */
  frames: Map<string, Frame>;
  /** The frames on a page that is missing or does not decode, already a problem of that page. */
  unread: Set<string>;
  problems: AtlasProblem[];
}

/**
 * Reads an atlas-pack index and every page it names back (the preset's check and `atlas check`):
 * each page file hashes to the index's `checksums`, the PNG page decodes at its `size` within
 * `maxSize`, `image`, `ktx2` and `repackSource` name the pages `formats` says, each KTX2 page
 * decodes within the error of its PNG page, and each frame lies inside its page and hashes to its
 * `sha256`. Offline: no keys, no network.
 */
export async function readAtlas(
  opts: Options,
  ktx2: Ktx2Settings,
  read: TargetRead,
): Promise<AtlasRead> {
  const file = opts.index;
  const frames = new Map<string, Frame>();
  const unread = new Set<string>();
  const problems: AtlasProblem[] = [];
  const add = (at: string, code: AtlasProblem["code"], problem: string, reference?: string) =>
    problems.push({ file: at, code, problem, ...(reference !== undefined && { reference }) });
  const bytes = await read(file);
  if (bytes === undefined) {
    add(file, "index_missing", `${file} is missing`);
    return { frames, unread, problems };
  }
  const parsed = indexDoc.safeParse(safeJson(bytes));
  if (!parsed.success) {
    add(file, "index_invalid", `${file} is not an atlas-pack index`);
    return { frames, unread, problems };
  }
  const doc = parsed.data;
  const checksum = (n: number, path: string, content: Uint8Array) => {
    const name = posix.basename(path);
    const want = doc.textures[n]?.checksums[name];
    if (want === undefined)
      add(path, "page_checksum_missing", `${file} records no checksum for ${name}`);
    else if (want !== sha256Hex(content))
      add(path, "page_checksum_mismatch", `${path} is not the file ${file} records`);
  };
  for (const [n, texture] of doc.textures.entries()) {
    const path = pageOf(file, n);
    const png = await read(path);
    if (png !== undefined) checksum(n, path, png);
    // Each KTX2 page is named, present and the file the index records whether or not its PNG page
    // reads; it is decoded against the PNG page only when that page decodes.
    const ktxPages: Array<{ path: string; bytes: Uint8Array }> = [];
    for (const ktxPath of ktx2Pages(opts, n)) {
      if (texture.ktx2 !== posix.basename(ktxPath))
        add(
          file,
          "index_invalid",
          `${file} does not name ${posix.basename(ktxPath)} as page ${n}'s ktx2`,
        );
      const ktx = await read(ktxPath);
      if (ktx === undefined) add(ktxPath, "ktx2_missing", `${ktxPath} is missing`);
      else {
        checksum(n, ktxPath, ktx);
        ktxPages.push({ path: ktxPath, bytes: ktx });
      }
    }
    let page: Raster;
    try {
      if (png === undefined) throw new Error("missing");
      page = decodePng(png);
    } catch {
      if (png === undefined)
        add(path, "page_missing", `${file} names the page ${path}, which is missing`);
      else add(path, "page_invalid", `${file} names the page ${path}, which is not a PNG`);
      for (const f of texture.frames) unread.add(f.filename);
      continue;
    }
    const wantImage = imageOf(file, n, opts.formats);
    if (texture.image !== wantImage)
      add(file, "index_invalid", `${file} names ${texture.image} as page ${n}, not ${wantImage}`);
    const wantSource = opts.formats.includes("png") ? undefined : posix.basename(path);
    if (texture.repackSource !== wantSource)
      add(
        file,
        "index_invalid",
        `${file} gives page ${n} the repackSource ${texture.repackSource}, not ${wantSource}`,
      );
    for (const ktx of ktxPages) {
      const problem = await ktx2Problem(ktx.path, ktx.bytes, page, ktx2).catch(
        (e: unknown) =>
          `${ktx.path} does not decode: ${e instanceof Error ? e.message : String(e)}`,
      );
      if (problem !== undefined) add(ktx.path, "ktx2_invalid", problem);
    }
    if (page.width !== texture.size.w || page.height !== texture.size.h)
      add(
        path,
        "page_invalid",
        `${path} is ${page.width}x${page.height}, not the ${texture.size.w}x${texture.size.h} the index says`,
      );
    if (page.width > opts.maxSize || page.height > opts.maxSize)
      add(
        path,
        "page_invalid",
        `${path} is ${page.width}x${page.height}, larger than the page limit ${opts.maxSize}`,
      );
    for (const f of texture.frames) {
      const { x, y, w, h } = f.frame;
      if (x + w > page.width || y + h > page.height) {
        add(
          path,
          "frame_outside_page",
          `${file} has the frame ${f.filename} outside its page ${path}`,
          f.filename,
        );
        continue;
      }
      const pixels = crop(page, x, y, w, h);
      if (f.sha256 !== pixelHash(pixels))
        add(
          path,
          "frame_hash_mismatch",
          `${file} records other pixels for ${f.filename} than ${path} holds`,
          f.filename,
        );
      frames.set(f.filename, {
        name: f.filename,
        pixels,
        ...(f.drawHeight !== undefined && { drawHeight: f.drawHeight }),
        ...(f.duration !== undefined && { duration: f.duration }),
      });
    }
  }
  return { doc, frames, unread, problems };
}

/** The atlas-pack options of a profile's `handoff` entry, validated (exit 2 when they are not). */
export function atlasPackOptions(entry: unknown): Options {
  const parsed = options.safeParse(entry ?? {});
  if (!parsed.success)
    throw new InputError(
      `the atlas-pack options are invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  return parsed.data;
}

export const atlasPackPreset: HandoffPreset<Options> = {
  name: "atlas-pack",
  supports: (kind) => kind.media === "image",
  optionsSchema: options,
  async write(ctx, opts, read) {
    const mine = spriteOf(ctx);
    const doc = await readIndex(opts.index, read);
    const earlier = doc ? await recover(opts.index, doc, read) : [];
    const sprites = [...earlier.filter((s) => s.id !== mine.id), mine].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    for (const s of sprites) {
      for (const f of s.frames) {
        if (f.pixels.width > opts.maxSize || f.pixels.height > opts.maxSize) {
          throw new InputError(
            `the frame ${f.name} is ${f.pixels.width}x${f.pixels.height}, larger than the atlas-pack page limit ${opts.maxSize}`,
          );
        }
      }
    }
    const packer = new MaxRectsPacker<Rectangle>(opts.maxSize, opts.maxSize, opts.padding, {
      smart: true,
      pot: false,
      square: false,
      allowRotation: false,
      border: 0,
    });
    for (const sprite of sprites) {
      for (const frame of sprite.frames)
        packer.add(frame.pixels.width, frame.pixels.height, { sprite, frame });
    }
    const provenance = lookup(ctx.context, "provenance") as Provenance | undefined;
    const files: PresetFile[] = [];
    const settings = texturesOf(ctx.profile as { textures?: unknown }).ktx2;
    const pages: Array<{ bin: (typeof packer.bins)[number]; n: number }> = [];
    for (const [n, bin] of packer.bins.entries()) {
      const page = createRaster(bin.width, bin.height);
      for (const r of bin.rects) paste(page, r.data.frame.pixels, r.x, r.y);
      // A page of this hand-off's sprite alone carries its mark; a shared page carries every
      // sprite's source type combined and their models.
      const on = [...new Set(bin.rects.map((r) => r.data.sprite))];
      const alone = on.length === 1 && on[0] === mine;
      const mark = {
        digitalSourceType: combineDigitalSourceTypes(on.map((s) => s.source.digitalSourceType)),
        models: [...new Set(on.flatMap((s) => s.source.models))].sort(),
      };
      const embed = (bytes: Uint8Array, mediaType: string) =>
        alone
          ? embedDigitalSourceType(bytes, mediaType, mine.source.digitalSourceType, {
              models: mine.source.models,
              ...(provenance && { callsSha256: callsSha256(provenance) }),
            })
          : embedDigitalSourceType(bytes, mediaType, mark.digitalSourceType, {
              models: mark.models,
            });
      files.push({
        path: pageOf(opts.index, n),
        content: embed(encodePng(page), "image/png"),
        ...(!alone && { mark }),
      });
      if (opts.formats.includes("ktx2")) {
        const path = ktx2PageOf(opts.index, n);
        const { bytes } = await ktx2Texture(path, page, settings);
        files.push({ path, content: embed(bytes, "image/ktx2"), ...(!alone && { mark }) });
      }
      pages.push({ bin, n });
    }
    const textures = pages.map(({ bin, n }) => {
      const order = (r: (typeof bin.rects)[number]) =>
        sprites.indexOf(r.data.sprite) * 1e6 + r.data.sprite.frames.indexOf(r.data.frame);
      return {
        image: imageOf(opts.index, n, opts.formats),
        ...(opts.formats.includes("ktx2") && {
          ktx2: posix.basename(ktx2PageOf(opts.index, n)),
        }),
        // Without `png` in `formats` the PNG page is kept only to repack from; a build ships `image`.
        ...(!opts.formats.includes("png") && {
          repackSource: posix.basename(pageOf(opts.index, n)),
        }),
        format: "RGBA8888",
        size: { w: bin.width, h: bin.height },
        scale: 1,
        frames: [...bin.rects]
          .sort((a, b) => order(a) - order(b))
          .map((r) => {
            const { width: w, height: h } = r.data.frame.pixels;
            return {
              filename: r.data.frame.name,
              frame: { x: r.x, y: r.y, w, h },
              rotated: false,
              trimmed: false,
              spriteSourceSize: { x: 0, y: 0, w, h },
              sourceSize: { w, h },
              ...(r.data.frame.drawHeight !== undefined && { drawHeight: r.data.frame.drawHeight }),
              ...(r.data.frame.duration !== undefined && { duration: r.data.frame.duration }),
              sha256: pixelHash(r.data.frame.pixels),
            };
          }),
      };
    });
    const out = {
      textures,
      animations: Object.fromEntries(
        sprites.filter((s) => s.strip).map((s) => [s.id, animationOf(s)]),
      ),
      meta: {
        app: "assetgrove",
        version: "1.0",
        maxSize: opts.maxSize,
        padding: opts.padding,
        sources: Object.fromEntries(sprites.map((s) => [s.id, s.source])),
        sprites: Object.fromEntries(sprites.filter((s) => s.names).map((s) => [s.id, s.names])),
      },
    };
    return [...files, { path: opts.index, content: `${JSON.stringify(out, null, 2)}\n` }];
  },
  seal(files, opts) {
    const sums = new Map(
      files.flatMap((f) =>
        typeof f.content === "string" ? [] : [[f.path, sha256Hex(f.content)] as const],
      ),
    );
    return files.map((f) => {
      if (f.path !== opts.index || typeof f.content !== "string") return f;
      const doc = JSON.parse(f.content) as { textures: Array<Record<string, unknown>> };
      for (const [n, texture] of doc.textures.entries()) {
        const paths = [pageOf(opts.index, n), ...ktx2Pages(opts, n)];
        texture["checksums"] = Object.fromEntries(
          paths.map((path) => [posix.basename(path), sums.get(path)]),
        );
      }
      return { ...f, content: `${JSON.stringify(doc, null, 2)}\n` };
    });
  },
  async check(ctx, opts, _files, read) {
    const file = opts.index;
    const back = await readAtlas(
      opts,
      texturesOf(ctx.profile as { textures?: unknown }).ktx2,
      read,
    );
    const problems = back.problems.map((p) => p.problem);
    if (back.doc === undefined) return problems;
    const doc = back.doc;
    const mine = spriteOf(ctx);
    const found = back.frames;
    if (mine.strip) {
      const listed = doc.animations[mine.id];
      const expected = animationOf(mine);
      if (
        !listed ||
        listed.length !== expected.length ||
        listed.some((n, i) => n !== expected[i])
      ) {
        problems.push(`${file} animations does not list ${mine.id} frame by frame in order`);
      }
    }
    for (const want of mine.frames) {
      const got = found.get(want.name);
      if (!got) problems.push(`${file} has no frame ${want.name}`);
      else {
        if (got.drawHeight !== want.drawHeight)
          problems.push(`${file} frame ${want.name} has the wrong draw height`);
        if (got.duration !== want.duration)
          problems.push(`${file} frame ${want.name} has the wrong duration`);
        if (
          Buffer.compare(got.pixels.data, want.pixels.data) !== 0 ||
          got.pixels.width !== want.pixels.width ||
          got.pixels.height !== want.pixels.height
        ) {
          problems.push(`${file} frame ${want.name} differs from the media's pixels`);
        }
      }
    }
    const named = doc.meta.sprites[mine.id];
    if (
      named?.assetId !== mine.names!.assetId ||
      named?.animationFamily !== mine.names!.animationFamily ||
      named?.direction !== mine.names!.direction
    )
      problems.push(
        `${file} meta.sprites does not name ${mine.id}'s asset id and animation family`,
      );
    return problems;
  },
};
