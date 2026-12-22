/**
 * `assetgrove rig`: re-rigs an existing character model (a picked candidate such as a wave 0 pick)
 * on the target's shared rig with generated clips, and stages the result as a one-candidate run
 * that `pick` hands off unchanged. No provider call is made and nothing is spent.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, resolve } from "node:path";
import { InputError } from "../../errors.ts";
import { checkWrites } from "../../paths.ts";
import { embedDigitalSourceType, metadataStep } from "../../metadata.ts";
import { readRun, writeRun } from "../../loop.ts";
import type { RunRecord, StagedCandidate } from "../../loop.ts";
import { declaredSourceType, readNamedProvenance } from "../../provenance-binding.ts";
import { sha256 } from "../../request.ts";
import type { AssetSpec, Provenance, TargetProfile } from "../../types.ts";
import { uncompressedGlb } from "../compress.ts";
import { GLB_MEDIA_TYPE, parseGlb } from "../glb.ts";
import type { Glb } from "../glb.ts";
import { CHARACTER_3D_KIND, characterSpec, model3dSettings } from "../profile.ts";
import { qaPassed } from "../qa.ts";
import { profileSha256, riggedCandidate } from "./candidate.ts";
import { declaresRig, loadRig } from "./template.ts";
import { phonePreview } from "../usdz.ts";

export interface RerigOptions {
  /** The source `.glb` and the provenance it was handed off with. */
  model: { bytes: Uint8Array; path: string };
  provenance: Provenance;
  spec: AssetSpec;
  specDir: string;
  profile: TargetProfile;
  profileDir: string;
  runsDir: string;
  runId?: string;
  now?: () => Date;
}

export const RIG_STEP = "rig-generated-gait";

