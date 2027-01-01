import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Caller } from "../calls.ts";
import { InputError, ProviderError } from "../errors.ts";
import { FIGURE_ROOM, touchedSides } from "../figure-room.ts";
import {
  decodePng,
  decodeImage,
  encodePng,
  opaqueBox,
  type Raster,
  stripBounds,
} from "../image/raster.ts";
import { crop } from "../image/region.ts";
import { resampleTo } from "../image/resample.ts";
import { provenanceOf, writeRun } from "../loop.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../metadata.ts";
import type { PromptPolicyRecord } from "../policy/text.ts";
import { nativeAlphaRoute } from "../image-output.ts";
import { groundColour } from "../image/ground.ts";
import { groundLine, sha256 } from "../request.ts";
import type { WorkPlan } from "../runs/plan.ts";
import { resolveStyle } from "../style.ts";
import type {
  AssetSpec,
  CallRecord,
  LoadedReference,
  Provenance,
  Size,
  StyleBible,
  TargetProfile,
} from "../types.ts";
import type { PickedPieces } from "./picked-pieces.ts";
import { reviewPieces } from "./piece-display.ts";
import { matteFigure } from "./matte.ts";
import { isCutOut } from "../postprocess.ts";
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
export function recognitionPrompt(grid: Grid, pieces: AssetSpec[], restyle = false) {
  return [
    `Inspect this ${grid.columns} column by ${grid.rows} row sheet independently. Identify the actual drawing in each cell, left to right then top to bottom. Repeats are possible. Do not infer from order. Return only a JSON array with one entry per cell: the numeric ID below, null for empty or a short string describing an unrecognised drawing. Multiple drawings in one cell are unrecognised.`,
    ...(restyle
      ? ["For any cell with visible words, return the words as a string instead of an ID."]
      : []),
    ...pieces.map((p, i) => `${i + 1}: ${p.assetId}`),
  ].join("\n");
}

export function pieceLine(p: AssetSpec, bible: StyleBible) {
  return `${p.subject} in state ${p.fields?.["state"]}. ${bible.subjects?.[p.subject!]?.description ?? ""}`;
}

export function sheetPrompt(
  style: string,
  grid: Grid,
  bible: StyleBible,
  wanted: AssetSpec[],
  reference: boolean,
  picked?: PickedPieces,
  ground?: string,
) {
  const instructions = [
    ...(picked
      ? [
          "Image 1 is the old set in cell order. Use it only for what each piece is and its state. Ignore its style and colours. Paint in the new style described here.",
        ]
      : []),
    ...(picked?.palette ? ["Use image 2 only for the new colour palette."] : []),
    ...(reference
      ? [
          picked
            ? "Use the last image only for the new style and scale. Draw only the listed pieces."
            : "Use the first sheet only as a style and scale reference. Draw only the listed pieces.",
        ]
      : []),
  ];
  const background = ground ? `. ${groundLine(ground)}` : " on a transparent background.";
  const prompt = [
    style,
    `Draw game pieces in one style${background} Nothing on a piece fades into the background: show a light by brightening the piece itself, with no glow, halo or rays around it. Same camera, lighting and scale across states, including growth. ${FIGURE_ROOM} No text, labels, grid lines, shadows or scenery.`,
    ...instructions,
    `Use exactly ${grid.columns} equal columns and ${grid.rows} equal rows. One piece per cell in reading order, leave all other cells blank.`,
    ...wanted.map((p, i) => `${i + 1}. ${pieceLine(p, bible)}`),
  ].join("\n");
  const labels = picked
    ? instructions
    : reference
      ? ["Reference image (piece sheet): use it as the instructions below describe."]
      : [];
  return { prompt, layout: { style: "", labels, subject: prompt } };
}

