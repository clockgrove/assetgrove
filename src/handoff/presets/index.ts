/**
 * Hand-off presets (design section 14): each writes one form of the hand-off the target reads, and
 * checks what it wrote by reading it back. The profile's `handoff` list names them, by default
 * `[{ preset: "manifest" }]`. Core validates every preset's options before anything is written,
 * writes the media, sidecars and provenance with each preset's files, runs each preset's check, and
 * only then the approved validator. A failed check is `handoff_check_failed` (exit 6).
 */
import type { z } from "zod";
import { InputError } from "../../errors.ts";
import { extensionOf, unavailableId } from "../../extensions/errors.ts";
import type { RegisteredTool } from "../../extensions/registry.ts";
import { framesOf, type FrameLayout, type FramesTrait, type KindTraits } from "../../frames.ts";
import type { DigitalSourceType } from "../../metadata.ts";
import { mediaOf, type MediaTrait } from "../../media.ts";
import type { TargetProfile } from "../../types.ts";
import type { ToolRunner } from "../../extension/tools.ts";
import { asepriteJsonPreset } from "./aseprite-json.ts";
import { atlasJsonPreset } from "./atlas-json.ts";
import { atlasPackPreset } from "./atlas-pack.ts";
import { manifestPreset } from "./manifest.ts";
import { tiledPreset } from "./tiled.ts";
import { unityPreset } from "./unity.ts";

/** What a preset reads: the template context and the rendered paths of the hand-off. */
export interface PresetContext {
  profile: TargetProfile;
  /** The values the profile's templates read (`spec`, `profile`, `output`, `provenance`, `run`...). */
  context: Record<string, unknown>;
  /** The rendered `layout.manifest`, relative to the target directory. */
  manifestRel: string;
  /** The `frames` trait the hand-off's kind declares; absent when it declares none. */
  frames?: FramesTrait;
  /**
   * The bytes of this hand-off's media as core writes them (at `output.path`), which the preset
   * cannot `read` yet: core writes the media with the presets' files. Core always sets it;
   * optional so a hand-made context compiles.
   */
  mediaBytes?: Uint8Array;
  /**
   * Runs one of the preset's own pack's declared tools in scratch, under core's approval rules
   * (src/extension/tools.ts). Core always sets it; optional so a hand-made context compiles.
   */
  run?: ToolRunner;
}

/** One file a preset writes, relative to the target directory. */
export interface PresetFile {
  path: string;
  content: Uint8Array | string;
  /**
   * The AI mark of an image that holds other hand-offs' pixels too (a shared atlas page): their
   * source types combined and their models. The preset embeds it; core signs the file's content
   * credentials with it and reads it back instead of this hand-off's. Absent, the file is this
   * hand-off's alone and carries its mark.
   */
  mark?: { digitalSourceType: DigitalSourceType; models: readonly string[] };
  /**
   * `"layer-set"`: a resource every member of the hand-off's layer set writes alike (an engine's
   * one resource per set). In one batch the last member of the set that writes it into the
   * target writes it, once. Absent, the file is this hand-off's own, and two entries writing it
   * are refused as a collision. Never set on a media file.
   */
  shared?: "layer-set";
}

/**
 * Reads a file in the target by its path relative to the target: its bytes, or undefined when it
 * is missing. A path core's target-path rule refuses (outside the target, through a link out of it,
 * in `.git`, in the settings or state, a file the validator names) is refused (exit 2), as is a
 * file that is there but cannot be read. During preparation, request "media" for an input
 * whose Git LFS pointer must resolve to a local object. Other reads return the file as stored.
 */
export type TargetRead = (path: string, kind?: "media") => Promise<Uint8Array | undefined>;

/** One animation family of an asset that has been handed off (a family scope preset's input). */
export interface HandedOffFamily {
  /** The animation family. */
  name: string;
  /** Its library id, `<assetId>-<family>`. */
  id: string;
  /** Its media, relative to the target, with `/`. */
  media: string;
  /** The sha256 of its current media. */
  sha256: string;
  /**
   * The family's action and facing, when it has one; an engine names its animation
   * `<action>_<facing>` (docs/animation.md#facing).
   */
  action?: string;
  facing?: string;
  /**
   * This hand-off's output or the earlier strip verified against its card. Absent when
   * the earlier file is missing or edited locally, or a hand-made context omits it.
   */
  content?: Uint8Array;
  /**
   * Its strip's frame layout, when known: this hand-off's families always; earlier families
   * when the current version records a layout matching the strip.
   */
  frames?: FrameLayout;
}

