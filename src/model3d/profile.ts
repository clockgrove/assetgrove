/**
 * The target profile's `model3d` section and the 3D character spec fields (a contract shared
 * with the target game; see docs/characters-3d.md).
 */
import { InputError } from "../errors.ts";
import type { AssetSpec, TargetProfile } from "../types.ts";
import { handoffSettings } from "./handoff.ts";
import { AXES } from "./scene.ts";
import type { Axis } from "./scene.ts";

export const CHARACTER_3D_KIND = "character-3d";
/** Static 3D props and structures (#543; docs/props-3d.md). */
export const PROP_3D_KIND = "prop-3d";
/** The detail-level class a `prop-3d` spec's budgets are read under when it names none. */
export const PROP_TIER_CLASS = "prop";

/**
 * The class (`character`, `prop`) a class-nested tier's budgets are read under: the spec's
 * `tierClass`, else `prop` for a `prop-3d` spec, else none.
 */
export function tierClassOf(spec: AssetSpec): unknown {
  return spec.tierClass ?? (spec.kind === PROP_3D_KIND ? PROP_TIER_CLASS : undefined);
}

/** The class a spec's class-nested `model3d.budgets` are read under: its tier class, else `character` for a character. */
export function budgetClassOf(spec: AssetSpec): unknown {
  return tierClassOf(spec) ?? (spec.kind === CHARACTER_3D_KIND ? "character" : undefined);
}
export const GAITS = ["quadruped", "biped"] as const;
export type Gait = (typeof GAITS)[number];

export const BUDGET_KEYS = ["triangles", "textureMaxPx", "materials", "bones", "lods"] as const;
export type BudgetKey = (typeof BUDGET_KEYS)[number];

export const DEFAULT_TURNTABLE_PX = 512;
export const DEFAULT_LOOP_TOLERANCE = { rotationDeg: 2, translationFraction: 0.01 };
/** Clip frames rendered per clip, from the three-quarter view. */
export const FRAMES_PER_CLIP = 4;

export interface Model3dProfile {
  format: "glb";
  budgets: Record<BudgetKey, number>;
  /** The axis the character faces in the target; `+z` by default. */
  forward?: Axis;
  units: "m";
  turntable?: { sizePx?: number };
  /**
   * How close a looping clip's last pose must be to its first: the largest joint rotation in
   * degrees, and the largest joint translation as a fraction of the model's height.
   */
  loopTolerance?: { rotationDeg?: number; translationFraction?: number };
  /**
   * A skeleton template for this kind of character (assetgrove#84). When set, Assetgrove fits the
   * template and generates the clips that `gaits` declares instead of the provider's auto-rig and
   * clip library.
   */
  rig?: import("./rig/template.ts").RigProfile;
  /**
   * Gait profiles per clip family, for example `walk` (assetgrove#84). A string names a gait
   * shipped in the package's `rig/gaits/`, as `assetgrove:<name>`.
   */
  gaits?: Record<string, import("./rig/template.ts").GaitProfile | string>;
  /** Clip families besides locomotion: idles, gestures and interactions (assetgrove#135). */
  motions?: Record<string, import("./rig/template.ts").MotionProfile>;
  /** Fur groom maps per season (assetgrove#82; docs/look-dev.md). */
  groom?: import("./lookdev/settings.ts").GroomProfile;
  /** Look-dev settings (assetgrove#82; docs/look-dev.md). */
  lookdev?: import("./lookdev/settings.ts").LookdevProfile;
  /** How the hand-off carries clips and side images (assetgrove#137; docs/characters-3d.md). */
  handoff?: import("./handoff.ts").Model3dHandoffProfile;
  /** The detail-level chain, level 0 first (assetgrove#136). `budgets.lods` stays the count. */
  lods?: Array<{ level: number; triangleRatio: number; minScreenHeight: number }>;
  /** Texture and budget tiers, flat or nested by tier class (assetgrove#136). */
  tiers?: Record<string, unknown>;
  /**
   * How far the model's height may differ from the spec's `heightM`, as a fraction of it (#542);
   * 0.01 by default.
   */
  boundsTolerance?: number;
  /** Detail-level QA tolerances (assetgrove#136). */
  lodQa?: { silhouette?: number };
}

export interface ResolvedModel3d {
  forward: Axis;
  turntablePx: number;
  loopTolerance: { rotationDeg: number; translationFraction: number };
}

const positive = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function limitsOf(raw: Record<string, unknown>, at: string): Record<BudgetKey, number> {
  for (const key of BUDGET_KEYS) {
    const value = raw[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new InputError(`${at}.${key} must be a whole number of at least 0`);
    }
  }
  return Object.fromEntries(BUDGET_KEYS.map((k) => [k, raw[k] as number])) as Record<
    BudgetKey,
    number
  >;
}

