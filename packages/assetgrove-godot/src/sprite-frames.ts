/**
 * The `godot:sprite-frames` preset (families scope): one SpriteFrames per asset holding every
 * animation family handed off so far, each frame an AtlasTexture region of its family's strip.
 * Godot builds it: the preset lays out a scratch project (src/scratch.ts) with every family's
 * media and the UIDs read from the target as data, runs the pinned Godot headless there through
 * core's tool runner, and returns what Godot saved: the resource, and the `.import` of each
 * source file the target does not have one for yet. An existing `.import` is never returned, so
 * core never touches it, and a replaced resource keeps its UID. An existing resource is loaded
 * with every file it references and merged into: only the animations named after handed-off
 * families change, and a family animation the developer edited is a conflict, reported before
 * anything is written.
 */
import type {
  EnginePreset,
  ExtensionContext,
  FamiliesContext,
  FrameLayout,
  PresetFile,
  TargetRead,
} from "@clockgrove/assetgrove/extension";
import { resourceHeader } from "./godot-text.ts";
import { dependencies } from "./references.ts";
import {
  GodotInputError,
  inProject,
  layoutOf,
  relativePath,
  resourceProblems,
  runGodot,
  savedFile,
  TOOL,
} from "./run.ts";
import { GODOT_RELEASE } from "./setup.ts";
import { godotDoctor } from "./doctor.ts";
import { godotUsage } from "./usage.ts";
import {
  INPUT_PATH,
  importOptionsSchema,
  projectFiles,
  type BuildInput,
  type ImportOption,
} from "./scratch.ts";
import { textureFilterWarning } from "./texture-filter.ts";

export const PRESET = "godot:sprite-frames";

export interface SpriteFramesOptions {
  /** The Godot project's directory (where `project.godot` is), relative to the target. */
  project: string;
  /** The SpriteFrames, relative to the target, `{assetId}` replaced; inside the project. */
  resource: string;
  /** Whether each animation loops. */
  loop: boolean;
  /**
   * Godot texture import options by their `.import` key (`compress/mode`, `mipmaps/generate`),
   * applied to the `.import` of each source file the target has none for. An existing `.import`
   * is never changed.
   */
  import: Record<string, ImportOption>;
}

/** A PNG's width in pixels, from its `IHDR` chunk, or undefined when the bytes are no PNG. */
function pngWidth(bytes: Uint8Array | string): number | undefined {
  if (typeof bytes === "string" || bytes.length < 24) return undefined;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (signature.some((byte, i) => bytes[i] !== byte)) return undefined;
  if (new TextDecoder().decode(bytes.subarray(12, 16)) !== "IHDR") return undefined;
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(16);
}

type FrameDurationMs = ExtensionContext["raster"]["frameDurationMs"];

/** Godot plays cells in list order. At 1000 fps each unit of relative duration is one ms. */
function playback(
  layout: FrameLayout,
  profile: FamiliesContext["profile"],
  frameDurationMs: FrameDurationMs,
) {
  const { direction } = layout;
  const times = layout.durationsMs?.map((_, i) => frameDurationMs(layout, profile, i));
  const variable = times?.some((ms) => ms !== times[0]) ? times : undefined;
  const speed = variable ? 1000 : 1000 / frameDurationMs(layout, profile);
  if (!variable && (!direction || direction === "forward")) return { speed };
  const cells = Array.from({ length: layout.count }, (_, i) => i);
  if (direction === "reverse" || direction === "pingpong_reverse") cells.reverse();
  const order = direction?.startsWith("pingpong")
    ? cells.concat(cells.slice(1, -1).reverse())
    : cells;
  return { speed, playback: order.map((i): [number, number] => [i, variable ? variable[i]! : 1]) };
}

/** The animation a family is: `<action>_<facing>` when it has both (the documented pattern), else its name. */
const animationName = (family: FamiliesContext["families"][number]) =>
  family.action !== undefined && family.facing !== undefined
    ? `${family.action}_${family.facing}`
    : family.name;