/** What a `scope: "families"` preset reads: every family handed off for one asset so far. */
export interface FamiliesContext {
  profile: TargetProfile;
  /** The spec's `assetId` the families share. */
  assetId: string;
  /** The library's families of the asset with this hand-off's in place of their own, by name. */
  families: HandedOffFamily[];
  /** As `PresetContext.run`. */
  run?: ToolRunner;
}

/** A kind as a preset's `supports` sees it: its name and the traits it declares. */
export interface PresetKind {
  kind: string;
  /** Its media trait; `image` for a kind that declares none. */
  media: MediaTrait;
  /** Its frames trait; absent for a kind that declares none. */
  frames?: FramesTrait;
}

interface PresetShape<Options, Context> {
  name: string;
  /** The pack's tools this preset always needs, checked before a pick asks for confirmation. */
  requiredTools?: readonly string[];
  /** Additional tools determined by the staged media path, spec, options and existing target. */
  toolsForPick?(
    context: Record<string, unknown>,
    options: Options,
    read: TargetRead,
  ): Promise<readonly string[]>;
  /**
   * Whether this preset hands off assets of the kind: a profile entry that names no `kinds` runs
   * for the kinds it supports and is left out of every other kind's hand-off. Optional: a preset
   * without it supports every kind.
   */
  supports?(kind: PresetKind): boolean;
  /** Validates the profile entry's `options`; anything it refuses is invalid input (exit 2). */
  optionsSchema: z.ZodType<Options>;
  /**
   * The files this preset writes. `read` reads the target as it is before this hand-off writes.
   * Core writes the files, after checking every path.
   */
  write(ctx: Context, options: Options, read: TargetRead): Promise<PresetFile[]>;
  /**
   * Reads back what was written and returns its problems; empty when it holds. `read` reads a
   * written file by its relative path, or undefined when it is missing.
   */
  check(ctx: Context, options: Options, files: PresetFile[], read: TargetRead): Promise<string[]>;
  /**
   * The preset's files as core writes them: core calls it with `write`'s files once it has signed
   * them, so a file that records another's checksum (an atlas index naming its pages' sha256) is
   * written from the signed bytes. Returns the files with the same paths, in the same order.
   * Optional: without it the signed files are written as they are.
   */
  seal?(files: PresetFile[], options: Options): PresetFile[];
  /**
   * Advisory lines about the target that never fail the hand-off, such as an engine project
   * setting the hand-off's assets need changed: core calls it once per hand-off beside `check`,
   * `read` reading the target as written, and lists what it returns under the preset's
   * `handoff[i].warnings`. Optional: a preset without it warns of nothing.
   */
  warnings?(ctx: Context, options: Options, read: TargetRead): Promise<string[]>;
  /**
   * Read-only: where the target's own files refer to the asset a pick is about to replace, so the
   * replacement preview can show what the replacement affects. Core calls it before a pick into
   * an asset that has a version, with `read` reading the target as it is; it never writes the
   * target. Optional: a preset without it reports no usage.
   */
  usage?(ctx: UsageContext, options: Options, read: TargetRead): Promise<UsageReport>;
  /**
   * Read-only: the hygiene problems of the target this preset hands off to, each with the path it
   * is at and a safe correction, for `assetgrove doctor`. `read` reads the target as it is; the
   * doctor never writes the target, its settings or its Git state. Optional: a preset without it
   * reports no findings.
   */
  doctor?(ctx: DoctorContext, options: Options, read: TargetRead): Promise<DoctorFinding[]>;
}

/** What a preset's `doctor` reads. */
export interface DoctorContext {
  profile: TargetProfile;
  /** As `UsageContext.list`. */
  list(dir: string): Promise<TargetEntry[]>;
  /**
   * The files Git tracks under `dir` (relative to the target, `""` for all), relative to the
   * target with `/`, sorted; empty outside Git or for a folder outside the target, in `.git` or in
   * the settings or state directories.
   */
  tracked(dir: string): Promise<string[]>;
  /**
   * The given target-relative paths Git routes to LFS (its `filter` attribute is `lfs`), whether
   * or not the files exist; empty outside Git. A path outside the target is dropped.
   */
  lfs(paths: readonly string[]): Promise<string[]>;
}

