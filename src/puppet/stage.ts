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
  correct,
  delta,
  fit,
  orderSoftLimbs,
  partPictures,
  pictureIds,
  soft,
} from "./cast.ts";
import { numbered } from "./cut.ts";
import { isPuppetRun, readPuppet } from "./store.ts";
import { corrected, correction } from "./correction.ts";
import { review } from "./review.ts";
import { fitStanding, type Match } from "./fit.ts";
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
        side: z
          .enum(["near", "far", "single"])
          .describe(
            "Near for the camera side or a shared pair, far for a separately painted opposite part, single for an unpaired part.",
          ),
        pictures: z
          .array(
            z.strictObject({
              name: id.describe("Unique picture ID."),
              value: sentence.describe("What this piece is, its boundaries and exclusions."),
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
function unpack(plan: z.output<typeof planning>, fixed?: ReturnType<typeof checkList>) {
  // The first picture is the one a puppet shows by itself. Supplied lists keep their order.
  if (!fixed)
    for (const p of plan.parts) p.pictures.sort((a, b) => Number(b.shown) - Number(a.shown));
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
  if (new Set(pictures.map((p) => p.id)).size !== pictures.length)
    throw new InputError("Duplicate planned picture");
  if (fixed) {
    const expected = fixed.flatMap((p) => Object.keys(p.pictures).map((id) => [p.name, id]));
    if (
      expected.length !== pictures.length ||
      expected.some(([part, id]) => !pictures.some((p) => p.part === part && p.id === id))
    )
      throw new InputError("Changed supplied picture list");
  }
  if (fixed)
    for (const pic of pictures)
      pic.value = fixed.find((p) => p.name === pic.part)!.pictures[pic.id]!;
  return { ...plan, pictures, specs: fixed ?? specs };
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
          angles: named(z.number()).describe("Local clockwise degrees by part"),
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
) {
  const aligned = image(side, "approved");
  const originals = original ? [image(original, "original")] : [];
  const sourceRule = original
    ? "\nUse the original picture only for writing.\nLocate all boxes on picture 1."
    : "";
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
            pictures: pictureIds(template.rig),
            cycles: template.rig.cycles,
          },
        ),
        [aligned, template.sheet, ...originals],
        planning.extend(delta.shape).transform((value) => {
          const plan = unpack(value);
          const result = adapt(template.rig, value, plan.pictures);
          return { ...result, plan };
        }),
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
            { requested, specs: input.specs },
          ),
          [aligned, ...originals],
          planning.transform((value) => unpack(value, input.specs)),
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
  const specs = input.specs ?? planned!.specs;
  const ids = specs.flatMap((p) => Object.keys(p.pictures));
  const missing = ids.filter((k) => !parts[k]);
  if (missing.length)
    await paintParts(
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
    );
  const matches: Match[] = [];
  const fitState = { fitted: new Set<string>() };
  function measure(rig: Rig) {
    if (input.rig || !missing.length) return false;
    const match = fitStanding(rig, parts, missing, raster, fitState);
    matches.push(match);
    const close =
      !reviewNotes.length &&
      !edit?.fault &&
      "after" in match &&
      match.after >= 0.95 &&
      match.overlap >= 0.95;
    if (!close) return false;
    // A cast may have lost a planted part. Even an exact standing
    // silhouette cannot settle that movement correction.
    try {
      validate(rig, finished(rig, parts, missing));
      return true;
    } catch {
      return false;
    }
  }
  function finish(rig: Rig) {
    for (const [key, raster] of Object.entries(finished(rig, parts, missing))) {
      if (raster === parts[key]) continue;
      parts[key] = raster;
      hashes[key] = sha256(encodePng(raster));
    }
    // It corrected this painting alone. The next one, here or in a cast, must start at its own width.
    for (const part of rig.parts) delete part.wide;
  }
  if (!input.joint && input.rig) {
    checkRig(input.rig, parts);
    finish(input.rig);
    return { raster, rig: input.rig, warnings, reviewNotes, matches };
  }
  const pictures = image(numbered(ids.map((k) => parts[k]!)), "pictures");
  const images = Object.fromEntries(ids.map((k) => [k, k + ".png"]));
  if (inherited) {
    let rig = inherited.rig;
    let faults: string[] = [];
    const dimensions = ids.map((k, i) => [i + 1, k, parts[k]!.width, parts[k]!.height]);
    const close = measure(rig);
    for (let look = 0; !close && look < 2; look++) {
      const assembly = partReference(
        {
          role: "assembly",
          path: "review.png",
          bytes: review(rig, finished(rig, parts, missing), raster, []),
        },
        {},
      );
      const result = await vision(
        readingPrompt("Check the adapted puppet for remaining faults.", fitting, {
          ...correctionScope(rig, fitState.fitted),
          rig,
          dimensions,
          faults: [...faults, ...reviewNotes],
        }) + gait,
        [reference, pictures, assembly],
        fit.transform((value) => correct(rig, parts, value)),
        "correction",
        { rejected: look > 0 },
      ).catch((error: unknown) => {
        if (
          !look ||
          !(
            error instanceof InvalidReading ||
            (error instanceof ProviderError && error.providerCode === "length")
          )
        )
          throw error;
        warnings.push("Rejected second fit: " + error.message);
      });
      if (!result) break;
      rig = result.rig;
      measure(rig);
      if (result.reason) warnings.push(result.reason);
      faults = result.faults;
      if (!faults.length) break;
      warnings.push(...faults);
    }
    finish(rig);
    return { raster, rig, warnings, matches, reviewNotes: [...faults, ...reviewNotes] };
  }
  const context = {
    specs: specs.map((spec) => ({
      ...spec,
      side: planned?.parts.find((p) => p.name === spec.name)?.side,
    })),
    requested,
    pictures: ids.map((k, i) => [i + 1, k, parts[k]!.width, parts[k]!.height]),
    ...(input.rig && { fixedParts: input.rig.parts, height: input.rig.height }),
  };
  const fixed = input.rig;
  const reply = fixed
    ? motion.transform((info) => ({ ...info, height: fixed.height, parts: fixed.parts }))
    : joints.transform((info) => {
        const lists = new Map(specs.map((spec) => [spec.name, Object.keys(spec.pictures)]));
        const missing = new Set(lists.keys());
        const parts = info.parts.map((part) => {
          const pictures = partPictures(lists, part);
          missing.delete(part.name);
          return { ...part, pictures };
        });
        if (missing.size) throw new InputError("Missing parts " + [...missing].join(", "));
        return { ...info, parts };
      });
  const readingSchema = reply.transform((info) => {
    const cycles = Object.fromEntries(Object.keys(requested).map((k) => [k, info.cycles[k]!]));
    const next: Rig = {
      images,
      ...(fixed?.liveSoft && { liveSoft: fixed.liveSoft }),
      height: info.height,
      parts: info.parts,
      cycles: { ...input.rig?.cycles, ...cycles },
    };
    checkRig(next, parts);
    return { next, notes: info.warnings, report: info.warnings, clean: false };
  });
  let rig: Rig | undefined;
  let retry = "";
  let concerns: string[] = [];
  for (let round = 0; round < 3; round++) {
    const current: Rig | undefined = rig;
    const schema = current
      ? correction.transform(({ faults, change }) => {
          const next = corrected(current, change, Object.keys(requested), !!fixed);
          checkRig(next, parts);
          const report =
            faults.length || Object.keys(change).length
              ? [`Correction ${round}: ${faults.join(", ")} ${JSON.stringify(change)}`]
              : [];
          return { next, notes: faults, report, clean: !faults.length };
        })
      : readingSchema;
    const assembled = current && finished(current, parts, missing);
    const reading = await vision(
      (current
        ? readingPrompt("Correct visible faults in the assembled puppet.", correctPrompt, {
            ...correctionScope(current, fitState.fitted),
            ...context,
            round,
            rootHeights: bodyHeights(current, assembled!, Object.keys(requested)),
            rig: current,
            concerns: [...concerns, ...reviewNotes],
            retry,
          })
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
                bytes: review(current, assembled!, raster, []),
              },
              {},
            ),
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
      if (!current && round === 2) throw error;
      warnings.push("Rejected joint reading " + (round + 1) + ": " + error.message);
      retry = error.message;
    });
    if (!reading) continue;
    retry = "";
    warnings.push(...reading.report);
    concerns = reading.notes;
    rig = reading.next;
    if (!fixed) orderSoftLimbs(rig);
    const close = measure(rig);
    if (reading.clean || (close && !concerns.length)) break;
  }
  finish(rig!);
  return { raster, rig: rig!, warnings, matches, reviewNotes: [...concerns, ...reviewNotes] };
}