async function write(
  frameDurationMs: FrameDurationMs,
  ctx: FamiliesContext,
  options: SpriteFramesOptions,
  read: TargetRead,
): Promise<PresetFile[]> {
  const { project, resource } = layoutOf(ctx.assetId, options);
  const files: Record<string, Uint8Array | string> = { ...projectFiles() };
  const fresh: string[] = [];
  const animations: BuildInput["animations"] = [];
  const named = new Map<string, string>();
  // A painted profile has no frame size; a SpriteFrames resource needs one.
  const frames = ctx.profile.frames;
  if (frames === undefined)
    throw new GodotInputError(
      "a SpriteFrames resource needs the target profile's frames (width and height); this profile has none",
    );
  for (const family of ctx.families) {
    const animation = animationName(family);
    const other = named.get(animation);
    if (other !== undefined)
      throw new GodotInputError(
        `the families ${other} and ${family.name} both make the animation ${animation}`,
      );
    named.set(animation, family.name);
    const media = relativePath(family.media, `the media of ${family.name}`);
    const at = inProject(project, media, `the media of ${family.name}`);
    const content = family.content ?? (await read(media, "media"));
    if (content === undefined)
      throw new GodotInputError(`the media of ${family.name} (${media}) cannot be read`);
    files[at] = content;
    // An existing .import keeps its UID and options; it reaches scratch as data only.
    const imported = await read(`${media}.import`);
    if (imported === undefined) fresh.push(media);
    else files[`${at}.import`] = imported;
    // The strip the target holds now is the one the preset last wrote: its frame count is what a
    // resource from before the record is compared with, so removed frames are a conflict.
    const previous = family.content === undefined ? undefined : await read(media, "media");
    const width = previous === undefined ? undefined : pngWidth(previous);
    const layout = family.frames;
    const previousFrames =
      width === undefined ? undefined : Math.floor(width / (layout?.width ?? frames.width));
    animations.push({
      name: animation,
      texture: `res://${at}`,
      ...(layout !== undefined && {
        frameWidth: layout.width,
        frameHeight: layout.height,
        ...playback(layout, ctx.profile, frameDurationMs),
      }),
      loop: options.loop,
      ...(previousFrames !== undefined && previousFrames > 0 && { previousFrames }),
    });
  }
  const resourceAt = inProject(project, resource, "the resource");
  const before = await read(resource);
  const uid = before === undefined ? undefined : resourceHeader(before)?.uid;
  const imports = animations.map((animation) => animation.texture);
  if (before !== undefined) {
    // The families' strips stay this hand-off's bytes: the target's older ones are never loaded.
    files[resourceAt] = before;
    const seen = new Set([resourceAt]);
    for (const animation of animations) {
      const at = animation.texture.slice("res://".length);
      seen.add(at);
      seen.add(`${at}.import`);
    }
    imports.push(...(await dependencies(project, resourceAt, before, read, files, seen)));
  }
  const input: BuildInput = {
    godot: GODOT_RELEASE.release,
    resource: `res://${resourceAt}`,
    ...(before !== undefined && { existing: true, imports }),
    fresh: fresh.map((media) => `res://${inProject(project, media, "the media")}`),
    options: options.import,
    ...(uid !== undefined && { uid }),
    frameWidth: frames.width,
    frameHeight: frames.height,
    speed: 1000 / frameDurationMs(undefined, ctx.profile),
    animations,
  };
  files[INPUT_PATH] = JSON.stringify(input, null, 2);

  const { ran } = await runGodot(PRESET, ctx.run, files);
  const output = (target: string) => savedFile(PRESET, ran, project, target);
  return [
    // Godot saves it in scratch; an unchanged one comes back as passed in.
    { path: resource, content: savedFile(PRESET, ran, project, resource, before) },
    ...fresh.map((media) => ({ path: `${media}.import`, content: output(`${media}.import`) })),
  ];
}

/**
 * Reads the written resource back: a SpriteFrames with a UID that references each family's
 * media by the UID its `.import` gives it.
 */
async function check(
  ctx: FamiliesContext,
  options: SpriteFramesOptions,
  _files: PresetFile[],
  read: TargetRead,
): Promise<string[]> {
  const { project, resource } = layoutOf(ctx.assetId, options);
  return resourceProblems(
    "SpriteFrames",
    project,
    resource,
    ctx.families.map((family) => ({
      path: relativePath(family.media, `the media of ${family.name}`),
      name: animationName(family),
    })),
    read,
  );
}

/** The preset, its options validated with core's zod. */
export function spriteFramesPreset(context: ExtensionContext): EnginePreset<SpriteFramesOptions> {
  const { z } = context;
  return {
    name: PRESET,
    requiredTools: [TOOL],
    scope: "families",
    // Each family is a strip of frames (README, the godot:sprite-frames preset).
    supports: (kind) => kind.frames === "strip",
    optionsSchema: z.strictObject({
      project: z.string().default(""),
      resource: z.string().min(1).default("{assetId}.tres"),
      loop: z.boolean().default(true),
      import: importOptionsSchema(z),
    }),
    write: write.bind(null, context.raster.frameDurationMs),
    check,
    warnings: (ctx, options, read) =>
      textureFilterWarning(ctx.profile, relativePath(options.project, "options.project"), read),
    usage: (ctx, options, read) =>
      godotUsage(ctx, relativePath(options.project, "options.project"), read),
    doctor: (ctx, options, read) =>
      godotDoctor(ctx, relativePath(options.project, "options.project"), read),
  };
}