/** One problem a preset's `doctor` found. */
export interface DoctorFinding {
  /** A short kebab-case id, such as `orphan-uid`. */
  code: string;
  /**
   * The file at fault, relative to the target, with `/`. A preset's findings always are; core's own
   * `provider-account` finding names the settings file as given instead, which is outside the target.
   */
  path: string;
  /** The 1-based line, when the problem is at one. */
  line?: number;
  problem: string;
  /** A safe correction the developer can make. */
  correction: string;
}

/** One file of the target, as `UsageContext.list` gives it: its path and its stat, never its bytes. */
export interface TargetEntry {
  /** Relative to the target, with `/`. */
  path: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

/** A JSON store a preset's `usage` may keep between calls, outside the target. */
export interface UsageCache {
  /** The value last written under `key`, or undefined. */
  get(key: string): Promise<unknown>;
  /** Stores a JSON value under `key`; a failure to store is ignored. */
  set(key: string, value: unknown): Promise<void>;
}

/** What a preset's `usage` reads. */
export interface UsageContext {
  profile: TargetProfile;
  /** The library id of the asset being replaced. */
  assetId: string;
  /** Its current media, relative to the target, with `/`. */
  media: string;
  /**
   * Every regular file under `dir` (relative to the target, `""` for all of it), not following
   * links and skipping `.git`; a folder that is missing or outside the target lists nothing.
   */
  list(dir: string): Promise<TargetEntry[]>;
  /** The commit the target's work tree is on; empty outside Git or before the first commit. */
  revision: string;
  /** This preset's cache, in core's state directory (`<stateDir>/cache/usage/`). */
  cache: UsageCache;
}

/** One place that refers to the asset, or might. */
export interface UsageReference {
  /** The file that refers, relative to the target, with `/`. */
  file: string;
  /** The 1-based line of the reference; absent when the file could not be read. */
  line?: number;
  /** The path as the file writes it (`res://...`), when it writes one. */
  path?: string;
  /** The id as the file writes it (`uid://...`), when it writes one. */
  uid?: string;
  /**
   * `resolved`: it refers to the asset. `unresolved`: it resolves to nothing, so it may be the
   * asset. `unreadable`: the file could not be read, so whether it refers to the asset is unknown.
   */
  status: "resolved" | "unresolved" | "unreadable";
  /** Where the file uses the reference, such as a node and property; empty when nowhere. */
  locations: string[];
  /** Why it is unresolved or unreadable. */
  reason?: string;
}

/** What a preset's `usage` found. */
export interface UsageReport {
  /** The asset as the engine knows it: its path in the engine's terms and its id, when it has one. */
  asset: { path: string; uid?: string };
  references: UsageReference[];
}

/** A preset that writes for one hand-off: one asset, or one family of it. */
export interface AssetPreset<Options = unknown> extends PresetShape<Options, PresetContext> {
  scope?: undefined;
}

/**
 * A preset that writes for every family handed off for an asset so far, read from the library,
 * not only the families of this run: rewriting one family keeps the others in its files.
 */
export interface FamiliesPreset<Options = unknown> extends PresetShape<Options, FamiliesContext> {
  scope: "families";
}

export type HandoffPreset<Options = unknown> = AssetPreset<Options> | FamiliesPreset<Options>;

/** Core's presets by name; the registry (src/extensions/registry.ts) adds the extensions'. */
export const PRESETS: ReadonlyMap<string, HandoffPreset> = new Map<string, HandoffPreset>(
  (
    [
      manifestPreset,
      atlasJsonPreset,
      asepriteJsonPreset,
      atlasPackPreset,
      unityPreset,
      tiledPreset,
    ] as HandoffPreset[]
  ).map((preset) => [preset.name, preset]),
);

/** The hand-off a profile declares when it names none. */
export const DEFAULT_HANDOFF = [{ preset: "manifest" }] as const;

/** One preset of the profile's list with its validated options. */
export interface ResolvedPreset {
  preset: HandoffPreset;
  options: unknown;
  /** The kinds the profile entry names; absent when it names none. */
  kinds?: string[];
}

/** The presets a profile chooses among, and the settings file that lists their extensions. */
export interface PresetRegistry {
  presets: ReadonlyMap<string, HandoffPreset>;
  settingsPath?: string | undefined;
  /** Every operation with its role, core's and the loaded kinds' (`ExtensionRegistry.operations`). */
  operations?: Readonly<Record<string, string>>;
  /** The loaded kinds with their declared `frames` trait. */
  kinds?: KindTraits["kinds"];
  /** Every tool the loaded packs declare (`ExtensionRegistry.tools`); none when absent. */
  tools?: ReadonlyMap<string, RegisteredTool>;
}

/**
 * The profile's `handoff` list, each entry's preset found in the registry (core's presets when
 * none is given) and its options validated against the preset's `optionsSchema`. Throws an
 * InputError (exit 2) naming what is wrong; an `<ext>:<name>` preset no loaded extension provides
 * is `extension_unavailable`.
 */
export function resolveHandoff(
  profile: TargetProfile,
  registry: PresetRegistry = { presets: PRESETS },
): ResolvedPreset[] {
  const known = registry.presets;
  const list: unknown = profile.handoff ?? DEFAULT_HANDOFF;
  if (!Array.isArray(list) || list.length === 0) {
    throw new InputError("the profile's handoff must list at least one preset");
  }
  return list.map((entry: unknown, i) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new InputError(`handoff[${i}] must be an object with a preset`);
    }
    const { preset: name, options, kinds, ...rest } = entry as Record<string, unknown>;
    const extra = Object.keys(rest);
    if (extra.length > 0) {
      throw new InputError(`handoff[${i}] has unknown field(s) ${extra.join(", ")}`);
    }
    const preset = typeof name === "string" ? known.get(name) : undefined;
    if (!preset) {
      if (typeof name === "string" && extensionOf(name) !== undefined)
        throw unavailableId(name, `handoff[${i}].preset`, registry.settingsPath);
      throw new InputError(
        `handoff[${i}].preset ${JSON.stringify(name)} is not a preset (known: ${[...known.keys()].join(", ")})`,
      );
    }
    const parsed = preset.optionsSchema.safeParse(options ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => {
        const path = issue.path.join(".");
        return path ? `${path}: ${issue.message}` : issue.message;
      });
      throw new InputError(
        `handoff[${i}] options for preset "${preset.name}" are invalid: ${issues.join("; ")}`,
        { cause: parsed.error },
      );
    }
    if (
      kinds !== undefined &&
      (!Array.isArray(kinds) ||
        kinds.length === 0 ||
        !kinds.every((kind) => typeof kind === "string" && kind !== ""))
    ) {
      throw new InputError(`handoff[${i}].kinds must list at least one kind`);
    }
    return { preset, options: parsed.data, ...(kinds !== undefined && { kinds: [...kinds] }) };
  });
}

