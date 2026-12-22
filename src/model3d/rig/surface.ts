import type { BakedMesh, Skeleton, SkinWeights } from "./fit.ts";
import { add, cross, dot, length, scale, sub } from "./math.ts";
import type { V3 } from "./math.ts";

const vertex = (mesh: BakedMesh, v: number): V3 => [
  mesh.facing[v * 3]!,
  mesh.facing[v * 3 + 1]!,
  mesh.facing[v * 3 + 2]!,
];

/** Bones as segments, each owned by the joint at its start (leaf joints own no segment). */
export function bones(skeleton: Skeleton): Array<{ joint: number; a: V3; b: V3 }> {
  const out: Array<{ joint: number; a: V3; b: V3 }> = [];
  skeleton.parent.forEach((p, c) => {
    if (p >= 0) out.push({ joint: p, a: skeleton.rest[p]!, b: skeleton.rest[c]! });
  });
  return out;
}

function segmentDistance(p: V3, a: V3, b: V3): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  return length(sub(p, add(a, scale(ab, t))));
}

// Bound the heat solve even on very fine or poorly shaped triangles.
const HEAT_ROUNDS = 80;
// After reducing to four influences, relax the resulting seams with the same solver.
// 24 projected rounds bring the dense quadruped's back within the stretch limit.
const SPARSE_ROUNDS = 24;
// Carry part of the previous step to spread heat farther on fine meshes
// within that bound. Below one, momentum decays between updates.
const MOMENTUM = 0.85;

/** A plantigrade foot's bone reaches this share of its length behind the ankle, to the heel. */
const HEEL_SHARE = 0.6;

