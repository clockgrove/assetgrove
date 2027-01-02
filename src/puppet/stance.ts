import type { Raster } from "../image/raster.ts";
import { type Part, type Parts, contactLegs, pose, type Rig, settle, stride } from "./runtime.ts";

function direction(part: Part, child: Part, parts: Parts<Raster>) {
  const image = parts[part.pictures[0]!]!;
  const x = (child.attach[0] - part.pin[0]) * image.width;
  const y = (child.attach[1] - part.pin[1]) * image.height;
  return x || y ? Math.atan2(y, x) : NaN;
}

// Project opaque pixel edges, excluding transparent margins and empty
// corners that become the lowest point of a rotated rectangular frame.
export function paintBounds(rig: Rig, parts: Parts<Raster>) {
  const layers = [];
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const layer of pose(rig, parts, null, 0)) {
    const image = parts[layer.picture]!;
    let l = Infinity,
      r = -Infinity,
      t = Infinity,
      b = -Infinity;
    const angle = (layer.angle * Math.PI) / 180;
    const c = Math.cos(angle) * layer.size,
      s = Math.sin(angle) * layer.size;
    const radius = (Math.abs(c) + Math.abs(s)) / 2;
    for (let y = 0; y < image.height; y++)
      for (let x = 0; x < image.width; x++) {
        if (image.data[4 * (y * image.width + x) + 3]! < 32) continue;
        const u = layer.left + x + 0.5,
          v = layer.top + y + 0.5;
        const px = layer.x + c * u - s * v,
          py = rig.height + layer.y + s * u + c * v;
        l = Math.min(l, px - radius);
        r = Math.max(r, px + radius);
        t = Math.min(t, py - radius);
        b = Math.max(b, py + radius);
      }
    if (b <= t) continue;
    layers.push({ layer, left: l, right: r, top: t, bottom: b });
    left = Math.min(left, l);
    right = Math.max(right, r);
    top = Math.min(top, t);
    bottom = Math.max(bottom, b);
  }
  return { left, right, top, bottom, layers };
}

export interface AuthoredPose {
  height?: number;
  moment: (
    cycle: string,
    index: number,
  ) => { angles?: Record<string, number>; height?: number } | undefined;
}

export function carryStance(
  before: Rig,
  after: Rig,
  parts: Parts<Raster>,
  previousParts = parts,
  authored?: AuthoredPose,
): boolean {
  const old = new Map(before.parts.map((p) => [p.name, p]));
  const nodes = new Map(after.parts.map((p) => [p.name, p]));
  const root = after.parts.findIndex((p) => p.parent === null);
  const standing = pose(after, parts, null, 0);
  let height = 0;
  for (const [name, cycle] of Object.entries(after.cycles)) {
    const { moments } = cycle;
    const shifts = new Map<string, number>();
    for (const p of after.parts) {
      const rest = old.get(p.name)!.rest;
      const center =
        name === "walk" && p.parent === null && p.rest !== rest
          ? moments.reduce((sum, m) => sum + m.angles[p.name]!, 0) / moments.length
          : rest;
      shifts.set(p.name, p.rest - center);
    }

    // Keep the foot's pitch and the directions of the two links the player
    // bends. A moved attachment turns a link even at an unchanged angle.
    const legs = contactLegs(after, moments);
    const world = new Map<string, number>();
    for (const { contact } of moments) {
      if (!contact) continue;
      const foot = nodes.get(contact.part)!;
      const layer = standing.find((p) => p.name === foot.name)!;
      const image = parts[layer.picture]!;
      const a = (layer.angle * Math.PI) / 180;
      const dx = (contact.pin[0] - foot.pin[0]) * image.width;
      const dy = (contact.pin[1] - foot.pin[1]) * image.height;
      height = Math.max(
        height,
        after.height + layer.y + layer.size * (dx * Math.sin(a) + dy * Math.cos(a)),
      );
      if (foot.parent === null) continue;
      world.set(foot.name, 0);
      let child = foot;
      const links = legs.legOf(foot.name) ? 2 : legs.link(foot.name) ? 1 : 0;
      for (let i = 0; i < links && child.parent !== null; i++) {
        const parent = nodes.get(child.parent)!;
        if (parent.parent === null) break;
        const turn =
          direction(old.get(parent.name)!, old.get(child.name)!, previousParts) -
          direction(parent, child, parts);
        if (!Number.isFinite(turn)) return false;
        world.set(parent.name, (Math.atan2(Math.sin(turn), Math.cos(turn)) * 180) / Math.PI);
        child = parent;
      }
    }
    function rotation(part: string | null): number {
      if (part === null) return 0;
      return world.get(part) ?? shifts.get(part)! + rotation(nodes.get(part)!.parent);
    }
    const named = moments.map((_, i) => authored?.moment(name, i)?.angles);
    for (const p of after.parts) {
      const change = rotation(p.name) - rotation(p.parent);
      for (const [i, m] of moments.entries())
        if (named[i]?.[p.name] === undefined) m.angles[p.name]! += change;
    }
    const jump = (rig: Rig, images: Parts<Raster>, i: number) => {
      const y = (t: number) => pose(rig, images, name, t / moments.length)[root]!.y;
      return Math.abs(y(i) - y(i - 1e-8));
    };
    for (const [i, moment] of moments.entries()) {
      const previous = moments.at(i - 1)!.contact;
      if (!moment.contact || !previous) continue;
      let scale = 1;
      if (previous.part === moment.contact.part) {
        const { part, pin } = moment.contact;
        const dx = pin[0] - previous.pin[0],
          dy = pin[1] - previous.pin[1];
        if (!dx && !dy) continue;
        // A roll spans the same fraction of the resized foot.
        const span = (foot: Part, images: Parts<Raster>) => {
          const image = images[foot.pictures[0]!]!;
          return (foot.size ?? 1) * Math.hypot(dx * image.width, dy * image.height);
        };
        scale = span(nodes.get(part)!, parts) / span(old.get(part)!, previousParts);
      }
      const limit = Math.max(0.5, jump(before, previousParts, i) * scale + 1e-6);
      settle(
        after,
        parts,
        moment,
        previous,
        before.cycles[name]!.moments,
        old,
        named[i],
        limit,
        legs,
      );
      if (jump(after, parts, i) > limit) return false;
    }
    if (cycle.travels && !(stride(after, parts, name) > 0)) return false;
  }
  height = authored?.height ?? height;
  if (!height) {
    height =
      before.height + paintBounds(after, parts).bottom - paintBounds(before, previousParts).bottom;
    if (!(height > 0)) return false;
  }
  const lift = height - before.height;
  after.height = height;
  for (const [name, { moments }] of Object.entries(after.cycles))
    if (!moments.some((m) => m.contact))
      for (const [i, m] of moments.entries())
        if (authored?.moment(name, i)?.height === undefined) m.height! += lift;
  return true;
}
