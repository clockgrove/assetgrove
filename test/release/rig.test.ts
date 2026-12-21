import assert from "node:assert/strict";
import { test } from "node:test";
import { validateBytes } from "gltf-validator";
import { InputError } from "../../src/errors.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import type { Glb } from "../../src/model3d/glb.ts";
import { normalize } from "../../src/model3d/scene.ts";
import { buildRiggedGlb } from "../../src/model3d/rig/build.ts";
import {
  bakeMesh,
  dominantJoint,
  fitSkeleton,
  skinWeights,
  soleEnds,
  soles,
} from "../../src/model3d/rig/fit.ts";
import type { BakedMesh, Skeleton } from "../../src/model3d/rig/fit.ts";
import { footPhase, generateGait } from "../../src/model3d/rig/gait.ts";
import type { GeneratedClip } from "../../src/model3d/rig/gait.ts";
import { eulerXyzDeg, quatMul, rotX } from "../../src/model3d/rig/math.ts";
import { generateMotion } from "../../src/model3d/rig/motion.ts";
import {
  contactCheck,
  jointLimitCheck,
  sampleClip,
  skinningCheck,
  stretchCheck,
} from "../../src/model3d/rig/qa.ts";
import type { ClipSample } from "../../src/model3d/rig/qa.ts";
import { rigCharacter } from "../../src/model3d/rig/rig.ts";
import { DEFAULT_RIG_QA, parseGait, parseTemplate } from "../../src/model3d/rig/template.ts";
import type { GaitProfile, LoadedRig, SkeletonTemplate } from "../../src/model3d/rig/template.ts";
import {
  QUADRUPED_JOINTS,
  quadrupedTemplate,
  syntheticQuadruped,
  walkGait,
} from "../fixtures/quadruped.ts";
import type { QuadrupedOptions } from "../fixtures/quadruped.ts";

function model(options: QuadrupedOptions = {}, heightM?: number): Glb {
  const glb = parseGlb(syntheticQuadruped(options));
  normalize(glb, { sourceForward: "+z", forward: "+z", ...(heightM && { heightM }) });
  return glb;
}

function loaded(template: SkeletonTemplate, gait: GaitProfile): LoadedRig {
  return {
    templatePath: "template.json",
    kind: "synthetic-quadruped",
    template,
    templateSha256: "0".repeat(64),
    gaits: { walk: gait },
    gaitSha256: { walk: "1".repeat(64) },
    motions: {},
    motionSha256: {},
    qa: DEFAULT_RIG_QA,
    baseDir: ".",
  };
}

const checksOf = (reasons: Array<{ check: string; passed: boolean; reason: string }>) =>
  Object.fromEntries(reasons.map((r) => [r.check, r]));

/** Everything the QA needs for one character, with a hook to spoil the generated clip. */
function pipeline(
  options: QuadrupedOptions,
  template: SkeletonTemplate,
  gait: GaitProfile,
  spoil?: (clip: GeneratedClip, names: string[]) => void,
  samplesPerCycle?: number,
) {
  const source = model(options);
  const mesh = bakeMesh(source, 0);
  const skeleton = fitSkeleton(template, mesh);
  const skin = skinWeights(skeleton, mesh);
  const sole = soles(skeleton, mesh, skin);
  const clip = generateGait("walk", gait, skeleton, mesh, sole, skin);
  spoil?.(clip, skeleton.names);
  const glb = parseGlb(
    writeGlb(
      buildRiggedGlb(source, mesh, skeleton, skin, [clip], {
        template: "rig.json",
        sha256: "0".repeat(64),
      }),
    ),
  );
  const samples = sampleClip(glb, 0, clip, skeleton, 0, samplesPerCycle);
  const ends = soleEnds(skeleton, mesh, sole);
  return {
    mesh,
    skeleton,
    skin,
    clip,
    samples,
    contact: contactCheck("walk", samples, clip, skeleton, sole, ends, DEFAULT_RIG_QA),
    limits: jointLimitCheck("walk", samples, clip, skeleton),
    skinning: skinningCheck("walk", samples, skeleton, mesh, skin, DEFAULT_RIG_QA),
    stretch: stretchCheck("walk", samples, skeleton, mesh, skin, DEFAULT_RIG_QA),
  };
}

