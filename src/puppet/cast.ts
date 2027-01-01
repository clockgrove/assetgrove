import { z } from "zod";
import { InputError } from "../errors.ts";
import { digestOf } from "../confirm/index.ts";
import type { Raster } from "../image/raster.ts";
import { validate, type Cycle, type Parts, type Rig } from "./runtime.ts";

export const differences = `Compare the approved figure with the supplied puppet parts before painting. Keep every useful part, including far copies. Report only parts that are missing or unnecessary for this figure, never redesign the rig. Return JSON {"add":[],"remove":[],"descriptions":[{"name":"picture_id","value":"description"}]}. Each removal is a part name. Each addition is {"name":"tail","parent":"body","after":"body","rest":0,"far":false,"soft":false,"bends":false,"pin":[0.5,0],"attach":[0,0.5]}. Set soft true only for a limb that grows out of its parent with no edge of its own, as a furry haunch: the program fades its top into the parent. Set bends true for a lower limb at its knee, elbow, heel, ankle or wrist: the program rounds off both pieces there. A new picture takes the part name as its ID. A far copy uses the same pictures as its near part and takes its name prefixed with far_. Use after:null for the back layer. Describe each picture by ID in descriptions for the painter using only the approved figure's appearance. Use unique ASCII letters, digits, hyphens or underscores for IDs.`;
export const secondReference = `Take from the second picture only which parts there are, their order, that each hangs straight and faces right, and how each ends at its joints. Follow the updated list for any differences. Shape, size, build, length of clothes and hair, face, colours and the way of painting come only from the first picture, all parts at ONE scale, so that laid over each other they give exactly that figure back. Ignore numbers.`;
export const fitting = `The first picture is the approved figure, the second its numbered new pictures, the third the assembly at rest and in motion using the supplied rig. Check for gaps, wrong sizes, misplaced joints, misaligned alternatives and movement unsuited to this build. Correct only what needs changing. Return JSON {"height":100,"parts":{"partName":{"pin":[0.5,0.5],"attach":[0,0],"rest":0,"size":1,"wide":1,"offsets":{}}},"cycles":{},"reason":"","faults":[]}. Omit unchanged fields. Height is pixels to the root pin. Pin and attach are fractions in the part and parent respectively. Offsets are pixel pairs for alternative pictures relative to the first. Size scales only this picture, never its children. Wide stretches it across only, for a limb of the right length that is too thin or too thick. It does nothing for a part with several pictures. Rest is its angle when standing. Only if movement does not fit, supply complete replacements for affected cycles in the given format with a reason why. List specific visible faults still remaining AFTER correction in faults, empty if none.`;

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
const adjustment = z.object({
  pin: pair.optional(),
  attach: pair.optional(),
  size: z.number().positive().optional(),
  wide: stretch.optional(),
  rest: z.number().optional(),
  offsets: z.record(name, pair).optional(),
});
export const delta = z.strictObject({
  add: z.array(
    z.strictObject({
      name,
      parent: name,
      after: name.nullable(),
      rest: z.number(),
      far: z.boolean(),
      soft: z.boolean(),
      bends: z.boolean(),
      pin: pair,
      attach: pair,
    }),
  ),
  remove: z.array(name),
  descriptions: z.array(z.strictObject({ name, value: text })),
});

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

export function adapt(source: Rig, value: z.output<typeof delta>) {
  const { add, remove, descriptions: entries } = value;
  const descriptions = Object.fromEntries(entries.map(({ name, value }) => [name, value]));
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
  const ids = pictureIds(rig);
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
  const specs = ids.map((id) => ({
    name: rig.parts.find((p) => p.pictures.includes(id))!.name,
    pictures: { [id]: descriptions[id] ?? id },
  }));
  return {
    rig,
    specs,
    changes: [...remove.map((n) => "Removed " + n), ...add.map((p) => "Added " + p.name)],
  };
}

export const fit = z.object({
  height: z.number().optional(),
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
  const changed = digestOf(rig.cycles) !== digestOf(current.cycles);
  if (changed && !patch.reason) throw new InputError("Explain movement changes");
  return { rig, reason: patch.reason, faults: patch.faults };
}
