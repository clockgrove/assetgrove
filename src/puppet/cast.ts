import { z } from "zod";
import { InputError } from "../errors.ts";
import { digestOf } from "../confirm/index.ts";
import type { Raster } from "../image/raster.ts";
import { validate, type Cycle, type Part, type Parts, type Rig } from "./runtime.ts";

import type { Picture } from "./paint.ts";
const name = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s));
const text = z.string().trim().min(1);
const pair = z
  .array(z.number())
  .length(2)
  .transform(([x, y]): [number, number] => [x!, y!]);
/** How much a painted picture may be stretched across. More than this is another limb. */
export const stretch = z.number().min(0.25).max(4);
export const soft = z
  .boolean()
  .describe(
    "Fade the top wherever the same surface continues across the joint, such as bare skin at an elbow, fur at a haunch or trousers continuing from waist to thigh. Set false where a cuff, sleeve, pad or hem ends or a leg emerges from under a coat, skirt or loose shirt.",
  );
const adjustment = z.object({
  soft: soft.optional(),
  pin: pair.optional().describe("Joint fractions on the part"),
  attach: pair.optional().describe("Joint fractions on its parent"),
  size: z.number().positive().optional().describe("Scale only this picture"),
  wide: stretch.optional().describe("Width multiplier for a single picture only"),
  rest: z.number().optional().describe("Local clockwise degrees at rest"),
  offsets: z
    .record(name, pair)
    .optional()
    .describe("Alternative pixel offsets relative to first picture"),
});
export const delta = z.strictObject({
  add: z.array(
    z.strictObject({
      name,
      parent: name,
      after: name.nullable().describe("Preceding layer or null at back"),
      rest: z.number().describe("Local clockwise degrees at rest"),
      far: z.boolean().describe("Far copy sharing near pictures unless separately listed"),
      soft,
      bends: z.boolean().describe("Round both pieces at a knee, elbow, heel, wrist or ankle"),
      pin: pair.describe("Joint fractions on part"),
      attach: pair.describe("Joint fractions on parent"),
    }),
  ),
  remove: z.array(name).describe("Unnecessary part IDs"),
});

/** Only for validated, generated rigs. Resolve parents first for nested soft joints. */
export function orderSoftLimbs(rig: Rig) {
  const byName = new Map(rig.parts.map((part) => [part.name, part]));
  const placed = new Set<Part>();
  const near = (part: Part) => !part.far && !part.name.startsWith("far_");

  function placeChildren(parent: Part) {
    if (placed.has(parent)) return;
    placed.add(parent);
    if (parent.parent) placeChildren(byName.get(parent.parent)!);

    const at = rig.parts.indexOf(parent);
    const behind = rig.parts.slice(0, at);
    const limbs = new Set(
      behind.filter((part) => part.parent === parent.name && part.soft && near(part)),
    );
    if (!limbs.size) return;

    // Partition once so siblings and tucked descendants keep their drawing order.
    const moved: Part[] = [];
    const kept: Part[] = [];
    for (const part of behind) {
      let ancestor = part;
      while (ancestor.parent && !limbs.has(ancestor)) ancestor = byName.get(ancestor.parent)!;
      if (near(part) && limbs.has(ancestor)) moved.push(part);
      else kept.push(part);
    }
    rig.parts = [...kept, parent, ...moved, ...rig.parts.slice(at + 1)];
  }
  for (const part of rig.parts) {
    if (part.parent && part.soft && near(part)) placeChildren(byName.get(part.parent)!);
  }
}

export function pictureIds(rig: Rig) {
  return [...new Set(rig.parts.flatMap((p) => p.pictures))];
}

function transfer(cycle: Cycle, target: Rig, previous?: Cycle, heightScale = 1): Cycle {
  return {
    ...cycle,
    moments: cycle.moments.map((moment, i) => {
      if (moment.contact && !target.parts.some((p) => p.name === moment.contact!.part))
        throw new InputError("Missing contact part " + moment.contact.part);
      const old =
        previous?.moments[Math.floor((i * previous.moments.length) / cycle.moments.length)];
      return {
        ...moment,
        ...(moment.height !== undefined && { height: moment.height * heightScale }),
        ...(moment.rise !== undefined && { rise: moment.rise * heightScale }),
        angles: Object.fromEntries(
          target.parts.map((p) => [p.name, moment.angles[p.name] ?? old?.angles[p.name] ?? p.rest]),
        ),
      };
    }),
  };
}

export function copyCycle(source: Rig, target: Rig, key: string) {
  if (!Object.hasOwn(source.cycles, key)) throw new InputError("Unknown source cycle " + key);
  target.cycles[key] = transfer(
    source.cycles[key]!,
    target,
    target.cycles[key],
    target.height / source.height,
  );
}

export function partPictures(lists: Map<string, string[]>, part: { name: string; far: boolean }) {
  const pictures =
    lists.get(part.name) ??
    (part.far && part.name.startsWith("far_") ? lists.get(part.name.slice(4)) : undefined);
  if (!pictures) throw new InputError("Unknown part " + part.name);
  return pictures;
}