test("templates and gaits are validated, naming what is wrong", () => {
  const template = quadrupedTemplate();
  assert.throws(
    () =>
      parseTemplate({ ...template, joints: template.joints.map((j) => ({ ...j, parent: null })) }),
    (e: Error) => e instanceof InputError && /exactly one root/.test(e.message),
  );
  assert.throws(
    () =>
      parseTemplate({
        ...template,
        feet: [{ ...template.feet[0]!, joints: ["hip_l", "ankle_l", "knee_l", "toe_l"] }],
      }),
    /parent-to-child chain/,
  );
  assert.throws(
    () =>
      parseTemplate({
        ...template,
        joints: [{ ...template.joints[0]!, limits: { x: [5, 1] } }, ...template.joints.slice(1)],
      }),
    /limits\.x must be \[min, max\]/,
  );
  assert.throws(() => parseGait({ ...walkGait(), dutyFactor: 1.2 }, template, "g"), /dutyFactor/);
  assert.throws(
    () => parseGait({ ...walkGait(), footfall: ["hind_l", "fore_l", "hind_r"] }, template, "g"),
    /footfall must list every template foot once/,
  );
  assert.throws(
    () => parseGait({ ...walkGait(), speedBodyLengthsPerSecond: undefined }, template, "g"),
    /speedBodyLengthsPerSecond must be a number/,
  );
});

test("fitting places the template's joints on the mesh, and finds legs the template misplaced", () => {
  const mesh = bakeMesh(model(), 0);
  const fitted = fitSkeleton(quadrupedTemplate(), mesh);
  const L = fitted.bodyLength;
  for (const name of ["knee_l", "ankle_l", "elbow_r", "wrist_r", "spine"]) {
    const j = fitted.names.indexOf(name);
    const want = QUADRUPED_JOINTS[name]!;
    const got = fitted.rest[j]!.map((v, c) => (v - fitted.origin[c]!) / L);
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(got[c]! - want[c]!) < 0.01, `${name}[${c}] ${got[c]} vs ${want[c]}`);
    }
  }
  // A template whose legs sit 0.03 body lengths too wide still lands its knees and ankles on them.
  const wide = quadrupedTemplate();
  for (const joint of wide.joints) {
    if (/^(hip|knee|ankle|toe|shoulder|elbow|wrist|ftoe)_/.test(joint.name))
      joint.rest = [joint.rest[0] * 1.375, joint.rest[1], joint.rest[2]];
  }
  const refitted = fitSkeleton(wide, mesh);
  for (const name of ["knee_l", "ankle_l", "elbow_r", "wrist_r"]) {
    const x = refitted.rest[refitted.names.indexOf(name)]![0] / L;
    assert.ok(Math.abs(Math.abs(x) - 0.08) < 0.01, `${name} x ${x}`);
  }
});

test("a head below the mesh fits inside and every joint reports its full travel", async () => {
  const template = quadrupedTemplate();
  template.joints.find((j) => j.name === "head")!.rest[1] = 0.1;
  const { skeleton, fit } = await rigCharacter({
    source: model({ splayedHindL: 0.07 }),
    yaw: 0,
    rig: loaded(template, walkGait()),
    families: [],
    sizePx: 16,
  });
  const head = skeleton.rest[skeleton.names.indexOf("head")]!;
  // The head ring has radius 0.055 around (0, 0.38, 0.32).
  assert.ok(
    Math.hypot(
      ...head.map(
        (v, c) => (v - skeleton.origin[c]!) / fit.bodyLengthM - QUADRUPED_JOINTS.head![c]!,
      ),
    ) < 0.055,
  );
  assert.ok(fit.movedBodyLengths.head! > 0.2);
  assert.ok(fit.movedBodyLengths.ankle_l! > 0.04);
  template.joints.forEach(({ name, rest }, j) => {
    const distance = Math.hypot(
      ...rest.map((v, c) => (skeleton.rest[j]![c]! - skeleton.origin[c]!) / fit.bodyLengthM - v),
    );
    assert.ok(Math.abs(fit.movedBodyLengths[name]! - distance) < 1e-9);
  });
});