export async function rerig(
  options: RerigOptions,
): Promise<{ run: RunRecord; runDir: string; passed: boolean }> {
  const { spec, profile, provenance } = options;
  if (spec.kind !== CHARACTER_3D_KIND) {
    throw new InputError(`rig needs a ${CHARACTER_3D_KIND} spec, not "${spec.kind}"`);
  }
  const character = characterSpec(spec);
  const settings = model3dSettings(profile);
  if (!declaresRig(profile)) {
    throw new InputError(
      `the target profile "${profile.name}" declares no rig template (model3d.rig)`,
    );
  }
  if (!provenance || typeof provenance !== "object" || !Array.isArray(provenance.calls)) {
    throw new InputError("the provenance file is not an Assetgrove provenance record");
  }
  // Refused before any call or write when neither the record nor the model declares it.
  const digitalSourceType = declaredSourceType(provenance, {
    ...options.model,
    mediaType: GLB_MEDIA_TYPE,
  });
  const rig = await loadRig(profile, options.profileDir);
  const sourceSha256 = sha256(options.model.bytes);
  // A handed-off model may be meshopt-compressed: it is re-rigged from its decoded geometry.
  const source = parseGlb(await uncompressedGlb(options.model.bytes), []);
  const resources = await externalImages(source, dirname(resolve(options.model.path)));
  const candidate = await riggedCandidate({
    source,
    sourceSha256,
    ...(Object.keys(resources).length > 0 && { resources }),
    // A handed-off model already faces the target's forward.
    sourceForward: settings.forward,
    settings,
    character,
    rig,
    profile,
    spec,
    // A re-rig keeps the handed-off model's own record (look-dev's groom, say).
    keepAssetExtras: true,
  });

  const now = options.now ?? (() => new Date());
  const runId =
    options.runId ??
    `${now().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
  const runDir = resolve(options.runsDir, runId);
  const id = "c1";
  const phone = await phonePreview(candidate.written, {
    candidate: id,
    spec,
    forward: settings.forward,
    ...(Object.keys(resources).length > 0 && { resources }),
  });
  candidate.artifacts.push(phone);
  // The candidate's whole write set is checked before the first write.
  checkWrites([
    ...candidate.artifacts.map((artifact) =>
      posix.join(`${id}-${CHARACTER_3D_KIND}`, basename(artifact.name)),
    ),
    `${id}.glb`,
  ]);
  await mkdir(runDir, { recursive: true });
  const artifacts: string[] = [];
  for (const artifact of candidate.artifacts) {
    const name = posix.join(`${id}-${CHARACTER_3D_KIND}`, basename(artifact.name));
    await mkdir(join(runDir, `${id}-${CHARACTER_3D_KIND}`), { recursive: true });
    await writeFile(join(runDir, name), artifact.bytes);
    artifacts.push(name);
  }

  const bytes = embedDigitalSourceType(candidate.bytes, GLB_MEDIA_TYPE, digitalSourceType);
  const parameters = {
    ...provenance.parameters,
    ...candidate.parameters,
    targetProfileSha256: profileSha256(profile),
    // The file name only: a local absolute path would leak into the target's public provenance,
    // and the hash already identifies the model.
    rerig: { sourceModel: basename(options.model.path), sourceModelSha256: sourceSha256 },
  };
  delete (parameters as Record<string, unknown>)["rigType"];
  delete (parameters as Record<string, unknown>)["loopClosedChannels"];
  const rigStep = {
    op: RIG_STEP,
    params: {
      template: rig.templatePath,
      templateSha256: rig.templateSha256,
      gaitSha256: rig.gaitSha256,
      ...(Object.keys(rig.motionSha256).length > 0 && { motionSha256: rig.motionSha256 }),
      targetProfileSha256: profileSha256(profile),
    },
    engine: { name: "assetgrove-rig", version: "1" },
    inputs: [sourceSha256],
    outputs: [sha256(candidate.bytes)],
  };
  const record: Provenance = {
    ...provenance,
    parameters,
    digitalSourceType,
    steps: [...(provenance.steps ?? []), rigStep, metadataStep(digitalSourceType, [])],
  };
  const { measures } = candidate;
  const fields = {
    triangles: measures.triangles,
    textureMaxPx: measures.textureMaxPx,
    materials: measures.materials,
    bones: measures.bones,
    lods: measures.lods,
    ...candidate.fields,
    gait: character.gait,
    ...(provenance.identity && { identity: provenance.identity }),
  };
  const passed = qaPassed(candidate.reasons);
  const run: RunRecord = {
    runId,
    createdAt: now().toISOString(),
    spec,
    specDir: resolve(options.specDir),
    profile,
    profileDir: resolve(options.profileDir),
    bibleVersion: provenance.bibleVersion,
    capUsd: 0,
    estimateUsd: 0,
    spentUsd: 0,
    requested: 1,
    candidates: [],
    filtered: passed ? 0 : 1,
    errors: [],
  };
  if (passed) {
    const file = `${id}.glb`;
    await writeFile(join(runDir, file), bytes);
    const staged: StagedCandidate = {
      id,
      file,
      mediaType: GLB_MEDIA_TYPE,
      extension: "glb",
      sha256: sha256(bytes),
      reasons: candidate.reasons,
      fields,
      provenance: record,
      artifacts,
    };
    run.candidates.push(staged);
  } else {
    run.rejections = [{ candidate: 1, reasons: candidate.reasons, costUsd: 0, artifacts }];
  }
  await writeRun(runDir, run);
  return { run, runDir, passed };
}

/**
 * The source's external images (a look-dev'd model's groom maps, tint and eye mask) read from
 * beside the model, by `uri`. Only plain relative paths inside the model's directory are read; an
 * image that cannot be read is left out, and the validator then names it.
 */
async function externalImages(source: Glb, dir: string): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  for (const image of source.json.images ?? []) {
    const uri = image.uri;
    if (uri === undefined || /^[a-z][a-z0-9+.-]*:/i.test(uri)) continue;
    const path = decodeURIComponent(uri);
    if (isAbsolute(path) || path.split(/[\\/]/).includes("..")) continue;
    try {
      out[path] = new Uint8Array(await readFile(join(dir, path)));
    } catch {
      // Left out: the validator reports the image it cannot load.
    }
  }
  return out;
}

/**
 * The checks a re-rig can change: the rig and the clips. A candidate rejected by these alone can be
 * re-rigged; one rejected by any other check (the mesh, say) would fail the same way again.
 */
export const RIG_CHECKS = [
  "rig-template",
  "skeleton",
  "budget-bones",
  /^(clip|loop|ends|contact|joint-limits|skinning|stretch|compare|reference)-/,
] as const;

const isRigCheck = (check: string): boolean =>
  RIG_CHECKS.some((c) => (typeof c === "string" ? c === check : c.test(check)));

/**
 * Refuses (InputError) a model that the run record beside it keeps as a rejected candidate whose
 * reasons fail a check outside the rig and clip checks, naming each. Anything else (no run record,
 * a staged candidate, a model the run does not list) passes.
 */
export async function rejectedSource(model: { bytes: Uint8Array; path: string }): Promise<void> {
  const dir = dirname(resolve(model.path));
  let run: RunRecord;
  try {
    run = await readRun(dir);
  } catch {
    return;
  }
  const digest = sha256(model.bytes);
  if ((run.candidates ?? []).some((c) => c?.sha256 === digest)) return;
  for (const kept of run.rejections ?? []) {
    if (kept.sha256 !== digest) continue;
    const failed = (kept.reasons ?? []).filter(
      (reason) => !reason.passed && reason.shadow !== true && !isRigCheck(reason.check),
    );
    if (failed.length === 0) return;
    throw new InputError(
      `refused: candidate ${kept.id ?? `c${kept.candidate}`} of ${dir} failed ` +
        `${failed.map((f) => `${f.check} (${f.reason})`).join(", ")}, which a new rig cannot change; ` +
        "only a candidate rejected by rig or clip checks alone can be re-rigged",
    );
  }
}

/**
 * Reads the provenance file named with a `.glb` and checks it is that model's record
 * (src/provenance-binding.ts): exit 2 `provenance_mismatch` naming both files when it is not. With
 * `rejected` (only `rig` passes it), a rejected candidate's model is also accepted by its record in
 * the run, and `rejectedSource` then refuses one a re-rig cannot fix; `lod` and `look-dev` take
 * staged candidates only.
 */
export async function readProvenance(
  path: string,
  model: { bytes: Uint8Array; path: string },
  options: { rejected?: boolean } = {},
): Promise<Provenance> {
  if (!options.rejected) return readNamedProvenance(path, { ...model, mediaType: GLB_MEDIA_TYPE });
  const provenance = await readNamedProvenance(
    path,
    { ...model, mediaType: GLB_MEDIA_TYPE },
    { rejected: true },
  );
  await rejectedSource(model);
  return provenance;
}
