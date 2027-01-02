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

// Fixed rigs can list each image as its own spec. Collect their states once per
// actual part so splitting one spec cannot discard the other alternatives.
export function fixedCopies(parts: Part[]) {
  const copies: Copy[] = [];
  for (const part of parts) {
    if (!part.far && !part.name.startsWith("far_")) continue;
    const near = parts.find(
      (other) =>
        other !== part && part.pictures.some((id) => counterpart(part, id, other.pictures)),
    );
    if (!near) continue;
    const copy: Copy = { name: part.name, links: new Map(), extras: [] };
    for (const id of part.pictures) {
      const key = counterpart(part, id, near.pictures);
      if (key) copy.links.set(key, id);
      else copy.extras.push(id);
    }
    copies.push(copy);
  }
  return copies;
}

export function findCopy<T extends PlannedPart>(near: T, parts: T[], rig?: Part[]) {
  const ids = near.pictures.map((p) => p.name);
  const conventional = "far_" + near.name;
  const explicit = parts.filter((p) => p.side === "far");
  const linked = explicit.find((p) =>
    p.pictures.some((pic) => pic.nearPicture && ids.includes(pic.nearPicture)),
  );
  const existing = rig?.find(
    (p) =>
      (p.far || p.name.startsWith("far_")) &&
      p.name !== near.name &&
      p.pictures.some((k) => counterpart(p, k, ids)),
  );
  const name = existing?.name ?? linked?.name ?? conventional;
  const far = parts.find((p) => p.name === name);
  if (far && far.side !== "far") throw new InputError("Expected far side for " + name);
  const source = existing ?? rig?.find((p) => p.name === name);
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
  return { copy, source, far };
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
    const near = parts.find((p) => p !== part && p.pictures.some((id) => copy.links.has(id)));
    if (!part || !near) throw new InputError("Missing pair for " + copy.name);
    if ([...copy.links.keys()].some((key) => !near.pictures.includes(key)))
      throw new InputError("Mixed near parts for " + copy.name);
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
