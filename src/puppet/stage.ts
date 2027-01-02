import { existsSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { digestOf } from "../confirm/index.ts";
import type { Provenance } from "../types.ts";
import {
  DIGITAL_SOURCE_TYPES,
  readDigitalSourceType,
  type DigitalSourceType,
} from "../metadata.ts";
import { InputError, ProviderError } from "../errors.ts";
import { decodeImage, encodePng, type Raster } from "../image/raster.ts";
import { hasTransparency } from "../sheet/slice.ts";
import { readJson } from "../json.ts";
import { partReference, sha256 } from "../request.ts";
import {
  image,
  box,
  paintParts,
  restoreWriting,
  texts,
  type Vision,
  type Paint,
  type Picture,
} from "./paint.ts";
import {
  reading as readingPrompt,
  planParts,
  supplied,
  differences,
  fitting,
  gaitNote,
  jointPrompt,
  correctPrompt,
  correctionScope,
} from "./prompts.ts";
import {
  adapt,
  classifyTops,
  correct,
  delta,
  fit,
  keepEdges,
  orderSoftLimbs,
  partPictures,
  pictureIds,
  soft,
} from "./cast.ts";
import { isFar, Pairing } from "./pairs.ts";
import { numbered } from "./cut.ts";
import { isPuppetRun, readPuppet } from "./store.ts";
import { corrected, correction } from "./correction.ts";
import { review, silhouette } from "./review.ts";
import { attachmentWarnings } from "./attachments.ts";
import { rootWarnings } from "./roots.ts";
import {
  partEdges,
  fitStanding,
  jointChanges,
  type JointChanges,
  prepareFit,
  type Match,
} from "./fit.ts";
import { paintChoice, paintComparison, paintFaults, type Assessment } from "./repaint.ts";
import { finished } from "./finish.ts";
import { pose, validate, type Rig, type Parts } from "./runtime.ts";

export const facing = {
  type: "choice" as const,
  instructions: "Toward which edge of this picture does the figure face?",
  options: { left: "The left edge", right: "The right edge" },
};
const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s));
const sentence = z.string().trim().min(1);
const descriptions = z.record(id, sentence);
const list = z.array(z.object({ name: id, pictures: descriptions })).min(1);
function checkList(value: unknown) {
  const parsed = list.safeParse(value).data;
  if (
    !parsed ||
    parsed.some((p) => !Object.keys(p.pictures).length) ||
    new Set(parsed.map((p) => p.name)).size !== parsed.length
  )
    throw new InputError("Expected distinct parts with named pictures");
  const names = parsed.flatMap((p) => Object.keys(p.pictures));
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length)
    throw new InputError("Use distinct picture IDs across all parts");
  return parsed;
}

type Bundle = Rig & {
  confirmation?: { kind: string; digest: string };
  provenance?: Provenance & {
    subject?: string;
    pictureSources?: Record<string, DigitalSourceType>;
    answers?: unknown[];
  };
};

async function stagedSource(dir: string | undefined) {
  if (!dir || !existsSync(dir)) return;
  const folder = await realpath(dir);
  const run = dirname(folder);
  if (basename(folder) === "parts" && isPuppetRun(run)) return (await readPuppet(run)).provenance;
}

async function pictureHistory(dir: string | undefined) {
  if (!dir) return;
  const staged = await stagedSource(dir);
  if (staged) return staged;
  const bundle = join(dir, "rig.json");
  if (existsSync(bundle)) return (await readJson<Bundle>(bundle)).value?.provenance;
}

