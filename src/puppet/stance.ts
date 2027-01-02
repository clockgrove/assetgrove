import type { Raster } from "../image/raster.ts";
import { type Part, type Parts, pose, type Rig, stride } from "./runtime.ts";

function direction(part: Part, child: Part, parts: Parts<Raster>) {
  const image = parts[part.pictures[0]!]!;
  const x = (child.attach[0] - part.pin[0]) * image.width;
  const y = (child.attach[1] - part.pin[1]) * image.height;
  return x || y ? Math.atan2(y, x) : NaN;
}

export function carryStance(
  before: Rig,
  after: Rig,
  parts: Parts<Raster>,
  previousParts = parts,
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
        name === "walk" && p.rest !== rest
          ? moments.reduce((sum, m) => sum + m.angles[p.name]!, 0) / moments.length
          : rest;
      shifts.set(p.name, p.rest - center);
    }

    // Keep the foot's pitch and the directions of the two links the player
    // bends. A moved attachment turns a link even at an unchanged angle.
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
      for (let i = 0; i < 2 && child.parent !== null; i++) {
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
    for (const p of after.parts) {
      const change = rotation(p.name) - rotation(p.parent);
      for (const m of moments) m.angles[p.name]! += change;
    }
    if (cycle.travels && !(stride(after, parts, name) > 0)) return false;
    if (!world.size) continue;

    // Short chains have no knee solver to absorb a height mismatch at handover.
    const y = (phase: number) => pose(after, parts, name, phase)[root]!.y;
    for (const [i, { contact }] of moments.entries()) {
      const previous = moments.at(i - 1)!.contact;
      if (
        !contact ||
        !previous ||
        (previous.part === contact.part && previous.pin.every((v, j) => v === contact.pin[j]))
      )
        continue;
      const at = i / moments.length;
      if (Math.abs(y(at) - y(at - 1e-8 / moments.length)) > 0.5) return false;
    }
  }
  if (height > 0) {
    const lift = height - after.height;
    after.height = height;
    for (const { moments } of Object.values(after.cycles))
      if (!moments.some((m) => m.contact)) for (const m of moments) m.height! += lift;
  }
  return true;
}
