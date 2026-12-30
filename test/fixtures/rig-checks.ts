import { parseGlb, writeGlb, type Glb } from "../../src/model3d/glb.ts";
import { measure } from "../../src/model3d/scene.ts";
import { buildRiggedGlb } from "../../src/model3d/rig/build.ts";
import { bakeMesh, fitSkeleton, skinWeights, soleEnds, soles } from "../../src/model3d/rig/fit.ts";
import { generateGait } from "../../src/model3d/rig/gait.ts";
import { generateMotion } from "../../src/model3d/rig/motion.ts";
import {
  contactCheck,
  endsCheck,
  jointLimitCheck,
  QA_SAMPLES,
  qaSampleCount,
  sampleClip,
  skinningCheck,
  stretchCheck,
} from "../../src/model3d/rig/qa.ts";
import type { LoadedRig } from "../../src/model3d/rig/template.ts";

/** Check the actual serialized animation and deformed mesh without rendering preview movies.
 * Input is normalized facing +z. */
export function rigChecks(
  source: Glb,
  rig: LoadedRig,
  families: string[],
  options?: { rotationDeg: number; translationFraction: number } | { onlyJointLimits: true },
) {
  const mesh = bakeMesh(source, 0);
  const skeleton = fitSkeleton(rig.template, mesh);
  const skin = skinWeights(skeleton, mesh);
  const sole = soles(skeleton, mesh, skin);
  const ends = soleEnds(skeleton, mesh, sole);
  const clips = families.map((family) => {
    const gait = rig.gaits[family];
    return gait
      ? generateGait(family, gait, skeleton, mesh, sole, skin)
      : generateMotion(family, rig.motions[family]!, rig.motions, skeleton, mesh, sole, skin);
  });
  const glb = parseGlb(
    writeGlb(
      buildRiggedGlb(
        source,
        mesh,
        skeleton,
        skin,
        clips,
        { template: rig.templatePath, sha256: rig.templateSha256 },
        false,
      ),
    ),
  );
  const reasons = clips.flatMap((clip, index) => {
    const samples = sampleClip(
      glb,
      index,
      clip,
      skeleton,
      0,
      clip.dutyFactor === undefined
        ? Math.max(QA_SAMPLES, clip.times.length - 1)
        : qaSampleCount(clip.dutyFactor),
    );
    if (options && "onlyJointLimits" in options)
      return [jointLimitCheck(clip.family, samples, clip, skeleton)];
    return [
      contactCheck(clip.family, samples, clip, skeleton, sole, ends, rig.qa),
      jointLimitCheck(clip.family, samples, clip, skeleton),
      skinningCheck(clip.family, samples, skeleton, mesh, skin, rig.qa),
      stretchCheck(clip.family, samples, skeleton, mesh, skin, rig.qa),
    ];
  });
  if (options && "rotationDeg" in options) {
    const bounds = measure(glb).bounds!;
    clips.forEach((clip, index) => {
      const reason = endsCheck(glb, index, clip, skeleton, {
        rotationDeg: options.rotationDeg,
        translationM: options.translationFraction * (bounds.max[1] - bounds.min[1]),
      });
      if (reason) reasons.push(reason);
    });
  }
  return { reasons };
}
