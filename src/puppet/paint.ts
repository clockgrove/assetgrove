import { EmptyImageError } from "../gateway/empty-image.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { OutputSettingsError } from "../image-output.ts";
import { InputError, ProviderError } from "../errors.ts";
import { decodeImage, encodePng, opaqueBox, type Raster } from "../image/raster.ts";
import type { Box } from "../types.ts";
import { crop } from "../image/region.ts";
import { flipHorizontal, resampleTo } from "../image/resample.ts";
import { partReference, sha256 } from "../request.ts";
import { settledAlpha, despill, liftKey } from "../sheet/key.ts";
import { hasTransparency } from "../sheet/slice.ts";
import { combine, numbered, shapes } from "./cut.ts";
import {
  assessment,
  assessments,
  paintChoice,
  paintComparison,
  paintFaults,
  type Assessment,
} from "./repaint.ts";
import { reading, labelPrompt, paintReview } from "./prompts.ts";

export function image(raster: Raster, path: string) {
  return partReference({ role: path, path: path + ".png", bytes: encodePng(raster) }, {});
}
export type Vision = <T>(
  prompt: string,
  images: ReturnType<typeof image>[],
  schema: z.ZodType<T>,
  kind: "short" | "joints" | "correction",
  replay?: { rejected: boolean; attachmentMiss?: boolean; failures?: boolean },
) => Promise<T>;
export type Paint = (
  prompt: string,
  images: ReturnType<typeof image>[],
  purpose?: "writing",
) => Promise<Uint8Array>;

export const writingEdit = `Picture 1 is a mirror image of a figure, so its writing is backwards. Picture 2 is the same figure before mirroring, where the writing is right.
Paint picture 1 again with only the writing changed: every letter and number stands in the same place, size and slant, and reads the right way round, as in picture 2. Everything else stays exactly as it is in picture 1: pose, outline, hands, colours and painting.
Return one figure, alone, on a fully transparent background.`;

export const writingCheck = reading(
  "Read the writing on this figure from its picture alone.",
  `Include every visible occurrence, even when the same text appears twice.
Where only some of an inscription is in view, transcribe only the visible portion.`,
);
export const texts = z
  .array(z.string().trim().min(1))
  .describe(
    "Exact texts and numbers in any script, one string per inscription including repeats, empty if absent.",
  );
const direction = z
  .enum(["right", "mirrored", "absent"])
  .describe(
    "Mirrored if any writing or digits read backwards, right if all read correctly, absent if none.",
  );

const inscription = z.strictObject({
  text: z.string().trim().min(1).describe("Exact visible writing or digits in any script."),
  partial: z
    .boolean()
    .describe(
      "True if only some of this inscription is in view: the rest is behind something, curves around the body out of sight or is cut off at an edge.",
    ),
});
const inscriptions = z
  .array(inscription)
  .describe("One entry per visible inscription, empty if absent.");
type Inscription = z.infer<typeof inscription>;

function matchesWriting({ text, partial }: Inscription, planned: string) {
  return partial ? planned.includes(text) : planned === text;
}

function sameInscriptions(actual: Inscription[], expected: string[]) {
  if (actual.length !== expected.length) return false;
  // A fragment may fit several originals. Reassign earlier matches to make room.
  const assigned = new Map<number, Inscription>();
  function place(read: Inscription, seen: Set<number>): boolean {
    return expected.some((planned, i) => {
      if (seen.has(i) || !matchesWriting(read, planned)) return false;
      seen.add(i);
      const previous = assigned.get(i);
      if (previous && !place(previous, seen)) return false;
      assigned.set(i, read);
      return true;
    });
  }
  return actual.every((read) => place(read, new Set()));
}

