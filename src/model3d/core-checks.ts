/**
 * Core's own checks of a 3D model (#542), run on every `.glb` a candidate is written as, before any
 * target validator: the container, the budgets of the spec's tier and class, the bounds against the
 * spec's size, the bones against the rig template, and each declared clip. Each check is one reason
 * naming the field, the measured value and the limit. The model is read through glTF-Transform and
 * measured with the measures QA and the detail levels already use (`measure`, `imageSize`,
 * `clips`); no model is called, and the same bytes give the same reasons.
 */
import { Logger, PlatformIO } from "@gltf-transform/core";
import type { JSONDocument } from "@gltf-transform/core";
import { InputError } from "../errors.ts";
import type { AssetSpec, Reason, TargetProfile } from "../types.ts";
import type { GltfDocument } from "./glb.ts";
import { tierBudget } from "./lod/settings.ts";
import {
  BUDGET_KEYS,
  PROP_3D_KIND,
  model3dSettings,
  profileBudgets,
  tierClassOf,
} from "./profile.ts";
import type { BudgetKey } from "./profile.ts";
import type { SkeletonTemplate } from "./rig/template.ts";
import { clips, imageSize, measure } from "./scene.ts";
import type { Axis } from "./scene.ts";

export const DEFAULT_BOUNDS_TOLERANCE = 0.01;

/**
 * The shape floor of a `bounds` box: a model fitted into it fails when any extent is under this
 * share of its bound, so a box-shaped model fitted to a panel's depth is not passed for fitting
 * one side (#654). Measured: docs/decisions.md.
 */
export const MIN_BOUNDS_SHARE = 0.2;

/** The core checks' names, as the 3D kind declares them. */
export const CORE_MODEL_CHECKS = ["glb-container", "budget-*", "bounds", "rig-template", "clip-*"];

/** The limits a model is checked against: the profile's budgets, or its spec's tier's. */
export interface CoreModelSettings {
  budgets: Record<BudgetKey, number>;
  /** The spec's tier, when it names one; its declared limits replace the profile's budgets. */
  tier?: string;
  tierClass?: string;
  /** The class the budgets were read under, when `model3d.budgets` nest by class. */
  budgetClass?: string;
  /** How far the height may differ from the spec's `heightM`, as a fraction of it. */
  boundsTolerance: number;
  /** The profile's forward axis: a `bounds` box's depth runs along it and its width across it. */
  forward: Axis;
}

/**
 * The budgets and tolerance for a spec on a profile; throws an InputError naming what is wrong (a
 * tier or class the profile does not declare), so a command refuses it before any spend.
 */
export function coreModelSettings(profile: TargetProfile, spec: AssetSpec): CoreModelSettings {
  const model3d = model3dSettings(profile);
  const { budgets, budgetClass } = profileBudgets(profile, spec);
  const { tier } = spec;
  const tierClass = tierClassOf(spec);
  if (tier !== undefined && (typeof tier !== "string" || tier === "")) {
    throw new InputError("the spec's tier must name a tier of model3d.tiers");
  }
  if (tierClass !== undefined && typeof tierClass !== "string") {
    throw new InputError("the spec's tierClass must be a string");
  }
  if (tier !== undefined) {
    const limits = tierBudget(profile, tier, tierClass);
    for (const key of BUDGET_KEYS) {
      const value = limits[key];
      if (value !== undefined) budgets[key] = value;
    }
  }
  const boundsTolerance = profile.model3d?.boundsTolerance ?? DEFAULT_BOUNDS_TOLERANCE;
  if (
    typeof boundsTolerance !== "number" ||
    !Number.isFinite(boundsTolerance) ||
    boundsTolerance <= 0 ||
    boundsTolerance >= 1
  ) {
    throw new InputError("model3d.boundsTolerance must be a number above 0 and below 1");
  }
  return {
    budgets,
    ...(budgetClass !== undefined && { budgetClass }),
    ...(tier !== undefined && { tier }),
    ...(tier !== undefined && tierClass !== undefined && { tierClass }),
    boundsTolerance,
    forward: model3d.forward,
  };
}