/**
 * The presets that apply to a hand-off of `kind`, in the profile's order: each entry that names the
 * kind in its `kinds`, and each entry that names none whose preset supports the kind.
 */
export function presetsFor(
  resolved: readonly ResolvedPreset[],
  kind: string,
  traits: KindTraits,
): ResolvedPreset[] {
  const frames = framesOf(kind, traits);
  const of: PresetKind = {
    kind,
    media: mediaOf(kind, traits) ?? "image",
    ...(frames !== undefined && { frames }),
  };
  return resolved.filter(({ preset, kinds }) =>
    kinds !== undefined ? kinds.includes(kind) : (preset.supports?.(of) ?? true),
  );
}

/**
 * A warning for each entry that names no `kinds` and was left out of a hand-off of `kind` because
 * its preset does not support it, when none of the entries that run (`applied`) chose the kind:
 * only presets that support every kind, such as `manifest`, hand it off. Such a profile handed the
 * kind to that preset before presets declared what they support.
 */
export function skippedWarnings(
  resolved: readonly ResolvedPreset[],
  applied: readonly ResolvedPreset[],
  kind: string,
): string[] {
  if (applied.some(({ preset, kinds }) => kinds !== undefined || preset.supports !== undefined))
    return [];
  return resolved
    .filter((entry) => entry.kinds === undefined && !applied.includes(entry))
    .map(
      ({ preset }) =>
        `${preset.name} does not support the kind "${kind}" and did not run: name the kind in its entry's kinds to hand it off through ${preset.name}`,
    );
}

export { HandoffCheckError, type HandoffProblem } from "./check-error.ts";