export async function restoreWriting(
  side: Raster,
  references: ReturnType<typeof image>[],
  expected: string[],
  paint: Paint,
  vision: Vision,
) {
  const target = opaqueBox(side, undefined, 32);
  if (!target) return { fault: "No visible figure in the approved cut-out." };
  let fault = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = fault ? writingEdit + "\nCorrect this fault: " + fault : writingEdit;
    try {
      const bytes = await paint(prompt, references, "writing");
      let edited: Raster;
      try {
        edited = decodeImage(bytes);
      } catch {
        fault = "The returned image could not be decoded.";
        continue;
      }
      const raster = restoreFrame(edited, side, target);
      if (!raster) {
        fault =
          "The outline does not match picture 1. Return a single figure without extra copies.";
        continue;
      }
      const reference = image(raster, "approved");
      const result = await vision(
        writingCheck,
        [reference],
        z.strictObject({ writing: direction, texts: inscriptions }),
        "short",
        { rejected: true, failures: true },
      );
      if (result.writing === "right" && sameInscriptions(result.texts, expected))
        return { raster, reference };
      fault = `Writing ${result.writing}, expected ${JSON.stringify(expected)}, read ${JSON.stringify(result.texts)}`;
    } catch (error) {
      if (error instanceof EmptyImageError) return { fault: error.message };
      if (error instanceof OutputSettingsError)
        fault = "The returned picture did not match the requested canvas settings.";
      else if (error instanceof ProviderError || error instanceof InputError)
        fault =
          error instanceof ProviderError
            ? "The provider failed to return the edit or its reading."
            : "The edit or its writing could not be read.";
      else throw error;
    }
  }
  return { fault };
}

// Fit all visible pixels together so a second copy counts against the overlap.
function restoreFrame(edited: Raster, side: Raster, to: Box) {
  const box = opaqueBox(edited, undefined, 32);
  if (!box) return;
  const from = crop(edited, box);
  const scale = Math.min(to.width / from.width, to.height / from.height);
  const offset = {
    x: to.x + (to.width - from.width * scale) / 2,
    y: to.y + (to.height - from.height * scale) / 2,
  };
  const result = resampleTo(from, scale, offset, side, "antialiased");
  let intersection = 0,
    union = 0;
  for (let i = 3; i < result.data.length; i += 4) {
    const a = result.data[i]! >= 32;
    const b = side.data[i]! >= 32;
    if (a || b) union++;
    if (a && b) intersection++;
  }
  if (intersection < 0.85 * union) return;
  for (let i = 3; i < result.data.length; i += 4) {
    if (result.data[i]! < 32 || side.data[i]! < 32)
      result.data.set(side.data.subarray(i - 3, i), i - 3);
    result.data[i] = side.data[i]!;
  }
  return result;
}

function matchScale(replacement: Raster, original: Raster, mayTrim: boolean) {
  // Removing a protrusion can shorten either edge. Fit inside the original bounds.
  const scale = mayTrim
    ? Math.min(original.width / replacement.width, original.height / replacement.height)
    : Math.max(original.width, original.height) / Math.max(replacement.width, replacement.height);
  if (scale === 1) return replacement;
  return resampleTo(
    replacement,
    scale,
    { x: 0, y: 0 },
    {
      width: Math.max(1, Math.round(replacement.width * scale)),
      height: Math.max(1, Math.round(replacement.height * scale)),
    },
    "antialiased",
  );
}

export const paintPrompt = `Paint just the listed parts of one cut-out puppet of the figure in picture 1 on a fully transparent background.
Leave wide gaps between parts.
The list's numbers and names only tell you which part is meant. Paint no captions, labels or numbers beside the parts. Keep writing that is on the figure itself.
Copy the figure's build, colours, clothes, line, light and way of painting.
Use one scale so the pieces together give the figure back.
Hang each limb straight down.
Give each joint a full round end as wide as the limb there and slightly longer than what shows.
A piece that tucks behind another has a firm, complete root, opaque to the edge.
A piece that lies over another where the approved figure shows no edge between them has no outline there, and its top thins softly into the same fur, skin or cloth.
Complete this piece where another part covers it, with only a small joint overlap.
Never include what this piece itself hides. Its boundary and leave-out instructions override any other description or reference.
Give alternatives the same joint ends.`;
const checkTask = "Classify each numbered cut-out of one figure from its picture alone.";
const checkRules = `One camera films the figure from its side.
Read each part as that camera sees it. Independently consider using the very same paint on the near outer and far inner surfaces. Identify evidence that rules out either use, including one-sided markings.
Ignore the board's number above each cut-out.
${paintReview}`;
export const checkPrompt = reading(checkTask, checkRules);
const classification = z.strictObject({
  assessments: assessment,
  number: z.number().int().positive().describe("Printed cut-out number."),
  what: z.string().trim().min(1).describe("What it shows in a few words."),
  points: z.enum(["left", "right", "none"]).describe("Edge its front points to, none if no front."),
  pair: z
    .boolean()
    .describe("A body has two of these, a left and a right. False for single parts and objects."),
  surface: z
    .enum(["outer", "inner", "either", "unsure"])
    .describe(
      "Which surface could show this paint? Judge the visible surface even when left or right is unclear.",
    ),
  shows: z.string().describe("For a pair, what in the paint shows which of the two this is."),
  side: z
    .enum(["left", "right", "unsure", "none"])
    .describe(
      "Body's own left or right, unsure if the paint gives no evidence, none for a non-pair.",
    ),
  writing: direction,
  texts: inscriptions,
});
const fraction = z.number().min(0).max(1);
export const box = z
  .strictObject({ left: fraction, top: fraction, right: fraction, bottom: fraction })
  .describe(
    "Bounding edges on the approved picture as fractions from top left, including visible detail.",
  )
  .refine((b) => b.left < b.right && b.top < b.bottom);