test("a curled tail does not move the midline, and a splayed foot is found on the ground", () => {
  const mesh = bakeMesh(model({ curledTail: true, splayedHindL: 0.07 }), 0);
  const fitted = fitSkeleton(quadrupedTemplate(), mesh);
  const L = fitted.bodyLength;
  // The snout tip lies on the body's midline; normalisation centred the bounds instead.
  let minX = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let v = 0; v < mesh.count; v++) {
    minX = Math.min(minX, mesh.facing[v * 3]!);
    maxX = Math.max(maxX, mesh.facing[v * 3]!);
    maxZ = Math.max(maxZ, mesh.facing[v * 3 + 2]!);
  }
  const tip: number[] = [];
  for (let v = 0; v < mesh.count; v++)
    if (mesh.facing[v * 3 + 2]! > maxZ - 0.01 * L) tip.push(mesh.facing[v * 3]!);
  const midline = tip.reduce((a, b) => a + b, 0) / tip.length;
  assert.ok(Math.abs((minX + maxX) / 2 - midline) / L > 0.03, "the bounds' centre is off the body");
  assert.ok(Math.abs(fitted.origin[0] - midline) / L < 0.01, `midline ${fitted.origin[0] / L}`);
  const at = (name: string) => (fitted.rest[fitted.names.indexOf(name)]![0] - midline) / L;
  assert.ok(Math.abs(at("ankle_l") - 0.15) < 0.015, `ankle_l x ${at("ankle_l")}`);
  assert.ok(Math.abs(at("ankle_r") + 0.08) < 0.01, `ankle_r x ${at("ankle_r")}`);
  assert.ok(Math.abs(at("hip_l") - 0.08) < 0.01, `hip_l x ${at("hip_l")}`);
});

test("a symmetric template fit to a symmetric mesh gives mirrored rest rotations within limits", () => {
  // Six-sided tubes put no torso vertex on the midline, and a plantigrade template on a
  // digitigrade mesh lays each foot flat at rest, so a fit off the midline turns the sides apart.
  // The second template puts each foot about 0.22 body lengths from the mesh's, hind feet back and
  // fore feet forward, as a template scaled to a longer-legged animal does: a foot search too
  // short to reach them leaves the legs turned over at rest.
  for (const misplaced of [0, 0.22]) {
    const template = quadrupedTemplate();
    for (const joint of template.joints) {
      if (joint.stanceLimits) joint.stanceLimits = { ...joint.stanceLimits, x: [-55, 45] };
      if (/^(ankle|toe)_/.test(joint.name)) joint.rest[2] -= misplaced;
      if (/^(wrist|ftoe)_/.test(joint.name)) joint.rest[2] += misplaced;
    }
    restMirrored(template, `feet ${misplaced} off`);
  }
});

