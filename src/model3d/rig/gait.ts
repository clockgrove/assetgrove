/**
 * Generated locomotion: a looping, in-place clip on the fitted skeleton from a gait profile. The
 * body carries the profile's back arch, hip height, head and tail; each leg is solved by two-bone
 * inverse kinematics so its foot is planted on the ground line through its stance (flat, for a
 * plantigrade foot) and swings forward, curling, through the rest. Deterministic: no randomness and
 * no provider call.
 */
import { poseSkeleton } from "./fit.ts";
import type { BakedMesh, Skeleton, SkinWeights } from "./fit.ts";
import { bendNormal, soleEnds, topological } from "./fit.ts";
import {
  QUAT_IDENTITY,
  add,
  cross,
  dot,
  frameRotation,
  length,
  normalize,
  quatConj,
  quatMul,
  rad,
  rotX,
  rotY,
  rotate,
  sameHemisphere,
  scale,
  sub,
} from "./math.ts";
import type { Quat, V3 } from "./math.ts";
import type { GaitProfile } from "./template.ts";

export const FRAMES_PER_SECOND = 30;
const MIN_FRAMES = 24;

export interface GeneratedClip {
  family: string;
  durationS: number;
  loop: boolean;
  /** The ground speed that keeps stance feet planted, metres per second. */
  speedMps: number;
  /** Key times, seconds; the last equals durationS. */
  times: number[];
  /** Per key, every joint's local rotation. */
  rotations: Quat[][];
  /** Per key, the root joint's local translation. */
  rootTranslation: V3[];
  /** Per foot (template order), the spans of the clip it is down: planted, bearing weight. */
  contacts: ContactSpan[][];
  /** Gaits: per foot (template order), the phase at which it touches down, as a fraction of the cycle. */
  touchdown?: number[];
  /** Gaits: the fraction of the cycle each foot is on the ground. */
  dutyFactor?: number;
  /**
   * One-shot motions: the pose the clip must start and end on (its idle's first pose, or the
   * neutral stance), as every joint's local rotation and the root joint's translation.
   */
  ends?: { from: string; rotations: Quat[]; rootTranslation: V3 };
}

/** Part of a clip a foot is down: from phase `start` (0..1) for `length` of the clip (at most 1). */
export interface ContactSpan {
  start: number;
  length: number;
}

/** Where a phase falls in a contact span: its phase since the span began, and whether it is in it. */
export function inSpan(phase: number, span: ContactSpan): { p: number; inside: boolean } {
  const p = footPhase(phase, span.start);
  return { p, inside: p < span.length };
}

/** A foot's phase from touchdown, 0..1: stance is [0, dutyFactor). */
export function footPhase(cyclePhase: number, touchdown: number): number {
  const p = (cyclePhase - touchdown) % 1;
  return p < 0 ? p + 1 : p;
}

export interface Fk {
  rotation: Quat[];
  position: V3[];
}

/** World rotations and positions (facing frame) from local rotations and the root's offset. */
export function forwardKinematics(skeleton: Skeleton, local: Quat[], rootOffset: V3): Fk {
  const rotation: Quat[] = [];
  const position: V3[] = [];
  for (const j of topological(skeleton.parent)) {
    const p = skeleton.parent[j]!;
    if (p < 0) {
      rotation[j] = local[j]!;
      position[j] = add(skeleton.rest[j]!, rootOffset);
    } else {
      rotation[j] = quatMul(rotation[p]!, local[j]!);
      position[j] = add(
        position[p]!,
        rotate(rotation[p]!, sub(skeleton.rest[j]!, skeleton.rest[p]!)),
      );
    }
  }
  return { rotation, position };
}

function byRole(skeleton: Skeleton, role: string): number[] {
  return skeleton.template.joints.flatMap((j, i) => (j.role === role ? [i] : []));
}

/**
 * Generates one clip. `soleVertices` are each foot's sole vertices (indices into the baked mesh),
 * so the foot is lowered until its sole, not its joint, meets the ground.
 */