export type Picture = {
  id: string;
  part: string;
  shared?: string;
  nearPicture?: string | null;
  value: string;
  side: "near" | "far" | "single";
  box: z.output<typeof box>;
};

function pictureBox(side: Raster, b: Picture["box"]) {
  const x = Math.floor(b.left * side.width),
    y = Math.floor(b.top * side.height);
  return {
    x,
    y,
    width: Math.ceil(b.right * side.width) - x,
    height: Math.ceil(b.bottom * side.height) - y,
  };
}

function board(side: Raster, pictures: Picture[]) {
  return image(numbered(pictures.map(({ box }) => crop(side, pictureBox(side, box)))), "details");
}

export async function paintParts(
  pictures: Picture[],
  expectedTexts: string[],
  side: Raster,
  approved: ReturnType<typeof image>,
  writingSource: ReturnType<typeof image> | undefined,
  dir: string,
  vision: Vision,
  paint: Paint,
  nativeAlpha: boolean,
  parts: Record<string, Raster>,
  hashes: Record<string, string>,
  warnings: string[],
  reviewNotes: string[],
  forecastRepairs: (count: number) => void,
  resolve: (items: Assessment[]) => Assessment[],
  split: (near: Picture) => Picture,
) {
  const key = nativeAlpha ? undefined : liftKey(side);
  const background = key
    ? paintPrompt.replace(
        "fully transparent background",
        "solid flat " + key.colour + " background (exempt from the palette)",
      )
    : paintPrompt;
  function painter(list: Picture[], details: Picture[], corrections?: Map<string, Set<string>>) {
    const refs = [approved];
    const lines = [background];
    if (details.length) {
      refs.push(board(side, details));
      lines.push(
        "Use the enlarged details in picture 2 for scale and style in this order. Where a surface is hidden, follow its description, never copy the occluding surface: " +
          details.map((p) => p.id).join(", "),
      );
    }
    if (writingSource) {
      refs.push(writingSource);
      lines.push(
        `Use picture ${refs.length} only for the writing. Copy its letters and numbers exactly.`,
      );
    }
    for (const [i, p] of list.entries()) {
      const faults = corrections?.get(p.id);
      const correction = faults ? ". Correct this fault: " + [...faults].join(". ") : "";
      lines.push(`${i + 1}. ${p.part} / ${p.id}: ${p.value}${correction}`);
    }
    return async (file: string, faults: string[] = []) => {
      const bytes = await paint(
        [...lines, ...faults.map((f) => "Correct this fault: " + f)].join("\n"),
        refs,
      );
      await writeFile(join(dir, file + ".png"), bytes);
      const sheet = decodeImage(bytes);
      for (let i = 3; i < sheet.data.length; i += 4) sheet.data[i] = settledAlpha(sheet.data[i]!);
      if (key && !hasTransparency({ ...sheet })) despill(sheet, key);
      return sheet;
    };
  }
  const sheetPaint = painter(
    pictures,
    pictures.filter((p) => p.side === "far"),
  );
  const labels = z.strictObject({
    assessments,
    labels: z.array(
      z.strictObject({
        name: z.string().describe("Requested picture ID"),
        value: z.array(z.number().int()).describe("Shape numbers making up that picture"),
      }),
    ),
    faults: z.array(z.string()).describe("Sheet layout failures only."),
    warnings: z.array(z.string()).describe("Appearance concerns for review."),
  });
  async function group(sheet: Raster, list: Picture[]) {
    const ids = list.map((p) => p.id);
    const cuts = shapes(sheet);
    const board = image(numbered(cuts.map((c) => c.image)), "shapes");
    const answer = await vision(
      reading(
        "Match numbered shapes to requested pictures.",
        labelPrompt,
        list.map(({ id, part, value }) => ({ id, part, value })),
      ),
      [approved, board],
      labels,
      "short",
    );
    const faults = answer.faults;
    if (!hasTransparency(sheet)) faults.push("Separate all pictures from the background");
    const used = new Set<number>();
    const groups = new Map<string, number[]>();
    for (const { name, value } of answer.labels) {
      if (!ids.includes(name) || groups.has(name)) faults.push("Extra picture " + name);
      groups.set(name, value);
      for (const i of value) {
        if (i < 1 || i > cuts.length || used.has(i))
          faults.push("Joined or invalid shape " + i + " for " + name);
        used.add(i);
      }
    }
    for (const id of ids) if (!groups.get(id)?.length) faults.push("Missing " + id);
    cuts.forEach((_, i) => {
      if (!used.has(i + 1)) faults.push("Extra shape " + (i + 1));
    });
    // With one shape per picture in order, the classifier sees the same board.
    const unchanged =
      cuts.length === ids.length &&
      ids.every((id, i) => {
        const group = groups.get(id);
        return group?.length === 1 && group[0] === i + 1;
      });
    return {
      ...answer,
      board: unchanged ? board : undefined,
      cut: (id: string) => combine(groups.get(id)!.map((i) => cuts[i - 1]!)),
    };
  }
  let sheetBoard: ReturnType<typeof image> | undefined;
  let requests: Assessment[] = [];
  let faults: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const sheet = await sheetPaint("sheet-" + attempt, faults);
    const answer = await group(sheet, pictures);
    warnings.push(...answer.warnings);
    faults = answer.faults;
    if (faults.length) {
      if (attempt === 2)
        throw new InputError("Puppet sheet failed twice in " + dir + ": " + faults.join(", "));
      warnings.push("Repaint: " + faults.join(", "));
      continue;
    }
    reviewNotes.push(...answer.warnings);
    sheetBoard = answer.board;
    requests = resolve(answer.assessments);
    for (const { id } of pictures) parts[id] = answer.cut(id);
    break;
  }
  type Comparison = {
    assembly: ReturnType<typeof image>;
    original: ReturnType<typeof image>;
    faults: Record<string, string[]>;
  };
  async function check(
    list: Picture[],
    images = parts,
    board?: ReturnType<typeof image>,
    comparison?: Comparison,
  ) {
    const schema = z
      .strictObject({ readings: z.array(classification).length(list.length) })
      .refine(
        ({ readings }) =>
          readings.every((r) => r.number <= list.length) &&
          new Set(readings.map((r) => r.number)).size === list.length,
      );
    const compared = schema.safeExtend({ paintChoice });
    const answer = await vision<z.output<typeof schema> | z.output<typeof compared>>(
      comparison
        ? reading(
            checkTask,
            checkRules +
              "\nClassify only the cut-outs in image 1. For the paint comparison use the approved figure in image 2." +
              paintComparison,
            { repaintFaults: comparison.faults },
          )
        : checkPrompt,
      [
        board
          ? { ...board, role: "cutouts", path: "cutouts.png" }
          : image(numbered(list.map((p) => images[p.id]!)), "cutouts"),
        ...(comparison ? [approved, comparison.assembly, comparison.original] : []),
      ],
      comparison ? compared : schema,
      "short",
    );
    let choice = "paintChoice" in answer ? answer.paintChoice : undefined;
    const checks = answer.readings
      .sort((a, b) => a.number - b.number)
      .map((r, i) => {
        const p = list[i]!;
        const faults = [];
        if (r.writing === "mirrored") faults.push("mirrored writing");
        if (r.writing === "right" && !r.texts.length) faults.push("unreadable writing");
        for (const read of r.texts) {
          if (!expectedTexts.some((planned) => matchesWriting(read, planned)))
            faults.push("unexpected writing " + read.text);
        }
        let side = r.side;
        if (r.points === "left") {
          if (r.writing === "absent" && !r.texts.length) {
            images[p.id] = flipHorizontal(images[p.id]!);
            // The comparison showed the assembly before this flip.
            choice = undefined;
            if (side === "left") side = "right";
            else if (side === "right") side = "left";
          } else faults.push("points left");
        }
        const wrongNear = side === "left" || r.surface === "inner";
        const wrongFar = side === "right" || r.surface === "outer";
        const separate = !!p.shared && !faults.length && wrongNear !== wrongFar;
        if (p.side === "near" && wrongNear) faults.push("wrong near side " + side + " " + r.shows);
        if ((p.side === "far" || p.shared) && wrongFar)
          faults.push("wrong far side " + side + " " + r.shows);
        return {
          faults,
          separate,
          wrongNear,
          assessments: r.assessments.map((item) => ({ ...item, picture: p.id })),
        };
      });
    return { checks, choice };
  }
  const targets = new Map(pictures.map((p) => [p.id, p]));
  const { checks: wrong } = await check(pictures, parts, sheetBoard);
  forecastRepairs(wrong.filter(({ faults }) => faults.length).length);
  for (const [i, p] of pictures.entries()) {
    let reading = wrong[i]!;
    // A common fault can hide a side mismatch. Once the common fault is fixed,
    // keep a valid use and give the other use its own repair.
    for (let attempt = 0; reading.faults.length; attempt++) {
      const { faults, separate, wrongNear } = reading;
      const old = [...requests.filter((item) => item.picture === p.id), ...reading.assessments];
      requests = requests.filter((item) => item.picture !== p.id);
      const concerns = paintFaults(old).get(p.id);
      const far = separate ? split(p) : undefined;
      let target = p;
      if (far) {
        const near = {
          ...p,
          shared: undefined,
          value: p.shared + ". Near right copy, show the outer surface.",
        };
        parts[far.id] = parts[p.id]!;
        targets.set(far.id, far);
        targets.set(p.id, near);
        target = wrongNear ? near : far;
        const kept = wrongNear ? far : near;
        requests.push(...old.map((item) => ({ ...item, picture: kept.id })));
      }
      warnings.push("Repaint " + target.part + " / " + target.id + ": " + faults.join(", "));
      const sheet = await painter([target], [target])(
        "repair-" + (i + 1) + (attempt ? "-split" : ""),
        [...faults, ...(concerns ?? [])],
      );
      const cuts = shapes(sheet);
      if (!cuts.length || !hasTransparency(sheet))
        throw new InputError("Invalid replacement for " + target.id + ": " + faults.join(", "));
      parts[target.id] = matchScale(combine(cuts), parts[p.id]!, !!concerns);
      reading = (await check([target])).checks[0]!;
      if (!attempt && reading.separate) {
        forecastRepairs(1);
        continue;
      }
      if (reading.faults.length)
        throw new InputError(
          "Puppet part " +
            target.part +
            " / " +
            target.id +
            " failed twice: " +
            reading.faults.join(", "),
        );
      if (far) hashes[far.id] = sha256(encodePng(parts[far.id]!));
    }
    requests.push(...reading.assessments);
    hashes[p.id] = sha256(encodePng(parts[p.id]!));
  }
  async function repaint(
    faults: Map<string, Set<string>>,
    compare?: (images: Record<string, Raster>) => Comparison,
  ) {
    const list = [...targets.values()].filter((p) => faults.has(p.id));
    const sheet = await painter(list, list, faults)("review-repaint");
    const answer = await group(sheet, list);
    if (answer.faults.length) throw new InputError(answer.faults.join(", "));
    const images = { ...parts };
    for (const { id } of list) images[id] = matchScale(answer.cut(id), parts[id]!, true);
    const { checks, choice } = await check(list, images, undefined, compare?.(images));
    for (const check of checks) {
      if (check.faults.length) throw new InputError(check.faults.join(", "));
    }
    return {
      images,
      choice,
      warnings: answer.warnings,
      requests: [...resolve(answer.assessments), ...checks.flatMap((c) => c.assessments)],
    };
  }
  return { requests, repaint };
}