function restMirrored(template: SkeletonTemplate, label: string): void {
  const mesh = bakeMesh(model({ digitigrade: true, segments: 6 }), 0);
  const skeleton = fitSkeleton(template, mesh);
  const skin = skinWeights(skeleton, mesh);
  const neutral = { loop: true, durationS: 1, keys: [{ at: 0, pose: {} }] };
  const clip = generateMotion(
    "idle",
    neutral,
    {},
    skeleton,
    mesh,
    soles(skeleton, mesh, skin),
    skin,
  );
  const rest = (name: string) => eulerXyzDeg(clip.rotations[0]![skeleton.names.indexOf(name)]!);
  for (const joint of template.joints.filter((j) => j.name.endsWith("_l"))) {
    const left = rest(joint.name);
    const right = rest(joint.name.replace(/_l$/, "_r"));
    // Mirrored across the midline: the same flex (x), opposite yaw (y) and roll (z).
    const mirror = [left[0] - right[0], left[1] + right[1], left[2] + right[2]];
    assert.ok(
      mirror.every((d) => Math.abs(d) < 0.1),
      `${label}: ${joint.name} ${left.map((a) => a.toFixed(1))} vs ${right.map((a) => a.toFixed(1))}`,
    );
    const ranges = [joint.limits, joint.stanceLimits];
    for (const [i, axis] of (["x", "y", "z"] as const).entries()) {
      for (const range of ranges) {
        const [lo, hi] = range?.[axis] ?? [-Infinity, Infinity];
        for (const a of [left[i]!, right[i]!]) {
          assert.ok(
            a >= lo - 0.5 && a <= hi + 0.5,
            `${label}: ${joint.name} ${axis} ${a.toFixed(1)}`,
          );
        }
      }
    }
  }
}

test("on a model with a splayed foot and a curled tail, every foot is planted", () => {
  const r = pipeline({ curledTail: true, splayedHindL: 0.07 }, quadrupedTemplate(), walkGait());
  assert.equal(r.contact.passed, true, r.contact.reason);
  assert.equal(r.skinning.passed, true, r.skinning.reason);
});

test("joint-limit QA reports each joint at its worst frame", () => {
  const tight = quadrupedTemplate();
  for (const joint of tight.joints) if (/^wrist_/.test(joint.name)) joint.limits = { x: [-1, 1] };
  const curl = { ...walkGait(), swingCurlDeg: { fore: 50, hind: 0 } };
  const r = pipeline({}, tight, curl);
  assert.equal(r.limits.passed, false);
  const angles = [
    ...r.limits.reason.matchAll(/wrist_[lr] in any phase at [\d.]+ s: x ([-\d.]+)°/g),
  ];
  assert.equal(angles.length, 2, r.limits.reason);
  for (const [, a] of angles) assert.ok(Number(a) > 45, `worst curl reported: ${a}`);
});

for (const digitigrade of [false, true]) {
  const kind = digitigrade ? "digitigrade" : "plantigrade";
  test(`a ${kind} walk is valid glTF, deterministic, and passes contact, limits, skinning, stretch`, async () => {
    const rig = loaded(quadrupedTemplate({ digitigrade }), walkGait({ digitigrade }));
    const run = () =>
      rigCharacter({
        source: model({ digitigrade }, 0.45),
        yaw: 0,
        rig,
        families: ["walk"],
        sizePx: 64,
      });
    const first = await run();
    const second = await run();
    assert.deepEqual(first.bytes, second.bytes, "the same input makes the same file");
    const report = await validateBytes(first.bytes, { format: "glb" });
    assert.equal(report.issues.numErrors, 0);
    const checks = checksOf(first.reasons);
    for (const check of ["contact-walk", "joint-limits-walk", "skinning-walk", "stretch-walk"]) {
      assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
    }
    assert.equal(first.clips[0]!.loop, true);
    assert.deepEqual(first.clips[0]!.rotations.at(-1), first.clips[0]!.rotations[0]);
    if (digitigrade) assert.doesNotMatch(checks["contact-walk"]!.reason, /heel/);
  });
}