export interface CoreModelInput {
  /** The model's bytes as written. */
  bytes: Uint8Array;
  profile: TargetProfile;
  spec: AssetSpec;
  /** The model's external images by `uri` (a look-dev'd model's side maps), measured with it. */
  resources?: Record<string, Uint8Array>;
  /** The profile's rig template, when the spec's character takes it: its bones are checked. */
  rig?: { templatePath: string; template: SkeletonTemplate };
  /** Families the candidate reports missing, never faked: they are not looked for. */
  missing?: ReadonlyArray<{ family: string; why?: string }>;
  /**
   * false when the caller checks the clips itself with the stricter `clip-<family>` of
   * src/model3d/qa.ts (present, a duration above 0, plays on the skeleton).
   */
  clips?: boolean;
}

const MODEL = "\u0000model.glb";

/** glTF-Transform's reader over bytes in memory: the model, and its external resources by uri. */
class MemoryIO extends PlatformIO {
  readonly #files: Map<string, Uint8Array>;

  constructor(files: Map<string, Uint8Array>) {
    super();
    this.#files = files;
    this.setLogger(new Logger(Logger.Verbosity.SILENT));
    // An image that was not given is left unmeasured (and fails the texture budget), not unread.
    this.setStrictResources(false);
  }

  protected readURI(uri: string, type: "view"): Promise<Uint8Array<ArrayBuffer>>;
  protected readURI(uri: string, type: "text"): Promise<string>;
  protected readURI(uri: string, type: "view" | "text"): Promise<Uint8Array | string> {
    const bytes = this.#files.get(uri);
    if (bytes === undefined) return Promise.reject(new Error(`${uri} was not provided`));
    // A fresh, aligned copy: the reader views the GLB header as 32-bit words.
    const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    copy.set(bytes);
    return Promise.resolve(type === "text" ? Buffer.from(copy).toString("utf8") : copy);
  }

  protected resolve(_base: string, path: string): string {
    try {
      return decodeURIComponent(path);
    } catch {
      return path;
    }
  }

  protected dirname(): string {
    return "";
  }
}

const deterministic = (check: string, passed: boolean, reason: string): Reason => ({
  check,
  passed,
  reason,
  source: "deterministic",
});

const metres = (v: number) => `${Number(v.toFixed(6))} m`;
const percent = (v: number) => `${Number((v * 100).toFixed(1))}%`;
/** A share rounded down to 0.1%, so a share under the floor never prints as the floor. */
const percentDown = (v: number) => `${Math.floor(v * 1000 + 1e-4) / 10}%`;

/** Every core check of one model, in order: container, budgets, bounds, rig, clips. */
export async function coreModelChecks(input: CoreModelInput): Promise<Reason[]> {
  const settings = coreModelSettings(input.profile, input.spec);
  const files = new Map(Object.entries(input.resources ?? {}));
  files.set(MODEL, input.bytes);
  let read: JSONDocument;
  try {
    const header = new DataView(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
    if (input.bytes.byteLength < 12 || header.getUint32(0, true) !== 0x46546c67) {
      throw new Error("the glTF magic is missing");
    }
    if (header.getUint32(8, true) !== input.bytes.byteLength) {
      throw new Error(
        `the header gives a length of ${header.getUint32(8, true)} bytes, the file has ${input.bytes.byteLength}`,
      );
    }
    // glTF-Transform reads the chunks, the JSON and the resources it names.
    read = await new MemoryIO(files).readAsJSON(MODEL);
    const version = (read.json.asset as { version?: unknown } | undefined)?.version;
    if (version !== "2.0")
      throw new Error(`asset.version is ${JSON.stringify(version)}, not "2.0"`);
  } catch (error) {
    return [
      deterministic(
        "glb-container",
        false,
        `not a valid binary glTF: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ];
  }
  const json = read.json as unknown as GltfDocument;
  const bin = read.resources["@glb.bin"] ?? new Uint8Array(0);
  const glb = { json, bin };
  const reasons: Reason[] = [
    deterministic(
      "glb-container",
      true,
      `a binary glTF 2.0, read by glTF-Transform: ${json.nodes?.length ?? 0} node(s), ` +
        `${json.meshes?.length ?? 0} mesh(es), ${json.animations?.length ?? 0} animation(s)`,
    ),
  ];

  const measures = measure(glb);
  // External images are measured from the files given for them.
  measures.unmeasuredImages = measures.unmeasuredImages.filter((index) => {
    const uri = json.images?.[index]?.uri;
    const bytes = uri === undefined ? undefined : read.resources[uri];
    const size = bytes ? imageSize(bytes) : undefined;
    if (!size) return true;
    measures.textureMaxPx = Math.max(measures.textureMaxPx, size.width, size.height);
    return false;
  });
  reasons.push(...budgetReasons(measures, settings));

  const heightM = input.spec.heightM;
  if (heightM !== undefined) reasons.push(boundsReason(measures.bounds, heightM, settings));
  // The box is a prop's size; a character spec's stray bounds field stays ignored.
  else if (input.spec.kind === PROP_3D_KIND && input.spec.bounds !== undefined) {
    reasons.push(boxReason(measures.bounds, input.spec.bounds, settings));
  }

  if (input.rig && input.spec.gait !== undefined) reasons.push(rigReason(json, input.rig));

  if (input.clips !== false) {
    const declared = Array.isArray(input.spec.clips) ? input.spec.clips : [];
    const all = clips(glb);
    for (const family of declared) {
      const missing = input.missing?.find((m) => m.family === family);
      if (missing) {
        reasons.push(
          deterministic(`clip-${family}`, true, `missing, not faked: ${missing.why ?? "reported"}`),
        );
        continue;
      }
      const clip = all.find((c) => c.name === family);
      const ms = clip && Number((clip.durationS * 1000).toFixed(3));
      reasons.push(
        !clip
          ? deterministic(`clip-${family}`, false, `no clip named "${family}" in the model`)
          : clip.durationS > 0
            ? deterministic(`clip-${family}`, true, `"${family}" lasts ${ms} ms, above 0`)
            : deterministic(
                `clip-${family}`,
                false,
                `"${family}" lasts ${ms} ms: a clip's duration must be above 0`,
              ),
      );
    }
  }
  return reasons;
}