interface Request {
  pieces: AssetSpec[];
  picked?: PickedPieces;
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

function cutout(
  raw: Raster,
  sourceAlpha: boolean,
  frame: Size,
  style: ReturnType<typeof resolveStyle>,
) {
  if (raw.width < frame.width || raw.height < frame.height) return;
  const { image } = matteFigure(wholeImageFigure(raw, undefined, sourceAlpha), style);
  const box = opaqueBox(image, undefined, 128);
  if (!box) return;
  const sides = touchedSides(image);
  if (sides.length) return { sides };
  const scale = Math.min(frame.width / raw.width, frame.height / raw.height);
  return { png: encodePng(image), box, scale };
}

type Cutout = Extract<ReturnType<typeof cutout>, { scale: number }>;
interface Found {
  spec: AssetSpec;
  cut: Cutout;
  calls: CallRecord[];
  prompt: string;
  seed: number;
  sheet: string;
  cell: Size & { x: number; y: number };
}

// Fit whole cells together. Fitting silhouettes would enlarge seedlings to adult height.
function register(
  { png, box }: Cutout,
  scale: number,
  frame: Size,
  style: ReturnType<typeof resolveStyle>,
) {
  const anchor = { x: Math.floor(frame.width / 2), y: frame.height - 1 };
  const offset = {
    x: anchor.x - scale * (box.x + box.width / 2),
    y: frame.height - scale * (box.y + box.height),
  };
  const pixels = resampleTo(decodePng(png), scale, offset, frame, style.edges);
  const bounds = stripBounds(pixels, frame, 1, style.alpha.threshold);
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
    spentUsd: provenance.costUsd ?? 0,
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

const label = z.union([z.number().int(), z.string().max(160), z.null()]);
function identify(text: string) {
  try {
    const cells = z
      .array(z.unknown())
      .parse(JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1)));
    return cells.map((cell: unknown) => {
      const parsed = label.safeParse(cell);
      return parsed.success ? parsed.data : JSON.stringify(cell).slice(0, 160);
    });
  } catch (cause) {
    // Drawing again cannot repair an answer that was cut off.
    throw new ProviderError(
      "the recognition answer is not a complete JSON array; pass another --round to draw again",
      { cause },
    );
  }
}

