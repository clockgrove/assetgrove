import { basename } from "node:path";
import { InputError } from "../errors.ts";
import { uncompressedGlb } from "../model3d/compress.ts";
import { boxAxes, coreModelChecks } from "../model3d/core-checks.ts";
import { assertGlbPath, GLB_MEDIA_TYPE, parseGlb } from "../model3d/glb.ts";
import { characterSpec, model3dSettings, PROP_3D_KIND } from "../model3d/profile.ts";
import { propSpec } from "../model3d/prop.ts";
import { validatorCheck } from "../model3d/qa.ts";
import { renderTurntable } from "../model3d/render.ts";
import { declaresRig, loadRig, rigProfileOf } from "../model3d/rig/template.ts";
import { clips, measure, yawBetween } from "../model3d/scene.ts";
import { sha256 } from "../request.ts";
import type { SourceInput, StagedMedia } from "./stage.ts";

export async function stageModel(
  input: SourceInput,
  profileDir: string,
): Promise<StagedMedia & { renders: { name: string; bytes: Uint8Array }[] }> {
  const { bytes, spec, profile, path } = input;
  assertGlbPath(path);
  const settings = model3dSettings(profile);
  let rig;
  if (spec.kind === PROP_3D_KIND) {
    propSpec(spec);
  } else {
    const { gait } = characterSpec(spec);
    if (declaresRig(profile)) {
      const { kind } = rigProfileOf(profile);
      if (kind !== gait)
        throw new InputError(`The spec's gait is ${gait}, but model3d.rig.kind is ${kind}`);
      rig = await loadRig(profile, profileDir);
    }
  }
  const name = basename(path);
  const validator = await validatorCheck(bytes);
  if (!validator.passed) throw new InputError(`${name}: ${validator.reason}`);
  const reasons = [
    validator,
    ...(await coreModelChecks({ bytes, spec, profile, ...(rig && { rig }) })),
  ];
  const containerFailure = reasons.find((r) => r.check === "glb-container" && !r.passed);
  if (containerFailure) throw new InputError(`${name}: ${containerFailure.reason}`);

  // Decoding is for inspection only. The candidate always carries the original file.
  const glb = parseGlb(await uncompressedGlb(bytes));
  const { bounds, triangles, materials, bones, textureMaxPx, lods } = measure(glb);
  if (!bounds || !triangles) throw new InputError(`${name} has no triangle geometry`);
  const failures = reasons.filter((r) => !r.passed && !r.shadow);
  if (failures.length) {
    const details = failures.map((r) => `${r.check}: ${r.reason}`);
    if (failures.some((r) => r.check === "bounds")) {
      const { width, depth } = boxAxes(settings.forward);
      const extent = (axis: 0 | 1 | 2) => bounds.max[axis] - bounds.min[axis];
      const heightM = extent(1);
      const size =
        spec.heightM !== undefined
          ? { heightM }
          : { bounds: { widthM: extent(width), heightM, depthM: extent(depth) } };
      details.push(`Measured values for the spec in metres: ${JSON.stringify(size)}`);
    }
    throw new InputError(`${name}: ${details.join("; ")}`);
  }

  const renders = renderTurntable(glb, {
    sizePx: settings.turntablePx,
    framesPerClip: 0,
    forwardYawDeg: (yawBetween("+z", settings.forward) * 180) / Math.PI,
  }).map(({ name, png }) => ({ name, bytes: png }));
  if (renders.length < 4) throw new InputError(`${name} lacks the four turntable views`);
  reasons.push({
    check: "turntable",
    source: "deterministic",
    passed: true,
    reason: renders.map((r) => r.name).join(", "),
  });

  return {
    bytes,
    mediaType: GLB_MEDIA_TYPE,
    extension: "glb",
    reasons,
    renders,
    fields: {
      bounds,
      triangles,
      materials,
      textures: glb.json.textures?.length ?? 0,
      textureMaxPx,
      bones,
      lods,
      ...(spec.gait !== undefined && { gait: spec.gait }),
      clips: clips(glb).map(({ index, name, durationS }) => {
        const extras = glb.json.animations?.[index]?.["extras"] as { loop?: boolean } | undefined;
        return { name, durationMs: durationS * 1000, loop: extras?.loop === true };
      }),
    },
    provenance: {
      generator: "file",
      route: "source:file",
      prompt: `Taken from ${name} unchanged; no model call.`,
      parameters: {},
      sourceFile: {
        name,
        sha256: sha256(bytes),
        mediaType: GLB_MEDIA_TYPE,
        ...(input.local && { use: "local" as const }),
      },
    },
  };
}