export function replacePictures(part: Part, ids: string[]) {
  if (ids.length !== part.pictures.length)
    throw new InputError("Expected matching alternatives for " + part.name);
  if (part.offsets) {
    const offsets = part.offsets;
    part.offsets = Object.fromEntries(
      part.pictures.flatMap((id, i) => (offsets[id] ? [[ids[i]!, offsets[id]]] : [])),
    );
  }
  part.pictures = ids;
}

export function adapt(
  source: Rig,
  value: z.output<typeof delta>,
  pictures: Picture[],
  derived = new Map<string, string>(),
) {
  const { add, remove } = value;
  const rig = structuredClone(source);
  const parents = new Map(source.parts.map((p) => [p.name, p.parent]));
  for (const key of remove)
    if (!parents.get(key)) throw new InputError("Cannot remove root or unknown part " + key);
  rig.parts = rig.parts.filter((p) => !remove.includes(p.name));
  for (const p of rig.parts)
    while (p.parent && remove.includes(p.parent)) p.parent = parents.get(p.parent)!;
  const lists = new Map(rig.parts.filter((p) => !p.far).map((p) => [p.name, p.pictures]));
  for (const p of add) {
    if (!p.far) {
      if (Object.hasOwn(source.images, p.name))
        throw new InputError("Picture already exists " + p.name);
      lists.set(p.name, [p.name]);
    }
  }
  for (const { after, ...p } of add) {
    const index = after === null ? -1 : rig.parts.findIndex((existing) => existing.name === after);
    if ((after !== null && index < 0) || parents.has(p.name))
      throw new InputError("Invalid new part " + p.name);
    const pictures = partPictures(lists, p);
    rig.parts.splice(index + 1, 0, { ...p, pictures });
  }
  for (const part of rig.parts) {
    const own = pictures.filter((p) => p.part === part.name);
    if (part.name.startsWith("far_") && !own.length) {
      const near = rig.parts.find((other) => other.name === part.name.slice(4));
      if (!near || near.pictures.some((id) => !pictures.some((p) => p.id === id && p.shared)))
        throw new InputError("Unclassified cast copy " + part.name);
      if (!part.pictures.every((id) => near.pictures.includes(id)))
        replacePictures(part, [...near.pictures]);
    } else if (
      (part.far || part.name.startsWith("far_")) &&
      own.length &&
      own.every((p) => p.side === "far") &&
      part.pictures.some((id) =>
        rig.parts.some((other) => other !== part && other.pictures.includes(id)),
      )
    ) {
      replacePictures(
        part,
        part.pictures.every((id) => derived.has(id))
          ? part.pictures.map((id) => derived.get(id)!)
          : own.map((p) => p.id),
      );
    }
  }
  const ids = pictureIds(rig);
  if (
    ids.length !== pictures.length ||
    pictures.some(
      (p) => !rig.parts.some((part) => part.name === p.part && part.pictures.includes(p.id)),
    )
  )
    throw new InputError("Expected a plan for each cast picture");
  rig.images = Object.fromEntries(ids.map((id) => [id, id + ".png"]));
  if (new Set(ids.map((id) => id.toLowerCase())).size !== ids.length)
    throw new InputError("Expected distinct picture IDs");
  for (const [key, cycle] of Object.entries(rig.cycles)) {
    // Give the fitter a renderable starting point even if a foot was removed.
    for (const { contact } of cycle.moments)
      if (contact) while (remove.includes(contact.part)) contact.part = parents.get(contact.part)!;
    rig.cycles[key] = transfer(cycle, rig);
  }
  validate(
    { ...rig, cycles: {} },
    Object.fromEntries(ids.map((id) => [id, { width: 1, height: 1 }])),
  );
  orderSoftLimbs(rig);
  return {
    rig,
    changes: [...remove.map((n) => "Removed " + n), ...add.map((p) => "Added " + p.name)],
  };
}

export const fit = z.object({
  height: z.number().optional().describe("Standing root height in pixels"),
  parts: z.record(name, adjustment).default({}),
  cycles: z.record(name, z.unknown()).default({}),
  reason: z.string().trim().default(""),
  faults: z.array(text).default([]),
});
export function correct(current: Rig, parts: Parts<Raster>, patch: z.output<typeof fit>) {
  const rig = structuredClone(current);
  rig.height = patch.height ?? rig.height;
  for (const [key, changes] of Object.entries(patch.parts)) {
    const part = rig.parts.find((p) => p.name === key);
    if (!part) throw new InputError("Unknown part " + key);
    const { offsets, ...fields } = changes;
    Object.assign(part, fields);
    if (offsets) part.offsets = { ...part.offsets, ...offsets };
  }
  for (const [key, cycle] of Object.entries(patch.cycles)) {
    if (!Object.hasOwn(current.cycles, key)) throw new InputError("Unknown cycle " + key);
    rig.cycles[key] = cycle as Cycle;
  }
  validate(rig, parts);
  orderSoftLimbs(rig);
  const changed = digestOf(rig.cycles) !== digestOf(current.cycles);
  if (changed && !patch.reason) throw new InputError("Explain movement changes");
  return { rig, reason: patch.reason, faults: patch.faults };
}
