import { assessments } from "./repaint.ts";
import { z } from "zod";
import { InputError } from "../errors.ts";
import { jointFault, keepEdges, soft, stretch } from "./cast.ts";
import type { Rig } from "./runtime.ts";

const pin = z
  .array(z.number())
  .length(2)
  .transform(([x, y]): [number, number] => [x!, y!]);
const name = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s));
const part = z
  .strictObject({
    jointFault,
    parent: name.nullable(),
    pin,
    attach: pin,
    rest: z.number(),
    size: z.number(),
    wide: stretch.describe("Width multiplier on a single picture, shared by its far copy"),
    offsets: z.record(name, pin),
    far: z.boolean(),
    soft,
    keepEdges,
    bends: z.boolean(),
  })
  .partial();
const moment = z
  .strictObject({
    angles: z.record(name, z.number()),
    height: z.number(),
    rise: z.number(),
    contact: z.strictObject({ part: name, pin }).partial().nullable(),
  })
  .partial();
const cycle = z
  .strictObject({
    travels: z.boolean(),
    moments: z.record(z.string().regex(/^(0|[1-9]\d*)$/), moment),
  })
  .partial();
const changes = z
  .strictObject({
    height: z.number(),
    parts: z.record(name, part),
    order: z.array(name).describe("All part IDs back to front if order changes"),
    cycles: z.record(name, cycle),
  })
  .partial();

export const paintChoice = z.enum(["original", "replacement", "same"]);

export const correction = z.strictObject({
  assessments: assessments.optional(),
  faults: z.array(z.string().trim().min(1)).describe("Short visible faults, empty when clean"),
  change: changes.describe("Sparse rig edits by part name, cycle name and zero-based moment index"),
});

export function corrected(
  rig: Rig,
  change: z.output<typeof changes>,
  requested: string[],
  fixed: boolean,
) {
  const next = structuredClone(rig);
  if (fixed && (change.parts || change.height !== undefined || change.order))
    throw new InputError("Cannot change supplied joints");
  if (change.height !== undefined) next.height = change.height;
  const parts = new Map(next.parts.map((p) => [p.name, p]));
  for (const [key, patch] of Object.entries(change.parts ?? {})) {
    const target = parts.get(key);
    if (!target) throw new InputError("Unknown part " + key);
    const { offsets, jointFault: _fault, ...fields } = patch;
    Object.assign(target, fields);
    if (offsets) target.offsets = { ...target.offsets, ...offsets };
  }
  if (change.order) {
    if (change.order.length !== parts.size || new Set(change.order).size !== parts.size)
      throw new InputError("Expected every part in drawing order");
    next.parts = change.order.map((key) => {
      const target = parts.get(key);
      if (!target) throw new InputError("Unknown part " + key);
      return target;
    });
  }
  for (const [key, patch] of Object.entries(change.cycles ?? {})) {
    if (!requested.includes(key)) throw new InputError("Unexpected cycle " + key);
    const target = next.cycles[key]!;
    if (patch.travels !== undefined) target.travels = patch.travels;
    for (const [index, fields] of Object.entries(patch.moments ?? {})) {
      const at = target.moments[Number(index)];
      if (!at) throw new InputError("Unknown moment " + index + " in " + key);
      if (fields.height !== undefined) at.height = fields.height;
      if (fields.rise !== undefined) at.rise = fields.rise;
      if (fields.angles) Object.assign(at.angles, fields.angles);
      if (fields.contact === null) at.contact = null;
      else if (fields.contact) {
        const part = fields.contact.part ?? at.contact?.part;
        const pin = fields.contact.pin ?? at.contact?.pin;
        if (!part || !pin) throw new InputError("Incomplete contact in " + key);
        at.contact = { part, pin };
      }
    }
  }
  return next;
}
