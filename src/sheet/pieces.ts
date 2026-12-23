import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Caller } from "../calls.ts";
import { InputError } from "../errors.ts";
import { decodeImage, encodePng, opaqueBox, type Raster } from "../image/raster.ts";
import { crop } from "../image/region.ts";
import { resampleTo } from "../image/resample.ts";
import { provenanceOf, writeRun } from "../loop.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../metadata.ts";
import type { PromptPolicyRecord } from "../policy/text.ts";
import { sha256 } from "../request.ts";
import type { WorkPlan } from "../runs/plan.ts";
import { resolveStyle } from "../style.ts";
import type {
  AssetSpec,
  LoadedReference,
  Provenance,
  Size,
  StyleBible,
  TargetProfile,
} from "../types.ts";
import { matteFigure } from "./matte.ts";
import { wholeImageFigure } from "./slice.ts";

export function gridFor(size: string | undefined, frame: Size, count: number) {
  const [width, height] = (size ?? "").split("x").map(Number);
  if (![frame.width, frame.height].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new InputError("piece frame dimensions must be positive integers");
  if (!width || !height || width < frame.width || height < frame.height)
    throw new InputError("the sheet route needs a size that fits a profile frame");
  const across = Math.floor(width / frame.width),
    down = Math.floor(height / frame.height);
  // Maximise the smaller scale factor while keeping the minimum sheet count.
  const capacity = Math.min(count, across * down);
  let columns = across,
    rows = down,
    best = 0;
  for (let x = 1; x <= Math.min(capacity, across); x++) {
    const y = Math.ceil(capacity / x);
    const scale = Math.min(width / x / frame.width, height / y / frame.height);
    if (y <= down && scale > best) {
      columns = x;
      rows = y;
      best = scale;
    }
  }
  return { columns, rows, capacity };
}

type Grid = ReturnType<typeof gridFor>;
export function recognitionPrompt(grid: Grid, pieces: AssetSpec[]) {
  return [
    `Inspect this ${grid.columns} column by ${grid.rows} row sheet independently. Identify the actual drawing in each cell, left to right then top to bottom. Repeats are possible. Do not infer from order. Return only a JSON array with one entry per cell: the numeric ID below, null for empty or a short string describing an unrecognised drawing. Multiple drawings in one cell are unrecognised.`,
    ...pieces.map((p, i) => `${i + 1}: ${p.assetId}`),
  ].join("\n");
}

interface Request {
  pieces: AssetSpec[];
  profile: { value: TargetProfile; dir: string };
  bible: { value: StyleBible; dir: string };
  style: string;
  grid: Grid;
  recognition: string;
  maxOutputTokens: number;
  frame: Size;
  work: WorkPlan;
  specDir: string;
  caller: Caller;
  target: string;
  promptPolicy?: PromptPolicyRecord;
}

// Register the entire cell at one scale. Fitting each silhouette would enlarge seedlings to adult height.
function register(raw: Raster, frame: Size, style: ReturnType<typeof resolveStyle>) {
  if (raw.width < frame.width || raw.height < frame.height) return;
  const { image } = matteFigure(wholeImageFigure(raw), style);
  const box = opaqueBox(image, undefined, 128);
  if (
    !box ||
    box.x === 0 ||
    box.y === 0 ||
    box.x + box.width === raw.width ||
    box.y + box.height === raw.height
  )
    return;
  const scale = Math.min(frame.width / raw.width, frame.height / raw.height);
  const anchor = { x: Math.floor(frame.width / 2), y: frame.height - 1 };
  const offset = {
    x: anchor.x - scale * (box.x + box.width / 2),
    y: frame.height - scale * (box.y + box.height),
  };
  const pixels = resampleTo(image, scale, offset, frame, style.edges);
  const bounds = opaqueBox(pixels, undefined, 128);
  if (!bounds) return;
  return { pixels, anchor, bounds, scale, offset };
}

async function stage(
  request: Request,
  spec: AssetSpec,
  registered: NonNullable<ReturnType<typeof register>>,
  provenance: Provenance,
) {
  const { work, profile, specDir, frame, target } = request;
  const { anchor, bounds, pixels } = registered;
  const runDir = join(work.runDir, "pieces", spec.assetId);
  const file = `${spec.assetId}.png`;
  const digitalSourceType = DIGITAL_SOURCE_TYPES.generated;
  const bytes = embedDigitalSourceType(encodePng(pixels), "image/png", digitalSourceType, {
    models: provenance.models,
  });
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, file), bytes);
  await writeRun(runDir, {
    runId: `${work.digest.slice(0, 16)}-${spec.assetId}`,
    runDir,
    createdAt: provenance.finishedAt,
    spec,
    specDir,
    profile: profile.value,
    profileDir: profile.dir,
    bibleVersion: provenance.bibleVersion,
    capUsd: work.capUsd,
    estimateUsd: work.forecastUsd,
    spentUsd: provenance.costUsd,
    requested: 1,
    filtered: 0,
    errors: [],
    candidates: [
      {
        id: "c1",
        file,
        mediaType: "image/png",
        extension: "png",
        sha256: sha256(bytes),
        reasons: [
          {
            check: "piece",
            passed: true,
            source: "deterministic",
            reason: "visible registered cutout",
          },
        ],
        fields: { frames: { ...frame, count: 1 }, anchor, bounds },
        provenance: {
          ...provenance,
          digitalSourceType,
          ...(request.promptPolicy && { promptPolicy: request.promptPolicy }),
        },
      },
    ],
  });
  return { run: runDir, candidate: "c1", target };
}