export async function project(args: {
  cycles?: string;
  parts?: string;
  pictures?: string;
  rig?: string;
}) {
  const source = args.rig ? await readJson<Bundle>(args.rig) : undefined;
  const rig = source?.value;
  if (source && (!rig || !rig.images || !rig.cycles))
    throw new InputError("Expected a complete puppet rig");
  const confirmation = rig?.confirmation;
  const [stagedRig, pictureProvenance] = await Promise.all([
    stagedSource(source?.dir),
    pictureHistory(args.pictures),
  ]);
  const provenance = stagedRig ?? rig?.provenance;
  const pictureSource = args.pictures ? pictureProvenance : provenance;
  const sources = [provenance, pictureProvenance].filter((s) => s !== undefined);
  // Explicit --rig and --pictures can refer to the same bundle.
  if (sources.length === 2 && digestOf(sources[0]) === digestOf(sources[1])) sources.pop();
  if (rig) {
    delete rig.provenance;
    delete rig.confirmation;
    // An explicit picture directory replaces the rig's own paint.
    if (args.pictures) delete rig.liveSoft;
  }
  const supplied: Record<string, DigitalSourceType> = {};
  const names = args.cycles?.split(",").map((s) => s.trim());
  const cycles = args.cycles?.endsWith(".json")
    ? (await readJson(args.cycles)).value
    : args.cycles?.trim().startsWith("{")
      ? inline(args.cycles)
      : names
        ? Object.fromEntries(names.map((n) => [n, n]))
        : rig
          ? Object.fromEntries(Object.keys(rig.cycles ?? {}).map((n) => [n, n]))
          : { walk: "walk" };
  if (
    !descriptions.safeParse(cycles).success ||
    ((!rig || args.cycles) && !Object.keys(cycles as object).length)
  )
    throw new InputError(cyclesWanted);
  const dir = args.pictures ?? source?.dir;
  const fromRig = rig && Object.keys(rig.images ?? {});
  const files =
    fromRig ??
    (dir && !args.parts
      ? (await readdir(dir))
          .sort()
          .filter((n) => n.endsWith(".png"))
          .map((n) => n.slice(0, -4))
      : []);
  const specs = args.parts
    ? checkList((await readJson(args.parts)).value)
    : files.length
      ? checkList(files.map((name) => ({ name, pictures: { [name]: name } })))
      : undefined;
  const ids = specs?.flatMap((p) => Object.keys(p.pictures)) ?? [];
  if (
    rig &&
    (!ids.length || ids.length !== fromRig?.length || ids.some((k) => rig.images[k] !== k + ".png"))
  )
    throw new InputError("Rig and picture IDs must match");
  const parts: Parts<Raster> = {};
  const hashes: Record<string, string> = {};
  const sends: { path: string; option: string }[] = [];
  if (dir)
    await Promise.all(
      ids.map(async (k) => {
        const path = resolve(dir, k + ".png");
        if (!existsSync(path)) return;
        const bytes = await readFile(path);
        parts[k] = decodeImage(bytes);
        supplied[k] =
          readDigitalSourceType(bytes, "image/png") ??
          pictureSource?.pictureSources?.[k] ??
          pictureSource?.digitalSourceType ??
          DIGITAL_SOURCE_TYPES.undeclared;
        hashes[k] = sha256(bytes);
        sends.push({ path, option: args.pictures ? "--pictures" : "--rig" });
      }),
    );
  if (rig)
    checkRig(
      rig,
      Object.fromEntries(ids.map((k) => [k, parts[k] ?? { width: 1, height: 1 }])),
      ids.some((k) => !parts[k]),
    );
  const requested = Object.fromEntries(
    Object.entries(cycles as Record<string, string>).filter(
      // A name keeps the movement the rig has. A description asks for a new one in its place.
      ([k, wanted]) => !rig || !Object.hasOwn(rig.cycles, k) || wanted !== k,
    ),
  );
  return {
    rig,
    confirmation,
    sources,
    supplied,
    requested,
    specs,
    parts,
    hashes,
    sends,
    paint: !specs || ids.some((k) => !parts[k]),
    joint: !rig || !!Object.keys(requested).length,
  };
}

export async function picked(folder: string, subject: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(subject)) throw new InputError("Expected a cast subject ID");
  const input = await project({ rig: resolve(folder, subject, "rig.json") });
  const {
    rig,
    confirmation,
    sources: [provenance],
  } = input;
  if (
    !rig ||
    input.paint ||
    confirmation?.kind !== "pick" ||
    !confirmation.digest ||
    provenance?.subject !== subject
  )
    throw new InputError("Expected a complete picked puppet for " + subject);
  return { ...input, rig, provenance, confirmation };
}

export function castSheet(source: Awaited<ReturnType<typeof picked>>) {
  return image(numbered(pictureIds(source.rig).map((k) => source.parts[k]!)), "cast");
}

const cyclesWanted =
  'Expected cycle names, or descriptions as JSON or a .json file, such as {"walk":"A slow shuffle."}';
function inline(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InputError(cyclesWanted);
  }
}

function checkRig(rig: Rig, parts: Parts<Pick<Raster, "width" | "height">>, pending = false) {
  try {
    validate(pending ? { ...rig, cycles: {} } : rig, parts);
  } catch (e) {
    throw new InputError(String(e));
  }
}
/** How high the root pin is through each requested cycle, so that a hop or a drop shows as numbers. */
function bodyHeights(rig: Rig, parts: Parts<Pick<Raster, "width" | "height">>, names: string[]) {
  const top = Math.min(
    ...pose(rig, parts, null, 0).map(({ y, top, size }) => y + Math.min(0, top * size)),
  );
  const heights = names.map((name) => [
    name,
    Array.from({ length: 16 }, (_, i) => {
      const root = pose(rig, parts, name, i / 16).find(
        (layer) => rig.parts.find((p) => p.name === layer.name)!.parent === null,
      )!;
      return Math.round((root.y / top) * 1000) / 10;
    }),
  ]);
  return Object.fromEntries(heights);
}