function budgetReasons(measures: ReturnType<typeof measure>, settings: CoreModelSettings) {
  const of =
    settings.tier === undefined
      ? settings.budgetClass === undefined
        ? ""
        : ` (class ${settings.budgetClass})`
      : ` (tier ${settings.tier}${settings.tierClass === undefined ? "" : `, class ${settings.tierClass}`})`;
  return BUDGET_KEYS.map((key) => {
    const measured = measures[key];
    const budget = settings.budgets[key];
    if (key === "textureMaxPx" && measures.unmeasuredImages.length > 0) {
      return deterministic(
        `budget-${key}`,
        false,
        `${key} not measured: the size of image(s) ${measures.unmeasuredImages.join(", ")} cannot be read ` +
          `(an external uri or an unknown format), so the budget of ${budget}${of} cannot be checked`,
      );
    }
    const within = measured <= budget;
    return deterministic(
      `budget-${key}`,
      within,
      within
        ? `${key} ${measured} within ${budget}${of}`
        : `${key} ${measured} over the budget of ${budget}${of}`,
    );
  });
}

function boundsReason(
  bounds: ReturnType<typeof measure>["bounds"],
  heightM: number,
  settings: CoreModelSettings,
): Reason {
  if (!bounds) {
    return deterministic(
      "bounds",
      false,
      `bounds not measured: the model has no geometry, so its height cannot be held to heightM ${heightM} m`,
    );
  }
  const height = bounds.max[1] - bounds.min[1];
  const limit = settings.boundsTolerance * heightM;
  const off = Math.abs(height - heightM);
  const within = off <= limit + 1e-9;
  const tolerance = `${Number((settings.boundsTolerance * 100).toFixed(4))}%`;
  return deterministic(
    "bounds",
    within,
    within
      ? `height ${metres(height)} within ${metres(limit)} (${tolerance}) of heightM ${heightM} m`
      : `height ${metres(height)} is ${metres(off)} from heightM ${heightM} m, over the tolerance of ${metres(limit)} (${tolerance})`,
  );
}

/** A size box's extents in the model's axes: width across the forward axis, depth along it. */
export function boxAxes(forward: Axis): { width: 0 | 2; depth: 0 | 2 } {
  return forward.endsWith("x") ? { width: 2, depth: 0 } : { width: 0, depth: 2 };
}

/**
 * A `prop-3d` spec's `bounds` box: every extent of the rest-pose bounds is within its bound plus
 * the tolerance and at least `MIN_BOUNDS_SHARE` of it, and at least one meets its bound within the
 * tolerance, as the uniform fit makes it.
 */
