import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { OutputSettingsError } from "../image-output.ts";
import { InputError } from "../errors.ts";
import { decodeImage, encodePng, type Raster } from "../image/raster.ts";
import { crop } from "../image/region.ts";
import { flipHorizontal, resampleTo } from "../image/resample.ts";
import { partReference, sha256 } from "../request.ts";
import { settledAlpha, despill, liftKey } from "../sheet/key.ts";
import { components, hasTransparency, unionBox } from "../sheet/slice.ts";
import { combine, numbered, shapes, type Shape } from "./cut.ts";
import { silhouette } from "./review.ts";
import { reading, labelPrompt } from "./prompts.ts";

export function image(raster: Raster, path: string) {
  return partReference({ role: path, path: path + ".png", bytes: encodePng(raster) }, {});
}
export type Vision = <T>(
  prompt: string,
  images: ReturnType<typeof image>[],
  schema: z.ZodType<T>,
  kind: "short" | "joints" | "correction",
  replayRejected?: boolean,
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
Where another part covers an inscription, transcribe only the visible portion.`,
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
  covered: z.boolean().describe("Another part covers the rest of this inscription."),
});
const inscriptions = z
  .array(inscription)
  .describe("One entry per visible inscription, empty if absent.");
type Inscription = z.infer<typeof inscription>;

function matchesWriting({ text, covered }: Inscription, planned: string) {
  return covered ? planned.includes(text) : planned === text;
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
  pictures: Picture[],
) {
  const target = writingOutline(side) ?? gradientOutline(side);
  if (!target && hasTransparency(side))
    throw new InputError("Cannot identify the approved outline for the writing edit");
  let fault = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = fault ? writingEdit + "\nCorrect this fault: " + fault : writingEdit;
    let bytes: Uint8Array;
    try {
      bytes = await paint(prompt, references, "writing");
    } catch (error) {
      if (!(error instanceof OutputSettingsError)) throw error;
      fault = "The returned picture did not match the requested canvas settings.";
      continue;
    }
    const edited = decodeImage(bytes);
    const outline = writingOutline(edited);
    let raster = outline && restoreFrame(edited, side, outline, target, pictures);
    // A cast shadow can connect to the feet on both flat and shaded grounds.
    // Try excluding low contrast pixels, still requiring the same outline match.
    if (!raster && outline && target && !hasTransparency(side)) {
      const unshaded = gradientOutline(side, 60);
      if (unshaded) raster = restoreFrame(edited, side, outline, unshaded, pictures);
    }
    if (!raster) {
      fault = "The figure's outline does not match picture 1.";
      continue;
    }
    const reference = image(raster, "approved");
    const result = await vision(
      writingCheck,
      [reference],
      z.strictObject({ writing: direction, texts: inscriptions }),
      "short",
    );
    if (result.writing === "right" && sameInscriptions(result.texts, expected))
      return { raster, reference };
    fault = `Writing ${result.writing}, expected ${JSON.stringify(expected)}, read ${JSON.stringify(result.texts)}`;
  }
  throw new InputError("Puppet writing edit failed: " + fault);
}

// A colour close to the ground can be the jersey or its lettering. Only
// background reachable from the border lies outside the figure's outline.
function writingOutline(raster: Raster) {
  const outline = silhouette(raster, true);
  if (!outline) return;
  const { width, height, data } = outline.shape;
  const ground = new Uint8Array(width * height);
  for (let p = 0; p < ground.length; p++) ground[p] = data[4 * p + 3] ? 0 : 1;
  for (const { box, pixels } of components(ground, { x: 0, y: 0, width, height }, width)) {
    if (!box.x || !box.y || box.x + box.width === width || box.y + box.height === height) continue;
    for (const p of pixels) data.fill(255, 4 * p, 4 * p + 4);
  }
  return outline;
}

function byArea(a: Shape, b: Shape) {
  return b.image.width * b.image.height - a.image.width * a.image.height;
}

function fitScale(from: Raster, to: Pick<Raster, "width" | "height">) {
  return Math.min(to.width / from.width, to.height / from.height);
}

// Use the main piece as an anchor. Project detached pieces (such as a
// ball) into each candidate's frame so another copy isn't fitted with it.
function* figures(target: Raster, edited: Raster) {
  const [main, ...others] = shapes(target).sort(byArea);
  if (!main) return;
  const distance = ({ image }: Shape) =>
    Math.abs(Math.log((image.width * main.image.height) / (image.height * main.image.width)));
  const pieces = shapes(edited).sort((a, b) => distance(a) - distance(b) || byArea(a, b));
  for (const anchor of pieces) {
    if (!others.length) {
      yield anchor;
      continue;
    }
    const scale = fitScale(main.image, anchor.image);
    const group = [anchor];
    for (const part of others) {
      const x = anchor.x + (part.x - main.x + part.image.width / 2) * scale;
      const y = anchor.y + (part.y - main.y + part.image.height / 2) * scale;
      const match = pieces.find(
        (p) =>
          !group.includes(p) &&
          x >= p.x &&
          x < p.x + p.image.width &&
          y >= p.y &&
          y < p.y + p.image.height,
      );
      if (match) group.push(match);
    }
    if (group.length === 1) yield anchor;
    else
      yield {
        image: combine(group),
        x: Math.min(...group.map((p) => p.x)),
        y: Math.min(...group.map((p) => p.y)),
      };
  }
}

// A smooth ground can vary too much for a single colour key. Only use
// the corner gradient if it also explains the entire border.
function gradientOutline(side: Raster, tolerance = 1) {
  const { width, height, data } = side;
  if (width < 2 || height < 2 || hasTransparency(side)) return;
  const mask = { ...side, data: data.slice() };
  const last = 4 * (width - 1);
  const bottom = 4 * width * (height - 1);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const i = 4 * (y * width + x);
      let difference = 0;
      for (let c = 0; c < 3; c++) {
        const top = data[c]! * (1 - u) + data[last + c]! * u;
        const base = data[bottom + c]! * (1 - u) + data[bottom + last + c]! * u;
        difference = Math.max(difference, Math.abs(data[i + c]! - (top * (1 - v) + base * v)));
      }
      if (difference <= tolerance) mask.data[i + 3] = 0;
      else if (!x || !y || x === width - 1 || y === height - 1) return;
    }
  }
  return writingOutline(mask);
}

type Outline = NonNullable<ReturnType<typeof writingOutline>>;

// Without a source mask, keep detached pieces with the closest copy of the
// main figure. A second full-size copy must not widen the fitted bounds.
function unmaskedFigure(mask: Raster) {
  const pieces = shapes(mask).sort(byArea);
  const main = pieces[0];
  if (!main) return;
  const copies = pieces.filter(
    ({ image }) => image.height >= main.image.height * 0.8 && image.width >= main.image.width * 0.8,
  );
  const distance = (a: Shape, b: Shape) =>
    Math.hypot(
      a.x + a.image.width / 2 - b.x - b.image.width / 2,
      a.y + a.image.height / 2 - b.y - b.image.height / 2,
    );
  const group = pieces.filter((piece) =>
    copies.every((copy) => distance(piece, main) <= distance(piece, copy)),
  );
  return {
    image: combine(group),
    x: Math.min(...group.map((p) => p.x)),
    y: Math.min(...group.map((p) => p.y)),
  };
}

function restoreFrame(
  edited: Raster,
  side: Raster,
  outline: Outline,
  target: Outline | undefined,
  pictures: Picture[],
) {
  const to = target?.box ?? unionBox(pictures.map((p) => pictureBox(side, p.box)));
  const candidates = target
    ? figures(target.shape, outline.shape)
    : [unmaskedFigure(outline.shape)];
  for (const figure of candidates) {
    if (!figure) continue;
    const from = figure.image;
    const scale = fitScale(from, to);
    const offset = {
      x: to.x + (to.width - from.width * scale) / 2,
      y: to.y + (to.height - from.height * scale) / 2,
    };
    if (target) {
      const fitted = resampleTo(from, scale, offset, side, "antialiased");
      let intersection = 0,
        union = 0;
      for (let i = 3; i < fitted.data.length; i += 4) {
        const a = fitted.data[i]! >= 32;
        const b = target.shape.data[i]! > 0;
        if (a || b) union++;
        if (a && b) intersection++;
      }
      if (intersection < 0.85 * union) continue;
    }
    for (let y = 0; y < from.height; y++) {
      for (let x = 0; x < from.width; x++) {
        const i = 4 * (y * from.width + x);
        if (!from.data[i + 3]) continue;
        const j = 4 * ((figure.y + y) * edited.width + figure.x + x);
        from.data.set(edited.data.subarray(j, j + 4), i);
      }
    }
    const result = resampleTo(from, scale, offset, side, "antialiased");
    // Without a verified mask, stamping the original would leave a second figure.
    if (!target) return result;
    for (let i = 3; i < result.data.length; i += 4) {
      // Retain the approved background and any unpainted edge pixels.
      if (!result.data[i] || !target.shape.data[i])
        result.data.set(side.data.subarray(i - 3, i), i - 3);
      result.data[i] = side.data[i]!;
    }
    return result;
  }
}

function matchScale(replacement: Raster, original: Raster) {
  const scale =
    Math.max(original.width, original.height) / Math.max(replacement.width, replacement.height);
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
Copy the figure's build, colours, clothes, line, light and way of painting.
Use one scale so the pieces together give the figure back.
Hang each limb straight down.
Give each joint a full round end as wide as the limb there and slightly longer than what shows.
Thin the top softly where a limb runs into the body without an edge.
Complete what other parts hide.
Give alternatives the same joint ends.`;
export const checkPrompt = reading(
  "Classify each numbered cut-out of one figure from its picture alone.",
  `One camera films the figure from its side.
Read each part as that camera sees it.
Ignore the board's number above each cut-out.`,
);
const classification = z.strictObject({
  number: z.number().int().positive().describe("Printed cut-out number."),
  what: z.string().trim().min(1).describe("What it shows in a few words."),
  points: z.enum(["left", "right", "none"]).describe("Edge its front points to, none if no front."),
  pair: z
    .boolean()
    .describe("A body has two of these, a left and a right. False for single parts and objects."),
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
  dir: string,
  vision: Vision,
  paint: Paint,
  nativeAlpha: boolean,
  parts: Record<string, Raster>,
  hashes: Record<string, string>,
  warnings: string[],
  reviewNotes: string[],
  forecastRepairs: (count: number) => void,
) {
  const key = nativeAlpha ? undefined : liftKey(side);
  const background = key
    ? paintPrompt.replace(
        "fully transparent background",
        "solid flat " + key.colour + " background",
      )
    : paintPrompt;
  function painter(list: Picture[], details: Picture[]) {
    const refs = [approved];
    const lines = [background];
    if (details.length) {
      refs.push(board(side, details));
      lines.push(
        "Copy the enlarged details in picture 2 exactly into these pictures in order: " +
          details.map((p) => p.id).join(", "),
      );
    }
    lines.push(...list.map((p, i) => `${i + 1}. ${p.part} / ${p.id}: ${p.value}`));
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
    labels: z.array(
      z.strictObject({
        name: z.string().describe("Requested picture ID"),
        value: z.array(z.number().int()).describe("Shape numbers making up that picture"),
      }),
    ),
    faults: z.array(z.string()).describe("Sheet layout failures only."),
    warnings: z.array(z.string()).describe("Appearance concerns for review."),
  });
  const ids = pictures.map((p) => p.id);
  let faults: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const sheet = await sheetPaint("sheet-" + attempt, faults);
    const cuts = shapes(sheet);
    const answer = await vision(
      reading(
        "Match numbered shapes to requested pictures.",
        labelPrompt,
        pictures.map(({ id, part, value }) => ({ id, part, value })),
      ),
      [approved, image(numbered(cuts.map((c) => c.image)), "shapes")],
      labels,
      "short",
    );
    warnings.push(...answer.warnings);
    faults = answer.faults;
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
    if (faults.length) {
      if (attempt === 2)
        throw new InputError("Puppet sheet failed twice in " + dir + ": " + faults.join(", "));
      warnings.push("Repaint: " + faults.join(", "));
      continue;
    }
    reviewNotes.push(...answer.warnings);
    for (const id of ids) parts[id] = combine(groups.get(id)!.map((i) => cuts[i - 1]!));
    break;
  }
  async function check(list: Picture[]) {
    const schema = z
      .strictObject({ readings: z.array(classification).length(list.length) })
      .refine(
        ({ readings }) =>
          readings.every((r) => r.number <= list.length) &&
          new Set(readings.map((r) => r.number)).size === list.length,
      );
    const { readings } = await vision(
      checkPrompt,
      [image(numbered(list.map((p) => parts[p.id]!)), "cutouts")],
      schema,
      "short",
    );
    return readings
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
            parts[p.id] = flipHorizontal(parts[p.id]!);
            if (side === "left") side = "right";
            else if (side === "right") side = "left";
          } else faults.push("points left");
        }
        if ((p.side === "far" && side === "right") || (p.side === "near" && side === "left"))
          faults.push("wrong side " + side);
        return faults;
      });
  }
  const wrong = await check(pictures);
  forecastRepairs(wrong.filter((faults) => faults.length).length);
  for (const [i, p] of pictures.entries()) {
    if (wrong[i]!.length) {
      warnings.push("Repaint " + p.id + ": " + wrong[i]!.join(", "));
      const sheet = await painter([p], [p])("repair-" + (i + 1));
      const cuts = shapes(sheet);
      if (!cuts.length || !hasTransparency(sheet))
        throw new InputError("Invalid replacement for " + p.id + ": " + wrong[i]!.join(", "));
      parts[p.id] = matchScale(combine(cuts), parts[p.id]!);
      const [remaining] = await check([p]);
      if (remaining!.length)
        throw new InputError(
          "Puppet part " + p.part + " / " + p.id + " failed twice: " + remaining!.join(", "),
        );
    }
    hashes[p.id] = sha256(encodePng(parts[p.id]!));
  }
}