export function skinWeights(skeleton: Skeleton, mesh: BakedMesh): SkinWeights {
  const J = skeleton.names.length;
  // The heel lies behind a plantigrade ankle and moves with the foot, not the shin, so the foot's
  // bone starts behind the ankle.
  const heels = new Set(skeleton.feet.filter((f) => f.plantigrade).map((f) => f.chain[2]));
  const segments = bones(skeleton).map((s) =>
    heels.has(s.joint) ? { ...s, a: sub(s.a, scale(sub(s.b, s.a), HEEL_SHARE)) } : s,
  );
  // Weld by position so seams (split UVs, separate primitives) smooth together.
  const key = (v: number) =>
    [0, 1, 2]
      .map((c) => Math.round(mesh.facing[v * 3 + c]! / (skeleton.bodyLength * 1e-5)))
      .join(",");
  const representatives: number[] = [];
  const weldId = new Int32Array(mesh.count);
  const ids = new Map<string, number>();
  for (let v = 0; v < mesh.count; v++) {
    const k = key(v);
    let id = ids.get(k);
    if (id === undefined) {
      id = ids.size;
      ids.set(k, id);
      representatives.push(v);
    }
    weldId[v] = id;
  }
  // Each edge weighs the cotangent of the angle facing it in each of its triangles (none when
  // obtuse), so the diagonal splitting a flat rectangle, facing right angles, weighs nothing: the
  // smoothing follows the surface, not which way its quads were split, so a mirrored body skins
  // mirrored.
  const neighbours: Array<Map<number, number>> = Array.from({ length: ids.size }, () => new Map());
  const area = new Float64Array(ids.size);
  for (const prim of mesh.primitives) {
    for (let t = 0; t + 2 < prim.indices.length; t += 3) {
      const corners = [0, 1, 2].map((k) => prim.first + prim.indices[t + k]!);
      for (let k = 0; k < 3; k++) {
        const [a, b, c] = [corners[k]!, corners[(k + 1) % 3]!, corners[(k + 2) % 3]!];
        const [ia, ib] = [weldId[a]!, weldId[b]!];
        if (ia === ib) continue;
        const u = sub(vertex(mesh, a), vertex(mesh, c));
        const w = sub(vertex(mesh, b), vertex(mesh, c));
        const sin = length(cross(u, w));
        const cot = sin > 0 ? Math.max(0, dot(u, w) / sin) : 0;
        // Use the cotangent dual area so the diagonal of a rectangular quad
        // contributes nothing to source strength either.
        const edge = sub(u, w);
        if (dot(u, w) < 0 || dot(edge, u) < 0 || dot(edge, w) > 0) {
          // The circumcentre falls outside an obtuse triangle. Assign half
          // its area to the obtuse vertex and a quarter to each other one.
          area[ia]! += sin / (dot(edge, u) < 0 ? 4 : 8);
        } else {
          const share = (cot * dot(edge, edge)) / 8;
          area[ia]! += share;
          area[ib]! += share;
        }
        neighbours[ia]!.set(ib, (neighbours[ia]!.get(ib) ?? 0) + cot);
        neighbours[ib]!.set(ia, (neighbours[ib]!.get(ia) ?? 0) + cot);
      }
    }
  }

  // Screened cotangent Laplacian: the closest bones supply heat, the mesh conducts
  // it. Share the source smoothly across near ties, including at branching joints.
  const source = new Float64Array(ids.size * J);
  const anchor = new Float64Array(ids.size);
  const distances = new Float64Array(J);
  for (const [id, v] of representatives.entries()) {
    const p = vertex(mesh, v);
    distances.fill(Infinity);
    let nearest = Infinity;
    for (const s of segments) {
      const distance = segmentDistance(p, s.a, s.b);
      distances[s.joint] = Math.min(distances[s.joint]!, distance);
      nearest = Math.min(nearest, distance);
    }
    if (!Number.isFinite(nearest)) continue;
    // The 1.7% soft floor balances girth on a normal walk against collapse
    // at an extreme bend on the synthetic legs. It also keeps
    // a joint touching the skin from anchoring a single vertex rigidly.
    const depth = Math.hypot(nearest, skeleton.bodyLength * 0.017);
    // A narrow transition (20% of depth) blends near ties while excluding distant bones.
    let total = 0;
    for (let j = 0; j < J; j++) {
      const share = Math.max(0, 1 - (distances[j]! - nearest) / (0.2 * depth));
      source[id * J + j] = share * share;
      total += share * share;
    }
    for (let j = 0; j < J; j++) source[id * J + j]! /= total || 1;
    // Our edge weights store the full cotangent sum, twice the Laplacian coefficient.
    anchor[id] = (2 * area[id]!) / (depth * depth);
  }
  const diagonal = anchor.slice();
  for (const [id, around] of neighbours.entries()) {
    for (const cot of around.values()) diagonal[id]! += cot;
  }
  let welded = source.slice();
  let previous = source.slice();
  const heat = new Float64Array(J);
  const top: Array<[number, number]> = [];
  function project(values: Float64Array, row: number) {
    top.length = 0;
    for (let j = 0; j < J; j++) {
      const w = values[row + j]!;
      if (w <= 0) continue;
      top.push([j, w]);
    }
    top.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    // Each of the four less the fifth, so a joint enters or leaves the four at zero weight. Kept
    // whole, a joint dropped at one vertex and kept at its neighbour opens a seam the skin tears
    // along when the two joints move apart, and the finer the mesh, the worse the tear.
    const fifth = top[4]?.[1] ?? 0;
    const kept = top
      .slice(0, 4)
      .map(([j, w]): [number, number] => [j, w - fifth])
      .filter(([, w]) => w > 0);
    const total = kept.reduce((s, [, w]) => s + w, 0) || 1;
    values.fill(0, row, row + J);
    for (const [j, w] of kept) values[row + j] = w / total;
    if (!kept.length) values[row + (top[0]?.[0] ?? 0)] = 1;
  }
  for (let round = 0; round < HEAT_ROUNDS + SPARSE_ROUNDS; round++) {
    // Restart momentum at the sparse solution. Project every subsequent step so
    // the neighbours smooth the actual four weights that will move the skin.
    if (round === HEAT_ROUNDS) {
      for (let id = 0; id < ids.size; id++) project(welded, id * J);
      previous.set(welded);
    }
    for (let id = 0; id < ids.size; id++) {
      const row = id * J;
      const sum = diagonal[id]!;
      if (!sum) continue;
      for (let j = 0; j < J; j++) heat[j] = anchor[id]! * source[row + j]!;
      for (const [n, cot] of neighbours[id]!) {
        for (let j = 0; j < J; j++) heat[j]! += cot * welded[n * J + j]!;
      }
      for (let j = 0; j < J; j++) {
        const current = welded[row + j]!;
        const step = current - previous[row + j]!;
        previous[row + j] = (current + heat[j]! / sum) / 2 + MOMENTUM * step;
      }
      if (round >= HEAT_ROUNDS) project(previous, row);
    }
    [welded, previous] = [previous, welded];
  }

  const joints = new Uint16Array(mesh.count * 4);
  const weights = new Float32Array(mesh.count * 4);
  for (let v = 0; v < mesh.count; v++) {
    const row = weldId[v]! * J;
    let k = v * 4;
    for (let j = 0; j < J; j++) {
      const w = welded[row + j]!;
      if (w <= 0) continue;
      joints[k] = j;
      weights[k++] = w;
    }
  }
  return { joints, weights };
}