export class InvalidReading extends InputError {}
export class AttachmentMiss extends InvalidReading {}
// Native structured output needs closed objects. Keep arbitrary names in
// arrays on the wire, then restore the maps used by the project and player.
function named<T>(value: z.ZodType<T>) {
  return z
    .array(z.strictObject({ name: id, value }))
    .refine((entries) => new Set(entries.map((e) => e.name)).size === entries.length)
    .transform((entries) => Object.fromEntries(entries.map((e) => [e.name, e.value])));
}
function nullable<T>(value: z.ZodType<T>) {
  return value.nullable().transform((v) => v ?? undefined);
}
const notes = z.array(sentence);
const planning = z.strictObject({
  warnings: notes.describe("Visible concerns for the picker."),
  biped: z.boolean().describe("Walks or runs on two legs like a person."),
  writing: texts.describe(
    "Transcribe each inscription including repeated texts and digits in any script from the original unmirrored picture. Empty list if none.",
  ),
  parts: z
    .array(
      z.strictObject({
        name: id.describe("Part ID."),
        keepEdges: keepEdges.nullable(),
        comparison: z
          .strictObject({
            outer: sentence.describe(
              "Near surface and evidence from structure and approved views.",
            ),
            inner: sentence.describe("Far surface including any differences even if hidden."),
            appearance: z.enum(["same", "different"]),
          })
          .nullable(),
        side: z
          .enum(["near", "far", "single"])
          .describe(
            "Near for the camera side or a shared pair, far for a separately painted opposite part, single for an unpaired part.",
          ),
        pictures: z
          .array(
            z.strictObject({
              name: id.describe("Unique picture ID."),
              nearPicture: id
                .nullable()
                .describe("Near picture ID for a far state, otherwise null."),
              value: sentence.describe(
                "Piece, boundaries and exclusions, without optional details.",
              ),
              details: z.preprocess(
                (v) => v ?? [],
                z.array(
                  z.strictObject({
                    detail: sentence,
                    hidden: z
                      .boolean()
                      .describe("Concealed by this very piece, so must not be painted on it."),
                  }),
                ),
              ),
              shown: z
                .boolean()
                .describe(
                  "True when the approved figure shows this state, such as its open or closed mouth. One per part.",
                ),
              box,
            }),
          )
          .min(1),
      }),
    )
    .min(1),
});
function unpack(
  plan: z.output<typeof planning>,
  {
    specs: fixed,
    paint = true,
    rig,
    cast,
  }: {
    specs?: ReturnType<typeof checkList>;
    paint?: boolean;
    rig?: Rig;
    cast?: Set<string>;
  } = {},
) {
  if (fixed) {
    // Check the model's answer before adding any derived pictures. Keep supplied order and descriptions.
    if (fixed.length !== plan.parts.length) throw new InputError("Changed supplied picture list");
    plan.parts = fixed.map(({ name, pictures }) => {
      const part = plan.parts.find((p) => p.name === name);
      if (!part || part.pictures.length !== Object.keys(pictures).length)
        throw new InputError("Changed supplied picture list");
      part.pictures = Object.entries(pictures).map(([id, value]) => {
        const pic = part.pictures.find((pic) => pic.name === id);
        if (!pic) throw new InputError("Changed supplied picture list");
        return { ...pic, value, details: [] };
      });
      return part;
    });
  } else if (!cast) {
    for (const p of plan.parts) p.pictures.sort((a, b) => Number(b.shown) - Number(a.shown));
  }
  for (const part of plan.parts) {
    for (const picture of part.pictures) {
      for (const { detail, hidden } of picture.details) {
        picture.value += hidden ? ". Leave out: " + detail : ". Include: " + detail;
      }
    }
  }
  const original = [...plan.parts];
  const pairs = new Pairing(original, rig);
  const fixedRig = rig && !cast;
  if (fixedRig && paint) pairs.fixed();
  if (!paint && !rig) pairs.supplied(original);
  for (const p of original) {
    if (!paint) continue;
    if ((p.side === "near") !== !!p.comparison)
      throw new InputError("Expected a surface comparison for each near part: " + p.name);
    if (!p.comparison) continue;
    const uses = fixedRig ? pairs.copies : pairs.uses(p, original, cast);
    for (const copy of uses) {
      for (const pic of p.pictures) {
        const near = pic.name;
        if (pairs.links.has(near)) continue;
        if (fixedRig && !copy.pictures.includes(near)) continue;
        if (copy.pictures.some((id) => id !== near && pairs.counterpart(id) === near)) continue;
        const same = p.comparison.appearance === "same";
        const name = same ? near : pairs.separate(copy, near);
        if (fixedRig) copy.pictures = copy.pictures.map((id) => (id === near ? name : id));
        else copy.pictures.push(name);
        if (same) pairs.shared.add(near);
        if (pairs.listed.has(name)) continue;
        pairs.listed.add(name);
        let target = plan.parts.find((part) => part.name === copy.name && part.side === "far");
        if (!target) {
          target = {
            name: copy.name,
            side: "far",
            keepEdges: null,
            comparison: null,
            pictures: [],
          };
          plan.parts.push(target);
        }
        target.pictures.push({ ...pic, name, nearPicture: near });
      }
    }
  }
  // A picked rig can predate picture links. If the planner omits an
  // independent state, keep it on its original joint. With no known match
  // there is no near crop to borrow, so use the entire approved figure.
  if (cast && rig) {
    for (const part of rig.parts.filter(isFar)) {
      for (const id of part.pictures) {
        if (pairs.listed.has(id) || pairs.counterpart(id)) continue;
        pairs.listed.add(id);
        let target = plan.parts.find((p) => p.name === part.name);
        if (!target) {
          target = {
            name: part.name,
            side: "far",
            keepEdges: null,
            comparison: null,
            pictures: [],
          };
          plan.parts.push(target);
        }
        target.pictures.push({
          name: id,
          nearPicture: null,
          shown: false,
          details: [],
          value: "Independent state " + id + " of " + part.name,
          box: { left: 0, top: 0, right: 1, bottom: 1 },
        });
      }
    }
  }
  const pictures: Picture[] = plan.parts.flatMap((p) =>
    p.pictures.map(({ shown: _shown, ...pic }) => ({
      ...pic,
      id: pic.name,
      part: p.name,
      side: p.side,
    })),
  );
  const specs = checkList(
    plan.parts.map((p) => ({
      name: p.name,
      pictures: Object.fromEntries(p.pictures.map((pic) => [pic.name, pic.value])),
    })),
  );
  if (pictures.length !== specs.flatMap((p) => Object.keys(p.pictures)).length)
    throw new InputError("Duplicate planned picture");
  for (const pic of pictures) {
    const near = pairs.links.get(pic.id);
    if (near) {
      pic.nearPicture = near;
      pic.side = "far";
    }
    const comparison = plan.parts.find((p) =>
      p.pictures.some((k) => k.name === (pic.nearPicture ?? pic.id)),
    )?.comparison;
    if (pic.side === "far") {
      pic.value +=
        ". Far left copy, show the inner surface" + (comparison ? ": " + comparison.inner : ".");
    } else if (comparison) {
      if (pairs.shared.has(pic.id)) pic.shared = pic.value;
      pic.value += pic.shared
        ? ". Shared by both copies, show no side-specific features: " + comparison.outer
        : ". Near right copy, show the outer surface: " + comparison.outer;
    }
  }
  return { ...plan, pictures, specs, pairs };
}
export function castPlanning(rig: Rig) {
  return planning.extend(delta.shape).transform((value) => {
    const parts = rig.parts.filter((p) => !value.remove.includes(p.name));
    const cast = new Set([...parts, ...value.add].map((p) => p.name));
    const plan = unpack(value, { cast, rig: { ...rig, parts } });
    const result = adapt(rig, value, plan.pictures, plan.pairs);
    return { ...result, plan };
  });
}

