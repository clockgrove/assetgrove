import { InputError } from "../errors.ts";
import type { Part, Rig } from "./runtime.ts";

type PlannedPart = {
  name: string;
  side: string;
  pictures: { name: string; nearPicture: string | null }[];
};
type Copy = Pick<Part, "name" | "pictures">;

export function isFar(part: Part) {
  return part.far || part.name.startsWith("far_");
}

function nearIds(parts: Part[]) {
  return new Set(parts.filter((p) => !isFar(p)).flatMap((p) => p.pictures));
}

function farPictures(rig: Rig) {
  return [...new Set(rig.parts.filter(isFar).flatMap((p) => p.pictures))];
}

// A picture may belong to several joints. Its counterpart is independent of
// which joint the planner happened to list it under.
export class Pairing {
  readonly links = new Map<string, string>();
  readonly copies: Copy[] = [];
  readonly listed = new Set<string>();
  readonly shared = new Set<string>();
  readonly #near: Set<string>;
  readonly #reserved: Set<string>;
  readonly #parts: Part[];

  constructor(plan: PlannedPart[] = [], rig?: Rig) {
    this.#parts = rig?.parts ?? [];
    this.#near = nearIds(this.#parts);
    const far = new Set(rig && farPictures(rig));
    this.#reserved = new Set([...far, ...this.#near].map((id) => id.toLowerCase()));
    for (const [id, near] of Object.entries(rig?.nearPictures ?? {}))
      if (far.has(id) && this.#near.has(near)) this.link(id, near);

    for (const part of plan) {
      for (const pic of part.pictures) {
        this.listed.add(pic.name);
        this.#reserved.add(pic.name.toLowerCase());
        if (part.side === "near") this.#near.add(pic.name);
        if (pic.nearPicture) this.link(pic.name, pic.nearPicture);
      }
    }
    for (const [id, near] of this.links)
      if (!this.#near.has(near) && !this.listed.has(near))
        throw new InputError("Unknown near picture for " + id);
  }

  link(id: string, near: string) {
    const previous = this.links.get(id);
    if (previous && previous !== near) throw new InputError("Changed near picture for " + id);
    this.links.set(id, near);
  }

  counterpart(id: string) {
    return this.links.get(id) ?? (this.#near.has(id) ? id : undefined);
  }

  // Supplied art needs ordering at placement even when nothing is painted.
  supplied(plan: PlannedPart[]) {
    for (const part of plan) {
      if (part.side !== "far" || !part.pictures.some((pic) => this.links.has(pic.name))) continue;
      this.copies.push({ name: part.name, pictures: part.pictures.map((pic) => pic.name) });
    }
  }

  // Fixed lists may group the same states differently from the supplied joints.
  fixed() {
    for (const part of this.#parts.filter(isFar)) {
      if (part.pictures.some((id) => this.counterpart(id)))
        this.copies.push({ name: part.name, pictures: [...part.pictures] });
    }
  }

  // A cast repaints linked states and may split shared ones. On a fixed
  // rig, separate pictures already have their missing-file allowance.
  static farRepairs(rig: Rig, cast: boolean) {
    const near = nearIds(rig.parts);
    return farPictures(rig).flatMap((id) => {
      if (near.has(id)) return ["far_" + id];
      return cast && rig.nearPictures?.[id] ? [id] : [];
    });
  }

  // Discover every use before generating any pictures. A cast can omit
  // redundant linked paint, but independent states always stay on their joint.
  uses(near: PlannedPart, plan: PlannedPart[], cast?: Set<string>) {
    const ids = near.pictures.map((p) => p.name);
    const matches = (id: string) => ids.includes(this.counterpart(id) ?? "");
    const names = new Set<string>();
    for (const part of plan) {
      if (part.side !== "far") continue;
      for (const pic of part.pictures) {
        if (!this.counterpart(pic.name) && ids.some((id) => pic.name === "far_" + id))
          this.link(pic.name, pic.name.slice(4));
        if (
          matches(pic.name) &&
          !this.#parts.some((p) => isFar(p) && p.pictures.includes(pic.name))
        )
          names.add(part.name);
      }
    }
    for (const part of this.#parts)
      if (isFar(part) && part.pictures.some(matches)) names.add(part.name);
    if (!names.size) names.add("far_" + near.name);
    const uses: Copy[] = [];
    for (const name of names) {
      if (cast && !cast.has(name)) continue;
      const source = this.#parts.find((p) => p.name === name);
      const far = plan.find((p) => p.name === name);
      if (far && far.side !== "far") throw new InputError("Expected far side for " + name);
      const pictures = new Set(
        source?.pictures.filter(
          (id) => !this.counterpart(id) || (id !== this.counterpart(id) && this.listed.has(id)),
        ),
      );
      for (const pic of far?.pictures ?? []) pictures.add(pic.name);
      const copy = { name, pictures: [...pictures] };
      this.copies.push(copy);
      uses.push(copy);
    }
    return uses;
  }

  separate(copy: Copy, near: string) {
    const source = this.#parts.find((p) => p.name === copy.name);
    const existing =
      source?.pictures.find((k) => k !== near && this.links.get(k) === near) ??
      [...this.links].find(([k, n]) => n === near && this.listed.has(k))?.[0];
    if (existing) return existing;

    // An unlinked state may already occupy the usual generated name.
    const base = "far_" + near;
    let id = base;
    for (let suffix = 2; this.#reserved.has(id.toLowerCase()); suffix++) id = base + "_" + suffix;
    this.#reserved.add(id.toLowerCase());
    this.link(id, near);
    return id;
  }

  split(near: string) {
    const uses = this.copies.filter((c) => c.pictures.includes(near));
    const first = uses[0]!;
    const id = this.separate(first, near);
    for (const copy of uses) copy.pictures = copy.pictures.map((k) => (k === near ? id : k));
    return { id, part: first.name };
  }

  ordered(copy: Copy, order: string[]) {
    const states = new Map<string, string>();
    const extras: string[] = [];
    for (const id of copy.pictures) {
      const near = this.counterpart(id);
      if (!near) extras.push(id);
      else {
        if (states.has(near)) throw new InputError("Duplicate link for " + id);
        states.set(near, id);
      }
    }
    return [...order.flatMap((id) => (states.has(id) ? [states.get(id)!] : [])), ...extras];
  }

  replacePictures(parts: Part[]) {
    for (const copy of this.copies) {
      const part = parts.find((p) => p.name === copy.name);
      const keys = copy.pictures.map((id) => this.counterpart(id)).filter((id) => id !== undefined);
      const near = parts.find((p) => !isFar(p) && keys.every((id) => p.pictures.includes(id)));
      if (!part || !near) throw new InputError("Missing pair for " + copy.name);
      const pictures = this.ordered(copy, near.pictures);
      const offsets: NonNullable<Part["offsets"]> = {};
      for (const far of pictures.slice(1)) {
        const id = this.counterpart(far);
        const previous = id && part.pictures.find((k) => this.counterpart(k) === id);
        const offset =
          (id && near.offsets?.[id]) ??
          part.offsets?.[far] ??
          (previous && part.offsets?.[previous]);
        if (offset) offsets[far] = offset;
      }
      if (part.offsets || Object.keys(offsets).length) part.offsets = offsets;
      part.pictures = pictures;
    }
  }

  save(rig: Rig) {
    const entries = [...this.links].filter(
      ([id, near]) => Object.hasOwn(rig.images, id) && Object.hasOwn(rig.images, near),
    );
    if (entries.length) rig.nearPictures = Object.fromEntries(entries);
    else delete rig.nearPictures;
  }
}
