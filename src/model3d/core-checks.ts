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
import { BUDGET_KEYS, model3dSettings } from "./profile.ts";
import type { BudgetKey } from "./profile.ts";
import type { SkeletonTemplate } from "./rig/template.ts";
import { clips, imageSize, measure } from "./scene.ts";

export const DEFAULT_BOUNDS_TOLERANCE = 0.01;

/** The core checks' names, as the 3D kind declares them. */
export const CORE_MODEL_CHECKS = ["glb-container", "budget-*", "bounds", "rig-template", "clip-*"];

/** The limits a model is checked against: the profile's budgets, or its spec's tier's. */
export interface CoreModelSettings {
  budgets: Record<BudgetKey, number>;
  /** The spec's tier, when it names one; its declared limits replace the profile's budgets. */
  tier?: string;
  tierClass?: string;
  /** How far the height may differ from the spec's `heightM`, as a fraction of it. */
  boundsTolerance: number;
}

/**
 * The budgets and tolerance for a spec on a profile; throws an InputError naming what is wrong (a
 * tier or class the profile does not declare), so a command refuses it before any spend.
 */
export function coreModelSettings(profile: TargetProfile, spec: AssetSpec): CoreModelSettings {
  const budgets = { ...model3dSettings(profile).budgets };
  const { tier, tierClass } = spec;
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
    ...(tier !== undefined && { tier }),
    ...(tier !== undefined && tierClass !== undefined && { tierClass }),
    boundsTolerance,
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
      ? ""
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