export async function drawPieces(request: Request) {
  const { pieces, profile, bible, caller, grid, work, frame } = request;
  const { columns, rows, capacity } = grid;
  const style = resolveStyle(profile.value.style, bible.value.palette);
  const found = new Map<string, Found>();
  const scales = new Map<string, number>();
  const staged = new Map<string, Awaited<ReturnType<typeof stage>>>();
  const reports = [];
  const { picked } = request;
  let firstSheet: LoadedReference | undefined;
  let display: Awaited<ReturnType<typeof reviewPieces>> | undefined;
  let pending = pieces;
  for (let pass = 1; pass <= 2 && pending.length; pass++) {
    const duplicates = new Set<string>();
    const unrecognised = [];
    const attempted = new Set<string>();
    for (let start = 0; start < pending.length; start += capacity) {
      const wanted =
        pass === 1
          ? pending.slice(start, start + capacity)
          : pending
              .filter((p) => !found.has(p.assetId))
              .sort((a, b) => Number(attempted.has(a.assetId)) - Number(attempted.has(b.assetId)))
              .slice(0, capacity);
      if (!wanted.length) break;
      for (const p of wanted) attempted.add(p.assetId);
      const identity = picked ? [picked.identity(wanted, grid)] : [];
      const ground = nativeAlphaRoute(caller.route("sheet"))
        ? undefined
        : await groundColour(bible.value.palette, identity);
      const { prompt, layout } = sheetPrompt(
        request.style,
        grid,
        bible.value,
        wanted,
        !!firstSheet,
        picked,
        ground,
      );
      const seed = Number.parseInt(sha256(Buffer.from(prompt)).slice(0, 8), 16);
      const first = caller.records.length;
      const refs = [
        ...identity,
        ...(picked?.palette ? [picked.palette] : []),
        ...(firstSheet ? [firstSheet] : []),
      ];
      const sent = await caller.imageSent("sheet", prompt, refs, seed, {
        layout,
        transparent: true,
      });
      const sheet = decodeImage(sent.image.bytes);
      const sourceAlpha = isCutOut(sheet);
      const sheetId = `pass-${pass}-sheet-${1 + start / capacity}`;
      const reference = {
        ...sent.image,
        path: sheetId,
        role: "piece sheet",
        sha256: sha256(sent.image.bytes),
      };
      firstSheet ??= reference;
      const answer = await caller.vision("vision", request.recognition, [reference], {
        maxOutputTokens: request.maxOutputTokens,
      });
      const ids = identify(answer);
      const calls = caller.records.slice(first);
      const width = Math.floor(sheet.width / columns),
        height = Math.floor(sheet.height / rows);
      let retained: string | undefined;
      for (let i = 0; i < rows * columns; i++) {
        const id = ids[i];
        const spec = typeof id === "number" ? pieces[id - 1] : undefined;
        const cell = {
          x: Math.floor(((i % columns) * sheet.width) / columns),
          y: Math.floor((Math.floor(i / columns) * sheet.height) / rows),
          width,
          height,
        };
        const cut = cutout(crop(sheet, cell), sourceAlpha, frame, style);
        if (!spec || !cut || cut.sides) {
          if (cut?.sides && !retained) {
            await mkdir(work.runDir, { recursive: true });
            const extension = /^image\/([a-z0-9]+)/i.exec(sent.image.mediaType)?.[1] ?? "bin";
            retained = join(work.runDir, `${sheetId}.${extension}`);
            await writeFile(retained, sent.image.bytes);
            const provenance = provenanceOf(
              { kind: "generate-pieces" },
              calls,
              sent.prompt,
              {
                sheet: sheetId,
                sha256: reference.sha256,
                mediaType: sent.image.mediaType,
                columns,
                rows,
              },
              bible.value,
              profile.value,
              calls.some((c) => c.seed !== undefined) ? seed : undefined,
              bible.dir,
            );
            await writeFile(retained + ".json", JSON.stringify(provenance, null, 2) + "\n");
          }
          if (id !== null || cut)
            unrecognised.push({
              sheet: sheetId,
              cell: i + 1,
              ...(cut?.sides && { sides: cut.sides, path: retained }),
              expected: wanted[i]?.assetId,
              observed: spec?.assetId ?? id ?? null,
            });
          continue;
        }
        if (found.has(spec.assetId)) {
          duplicates.add(spec.assetId);
          continue;
        }
        found.set(spec.assetId, {
          spec,
          cut,
          calls,
          prompt: sent.prompt,
          seed,
          sheet: reference.sha256,
          cell,
        });
        scales.set(spec.subject!, Math.min(scales.get(spec.subject!) ?? 1, cut.scale));
      }
    }
    // A larger repair cell can reduce the scale of an earlier state.
    const ready = new Map<string, NonNullable<ReturnType<typeof register>>>();
    for (const [id, { spec, cut }] of found) {
      const registered = register(cut, scales.get(spec.subject!)!, frame, style);
      if (!registered) {
        found.delete(id);
        continue;
      }
      ready.set(id, registered);
    }
    pending = pieces.filter((p) => !found.has(p.assetId));
    if (pass === 2 || !pending.length) {
      for (const [id, registered] of ready) {
        const { spec, calls, prompt, seed, sheet, cell } = found.get(id)!;
        const { scale, anchor, offset } = registered;
        const provenance = provenanceOf(
          { kind: "generate-pieces" },
          calls,
          prompt,
          { sheet, cell, scale, anchor, offset, frame, frameCount: 1 },
          bible.value,
          profile.value,
          calls.some((c) => c.seed !== undefined) ? seed : undefined,
          bible.dir,
        );
        staged.set(id, await stage(request, spec, registered, provenance));
      }

      if (profile.value.pieceDisplay && ready.size) {
        const frames = pieces.flatMap(({ assetId: id }) => {
          const registered = ready.get(id);
          return registered ? [{ id, pixels: registered.pixels }] : [];
        });
        display = await reviewPieces(work.runDir, frames, profile.value.pieceDisplay, style.edges);
      }
    }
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
  const result = { reports, paths, ...(display && { display }) };
  if (pending.length) return { complete: false, ...result };
  const batch = join(work.runDir, "pick.json");
  await writeFile(
    batch,
    JSON.stringify(
      pieces.map((p) => staged.get(p.assetId)),
      null,
      2,
    ),
  );
  return { complete: true, ...result, batch };
}