test("the same profile gives two characters of a kind the same rig and motion style", async () => {
  const rig = loaded(quadrupedTemplate(), walkGait());
  const small = await rigCharacter({
    source: model({ scale: 0.5 }),
    yaw: 0,
    rig,
    families: ["walk"],
    sizePx: 32,
  });
  const big = await rigCharacter({
    source: model({ scale: 1.2, raisedHeels: true }),
    yaw: 0,
    rig,
    families: ["walk"],
    sizePx: 32,
  });
  const names = (g: Glb) => g.json.skins![0]!.joints.map((j) => g.json.nodes![j]!.name);
  assert.deepEqual(names(small.glb), names(big.glb));
  // Cycle time is stride over speed, both in body lengths, so it does not depend on size.
  assert.ok(Math.abs(small.clips[0]!.durationS - big.clips[0]!.durationS) < 1e-9);
  const names0 = quadrupedTemplate().joints.map((j) => j.name);
  for (const name of ["spine", "chest", "neck", "head", "tail_mid"]) {
    const j = names0.indexOf(name);
    small.clips[0]!.rotations.forEach((pose, k) => {
      const other = big.clips[0]!.rotations[k]![j]!;
      pose[j]!.forEach((v, c) => assert.ok(Math.abs(v - other[c]!) < 1e-9, `${name} key ${k}`));
    });
  }
});

/**
 * Measured independently of the QA's sole: the hind foot's underside on the deformed mesh, as the
 * lowest vertex near the back of its foot box above the lowest near the front, at its worst stance
 * frame. The foot box is found on the rest mesh by position alone (around the fitted ankle and
 * toe, below the knee), not from the skin.
 */
function worstMeshHeel(
  mesh: BakedMesh,
  skeleton: Skeleton,
  clip: GeneratedClip,
  samples: ClipSample[],
  footName: string,
): number {
  const L = skeleton.bodyLength;
  const f = skeleton.feet.findIndex((foot) => foot.name === footName);
  const [, , ankle, toe] = skeleton.feet[f]!.chain;
  const A = skeleton.rest[ankle]!;
  const T = skeleton.rest[toe]!;
  const back: number[] = [];
  const front: number[] = [];
  for (let v = 0; v < mesh.count; v++) {
    const [x, y, z] = [mesh.facing[v * 3]!, mesh.facing[v * 3 + 1]!, mesh.facing[v * 3 + 2]!];
    if (Math.abs(x - A[0]) > 0.05 * L || y > 0.13 * L) continue;
    if (z < A[2] - 0.05 * L || z > T[2] + 0.05 * L) continue;
    if (z < A[2]) back.push(v);
    else if (z > T[2]) front.push(v);
  }
  assert.ok(back.length > 0 && front.length > 0, "the foot box is found on the rest mesh");
  const lowest = (s: ClipSample, vs: number[]) =>
    Math.min(...vs.map((v) => s.vertices[v * 3 + 1]!));
  let worst = -Infinity;
  for (const s of samples) {
    const p = footPhase(s.phase, clip.touchdown![f]!);
    if (p < 0.05 || p > clip.dutyFactor! - 0.05) continue;
    worst = Math.max(worst, lowest(s, back) - lowest(s, front));
  }
  return worst / L;
}

test("raised, dog-like heels on a plantigrade template are planted flat in stance", async () => {
  const r = pipeline({ raisedHeels: true }, quadrupedTemplate(), walkGait());
  // At rest the fixture's hind heel underside is 0.06 body lengths above its toe's.
  const rest = worstMeshHeel(
    r.mesh,
    r.skeleton,
    r.clip,
    [{ ...r.samples[0]!, phase: r.clip.touchdown![0]! + 0.3, vertices: r.mesh.facing }],
    "hind_l",
  );
  assert.ok(rest > 0.05, `rest heel ${rest}`);
  for (const foot of ["hind_l", "hind_r"]) {
    const heel = worstMeshHeel(r.mesh, r.skeleton, r.clip, r.samples, foot);
    assert.ok(
      Math.abs(heel) <= DEFAULT_RIG_QA.heelBodyLengths,
      `${foot}'s mesh heel is ${heel.toFixed(4)} body lengths above its toe in stance`,
    );
  }
  assert.equal(r.contact.passed, true, r.contact.reason);
  // The QA's figure is the deformed sole's, and agrees with the independent measure.
  const qa = /hind_l sole .*?heel (-?\d+\.\d+) m above toe \((-?\d+\.\d+) m at rest\)/.exec(
    r.contact.reason,
  );
  assert.ok(qa, r.contact.reason);
  assert.ok(Math.abs(Number(qa[2]) / r.skeleton.bodyLength - rest) < 0.01, r.contact.reason);
  const independent = worstMeshHeel(r.mesh, r.skeleton, r.clip, r.samples, "hind_l");
  assert.ok(Math.abs(Number(qa[1]) / r.skeleton.bodyLength - independent) < 0.01, r.contact.reason);
});

