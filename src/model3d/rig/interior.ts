import type { BakedMesh } from "./fit.ts";
import { add, cross, dot, normalize, scale, sub } from "./math.ts";
import type { V3 } from "./math.ts";

/** Intersect a line through a joint with the facing mesh. Count oriented crossings so the
 * overlap of two closed parts, such as a leg and the torso, is still inside. */
export function interiorFit(mesh: BakedMesh, bodyLength: number) {
  const points = Array.from(
    { length: mesh.count },
    (_, i): V3 => [mesh.facing[3 * i]!, mesh.facing[3 * i + 1]!, mesh.facing[3 * i + 2]!],
  );
  const faces: Array<{ a: V3; u: V3; v: V3; normal: V3 }> = [];
  for (const { indices, first } of mesh.primitives) {
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const a = points[first + indices[t]!]!;
      const u = sub(points[first + indices[t + 1]!]!, a);
      const v = sub(points[first + indices[t + 2]!]!, a);
      const normal = cross(u, v);
      if (dot(normal, normal) > 0) faces.push({ a, u, v, normal });
    }
  }
  const tolerance = bodyLength * 1e-8;
  function offset(p: V3, direction: V3): number | undefined {
    const hits: Array<{ at: number; sign: number }> = [];
    for (const { a, u, v, normal } of faces) {
      const det = dot(normal, direction);
      if (!det) continue;
      const delta = sub(p, a);
      const q = cross(delta, direction);
      const s = -dot(q, v) / det;
      if (s < 0 || s > 1) continue;
      const t = dot(q, u) / det;
      if (t < 0 || s + t > 1) continue;
      hits.push({ at: -dot(normal, delta) / det, sign: Math.sign(det) });
    }
    hits.sort((a, b) => a.at - b.at);
    let winding = 0;
    let start = 0;
    let best = Infinity;
    for (let i = 0; i < hits.length; ) {
      const { at, sign } = hits[i++]!;
      // Adjacent faces sharing an edge or vertex describe one crossing.
      // Opposite signs at the same point indicate a grazing contact.
      let grazing = false;
      while (i < hits.length && hits[i]!.at - at <= tolerance) {
        if (hits[i++]!.sign !== sign) grazing = true;
      }
      if (grazing) continue;
      if (!winding) start = at;
      winding += sign;
      if (winding || at - start <= tolerance) continue;
      if (start < -tolerance && at > tolerance) return 0;
      // Keep the joint off the boundary even after writing single-precision transforms.
      // A distant joint needs room to bend. Move it a quarter of the way in,
      // without displacing joints already near the surface by that much.
      const gap = Math.max(start, -at);
      const inset = Math.min((at - start) / 4, gap > at - start ? gap : bodyLength * 0.002);
      const move = start >= -tolerance ? start + inset : at - inset;
      if (Math.abs(move) < Math.abs(best)) best = move;
    }
    return winding === 0 && Number.isFinite(best) ? best : undefined;
  }
  return (p: V3): V3 => {
    let best = Infinity;
    let result = p;
    // Tilt each axis slightly to miss shared edges and vertices of aligned meshes.
    for (const axis of [
      [1, 0.000013, 0.000017],
      [0.000017, 1, 0.000013],
      [0.000013, 0.000017, 1],
    ] as V3[]) {
      const distance = offset(p, axis);
      if (distance === 0) return p;
      if (distance !== undefined && Math.abs(distance) < best) {
        best = Math.abs(distance);
        result = add(p, scale(axis, distance));
      }
    }
    if (Number.isFinite(best)) return result;
    // All three lines may miss a badly misplaced joint. Aim through the nearest face centre.
    let direction: V3 = [0, 0, 0];
    for (const { a, u, v, normal } of faces) {
      const d = add(sub(a, p), scale(add(u, v), 1 / 3));
      if (dot(d, d) < best && dot(d, normal) !== 0) {
        direction = d;
        best = dot(d, d);
      }
    }
    direction = normalize(direction);
    const move = offset(p, direction);
    return move === undefined ? p : add(p, scale(direction, move));
  };
}
