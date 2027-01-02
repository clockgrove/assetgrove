import { resolve } from "node:path";
import { z } from "zod";
import { InputError } from "../errors.ts";
import { sourceRecord } from "../image/region.ts";
import { pieceId } from "../piece-lookup.ts";
import { loadReference } from "../request.ts";
import type { AssetSpec, LoadedReference } from "../types.ts";

const slug = z
  .string()
  .max(48)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const shows = z.string().trim().min(1).optional();
const roles = {
  piece: "match the approved piece",
  style: "match the painting style",
  layout: "match the arrangement",
};
const references = z
  .array(
    z.strictObject({
      role: z.enum(["piece", "style", "layout"]),
      path: z.string().min(1),
    }),
  )
  .default([]);
const inventory = z.strictObject({
  scale: z.literal("set").optional(),
  references,
  subjects: z
    .array(
      z.strictObject({
        name: slug,
        kind: z.literal("character").optional(),
        height: z.number().positive().optional(),
        shows,
        references,
        states: z.array(z.union([slug, z.strictObject({ name: slug, shows })])).min(1),
      }),
    )
    .min(1),
});

export interface Picture {
  image: LoadedReference;
  instruction: string;
}

export async function pieceInputs(value: unknown, dir: string) {
  const parsed = inventory.safeParse(value);
  if (!parsed.success) throw new InputError(`invalid piece inventory: ${parsed.error.message}`);
  const { subjects, scale, references } = parsed.data;
  const pieces = subjects.flatMap(({ name, kind, states, shows }) =>
    states.map((item) => {
      const state = typeof item === "string" ? item : item.name;
      const description = [shows, typeof item === "string" ? undefined : item.shows]
        .filter(Boolean)
        .join(" ");
      return {
        kind: "still",
        assetId: pieceId(name, state),
        subject: name,
        fields: { state, ...(kind && { kind }), ...(description && { shows: description }) },
      };
    }),
  );
  if (
    pieces.length > 256 ||
    new Set(subjects.map((s) => s.name)).size !== subjects.length ||
    new Set(pieces.map((p) => p.assetId)).size !== pieces.length
  )
    throw new InputError("expected distinct subjects with distinct states and at most 256 pieces");

  const reads: Record<string, string> = {};
  const hashes: Record<string, string> = {};
  const files = new Map<string, Promise<LoadedReference>>();
  const groups = new Map<string, Picture[]>();
  await Promise.all(
    [{ name: "", references }, ...subjects].map(async ({ name, references }) => {
      const pictures = await Promise.all(
        references.map(async ({ path, role }, i) => {
          const file = resolve(dir, path);
          const key = `reference/${name || "_set"}/${i}`;
          reads[key] = file;
          const source = files.get(file) ?? loadReference(path, role, dir);
          files.set(file, source);
          const image = { ...(await source), role, path };
          hashes[key] = sourceRecord(image).sha256;
          return { image, instruction: `${roles[role]} for ${name || "the whole set"}.` };
        }),
      );
      groups.set(name, pictures);
    }),
  );
  const common = groups.get("")!;
  groups.delete("");
  function picturesFor(wanted: AssetSpec[]) {
    const names = new Set(wanted.map((p) => p.subject!));
    return common.concat(...Array.from(names, (name) => groups.get(name)!));
  }
  // At most one new subject per missing piece. The longest labels need not
  // belong to the subjects with the most pictures.
  function repairPictures(capacity: number) {
    const groupsByCount = [...groups.values()].sort((a, b) => b.length - a.length);
    const count =
      common.length + groupsByCount.slice(0, capacity).reduce((n, g) => n + g.length, 0);
    const longest = [...groups.values()]
      .flat()
      .sort((a, b) => b.instruction.length - a.instruction.length);
    return common.concat(longest.slice(0, count - common.length));
  }
  const heights = new Map(
    subjects.flatMap(({ name, height }) => (height === undefined ? [] : [[name, height] as const])),
  );
  return { pieces, heights, setScale: scale === "set", reads, hashes, picturesFor, repairPictures };
}

export type PieceInputs = Awaited<ReturnType<typeof pieceInputs>>;
