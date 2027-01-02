import { InputError } from "../errors.ts";
import type { Part } from "./runtime.ts";

export interface Copy {
  name: string;
  links: Map<string, string>;
  extras: string[];
}

type PlannedPart = {
  name: string;
  side: string;
  pictures: { name: string; nearPicture: string | null }[];
};

// Older rigs identify shared states directly and generated states by their derived ID.
function counterpart(part: Part, id: string, near: string[]) {
  const saved = part.nearPictures?.[id];
  if (saved) return near.includes(saved) ? saved : undefined;
  if (near.includes(id)) return id;
  return near.find((k) => "far_" + k === id);
}

export function isFar(part: Part) {
  return part.far || part.name.startsWith("far_");
}

// A cast may replace a near part or leave its opposite without a counterpart.
// Retain the original rig for fitting, but only surviving links constrain the plan.
export function retainedParts(parts: Part[], remove: string[]) {
  const retained = parts.filter((p) => !remove.includes(p.name));
  const ids = new Set(retained.filter((p) => !isFar(p)).flatMap((p) => p.pictures));
  return retained.map((part) => {
    if (!part.nearPictures) return part;
    const links = Object.entries(part.nearPictures).filter(([, near]) => ids.has(near));
    const updated = { ...part };
    if (links.length) updated.nearPictures = Object.fromEntries(links);
    else delete updated.nearPictures;
    return updated;
  });
}

// A fixed plan groups pictures by supplied spec, independently of the rig's joints.
export function fixedCopies(parts: Part[], plan: PlannedPart[]) {
  const planned = new Map(
    plan.flatMap((p) => p.pictures.map((pic) => [pic.name, pic.nearPicture] as const)),
  );
  const near = parts.filter((p) => !isFar(p)).flatMap((p) => p.pictures);
  const copies: Copy[] = [];
  for (const part of parts.filter(isFar)) {
    const copy: Copy = { name: part.name, links: new Map(), extras: [] };
    for (const id of part.pictures) {
      const key = part.nearPictures?.[id] ?? planned.get(id) ?? counterpart(part, id, near);
      if (!key) copy.extras.push(id);
      else {
        if (!near.includes(key) || copy.links.has(key))
          throw new InputError("Invalid near picture for " + id);
        copy.links.set(key, id);
      }
    }
    if (copy.links.size) copies.push(copy);
  }
  return copies;
}

// Supplied paint still needs the planner's links for a later cast. Do not
// introduce comparisons, new parts or new pictures during placement.
export function suppliedCopies(parts: PlannedPart[]) {
  const copies: Copy[] = [];
  for (const part of parts) {
    if (part.side !== "far") continue;
    const copy: Copy = { name: part.name, links: new Map(), extras: [] };
    for (const pic of part.pictures) {
      if (pic.nearPicture) {
        if (copy.links.has(pic.nearPicture)) throw new InputError("Duplicate link for " + pic.name);
        copy.links.set(pic.nearPicture, pic.name);
      } else copy.extras.push(pic.name);
    }
    if (copy.links.size) copies.push(copy);
  }
  return copies;
}

export function findCopies(near: PlannedPart, parts: PlannedPart[], rig?: Part[]) {
  const ids = near.pictures.map((p) => p.name);
  const names = new Set(
    rig
      ?.filter((p) => isFar(p) && p.pictures.some((k) => counterpart(p, k, ids)))
      .map((p) => p.name),
  );
  for (const p of parts)
    if (
      p.side === "far" &&
      p.pictures.some((pic) => pic.nearPicture && ids.includes(pic.nearPicture))
    )
      names.add(p.name);
  if (!names.size) names.add("far_" + near.name);
  return [...names].map((name) => {
    const far = parts.find((p) => p.name === name);
    if (far && far.side !== "far") throw new InputError("Expected far side for " + name);
    const source = rig?.find((p) => p.name === name);
    const copy: Copy = { name, links: new Map(), extras: [] };
    for (const pic of far?.pictures ?? []) {
      const saved = source?.nearPictures?.[pic.name];
      if (saved && pic.nearPicture && saved !== pic.nearPicture)
        throw new InputError("Changed near picture for " + pic.name);
      const key =
        saved ??
        pic.nearPicture ??
        (source && counterpart(source, pic.name, ids)) ??
        ids.find((k) => "far_" + k === pic.name);
      if (!key) copy.extras.push(pic.name);
      else {
        if (!ids.includes(key) || copy.links.has(key))
          throw new InputError("Invalid near picture for " + pic.name);
        pic.nearPicture = key;
        copy.links.set(key, pic.name);
      }
    }
    return { copy, source };
  });
}

export function checkCastCopy(part: Part, copy: Copy) {
  const near = [...copy.links.keys()];
  const planned = new Set([...copy.links.values(), ...copy.extras]);
  for (const id of part.pictures) {
    if (!planned.has(id) && !counterpart(part, id, near))
      throw new InputError("Missing extra cast picture " + id);
  }
}

export function copyPictures(copy: Copy, near: string[]) {
  return [
    ...near.flatMap((id) => (copy.links.has(id) ? [copy.links.get(id)!] : [])),
    ...copy.extras,
  ];
}

export function replacePictures(parts: Part[], copies: Copy[]) {
  for (const copy of copies) {
    const part = parts.find((p) => p.name === copy.name);
    const keys = [...copy.links.keys()];
    const near = parts.find((p) => !isFar(p) && keys.every((id) => p.pictures.includes(id)));
    if (!part || !near) throw new InputError("Missing pair for " + copy.name);
    const pictures = copyPictures(copy, near.pictures);
    const offsets: NonNullable<Part["offsets"]> = {};
    for (const [id, far] of copy.links) {
      const previous = part.pictures.find((k) => counterpart(part, k, near.pictures) === id);
      const offset =
        near.offsets?.[id] ?? part.offsets?.[far] ?? (previous && part.offsets?.[previous]);
      if (offset && far !== pictures[0]) offsets[far] = offset;
    }
    for (const id of copy.extras) if (part.offsets?.[id]) offsets[id] = part.offsets[id];
    if (part.offsets || Object.keys(offsets).length) part.offsets = offsets;
    part.pictures = pictures;
    part.nearPictures = Object.fromEntries([...copy.links].map(([near, far]) => [far, near]));
  }
}