test("contact QA sees a mesh heel that stays raised while the joint line is level", () => {
  // The joints are posed level (ankle and toe at one height), but the fixture's heel rests raised
  // on the mesh: undoing the generator's sole levelling leaves the mesh heel up.
  const raised = pipeline({ raisedHeels: true }, quadrupedTemplate(), walkGait());
  const flat = pipeline({}, quadrupedTemplate(), walkGait());
  const r = pipeline({ raisedHeels: true }, quadrupedTemplate(), walkGait(), (clip, names) => {
    for (const name of ["ankle_l", "ankle_r"]) {
      const j = names.indexOf(name);
      clip.rotations.forEach((pose, k) => {
        // Swap the raised model's ankle pose for the flat model's, whose joint line is level.
        pose[j] = flat.clip.rotations[k]![j]!;
      });
    }
  });
  assert.ok(raised.contact.passed, raised.contact.reason);
  assert.equal(r.contact.passed, false, r.contact.reason);
  assert.match(r.contact.reason, /hind_l is plantigrade but its heel stays/);
});

test("contact QA fails a foot with too few stance frames to measure, saying why", () => {
  const r = pipeline({}, quadrupedTemplate(), walkGait(), undefined, 3);
  assert.equal(r.contact.passed, false);
  assert.match(r.contact.reason, /stance frames? to measure of 3 \(needs 2\): sample the clip/);
  // A stance no longer than the touchdown and lift-off margins: more samples would not help.
  const brief = pipeline({}, quadrupedTemplate(), { ...walkGait(), dutyFactor: 0.05 });
  assert.equal(brief.contact.passed, false);
  assert.match(
    brief.contact.reason,
    /down for 0\.050 of the cycle, no more than the 0\.06 skipped/,
  );
});

test("contact QA fails feet that float, sink or slide", () => {
  const floating = pipeline({}, quadrupedTemplate(), walkGait(), (clip) => {
    for (const t of clip.rootTranslation) t[1] += 0.05;
  });
  assert.equal(floating.contact.passed, false);
  assert.match(floating.contact.reason, /floats/);
  const sliding = pipeline({}, quadrupedTemplate(), walkGait(), (clip) => {
    clip.speedMps *= 1.5;
  });
  assert.equal(sliding.contact.passed, false);
  assert.match(sliding.contact.reason, /slides/);
});

test("contact QA fails a plantigrade foot whose heel stays raised in stance", () => {
  // The template's feet are plantigrade, but the clip keeps the hind ankles pitched toe-down.
  const r = pipeline({}, quadrupedTemplate(), walkGait(), (clip, names) => {
    for (const name of ["ankle_l", "ankle_r"]) {
      const j = names.indexOf(name);
      for (const pose of clip.rotations) pose[j] = quatMul(pose[j]!, rotX(0.5));
    }
  });
  assert.equal(r.contact.passed, false);
  assert.match(r.contact.reason, /hind_l is plantigrade but its heel stays/);
});