const labels = z.array(z.union([z.number().int(), z.string().max(160), z.null()]));
function identify(text: string) {
  try {
    return (
      labels.safeParse(JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1))).data ??
      []
    );
  } catch {
    return [];
  }
}

export async function drawPieces(request: Request) {
  const { pieces, profile, bible, caller, grid, work, frame } = request;
  const { columns, rows, capacity } = grid;
  const style = resolveStyle(profile.value.style, bible.value.palette);
  const staged = new Map<string, Awaited<ReturnType<typeof stage>>>();
  const reports = [];
  const refs: LoadedReference[] = [];
  let pending = pieces;
  for (let pass = 1; pass <= 2 && pending.length; pass++) {
    const duplicates = new Set<string>();
    const unrecognised = [];
    for (let start = 0; start < pending.length; start += capacity) {
      const wanted = pending.slice(start, start + capacity);
      const prompt = [
        request.style,
        "Draw game pieces in one style on a solid contrasting flat background. Same camera, lighting and scale across states, including growth. Leave a clear margin on every side. No text, labels, grid lines, shadows or scenery.",
        ...(refs.length
          ? [
              "Use the first sheet only as a style and scale reference. Draw only the listed pieces.",
            ]
          : []),
        `Use exactly ${columns} equal columns and ${rows} equal rows. One piece per cell in reading order, leave all other cells blank.`,
        ...wanted.map(
          (p, i) =>
            `${i + 1}. ${p.subject} in state ${p.fields?.["state"]}. ${bible.value.subjects?.[p.subject!]?.description ?? ""}`,
        ),
      ].join("\n");
      const seed = Number.parseInt(sha256(Buffer.from(prompt)).slice(0, 8), 16);
      const first = caller.records.length;
      const sent = await caller.imageSent("sheet", prompt, refs, seed);
      const sheet = decodeImage(sent.image.bytes);
      const sheetId = `pass-${pass}-sheet-${1 + start / capacity}`;
      const reference = {
        ...sent.image,
        path: sheetId,
        role: "piece sheet",
        sha256: sha256(sent.image.bytes),
      };
      if (!refs.length) refs.push(reference);
      const answer = await caller.vision("vision", request.recognition, [reference], {
        maxOutputTokens: request.maxOutputTokens,
      });
      const ids = identify(answer);
      const calls = caller.records.slice(first);
      const width = Math.floor(sheet.width / columns),
        height = Math.floor(sheet.height / rows);
      for (let i = 0; i < rows * columns; i++) {
        const id = ids[i];
        const spec = typeof id === "number" ? pieces[id - 1] : undefined;
        const cell = {
          x: Math.floor(((i % columns) * sheet.width) / columns),
          y: Math.floor((Math.floor(i / columns) * sheet.height) / rows),
          width,
          height,
        };
        const registered = register(crop(sheet, cell), frame, style);
        if (!spec || !registered) {
          if (id !== null || registered)
            unrecognised.push({
              sheet: sheetId,
              cell: i + 1,
              expected: wanted[i]?.assetId,
              observed: spec?.assetId ?? id ?? null,
            });
          continue;
        }
        if (staged.has(spec.assetId)) {
          duplicates.add(spec.assetId);
          continue;
        }
        const { scale, anchor, offset } = registered;
        const provenance = provenanceOf(
          { kind: "generate-pieces" },
          calls,
          sent.prompt,
          { sheet: reference.sha256, cell, scale, anchor, offset, frame, frameCount: 1 },
          bible.value,
          profile.value,
          calls.some((c) => c.seed !== undefined) ? seed : undefined,
          bible.dir,
        );
        staged.set(spec.assetId, await stage(request, spec, registered, provenance));
      }
    }
    pending = pieces.filter((p) => !staged.has(p.assetId));
    reports.push({
      pass,
      missing: pending.map((p) => p.assetId),
      duplicates: [...duplicates],
      unrecognised,
    });
  }
  const paths = pieces.flatMap((p) =>
    staged.has(p.assetId) ? [join(staged.get(p.assetId)!.run, `${p.assetId}.png`)] : [],
  );
  if (pending.length) return { complete: false, reports, paths };
  const batch = join(work.runDir, "pick.json");
  await writeFile(
    batch,
    JSON.stringify(
      pieces.map((p) => staged.get(p.assetId)),
      null,
      2,
    ),
  );
  return { complete: true, reports, paths, batch };
}