export function generateGait(
  family: string,
  gait: GaitProfile,
  bind: Skeleton,
  mesh: BakedMesh,
  soleVertices: number[][],
  /** The mesh's skin: when given, each foot is planted by its skinned sole, not a rigid one. */
  skin?: SkinWeights,
): GeneratedClip {
  const skeleton = poseSkeleton(bind);
  const L = skeleton.bodyLength;
  const stride = gait.strideBodyLengths * L;
  const speed = gait.speedBodyLengthsPerSecond * L;
  const durationS = stride / speed;
  const frames = Math.max(MIN_FRAMES, Math.round(durationS * FRAMES_PER_SECOND));
  const duty = gait.dutyFactor;
  const lift = gait.stepHeightBodyLengths * L;
  const sweep = stride * duty;

  const order = new Map(gait.footfall.map((name, i) => [name, i / gait.footfall.length]));
  const touchdown = skeleton.feet.map((f) => order.get(f.name) ?? 0);
  const hindLead = skeleton.feet.findIndex((f) => f.pair === "hind");
  const swayPhase = hindLead >= 0 ? touchdown[hindLead]! : 0;

  const root = skeleton.parent.indexOf(-1);
  const spine = byRole(skeleton, "spine");
  const head = [...byRole(skeleton, "neck"), ...byRole(skeleton, "head")];
  const tail = byRole(skeleton, "tail");
  const hipSway = gait.hipSwayDeg ?? gait.tailSwayDeg / 3;

  // Per foot: rest geometry and the sole relative to the ankle.
  const feet = legGeometry(skeleton, mesh, soleVertices).map((leg) => ({
    ...leg,
    curl: rad(
      leg.foot.pair === "fore" ? (gait.swingCurlDeg?.fore ?? 0) : (gait.swingCurlDeg?.hind ?? 0),
    ),
  }));

  // The body's pose apart from the gait's oscillation: arch, head, tail, and the root's height
  // offset and extra pitch that let every leg reach the ground with its foot planted.
  const bodyPose = (sway: number, pitchExtra: number): Quat[] => {
    const local: Quat[] = skeleton.names.map(() => QUAT_IDENTITY);
    const rootPitch = rad(-gait.backArchDeg / 2) + pitchExtra;
    local[root] = quatMul(rotY(rad(hipSway * sway)), rotX(rootPitch));
    for (const j of spine) {
      local[j] = quatMul(
        rotX(rad(gait.backArchDeg / spine.length)),
        rotY(rad((-hipSway * sway) / spine.length)),
      );
    }
    for (const j of head) local[j] = rotX(rad(gait.headPitchDeg / head.length));
    tail.forEach((j, i) => {
      // The first tail joint undoes the root's pitch, so tail carriage is measured from level.
      const level = i === 0 ? -rootPitch : 0;
      local[j] = quatMul(
        rotY(rad((gait.tailSwayDeg * sway) / tail.length)),
        rotX(rad(gait.tailPitchDeg / tail.length) + level),
      );
    });
    return local;
  };
  const { rootY, pitchExtra } = stance(skeleton, feet, sweep, gait.hipHeightRatio, bodyPose);

  const times: number[] = [];
  const rotations: Quat[][] = [];
  const rootTranslation: V3[] = [];
  for (let k = 0; k <= frames; k++) {
    const phase = (k % frames) / frames;
    times.push((k / frames) * durationS);
    const sway = Math.sin(2 * Math.PI * (phase - swayPhase));
    const local = bodyPose(sway, pitchExtra);
    const bob = -0.15 * lift * Math.cos(4 * Math.PI * (phase - swayPhase));
    const offset: V3 = [0, rootY + bob, 0];
    const body = forwardKinematics(skeleton, local, offset);

    const targets = feet.map((leg, f) => {
      const p = footPhase(phase, touchdown[f]!);
      let dz: number;
      let up = 0;
      let curl = 0;
      if (p < duty) {
        dz = sweep / 2 - sweep * (p / duty);
      } else {
        const s = (p - duty) / (1 - duty);
        dz = -sweep / 2 + sweep * (s - Math.sin(2 * Math.PI * s) / (2 * Math.PI));
        up = lift * Math.sin(Math.PI * s);
        curl = leg.curl * Math.sin(Math.PI * s);
      }
      const footWorld = quatMul(rotX(curl), leg.base);
      const target: V3 = [
        leg.restAnkle[0],
        up - lowestSole(leg.sole, footWorld),
        leg.restAnkle[2] + dz,
      ];
      return { footWorld, target, up, stance: p < duty };
    });
    plantLegs(skeleton, mesh, feet, targets, soleVertices, local, offset, body, skin);

    const previous = rotations.at(-1);
    rotations.push(local.map((q, j) => sameHemisphere(previous?.[j], q)));
    rootTranslation.push(
      add(
        add(skeleton.rest[root]!, offset),
        rotate(local[root]!, sub(bind.rest[root]!, skeleton.rest[root]!)),
      ),
    );
  }
  // The last key is the first pose (phase 1 = phase 0); keep its sign so the loop closes exactly.
  rotations[frames] = rotations[0]!.map((q) => [...q] as Quat);

  return {
    family,
    durationS,
    loop: gait.loop ?? true,
    speedMps: speed,
    times,
    rotations,
    rootTranslation,
    contacts: touchdown.map((start) => [{ start, length: duty }]),
    touchdown,
    dutyFactor: duty,
  };
}