test("joint limits apply by gait phase: a wrist may curl in the swing, never fold in stance", () => {
  const curl = { ...walkGait(), swingCurlDeg: { fore: 50, hind: 15 } };
  const allowed = pipeline({}, quadrupedTemplate(), curl);
  assert.equal(allowed.limits.passed, true, allowed.limits.reason);

  const noCurl = quadrupedTemplate();
  for (const joint of noCurl.joints)
    if (/^wrist_/.test(joint.name)) joint.limits = { x: [-45, 45] };
  const refused = pipeline({}, noCurl, curl);
  assert.equal(refused.limits.passed, false);
  assert.match(refused.limits.reason, /wrist_[lr] in any phase/);

  const tight = quadrupedTemplate();
  for (const joint of tight.joints)
    if (/^wrist_/.test(joint.name)) joint.stanceLimits = { x: [-2, 2] };
  const folded = pipeline({}, tight, walkGait());
  assert.equal(folded.limits.passed, false);
  assert.match(folded.limits.reason, /wrist_[lr] in stance/);
});

test("skinning QA fails volume collapsing at a bent joint", () => {
  const r = pipeline({}, quadrupedTemplate(), walkGait(), (clip, names) => {
    const j = names.indexOf("knee_l");
    for (const pose of clip.rotations) pose[j] = quatMul(pose[j]!, rotX(2.6));
  });
  assert.equal(r.skinning.passed, false, r.skinning.reason);
  assert.match(r.skinning.reason, /volume collapses at knee_l/);
});

test("bone heat crosses a surface bridge but cannot diffuse between disconnected patches", () => {
  const skeleton = {
    names: ["left", "right", "end"],
    parent: [-1, 0, 1],
    rest: [
      [-1, 0, 0],
      [0, 0, 0],
      [1, 0, 0],
    ],
    bodyLength: 2,
    feet: [],
  } as unknown as Skeleton;
  const influence = (bridge: number[]) => {
    const mesh = {
      facing: new Float64Array([
        -1, 0.5, 0, -1, 0.5, 1, -0.5, 0.5, 0, 0.5, 0.5, 0, 1, 0.5, 1, 1, 0.5, 0,
      ]),
      primitives: [{ indices: Uint32Array.from([0, 1, 2, 3, 4, 5, ...bridge]), first: 0 }],
      count: 6,
    } as unknown as BakedMesh;
    const skin = skinWeights(skeleton, mesh);
    return [0, 1, 2, 3].reduce((w, k) => w + (skin.joints[k] === 1 ? skin.weights[k]! : 0), 0);
  };
  assert.equal(influence([]), 0);
  assert.ok(influence([1, 3, 2, 1, 4, 3]) > 0);
});

test("a joint enters or leaves a vertex's four weights at zero, so dense skin has no seam", () => {
  // Five bones side by side, and a strip of skin above them sampled every 0.01 across them, so
  // which joints are a vertex's four largest changes many times along it.
  const xs = [-2, -1, 0, 1, 2];
  const skeleton = {
    names: ["root", ...xs.flatMap((_, i) => [`a${i}`, `b${i}`])],
    parent: [-1, ...xs.flatMap((_, i) => [0, 1 + 2 * i])],
    rest: [
      [0, 0, -3],
      ...xs.flatMap((x) => [
        [x, 0, 0],
        [x, 0, 1],
      ]),
    ],
    bodyLength: 6,
    feet: [],
  } as unknown as Skeleton;
  const n = 601;
  const facing = new Float64Array(n * 6);
  const indices: number[] = [];
  for (let k = 0; k < n; k++) {
    const x = -3 + (6 * k) / (n - 1);
    facing.set([x, 1.5, 0.4, x, 1.5, 0.6], k * 6);
    if (k + 1 < n) indices.push(2 * k, 2 * k + 1, 2 * k + 2, 2 * k + 1, 2 * k + 3, 2 * k + 2);
  }
  const mesh = {
    primitives: [{ positions: facing, indices: Uint32Array.from(indices), first: 0 }],
    facing,
    count: 2 * n,
    yaw: 0,
  } as unknown as BakedMesh;
  const skin = skinWeights(skeleton, mesh);
  const weight = (v: number, j: number) =>
    [0, 1, 2, 3].reduce(
      (w, k) => w + (skin.joints[v * 4 + k] === j ? skin.weights[v * 4 + k]! : 0),
      0,
    );
  let jump = 0;
  for (let v = 0; v + 2 < mesh.count; v += 2) {
    for (let j = 0; j < skeleton.names.length; j++) {
      jump = Math.max(jump, Math.abs(weight(v, j) - weight(v + 2, j)));
    }
  }
  assert.ok(jump < 0.02, `a joint's weight jumps ${jump.toFixed(3)} between neighbouring vertices`);
});

