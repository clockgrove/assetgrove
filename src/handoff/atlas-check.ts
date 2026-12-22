/**
 * `atlas check`: a target's committed `atlas-pack` atlases read back against their indexes
 * and the library's picked sprites, offline. Every page file must hash to the index's `checksums`,
 * every KTX2 page must decode within the error of its PNG page, every frame must hash to its
 * `sha256`, and every picked sprite (a card of a kind with a `frames` trait whose media is a PNG or
 * JPEG) must be in the index with its frames' pixels equal to its media's. Read-only: no network, no
 * provider or signing keys, nothing written.
 */
import { join, relative, resolve, sep } from "node:path";
import { realOf } from "../handoff.ts";
import { decodeImage } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { texturesOf } from "../image/ktx2.ts";
import { parseLfsPointer, readMedia } from "../library/lfs.ts";
import { libraryConfig, scanCards } from "../library/write.ts";
import { framesOf } from "../frames.ts";
import type { KindTraits } from "../frames.ts";
import type { TargetProfile } from "../types.ts";
import { InputError } from "../errors.ts";
import { atlasPackOptions, crop, readAtlas, stripCells } from "./presets/atlas-pack.ts";
import type { AtlasProblem } from "./presets/atlas-pack.ts";
import type { TargetRead } from "./presets/index.ts";
import { usageRead } from "./usage.ts";

/** One problem `atlas check` found: the file it is in (relative to the target), a code, the frame or sprite. */
export interface AtlasCheckProblem {
  preset: "atlas-pack";
  file: string;
  code: AtlasProblem["code"] | "sprite_missing" | "source_unreadable" | "frame_source_mismatch";
  reference?: string;
  problem: string;
}

export interface AtlasCheckReport {
  /** Each atlas index checked, relative to the target. */
  atlases: string[];
  /** Each picked sprite checked against every atlas, by id. */
  sprites: string[];
  problems: AtlasCheckProblem[];
}

export interface AtlasCheckInput {
  profile: TargetProfile;
  targetDir: string;
  traits: KindTraits;
  /** The settings and state directories, never read. */
  guarded: string[];
}

const IMAGE = /\.(png|jpe?g)$/i;

const samePixels = (a: Raster, b: Raster) =>
  a.width === b.width && a.height === b.height && Buffer.compare(a.data, b.data) === 0;

/** Every `atlas-pack` atlas of the profile, checked against its pages and the picked sprites. */
export async function atlasCheck(input: AtlasCheckInput): Promise<AtlasCheckReport> {
  const { profile, traits } = input;
  const entries = (Array.isArray(profile.handoff) ? profile.handoff : []).filter(
    (entry) => entry?.preset === "atlas-pack",
  );
  if (entries.length === 0)
    throw new InputError('the profile hands off through no "atlas-pack" preset');
  const root = resolve(input.targetDir);
  const guardedRead = usageRead(
    root,
    realOf(root),
    input.guarded.map((dir) => realOf(resolve(dir))),
  );
  // A file Git LFS left as a pointer reads as its local object when there is one.
  const read: TargetRead = async (rel) => {
    const bytes = await guardedRead(rel);
    if (bytes === undefined || parseLfsPointer(bytes) === undefined) return bytes;
    const media = await readMedia(join(root, rel)).catch(() => undefined);
    return media !== undefined && media.kind !== "lfs-pointer" ? media.bytes : bytes;
  };
  const library = libraryConfig(profile, root);
  const picked = scanCards(library.root).filter(
    (card) =>
      card.sha256 !== undefined &&
      card.resource !== undefined &&
      IMAGE.test(card.resource) &&
      framesOf(card.kind, traits) !== undefined,
  );
  picked.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Each picked sprite's media, decoded once, read through the same guard as the pages: a card's
  // `resource` that leaves the target or reaches the settings or state is refused, not read.
  const sources = new Map<string, { file: string; image?: Raster; problem?: string }>();
  for (const card of picked) {
    const file = relative(root, resolve(card.dir, card.resource!)).split(sep).join("/");
    try {
      const bytes = await read(file);
      if (bytes === undefined) throw new Error("missing");
      if (parseLfsPointer(bytes) !== undefined)
        throw new Error("a Git LFS pointer without its object");
      sources.set(card.id, { file, image: decodeImage(bytes) });
    } catch (error) {
      sources.set(card.id, {
        file,
        problem: `the media of ${card.id}, ${file}, cannot be read: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  const atlases: string[] = [];
  const problems: AtlasCheckProblem[] = [];
  const ktx2 = texturesOf(profile as { textures?: unknown }).ktx2;
  for (const entry of entries) {
    const opts = atlasPackOptions(entry.options);
    atlases.push(opts.index);
    const back = await readAtlas(opts, ktx2, read);
    problems.push(...back.problems.map((p) => ({ preset: "atlas-pack" as const, ...p })));
    if (back.doc === undefined) continue;
    const doc = back.doc;
    for (const card of picked) {
      // An entry that names its kinds packs only those kinds' sprites.
      if (entry.kinds !== undefined && !entry.kinds.includes(card.kind ?? "")) continue;
      const source = sources.get(card.id)!;
      const add = (code: AtlasCheckProblem["code"], problem: string, reference = card.id) =>
        problems.push({ preset: "atlas-pack", file: opts.index, code, reference, problem });
      // A still on a page that is missing or does not decode is listed: its page is the problem.
      if (doc.animations[card.id] === undefined && back.unread.has(card.id)) continue;
      const animation = doc.animations[card.id];
      const names = animation
        ? stripCells(animation, doc.meta.sprites[card.id]?.direction)
        : back.frames.has(card.id)
          ? [card.id]
          : undefined;
      if (names === undefined || names.length === 0) {
        add("sprite_missing", `${opts.index} has no sprite ${card.id}, picked at ${source.file}`);
        continue;
      }
      if (source.image === undefined) {
        add("source_unreadable", source.problem!);
        continue;
      }
      const strip = doc.animations[card.id] !== undefined;
      for (const [i, name] of names.entries()) {
        if (back.unread.has(name)) continue;
        const frame = back.frames.get(name);
        if (frame === undefined) {
          add(
            "sprite_missing",
            `${opts.index} lists ${name} of ${card.id} but has no such frame`,
            name,
          );
          continue;
        }
        const { width: w, height: h } = frame.pixels;
        const want = !strip
          ? source.image
          : (i + 1) * w <= source.image.width && h <= source.image.height
            ? crop(source.image, i * w, 0, w, h)
            : undefined;
        if (want === undefined || !samePixels(frame.pixels, want))
          add(
            "frame_source_mismatch",
            `${opts.index} frame ${name} differs from its picked source ${source.file}`,
            name,
          );
      }
      // A strip whose index lists fewer frames than its media holds at the frame width.
      const width = names.map((name) => back.frames.get(name)?.pixels.width).find((w) => w);
      if (strip && width !== undefined) {
        const held = Math.floor(source.image.width / width);
        for (let i = names.length; i < held; i++)
          add(
            "sprite_missing",
            `${opts.index} lists ${names.length} frames of ${card.id}, whose picked source ${source.file} holds ${held}: frame ${i} is missing`,
            `${card.id}_${String(i).padStart(3, "0")}`,
          );
      }
    }
  }
  return { atlases, sprites: picked.map((card) => card.id), problems };
}