const pair = z
  .array(z.number())
  .length(2)
  .transform(([x, y]): [number, number] => [x!, y!]);
const jointParts = z.array(
  z.strictObject({
    name: id,
    parent: id.nullable().describe("Parent ID or null for the single root"),
    pin: pair.describe("Joint fractions from top left on first picture"),
    attach: pair.describe("Joint fractions on parent"),
    rest: z.number().describe("Local clockwise degrees at rest"),
    size: nullable(z.number()).describe("Positive scale of this picture alone"),
    offsets: nullable(named(pair)).describe(
      "Alternative top left positions in pixels relative to first",
    ),
    far: z.boolean().describe("Darken a far copy"),
    soft,
    bends: z
      .boolean()
      .describe("Round the joint of a hanging lower limb at knee, elbow, heel, ankle or wrist"),
  }),
);
const motion = z.strictObject({
  warnings: notes,
  cycles: named(
    z.strictObject({
      travels: z.boolean().describe("Ground contact slides back relative to root during travel"),
      moments: z.array(
        z.strictObject({
          angles: named(z.number()).describe(
            "Local clockwise degrees by part. A part left out keeps its rest angle.",
          ),
          contact: nullable(z.strictObject({ part: id, pin: pair })).describe(
            "Grounded part and fractional pin until next moment, null in flight",
          ),
          height: nullable(z.number()).describe(
            "Root height in pixels only for cycles without ground contact",
          ),
          rise: nullable(z.number()).describe("Flight arc height in pixels at takeoff only"),
        }),
      ),
    }),
  ),
});
const joints = motion.extend({
  height: z.number().describe("Standing root height in pixels"),
  parts: jointParts,
});
export async function makePuppet(
  input: Awaited<ReturnType<typeof project>>,
  side: Raster,
  dir: string,
  vision: Vision,
  paint: Paint,
  nativeAlpha: boolean,
  template: { rig: Rig; sheet: ReturnType<typeof image> } | undefined,
  original: Raster | undefined,
  forecastRepairs: (count: number) => void,
  views: ReturnType<typeof image>[] = [],
  withRepaint: (repaint: () => Promise<void>) => Promise<string | void> = (repaint) => repaint(),
) {
  const aligned = image(side, "approved");
  const originals = original ? [image(original, "original")] : [];
  const sourceRule =
    (original
      ? "\nUse the original picture only for writing.\nLocate all boxes on picture 1."
      : "") +
    (views.length
      ? "\nUse the last " +
        views.length +
        " approved views for surface evidence. Locate boxes on picture 1."
      : "");
  const warnings: string[] = [];
  const reviewNotes: string[] = [];
  const { parts, hashes, requested } = input;
  const replaced = Object.keys(requested).filter((k) => input.rig?.cycles?.[k]);
  if (replaced.length) warnings.push("Replaced the rig's own " + replaced.join(", "));
  const inherited = template
    ? await vision(
        readingPrompt(
          "Plan the differences needed to fit the picked puppet to the approved figure.",
          differences + sourceRule,
          {
            parts: template.rig.parts,
            nearPictures: template.rig.nearPictures,
            pictures: pictureIds(template.rig),
            cycles: template.rig.cycles,
          },
        ),
        [aligned, template.sheet, ...originals, ...views],
        castPlanning(template.rig),
        "short",
      )
    : undefined;
  const planned =
    inherited?.plan ??
    (input.paint || input.joint
      ? await vision(
          readingPrompt(
            "Plan the cut-out parts for the requested movements.",
            (input.specs ? supplied : planParts) + sourceRule,
            { requested, specs: input.specs, nearPictures: input.rig?.nearPictures },
          ),
          [aligned, ...originals, ...views],
          planning.transform((value) => unpack(value, input)),
          "short",
        )
      : undefined);
  if (inherited) warnings.push(...inherited.changes);
  if (planned) reviewNotes.push(...planned.warnings);
  warnings.push(...reviewNotes);
  const writingSource = planned?.writing.length ? originals[0] : undefined;
  const edit =
    writingSource && hasTransparency(side)
      ? await restoreWriting(side, [aligned, writingSource], planned!.writing, paint, vision)
      : undefined;
  if (edit?.fault) warnings.push("Using original for writing. " + edit.fault);
  const raster = edit?.raster ?? side;
  const reference = edit?.reference ?? aligned;
  const gait = planned?.biped ? gaitNote : "";
  const specs = planned?.specs ?? input.specs!;
  const ids = specs.flatMap((p) => Object.keys(p.pictures));
  const missing = ids.filter((k) => !parts[k]);
  const pairs = planned?.pairs ?? new Pairing([], input.rig);
  function resolve(readings: Assessment[], rig?: Rig) {
    return readings.map((item) => {
      const name = item.picture.trim();
      if (ids.includes(name)) return { ...item, picture: name };
      const pictures =
        rig?.parts.find((p) => p.name === name)?.pictures ??
        pairs.copies.find((p) => p.name === name)?.pictures ??
        Object.keys(specs.find((p) => p.name === name)?.pictures ?? {});
      return pictures.length === 1 ? { ...item, picture: pictures[0]! } : item;
    });
  }
  const sheet = missing.length
    ? await paintParts(
        planned!.pictures.filter((p) => missing.includes(p.id)),
        planned!.writing,
        raster,
        reference,
        edit?.raster ? undefined : writingSource,
        dir,
        vision,
        paint,
        nativeAlpha,
        parts,
        hashes,
        warnings,
        reviewNotes,
        forecastRepairs,
        (items) => resolve(items, inherited?.rig ?? input.rig),
        (near) => {
          const { id, part } = pairs.split(near.id);
          if (ids.some((k) => k.toLowerCase() === id.toLowerCase()))
            throw new InputError("Duplicate picture " + id);
          ids.push(id);
          missing.push(id);
          return {
            id,
            part,
            nearPicture: near.id,
            side: "far",
            box: near.box,
            value: near.shared + ". Far left copy, show the inner surface, even if hidden.",
          };
        },
      )
    : undefined;
  const farLists = new Map(pairs.copies.map((copy) => [copy.name, pairs.ordered(copy, ids)]));
  const paintedRig = inherited?.rig ?? input.rig;
  if (paintedRig && input.paint) {
    pairs.replacePictures(paintedRig.parts);
    for (const id of ids) paintedRig.images[id] = id + ".png";
  }
  const figure = planned ? silhouette(raster) : undefined;
  async function assemble(
    parts: Parts<Raster>,
    requests: Assessment[],
    reviewNotes: string[],
    repaint?: { original: ReturnType<typeof image>; faults: Record<string, string[]> },
  ) {
    const warnings: string[] = [];
    const matches: Match[] = [];
    let assembled = parts;
    let choice: z.output<typeof paintChoice> | undefined;
    const comparison = repaint && {
      fit: fit.extend({ paintChoice }),
      correction: correction.extend({ paintChoice }),
      images: [repaint.original],
      data: { repaintFaults: repaint.faults },
      rules: paintComparison,
    };
    const ordinary = { fit, correction, images: [], data: {}, rules: "" };
    function candidate(rig: Rig, notes: string[]) {
      pairs.save(rig);
      const faults = paintFaults(requests);
      const remaining = [...notes, ...reviewNotes];
      const last = matches.at(-1);
      const score = last && "after" in last ? last.after : 0;
      const images = input.rig ? finished(rig, parts, missing) : assembled;
      if (input.rig) warnings.push(...attachmentWarnings(rig, images));
      for (const part of rig.parts) delete part.wide;
      return {
        rig,
        images,
        warnings,
        matches,
        remaining,
        faults,
        score,
        choice,
        partEdges: edges(rig, images),
      };
    }

    const fitState: { fitted: Set<string>; placed: Set<string>; ratio?: number } = {
      fitted: new Set(),
      placed: new Set(),
    };
    function edges(rig: Rig, images: Parts<Raster>) {
      return partEdges(rig, images, planned?.pictures ?? [], raster, figure, fitState.ratio);
    }
    function checkedPictures(rig: Rig) {
      if (input.rig) return { images: parts, figure };
      const prepared = prepareFit(rig, parts, missing, figure);
      const faults = attachmentWarnings(rig, prepared.images);
      if (faults.length) throw new AttachmentMiss(faults.join("\n"));
      return prepared;
    }
    function measure(
      rig: Rig,
      prepared: ReturnType<typeof prepareFit>,
      changes?: JointChanges,
      concerns: string[] = [],
    ) {
      if (input.rig || !missing.length) return false;
      const refused: string[] = [];
      const match = fitStanding(
        rig,
        parts,
        missing,
        raster,
        fitState,
        changes && { ...changes, refused },
        prepared,
      );
      assembled = prepared.images;
      matches.push(match);
      concerns.push(...refused);
      warnings.push(...refused);
      const close =
        !repaint &&
        !paintFaults(requests).size &&
        !reviewNotes.length &&
        !edit?.fault &&
        "after" in match &&
        match.after >= 0.95 &&
        match.overlap >= 0.95;
      if (!close) return false;
      // The sampled score cannot see a faded rim. Give both new and cast
      // joints their first visual review, including an empty edge list.
      if (matches.length === 1 && rig.parts.some((p) => p.parent && !isFar(p) && p.soft))
        return false;
      // A cast may have lost a planted part. Even an exact standing
      // silhouette cannot settle that movement correction.
      try {
        validate(rig, assembled);
        return true;
      } catch {
        return false;
      }
    }
    if (!input.joint && input.rig) {
      checkRig(input.rig, parts);
      return candidate(structuredClone(input.rig), []);
    }
    const pictures = image(numbered(ids.map((k) => parts[k]!)), "pictures");
    const images = Object.fromEntries(ids.map((k) => [k, k + ".png"]));
    if (inherited) {
      let rig = structuredClone(inherited.rig);
      // The inherited joints first meet the new paint here. A bad starting
      // pose needs the first fit even when its silhouette looks right.
      const initial = prepareFit(rig, parts, missing, figure);
      assembled = initial.images;
      let faults = attachmentWarnings(rig, assembled);
      const dimensions = ids.map((k, i) => [i + 1, k, parts[k]!.width, parts[k]!.height]);
      let retry = "";
      let valid = !faults.length;
      const close = valid && measure(rig, initial);
      for (let look = 0; !close && look < 2; look++) {
        const compare = !choice && comparison ? comparison : ordinary;
        const assembly = partReference(
          {
            role: "assembly",
            path: "review.png",
            bytes: review(rig, assembled, raster, []),
          },
          {},
        );
        const result = await vision(
          readingPrompt("Check the adapted puppet for remaining faults.", fitting + compare.rules, {
            ...compare.data,
            ...correctionScope(rig, fitState.fitted),
            partEdges: edges(rig, assembled),
            rig,
            dimensions,
            faults: retry ? [...faults, ...reviewNotes, retry] : [...faults, ...reviewNotes],
          }) + gait,
          [reference, pictures, assembly, ...compare.images],
          compare.fit.transform((value) => {
            const changes = jointChanges(rig, fitState.fitted, value.parts, {
              height: value.height,
              moment: (name, i) =>
                Object.hasOwn(value.cycles, name) ? result.rig.cycles[name]!.moments[i] : undefined,
            });
            const result = correct(rig, parts, value);
            return {
              ...result,
              choice: "paintChoice" in value ? value.paintChoice : undefined,
              changes,
              prepared: checkedPictures(result.rig),
            };
          }),
          "correction",
          { rejected: look > 0 && valid, attachmentMiss: !look },
        ).catch((error: unknown) => {
          if (!look && error instanceof AttachmentMiss) {
            retry = "Rejected first fit: " + error.message;
            warnings.push(retry);
            return;
          }
          if (
            !look ||
            !valid ||
            !(
              error instanceof InvalidReading ||
              (error instanceof ProviderError && error.providerCode === "length")
            )
          )
            throw error;
          warnings.push("Rejected second fit: " + error.message);
        });
        if (!result) continue;
        choice ??= result.choice;
        valid = true;
        requests.push(...resolve(result.assessments, result.rig));
        warnings.push(...result.faults);
        measure(result.rig, result.prepared, result.changes, result.faults);
        rig = result.rig;
        if (result.reason) warnings.push(result.reason);
        faults = result.faults;
        if (!faults.length) break;
      }
      return candidate(rig, faults);
    }
    const context = {
      specs: specs.map((spec) => ({
        ...spec,
        side: planned?.parts.find((p) => p.name === spec.name)?.side,
      })),
      farCopies: Object.fromEntries(farLists),
      requested,
      pictures: ids.map((k, i) => [i + 1, k, parts[k]!.width, parts[k]!.height]),
      ...(input.rig && { fixedParts: input.rig.parts, height: input.rig.height }),
    };
    const fixed = input.rig;
    const reply = fixed
      ? motion.transform((info) => ({
          ...info,
          height: fixed.height,
          parts: structuredClone(fixed.parts),
        }))
      : joints.transform((info) => {
          const lists = new Map(specs.map((spec) => [spec.name, Object.keys(spec.pictures)]));
          for (const [name, list] of farLists) lists.set(name, list);
          const missing = new Set(lists.keys());

          const parts = info.parts.map((part) => {
            if (input.paint && !lists.has(part.name) && !missing.has(part.name))
              throw new InputError("Unclassified copy " + part.name);
            const pictures = partPictures(lists, part);
            missing.delete(part.name);
            return { ...part, pictures };
          });
          if (missing.size) throw new InputError("Missing parts " + [...missing].join(", "));
          if (planned) classifyTops(parts, planned.parts);
          pairs.replacePictures(parts);
          return { ...info, parts };
        });
    function placement(next: Rig) {
      checkRig(next, parts);
      if (!fixed) orderSoftLimbs(next);
      return { next, prepared: checkedPictures(next) };
    }
    const readingSchema = reply.transform((info) => {
      const rest = Object.fromEntries(info.parts.map((p) => [p.name, p.rest]));
      const cycles = Object.fromEntries(
        Object.keys(requested).map((k) => {
          const cycle = info.cycles[k];
          if (!cycle) throw new InputError("Missing cycle " + k);
          const moments = cycle.moments.map((m) => ({ ...m, angles: { ...rest, ...m.angles } }));
          return [k, { ...cycle, moments }];
        }),
      );
      const next: Rig = {
        images,
        ...(fixed?.liveSoft && { liveSoft: fixed.liveSoft }),
        height: info.height,
        parts: info.parts,
        cycles: { ...input.rig?.cycles, ...cycles },
      };
      return {
        ...placement(next),
        changes: undefined,
        choice: undefined,
        assessments: [],
        notes: info.warnings,
        report: info.warnings,
        clean: false,
      };
    });
    let rig: Rig | undefined;
    let retry = "";
    let concerns: string[] = [];
    for (let round = 0; round < 3; round++) {
      const current: Rig | undefined = rig;
      const compare = !choice && comparison ? comparison : ordinary;
      const schema = current
        ? compare.correction.transform((value) => {
            const { faults, change, assessments } = value;
            const changes = jointChanges(current, fitState.fitted, change.parts, {
              height: change.height,
              moment: (name, i) => change.cycles?.[name]?.moments?.[i],
            });
            const next = corrected(current, change, Object.keys(requested), !!fixed);
            const report =
              faults.length || Object.keys(change).length
                ? [`Correction ${round}: ${faults.join(", ")} ${JSON.stringify(change)}`]
                : [];
            return {
              ...placement(next),
              changes:
                changes.faults.size || changes.conflicts.size || change.cycles
                  ? changes
                  : undefined,
              choice: "paintChoice" in value ? value.paintChoice : undefined,
              assessments: assessments ?? [],
              notes: faults,
              report,
              clean: !faults.length,
            };
          })
        : readingSchema;
      if (current && fixed) assembled = finished(current, parts, missing);
      const reading = await vision(
        (current
          ? readingPrompt(
              "Correct visible faults in the assembled puppet.",
              correctPrompt + compare.rules,
              {
                ...compare.data,
                ...correctionScope(current, fitState.fitted),
                partEdges: edges(current, assembled),
                ...context,
                round,
                rootHeights: bodyHeights(current, assembled, Object.keys(requested)),
                rig: current,
                concerns: [...concerns, ...reviewNotes],
                retry,
              },
            )
          : readingPrompt("Place joints and animate the requested movements.", jointPrompt, {
              ...context,
              retry,
            })) + gait,
        current
          ? [
              reference,
              pictures,
              partReference(
                {
                  role: "assembly",
                  path: "review.png",
                  bytes: review(current, assembled, raster, []),
                },
                {},
              ),
              ...compare.images,
            ]
          : [reference, pictures],
        schema,
        current ? "correction" : "joints",
        // A rejection determines the next prompt. Only replace it if no rig
        // survived and this is the final opportunity to produce one.
        { rejected: round < 2 || !!current },
      ).catch((error: unknown) => {
        if (
          !(
            error instanceof InvalidReading ||
            (error instanceof ProviderError && error.providerCode === "length")
          )
        )
          throw error;
        if (!current && (repaint || round === 2)) throw error;
        warnings.push("Rejected joint reading " + (round + 1) + ": " + error.message);
        retry = error.message;
      });
      if (!reading) continue;
      choice ??= reading.choice;
      retry = "";
      requests.push(...resolve(reading.assessments, reading.next));
      warnings.push(...reading.report);
      concerns = reading.notes;
      rig = reading.next;
      const close = measure(rig, reading.prepared, reading.changes, concerns);
      if (!concerns.length && (reading.clean || close)) break;
    }
    return candidate(rig!, concerns);
  }

  const first = await assemble(parts, sheet?.requests ?? [], reviewNotes);
  let best = first;
  const replace = new Map([...first.faults].filter(([id]) => missing.includes(id)));
  if (sheet && replace.size) {
    try {
      const skipped = await withRepaint(async () => {
        const comparison = {
          original: partReference(
            {
              role: "original",
              path: "original.png",
              bytes: review(first.rig, first.images, raster, []),
            },
            {},
          ),
          faults: Object.fromEntries([...replace].map(([id, lines]) => [id, [...lines]])),
        };
        // A supplied rig without new motion has no fitting review.
        const replacement = await sheet.repaint(
          replace,
          input.joint
            ? undefined
            : (images) => {
                const rig = structuredClone(first.rig);
                const assembly = review(rig, finished(rig, images, missing), raster, []);
                return {
                  ...comparison,
                  assembly: partReference(
                    { role: "assembly", path: "review.png", bytes: assembly },
                    {},
                  ),
                };
              },
        );
        const added = [...new Set(replacement.warnings)].filter(
          (note) => !reviewNotes.includes(note),
        );
        const second = await assemble(
          replacement.images,
          [...replacement.requests, ...sheet.requests.filter((r) => !replace.has(r.picture))],
          [...reviewNotes, ...added],
          comparison,
        );
        const choice = replacement.choice ?? second.choice;
        if (!choice) throw new InputError("No valid review of replacement");
        validate(second.rig, second.images);
        if (choice === "replacement" || (choice === "same" && second.score > first.score)) {
          best = second;
          warnings.push(...added);
        }
        warnings.push(
          "Review repaint " +
            [...replace.keys()].join(", ") +
            (best === first ? ": kept original" : ": kept replacement"),
        );
      });
      if (skipped) warnings.push(skipped);
    } catch (error) {
      warnings.push(
        "Kept original after failed review repaint: " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  const { rig, images, matches, remaining, faults } = best;
  const unresolved = [...faults].map(([id, lines]) => id + ": " + [...lines].join("; "));
  warnings.push(...best.warnings, ...unresolved, ...rootWarnings(rig, images));
  for (const [key, raster] of Object.entries(images)) {
    if (raster === parts[key]) continue;
    parts[key] = raster;
    hashes[key] = sha256(encodePng(raster));
  }
  return {
    raster,
    rig,
    warnings,
    matches,
    partEdges: best.partEdges,
    reviewNotes: [...unresolved, ...remaining],
  };
}