/** A leg's rest geometry, as the gait and motions solve it. */
export interface Leg {
  foot: Skeleton["feet"][number];
  u: number;
  l: number;
  a: number;
  upper: number;
  lower: number;
  /** The foot's world rotation that stands it flat (plantigrade) at rest. */
  base: Quat;
  bend: ReturnType<typeof bendNormal>;
  /** The sole's vertices relative to the ankle at rest. */
  sole: V3[];
  /** The underside's heel and toe ends, and the distance between them, when measurable. */
  ends?: { heel: number[]; toe: number[]; span: number };
  restAnkle: V3;
}

/** Each template foot's rest geometry: its chain, bone lengths, flat-foot rotation and sole. */
export function legGeometry(skeleton: Skeleton, mesh: BakedMesh, soleVertices: number[][]): Leg[] {
  const ends = soleEnds(skeleton, mesh, soleVertices);
  return skeleton.feet.map((foot, f) => {
    const [u, l, a, t] = foot.chain;
    const P = skeleton.rest;
    // Plantigrade feet stand flat: the underside of the mesh's foot, heel end to toe end, turned
    // level about the lateral axis, so a heel that rests raised goes down with the toe. Without a
    // measurable underside, the ankle-to-toe line is levelled instead.
    const line = soleLine(mesh, ends[f]!);
    const toeDir = line ?? sub(P[t]!, P[a]!);
    const pitch =
      foot.plantigrade && toeDir[2] > 1e-9 ? Math.atan2(toeDir[1], Math.hypot(toeDir[2])) : 0;
    const base = foot.plantigrade ? rotX(pitch) : QUAT_IDENTITY;
    const fallbackKnee: V3 = foot.pair === "hind" ? [0, 0, 1] : [0, 0, -1];
    const bend = bendNormal(skeleton, foot.chain, fallbackKnee);
    const sole = soleVertices[f]!.map(
      (v) =>
        sub([mesh.facing[v * 3]!, mesh.facing[v * 3 + 1]!, mesh.facing[v * 3 + 2]!], P[a]!) as V3,
    );
    return {
      foot,
      u,
      l,
      a,
      upper: length(sub(P[l]!, P[u]!)),
      lower: length(sub(P[a]!, P[l]!)),
      base,
      bend,
      sole: sole.length > 0 ? sole : [sub(P[t]!, P[a]!)],
      ...(foot.plantigrade && line && { ends: { ...ends[f]!, span: length(line) } }),
      restAnkle: P[a]!,
    };
  });
}

/** Where one foot goes on a frame: its world rotation, its ankle target, its lift, and whether it is down. */
export interface FootTarget {
  footWorld: Quat;
  target: V3;
  up: number;
  stance: boolean;
}

/**
 * Solves every leg onto its target by two-bone inverse kinematics from the posed hip (or
 * shoulder), writing the leg's local rotations into `local`. With a skin, each ankle target is then
 * corrected until the skinned sole meets the ground line (or the foot's lift), and a plantigrade
 * stance foot is turned until its skinned heel end is level with its toe end.
 */