test("stretch QA fails skin torn away anywhere, such as from the rump, naming region and frame", () => {
  const r = pipeline({}, quadrupedTemplate(), walkGait());
  assert.equal(r.stretch.passed, true, r.stretch.reason);
  assert.match(r.skinning.reason, /stretch elsewhere is stretch-walk's/);
  // On one frame the rump (the pelvis's skin) is dragged back and down, a fifth of a body length.
  const pelvis = r.skeleton.names.indexOf("pelvis");
  const drag = 0.2 * r.skeleton.bodyLength;
  const torn = r.samples.map((s, k) => {
    if (k !== 5) return s;
    const vertices = Float64Array.from(s.vertices);
    for (let v = 0; v < r.mesh.count; v++) {
      if (dominantJoint(r.skin, v) !== pelvis) continue;
      vertices[v * 3 + 1]! -= drag;
      vertices[v * 3 + 2]! -= drag;
    }
    return { ...s, vertices };
  });
  const t = stretchCheck("walk", torn, r.skeleton, r.mesh, r.skin, DEFAULT_RIG_QA);
  assert.equal(t.passed, false, t.reason);
  const at = r.samples[5]!.timeS.toFixed(2);
  assert.match(t.reason, new RegExp(`^skin tears: (.*, )?pelvis [\\d.]+x at ${at} s`));
});

test("a declared reference that yields no frames is a failing reason, not a silent skip", async () => {
  for (const [reference, why] of [
    ["no-such-reference-dir", /cannot be read \(ENOENT\)/],
    ["src/model3d/rig", /holds no PNG or JPEG frame/],
  ] as const) {
    const rig = loaded(quadrupedTemplate(), { ...walkGait(), reference });
    const r = await rigCharacter({ source: model(), yaw: 0, rig, families: ["walk"], sizePx: 16 });
    const check = checksOf(r.reasons)["reference-walk"];
    assert.equal(check?.passed, false, reference);
    assert.match(check!.reason, why);
    assert.match(check!.reason, /walk-vs-reference\.png could not be made/);
    assert.ok(!r.artifacts.some((a) => a.name === "walk-vs-reference.png"));
  }
});

test("families without a gait profile are reported missing, not faked", async () => {
  const rig = loaded(quadrupedTemplate(), walkGait());
  const r = await rigCharacter({
    source: model(),
    yaw: 0,
    rig,
    families: ["walk", "eat"],
    sizePx: 32,
  });
  assert.deepEqual(
    r.clips.map((c) => c.family),
    ["walk"],
  );
  assert.deepEqual(
    r.missing.map((m) => m.family),
    ["eat"],
  );
});

test("a model facing +x is rigged in its own facing frame", async () => {
  const glb = parseGlb(syntheticQuadruped({ facing: "+x" }));
  normalize(glb, { sourceForward: "+x", forward: "+x" });
  const rig = loaded(quadrupedTemplate(), walkGait());
  const r = await rigCharacter({
    source: glb,
    yaw: Math.PI / 2,
    rig,
    families: ["walk"],
    sizePx: 32,
  });
  const checks = checksOf(r.reasons);
  for (const check of ["contact-walk", "joint-limits-walk", "skinning-walk"]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  assert.ok(Math.abs(r.fit.bodyLengthM - 1) < 0.05, `body length ${r.fit.bodyLengthM}`);
});