function boxReason(
  bounds: ReturnType<typeof measure>["bounds"],
  box: { widthM: number; heightM: number; depthM: number },
  settings: CoreModelSettings,
): Reason {
  const limits = `${box.widthM} × ${box.heightM} × ${box.depthM} m`;
  if (!bounds) {
    return deterministic(
      "bounds",
      false,
      `bounds not measured: the model has no geometry, so its size cannot be held to bounds ${limits}`,
    );
  }
  const axes = boxAxes(settings.forward);
  const extent = (axis: number) => bounds.max[axis]! - bounds.min[axis]!;
  const sides = [
    { name: "width", size: extent(axes.width), bound: box.widthM },
    { name: "height", size: extent(1), bound: box.heightM },
    { name: "depth", size: extent(axes.depth), bound: box.depthM },
  ];
  const tolerance = `${Number((settings.boundsTolerance * 100).toFixed(4))}%`;
  const size = `size ${sides.map((s) => Number(s.size.toFixed(6))).join(" × ")} m (width × height × depth)`;
  const over = sides.filter((s) => s.size - s.bound > settings.boundsTolerance * s.bound + 1e-9);
  if (over.length > 0) {
    return deterministic(
      "bounds",
      false,
      `${size} does not fit bounds ${limits}: ` +
        over
          .map(
            (s) =>
              `${s.name} ${metres(s.size)} is ${metres(s.size - s.bound)} over ${metres(s.bound)}, ` +
              `over the tolerance of ${metres(settings.boundsTolerance * s.bound)} (${tolerance})`,
          )
          .join("; "),
    );
  }
  const thin = sides.filter((s) => s.size / s.bound < MIN_BOUNDS_SHARE - 1e-6);
  if (thin.length > 0) {
    return deterministic(
      "bounds",
      false,
      `${size} is not the shape of bounds ${limits}: ` +
        thin
          .map(
            (s) =>
              `${s.name} ${metres(s.size)} is ${percentDown(s.size / s.bound)} of its bound ` +
              `${metres(s.bound)}, under the shape floor of ${percent(MIN_BOUNDS_SHARE)}`,
          )
          .join("; "),
    );
  }
  const meets = sides.find(
    (s) => Math.abs(s.size - s.bound) <= settings.boundsTolerance * s.bound + 1e-9,
  );
  if (!meets) {
    return deterministic(
      "bounds",
      false,
      `${size} is inside bounds ${limits} but meets none of its sides within the tolerance of ` +
        `${tolerance}: the model is not fitted to the box`,
    );
  }
  return deterministic(
    "bounds",
    true,
    `${size} fits bounds ${limits}, ${meets.name} within ` +
      `${metres(settings.boundsTolerance * meets.bound)} (${tolerance}) of ${metres(meets.bound)}`,
  );
}

function rigReason(
  json: GltfDocument,
  rig: { templatePath: string; template: SkeletonTemplate },
): Reason {
  const expected = rig.template.joints.map((j) => j.name);
  const skins = json.skins ?? [];
  if (skins.length === 0) {
    return deterministic(
      "rig-template",
      false,
      `bones 0: the model has no skin, the rig template ${rig.templatePath} has ${expected.length} bone(s)`,
    );
  }
  for (const [s, skin] of skins.entries()) {
    const names = skin.joints.map((n) => json.nodes?.[n]?.name ?? `node ${n}`);
    const missing = expected.filter((name) => !names.includes(name));
    const extra = names.filter((name) => !expected.includes(name));
    const at = names.findIndex((name, i) => name !== expected[i]);
    if (missing.length > 0 || extra.length > 0 || names.length !== expected.length || at >= 0) {
      const what =
        missing.length > 0 || extra.length > 0
          ? [
              ...(missing.length > 0 ? [`missing ${missing.join(", ")}`] : []),
              ...(extra.length > 0 ? [`not in the template ${extra.join(", ")}`] : []),
            ].join("; ")
          : `bone ${at} is "${names[at]}", the template's is "${expected[at]}"`;
      return deterministic(
        "rig-template",
        false,
        `skin ${s} bones ${names.length} do not match the rig template ${rig.templatePath} (${expected.length} bone(s)): ${what}`,
      );
    }
  }
  return deterministic(
    "rig-template",
    true,
    `bones ${expected.length} match the rig template ${rig.templatePath}, by name and in order, in ${skins.length} skin(s)`,
  );
}