export function plantLegs(
  skeleton: Skeleton,
  mesh: BakedMesh,
  legs: Leg[],
  targets: FootTarget[],
  soleVertices: number[][],
  local: Quat[],
  offset: V3,
  body: Fk,
  skin?: SkinWeights,
): void {
  const L = skeleton.bodyLength;
  const solve = (leg: Leg, footWorld: Quat, target: V3) => {
    const hip = body.position[leg.u]!;
    const parentRotation = body.rotation[skeleton.parent[leg.u]!] ?? QUAT_IDENTITY;
    const toTarget = sub(target, hip);
    const reach = leg.upper + leg.lower;
    const span = Math.min(
      Math.max(length(toTarget), Math.abs(leg.upper - leg.lower) + 1e-6 * reach),
      reach * (1 - 1e-6),
    );
    const along = normalize(toTarget);
    const kneeWant = rotate(parentRotation, leg.bend.knee);
    let knee = normalize(sub(kneeWant, scale(along, dot(kneeWant, along))));
    if (length(knee) < 1e-9) knee = normalize(cross(along, [1, 0, 0]));
    const a = (leg.upper * leg.upper - leg.lower * leg.lower + span * span) / (2 * span);
    const h = Math.sqrt(Math.max(leg.upper * leg.upper - a * a, 0));
    const kneePos = add(hip, add(scale(along, a), scale(knee, h)));
    const anklePos = add(hip, scale(along, span));
    const normal = normalize(cross(knee, along));
    const P = skeleton.rest;
    const upperWorld = frameRotation(
      normalize(sub(P[leg.l]!, P[leg.u]!)),
      leg.bend.normal,
      normalize(sub(kneePos, hip)),
      normal,
    );
    const lowerWorld = frameRotation(
      normalize(sub(P[leg.a]!, P[leg.l]!)),
      leg.bend.normal,
      normalize(sub(anklePos, kneePos)),
      normal,
    );
    local[leg.u] = quatMul(quatConj(parentRotation), upperWorld);
    local[leg.l] = quatMul(quatConj(upperWorld), lowerWorld);
    local[leg.a] = quatMul(quatConj(lowerWorld), footWorld);
  };
  legs.forEach((leg, f) => solve(leg, targets[f]!.footWorld, targets[f]!.target));
  if (!skin) return;
  // The sole is skinned, not rigid: a foot's vertices are carried partly by the shin, so the
  // posed sole is measured as skinned and each ankle target corrected until it meets the
  // ground line (or the swing's height), so the stance foot neither sinks nor floats.
  for (let round = 0; round < SOLE_ROUNDS; round++) {
    const fk = forwardKinematics(skeleton, local, offset);
    let worst = 0;
    legs.forEach((leg, f) => {
      const planted = targets[f]!;
      const { target, up } = planted;
      // A plantigrade stance foot is also turned until its skinned heel end is level with its
      // toe end, so a heel the shin carries partly does not lift as the shin swings back.
      let tilt = 0;
      if (leg.ends && planted.stance) {
        const heel = skinnedLowest(skeleton, mesh, skin, leg.ends.heel, fk);
        const toe = skinnedLowest(skeleton, mesh, skin, leg.ends.toe, fk);
        if (Math.abs(heel - toe) > 1e-6 * L) tilt = -Math.atan2(heel - toe, leg.ends.span);
        // A turn about +x lowers the toe, so a heel above the toe needs a negative one.
        planted.footWorld = quatMul(rotX(tilt), planted.footWorld);
        worst = Math.max(worst, Math.abs(heel - toe));
      }
      const error = skinnedLowest(skeleton, mesh, skin, soleVertices[f]!, fk) - up;
      worst = Math.max(worst, Math.abs(error));
      if (Math.abs(error) <= 1e-6 * L && tilt === 0) return;
      target[1] -= error;
      solve(leg, planted.footWorld, target);
    });
    if (worst <= 1e-6 * L) break;
  }
}

/**
 * The underside's direction at rest, from the heel end's lowest vertex to the toe end's lowest
 * vertex; undefined when either end has no vertex.
 */
function soleLine(mesh: BakedMesh, ends: { heel: number[]; toe: number[] }): V3 | undefined {
  const lowest = (vertices: number[]): V3 | undefined => {
    let best: number | undefined;
    for (const v of vertices) {
      if (best === undefined || mesh.facing[v * 3 + 1]! < mesh.facing[best * 3 + 1]!) best = v;
    }
    return best === undefined
      ? undefined
      : [mesh.facing[best * 3]!, mesh.facing[best * 3 + 1]!, mesh.facing[best * 3 + 2]!];
  };
  const heel = lowest(ends.heel);
  const toe = lowest(ends.toe);
  return heel && toe ? sub(toe, heel) : undefined;
}

/** Rounds of correcting each ankle target by its skinned sole's height. */
const SOLE_ROUNDS = 8;