/** `model3d.budgets`, flat or nested by class as a tier is. */
function budgetsOf(
  raw: unknown,
): { flat: Record<BudgetKey, number> } | { byClass: Record<string, Record<BudgetKey, number>> } {
  if (!isObject(raw)) throw new InputError("model3d.budgets is missing");
  if (BUDGET_KEYS.some((k) => k in raw)) return { flat: limitsOf(raw, "model3d.budgets") };
  const entries = Object.entries(raw);
  if (entries.length === 0) throw new InputError("model3d.budgets declares no class");
  const byClass: Record<string, Record<BudgetKey, number>> = {};
  for (const [name, entry] of entries) {
    const at = `model3d.budgets.${name}`;
    if (!isObject(entry)) throw new InputError(`${at} must be an object`);
    byClass[name] = limitsOf(entry, at);
  }
  return { byClass };
}

/**
 * The budgets a spec is held to before any tier: the flat `model3d.budgets`, or the entry of the
 * spec's class when they nest by class. Throws an InputError when that class is not declared.
 */
export function profileBudgets(
  profile: TargetProfile,
  spec: AssetSpec,
): { budgets: Record<BudgetKey, number>; budgetClass?: string } {
  model3dSettings(profile);
  const found = budgetsOf(profile.model3d?.budgets);
  if ("flat" in found) return { budgets: { ...found.flat } };
  const classes = Object.keys(found.byClass);
  const budgetClass = budgetClassOf(spec);
  if (budgetClass !== undefined && typeof budgetClass !== "string") {
    throw new InputError("the spec's tierClass must be a string");
  }
  const declared = `model3d.budgets declares its limits per class (${classes.join(", ")}); `;
  if (budgetClass === undefined) {
    throw new InputError(`${declared}the spec must set tierClass to one of them`);
  }
  if (!Object.hasOwn(found.byClass, budgetClass)) {
    throw new InputError(`${declared}the spec's class "${budgetClass}" is not declared`);
  }
  return { budgets: { ...found.byClass[budgetClass]! }, budgetClass };
}

/** The profile's `model3d` section with defaults; throws an InputError naming what is wrong. */
export function model3dSettings(profile: TargetProfile): ResolvedModel3d {
  const section = profile.model3d;
  if (section === undefined || section === null || typeof section !== "object") {
    throw new InputError(
      `the target profile "${profile.name}" does not declare 3D characters (no model3d section)`,
    );
  }
  if (section.format !== "glb") throw new InputError(`model3d.format must be "glb"`);
  if (section.units !== "m") throw new InputError(`model3d.units must be "m"`);
  budgetsOf(section.budgets);
  handoffSettings(profile);
  const forward = section.forward ?? "+z";
  if (!AXES.includes(forward)) {
    throw new InputError(`model3d.forward must be one of ${AXES.join(", ")}: ${String(forward)}`);
  }
  const sizePx = section.turntable?.sizePx ?? DEFAULT_TURNTABLE_PX;
  if (!Number.isInteger(sizePx) || sizePx < 32 || sizePx > 4096) {
    throw new InputError(`model3d.turntable.sizePx must be a whole number from 32 to 4096`);
  }
  const rotationDeg = section.loopTolerance?.rotationDeg ?? DEFAULT_LOOP_TOLERANCE.rotationDeg;
  const translationFraction =
    section.loopTolerance?.translationFraction ?? DEFAULT_LOOP_TOLERANCE.translationFraction;
  if (!positive(rotationDeg) || !positive(translationFraction)) {
    throw new InputError("model3d.loopTolerance values must be positive numbers");
  }
  return {
    forward,
    turntablePx: sizePx,
    loopTolerance: { rotationDeg, translationFraction },
  };
}

export interface CharacterSpec {
  gait: Gait;
  clips: string[];
  heightM?: number;
}

/** The spec's 3D character fields; throws an InputError naming what is wrong. */
export function characterSpec(spec: AssetSpec): CharacterSpec {
  if (!GAITS.includes(spec.gait as Gait)) {
    throw new InputError(`a ${CHARACTER_3D_KIND} spec needs gait ${GAITS.join(" or ")}`);
  }
  const clips = spec.clips ?? [];
  if (
    !Array.isArray(clips) ||
    clips.some((c) => typeof c !== "string" || !/^[a-z][a-z0-9-]*$/.test(c)) ||
    new Set(clips).size !== clips.length
  ) {
    throw new InputError(
      "clips must be a list of distinct family names (lower case, for example idle)",
    );
  }
  if (spec.heightM !== undefined && !positive(spec.heightM)) {
    throw new InputError("heightM must be a positive number of metres");
  }
  return {
    gait: spec.gait as Gait,
    clips,
    ...(spec.heightM !== undefined && { heightM: spec.heightM }),
  };
}