/** The lowest of a foot's sole vertices, skinned on the posed skeleton (rest rotations are identity). */
function skinnedLowest(
  skeleton: Skeleton,
  mesh: BakedMesh,
  skin: SkinWeights,
  sole: number[],
  fk: Fk,
): number {
  let lowest = Infinity;
  for (const v of sole) {
    const rest: V3 = [mesh.facing[v * 3]!, mesh.facing[v * 3 + 1]!, mesh.facing[v * 3 + 2]!];
    let y = 0;
    for (let k = 0; k < 4; k++) {
      const w = skin.weights[v * 4 + k]!;
      if (w === 0) continue;
      const j = skin.joints[v * 4 + k]!;
      y += w * (fk.position[j]![1] + rotate(fk.rotation[j]!, sub(rest, skeleton.rest[j]!))[1]);
    }
    lowest = Math.min(lowest, y);
  }
  return sole.length > 0 ? lowest : Infinity;
}

export function lowestSole(sole: V3[], footWorld: Quat): number {
  let lowest = Infinity;
  for (const o of sole) lowest = Math.min(lowest, rotate(footWorld, o)[1]);
  return lowest;
}

/** How far a leg may straighten at the ends of its stance, as a fraction of its length. */
export const MAX_EXTENSION = 0.97;

interface LegGeometry {
  foot: { pair: "fore" | "hind" };
  u: number;
  upper: number;
  lower: number;
  base: Quat;
  sole: V3[];
  restAnkle: V3;
}

/**
 * The root's height offset and extra pitch for the walk: each leg pair's upper joints stand as high
 * as the legs reach at the ends of the stance with the foot planted (flat, when plantigrade), then
 * the hips and shoulders are set to the profile's hip-to-shoulder ratio without overreaching either
 * pair, and the root is raised and pitched until the body meets those heights.
 */
function stance(
  skeleton: Skeleton,
  legs: LegGeometry[],
  sweep: number,
  hipHeightRatio: number,
  bodyPose: (sway: number, pitchExtra: number) => Quat[],
): { rootY: number; pitchExtra: number } {
  const P = skeleton.rest;
  const standing = (pair: "fore" | "hind") => {
    const heights = legs
      .filter((leg) => leg.foot.pair === pair)
      .map((leg) => {
        const ankleY = -lowestSole(leg.sole, leg.base);
        const dx = P[leg.u]![0] - leg.restAnkle[0];
        const dz = Math.abs(P[leg.u]![2] - leg.restAnkle[2]) + sweep / 2;
        const span = MAX_EXTENSION * (leg.upper + leg.lower);
        return ankleY + Math.sqrt(Math.max(span * span - dx * dx - dz * dz, 0));
      });
    // The shortest leg of the pair sets its height, so every foot of the pair can reach the ground.
    return heights.length ? Math.min(...heights) : undefined;
  };
  const upperOf = (pair: "fore" | "hind") =>
    legs.filter((l) => l.foot.pair === pair).map((l) => l.u);
  const hindStand = standing("hind");
  const foreStand = standing("fore");
  const hind = upperOf("hind");
  const fore = upperOf("fore");
  const mean = (fk: Fk, joints: number[], c: number) =>
    joints.reduce((s, j) => s + fk.position[j]![c]!, 0) / joints.length;

  let rootY = 0;
  let pitchExtra = 0;
  if (hindStand === undefined || foreStand === undefined) {
    // One pair of legs (or none): lower or raise the root until that pair stands.
    const stand = hindStand ?? foreStand;
    const pair = hindStand !== undefined ? hind : fore;
    if (stand === undefined || pair.length === 0) return { rootY, pitchExtra };
    for (let i = 0; i < 20; i++) {
      rootY += stand - mean(forwardKinematics(skeleton, bodyPose(0, 0), [0, rootY, 0]), pair, 1);
    }
    return { rootY, pitchExtra };
  }
  const hindTarget = Math.min(hindStand, foreStand * hipHeightRatio);
  const foreTarget = hindTarget / hipHeightRatio;
  for (let i = 0; i < 40; i++) {
    const fk = forwardKinematics(skeleton, bodyPose(0, pitchExtra), [0, rootY, 0]);
    const eh = hindTarget - mean(fk, hind, 1);
    const ef = foreTarget - mean(fk, fore, 1);
    const run = mean(fk, fore, 2) - mean(fk, hind, 2);
    rootY += eh;
    // A positive pitch about +x lowers the front.
    if (Math.abs(run) > 1e-9) pitchExtra -= Math.atan((ef - eh) / run);
    if (Math.abs(eh) + Math.abs(ef) < 1e-7 * skeleton.bodyLength) break;
  }
  return { rootY, pitchExtra };
}
