/**
 * Sheet generation, the first animation technique: one request asks
 * the model for a whole animation as one contact sheet, which keeps identity consistent across frames,
 * and the sheet then goes through the same import path as a sheet made anywhere else.
 */
import { sourcePath } from "../image/region.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_KEY_FRAMES, keyIndexes, writeContactRows } from "../contact.ts";
import { InputError, ProviderError } from "../errors.ts";
import { FIGURE_ROOM } from "../figure-margin.ts";
import { checkIdentityRecord } from "../identity.ts";
import type { IdentityRecordCheck } from "../identity.ts";
import { resolveStyle } from "../style.ts";
import { nativeAlphaRoute } from "../image-output.ts";
import { groundColour } from "../image/ground.ts";
import { decodeImage } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import type { PlannedCall } from "../generators/generator.ts";
import { Budget } from "../budget.ts";
import { ledgerFor } from "../spend.ts";
import type { SpendLedger } from "../spend.ts";
import { Caller, concurrentCalls } from "../calls.ts";
import type { GenerationProvider } from "../gateway/provider.ts";
import { DEFAULT_CAP_USD } from "../loop.ts";
import {
  checkLikeness,
  frameGrid,
  loadBibleInputs,
  groundLine,
  loadReference,
  pixelAskLines,
  referenceLabel,
  PERSPECTIVE_ONLY,
  scaledLine,
  sha256,
  styleNotes,
  styleText,
  subjectOf,
  withNote,
} from "../request.ts";
import type { PromptLayout } from "../request.ts";
import type { BibleInputs, FrameGrid } from "../request.ts";
import { requireInsideProject } from "../bible.ts";
import {
  IDENTITY_CAST_OPERATION,
  IDENTITY_CHECK_OPERATION,
  SHEET_BLOB_OPERATION,
} from "../routes.ts";
import type { Routes } from "../routes.ts";
import type { AssetSpec, LoadedReference, StyleBible, TargetProfile } from "../types.ts";
import { importSheet } from "./import.ts";
import { isFacing } from "../animation/facing.ts";
import { SHEET_BLOB_LIMIT } from "./blobs.ts";
import { planGroupingCall } from "./group.ts";
import { SliceError } from "./slice.ts";
import type { ImportIdentity, MatteLimits } from "./import.ts";
import type { ImportRecord } from "./import.ts";
import type { Grouping, SliceOptions } from "./types.ts";
import { beatFrameIndex, NO_TEMPLATE, templatesFor } from "../animation/templates.ts";
import { planTemplateDecisions, TemplateChooser } from "../animation/template-choice.ts";
import type { TemplateChoice, TemplateRequest } from "../animation/template-choice.ts";
import type { MotionTemplate } from "../animation/types.ts";
import { assertOriginalDescription } from "../planning.ts";
import type { GenerationBrief } from "../planning.ts";

export interface GenerateSheetOptions {
  spec: AssetSpec;
  specDir: string;
  bible: StyleBible;
  bibleDir: string;
  profile: TargetProfile;
  /** The author's brief: what the strip is for and how it moves. Its words go into the sheet prompt. */
  brief?: GenerationBrief;
  /** The author's note of this round, appended to the sheet prompt. */
  note?: string;
  routes: Routes;
  /** The request's chosen style references, sent on the sheet call (src/style-references.ts). */
  styleReferences?: { operations: readonly string[]; references: LoadedReference[] };
  provider: GenerationProvider;
  /** Recorded in each call's route, for example `vercel-ai-gateway`. */
  providerName?: string;
  /** The cross-run spend ledger every paid call also reserves against (src/spend.ts). */
  ledger?: SpendLedger;
  importsDir: string;
  capUsd?: number;
  /**
   * The Budget every call reserves against, shared with other sheets of one run; `capUsd` is then
   * not used.
   */
  budget?: Budget;
  /** The run's log: a call that settles above its reservation is reported there. */
  log?: (message: string) => void;
  importId?: string;
  /** The run directory that gets the numbered contact sheet (`contact.png`) of the sheet's frames. */
  runDir?: string;
  slice?: SliceOptions;
  /** The matte checks' limit on the generated sheet's frames; the matte's default when unset. */
  matte?: MatteLimits;
  /**
   * Scores the generated sheet against a character's identity lock (see `ImportOptions`), through
   * this run's own budgeted caller; the scoring call is part of the reserved estimate.
   */
  identity?: Omit<ImportIdentity, "caller">;
  /**
   * Set only by `fill-facings`: the character's existing directions of this action, one frame
   * each, loaded by the caller with a role such as `existing direction east`, sent after the key
   * pose and subject references. When set (even empty) the prompt also states the spec's facing;
   * a plain `generate-sheet` request leaves it unset, so its prompt is unchanged.
   */
  directions?: LoadedReference[];
  now?: () => Date;
}

/** Columns of the requested sheet: a near-square grid, wider than tall. */
export function sheetColumns(count: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(count * 1.5)));
}

const BRIEF_FIELDS = new Set([
  "purpose",
  "appearsIn",
  "neighbouringAssets",
  "mood",
  "context",
  "adjustments",
  "ui",
]);

/** A brief file's value, checked as `plan` checks it: known fields, strings where strings belong, original wording. */
export function sheetBrief(value: unknown, allow: readonly string[] = []): GenerationBrief {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new InputError("brief must be an object");
  const brief = value as Record<string, unknown>;
  for (const key of Object.keys(brief))
    if (!BRIEF_FIELDS.has(key))
      throw new InputError(
        `unsupported brief field ${key}; constitutional overrides are forbidden`,
      );
  for (const key of ["purpose", "appearsIn", "mood", "context"])
    if (brief[key] !== undefined && typeof brief[key] !== "string")
      throw new InputError(`brief ${key} must be a string`);
  if (brief["ui"] !== undefined && typeof brief["ui"] !== "boolean")
    throw new InputError("brief ui must be a boolean");
  const neighbours = brief["neighbouringAssets"];
  if (
    neighbours !== undefined &&
    (!Array.isArray(neighbours) || neighbours.some((v) => typeof v !== "string"))
  )
    throw new InputError("neighbouringAssets must be a string array");
  for (const key of ["purpose", "appearsIn", "context"]) {
    const text = brief[key];
    if (typeof text === "string") assertOriginalDescription(text, allow);
  }
  return brief as GenerationBrief;
}

/** Generation assumes a cycle unless the chosen template explicitly says otherwise. */
export function promptLoops(template: MotionTemplate | undefined): boolean {
  return template?.loop !== false;
}

export function motionEnding(loop: boolean, medium: "sheet" | "video"): string {
  if (medium === "video")
    return loop
      ? "Repeat the cycle steadily so that the character returns to the first frame's pose."
      : "The action ends in its final pose at the end of the clip; it does not repeat.";
  return loop
    ? "Consecutive frames change only the pose, so the last frame flows back into the first."
    : "Consecutive frames change only the pose. The action plays once and ends in its final pose.";
}

/**
 * The family's motion as the sheet prompt states it: the template's description and beats, a held
 * pose when its silhouette barely changes, the loop; then the brief's purpose, setting and motion.
 */
export function motionLines(
  template: MotionTemplate | undefined,
  brief: GenerationBrief | undefined,
): string[] {
  const lines: string[] = [];
  if (template) {
    const beats = template.beats
      .map((b) =>
        b.at === 0
          ? `${b.name} from the first frame`
          : `${b.name} about ${Math.round(b.at * 100)}% through`,
      )
      .join(", then ");
    lines.push(
      `Motion: ${template.description ?? template.name}.${beats ? ` Beats, in order: ${beats}.` : ""}`,
    );
    if (template.silhouette.max <= 0.2)
      lines.push(
        `Hold the pose for the whole ${template.loop ? "cycle" : "action"}: the outline changes only a little from one frame to the next. Never show the character moving into or out of the pose.`,
      );
    if (template.loop)
      lines.push("The cycle loops: the last frame leads straight back into the first.");
  }
  if (brief?.purpose) lines.push(`Purpose: ${brief.purpose}.`);
  if (brief?.appearsIn) lines.push(`Seen in: ${brief.appearsIn}.`);
  if (brief?.context) lines.push(`What happens: ${brief.context}`);
  return lines;
}

const FACING_GLOSS: Record<string, string> = {
  north: "away from the viewer, a back view",
  south: "toward the viewer, a front view",
  east: "toward the right of the image",
  west: "toward the left of the image",
  northeast: "away from the viewer and to the right",
  southeast: "toward the viewer and to the right",
  southwest: "toward the viewer and to the left",
  northwest: "away from the viewer and to the left",
};

/**
 * The labelled layout's frame-by-frame guidance: each of the family's beats on its nearest
 * frame, and each other frame named as the in-between of the beats around it, so a model spreads
 * the action over every frame and draws every beat. None without beats or for one frame.
 */
export function frameGuidance(template: MotionTemplate | undefined, count: number): string[] {
  if (!template || template.beats.length === 0 || count < 2) return [];
  const beats = [...template.beats].sort((a, b) => a.at - b.at);
  const loop = promptLoops(template);
  const name = (b: { name: string }) => b.name.replace(/[-_]+/g, " ");
  // The frame each beat lands on; a beat whose frame an earlier beat took is left out.
  const at = new Map<number, (typeof beats)[number]>();
  for (const b of beats) {
    const frame = beatFrameIndex(template, b, count);
    if (!at.has(frame)) at.set(frame, b);
  }
  const lines = [
    `Frame by frame, the ${count} frames ${loop ? "make one cycle" : "show the action"}, each a small step on from the frame before:`,
  ];
  for (let i = 0; i < count; i++) {
    const beat = at.get(i);
    if (beat !== undefined) {
      lines.push(`Frame ${i + 1}: ${name(beat)}.`);
      continue;
    }
    const before = [...at.keys()].filter((f) => f < i).sort((x, y) => y - x)[0];
    const after = [...at.keys()].filter((f) => f > i).sort((x, y) => x - y)[0];
    const from = at.get(before ?? Math.max(...at.keys()))!;
    const to =
      after !== undefined ? at.get(after) : loop ? at.get(Math.min(...at.keys())) : undefined;
    lines.push(
      to === undefined
        ? `Frame ${i + 1}: ${name(from)}, held.`
        : `Frame ${i + 1}: between ${name(from)} and ${name(to)}.`,
    );
  }
  return lines;
}

/** The lines a faced spec adds to the sheet prompt; none without a facing. */
export function facingLines(spec: AssetSpec): string[] {
  if (spec.facing === undefined) return [];
  return [
    `Every frame shows the character facing ${spec.facing} (${FACING_GLOSS[spec.facing] ?? spec.facing}).`,
    "Keep any one-sided feature (a held item, an eye patch, a one-sided cape) on the same side of the character's body as in the references.",
  ];
}

function sheetGround(ground?: string): string {
  const background = ground ? `${groundLine(ground)} Keep it identical` : "Transparent background";
  return `${background} across the whole sheet, no grid lines, no borders, no text, no numbers, no shadow on the ground.`;
}

function sheetInstructions(
  spec: AssetSpec,
  grid: FrameGrid,
  loop: boolean,
  sheet: "a sprite sheet" | "one sheet",
) {
  const columns = sheetColumns(grid.count);
  const rows = Math.ceil(grid.count / columns);
  const draw = `Draw one complete "${spec.animationFamily}" ${loop ? "animation cycle" : "action"} of ${grid.count} frames, as ${sheet} of ${columns} columns and ${rows} rows of equal cells, frames in reading order (left to right, then top to bottom); leave any cell after the last frame empty.`;
  const continuity = `The same character in every frame: identical design, colours, proportions and scale. ${FIGURE_ROOM} Keep the feet on the same ground line in every cell. ${motionEnding(loop, "sheet")}`;
  return { draw, continuity };
}

/** The sheet request, composed from the spec and the bible, never typed freehand. */
export function buildSheetPrompt(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  inputs: BibleInputs,
  keyPose: boolean,
  motion: string[] = [],
  /** Set only for a `fill-facings` direction: the existing directions' roles; adds the facing lines. */
  directionRoles?: string[],
  loop = true,
): string {
  const subject = subjectOf(spec);
  const description = bible.subjects?.[subject]?.description;
  const { draw, continuity } = sheetInstructions(spec, grid, loop, "a sprite sheet");
  const roles = [
    ...(keyPose ? ["approved key pose"] : []),
    ...inputs.subject.map((r) => r.role),
    ...(directionRoles ?? []),
    "perspective sample",
    "palette swatch",
  ];
  return [
    `Animation contact sheet for the style bible version ${bible.version}.`,
    description ? `Subject: ${subject}, ${description}.` : `Subject: ${subject}.`,
    draw,
    ...(directionRoles ? facingLines(spec) : []),
    ...(directionRoles && directionRoles.length > 0
      ? [
          "The existing directions show the same character from other sides: keep its design, colours, proportions and scale.",
        ]
      : []),
    continuity,
    ...motion,
    ...(grid.artHeight === undefined
      ? [
          `Each frame will be scaled to a ${grid.frame.width}x${grid.frame.height} px game frame, so keep the silhouette readable.`,
        ]
      : pixelAskLines(grid, true)),
    `Reference images, in order: ${roles.join(", ")}. Match the identity to the subject references and the camera angle to the perspective sample.`,
    PERSPECTIVE_ONLY,
    `Palette: ${bible.palette.join(", ")}.`,
    "Paint albedo under a neutral key light, without baked directional shadows, highlights or emissive glow.",
    ...(bible.mood?.length ? [`Mood: ${bible.mood.join(", ")}.`] : []),
    ...styleNotes(spec, bible).map((note) => `Style note: ${note}`),
    sheetGround(inputs.ground),
  ].join("\n");
}

/**
 * The sheet's labelled layout, `buildSheetPrompt`'s counterpart on a Gemini image route:
 * one label per reference in `generateSheet`'s order (key pose, subject references, existing
 * directions, perspective sample, palette swatch).
 */
export function sheetLayout(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  inputs: BibleInputs,
  keyPose: boolean,
  motion: string[] = [],
  directionRoles?: string[],
  note?: string,
  loop = true,
): PromptLayout {
  const subject = subjectOf(spec);
  const description = bible.subjects?.[subject]?.description;
  const { draw, continuity } = sheetInstructions(spec, grid, loop, "one sheet");
  return {
    style: styleText(spec, bible, [
      "Paint albedo under a neutral key light, without baked directional shadows, highlights or emissive glow.",
    ]),
    labels: [
      ...(keyPose
        ? [
            "Approved key pose, the same character already in the game's art: keep its design, proportions and rendering.",
          ]
        : []),
      ...inputs.subject.map((r) => {
        const label = referenceLabel(r, bible);
        return spec.facing === undefined || typeof label !== "string"
          ? label
          : `${label} Where it shows the character from several sides, draw the side that faces ${spec.facing} (${FACING_GLOSS[spec.facing] ?? spec.facing}).`;
      }),
      ...(directionRoles ?? []).map(
        (role) =>
          `Existing direction (${role}) of the same character: keep its design, colours, proportions and scale.`,
      ),
      referenceLabel(inputs.perspective, bible),
      referenceLabel(inputs.palette, bible),
    ],
    subject: withNote(
      [
        description ? `Subject: ${subject}, ${description}.` : `Subject: ${subject}.`,
        draw,
        // Every faced sheet states its facing on this route, and restates it last.
        ...facingLines(spec),
        continuity,
        ...motion,
        ...(grid.artHeight === undefined
          ? [scaledLine(grid, "Each frame")]
          : pixelAskLines(grid, true)),
        sheetGround(inputs.ground),
        ...(spec.facing === undefined
          ? []
          : [
              `Check before drawing: the character faces ${spec.facing} (${FACING_GLOSS[spec.facing] ?? spec.facing}) in every frame.`,
            ]),
      ].join("\n"),
      note,
    ),
  };
}

/** The template request of a sheet spec's family: its family, subject and declared template. */
export function templateRequest(spec: AssetSpec): TemplateRequest {
  return {
    family: spec.animationFamily as string,
    subject: subjectOf(spec),
    ...(spec.template !== undefined && { declared: spec.template }),
  };
}

/**
 * The calls one generated sheet makes: the motion-template decision when the spec declares no
 * template and none is named for its family, the sheet itself, up to SHEET_BLOB_LIMIT `sheet-blob`
 * decisions on the blobs slicing cannot tell by area (an upper bound: the sheet is not made yet,
 * and a clean one makes none), then the grouping proposal.
 */
export function planSheet(spec: AssetSpec, profile: TargetProfile, routes: Routes): PlannedCall[] {
  checkLikeness(spec, false);
  if (!spec.animationFamily) throw new InputError("a sheet spec needs an animationFamily");
  const grid = frameGrid(spec, profile, 1);
  if (grid.count < 2) throw new InputError("a sheet spec needs frames.count of at least 2");
  return [
    ...planTemplateDecisions([templateRequest(spec)], templatesFor(profile), routes),
    ...["sheet", ...Array<string>(SHEET_BLOB_LIMIT).fill(SHEET_BLOB_OPERATION)].map((operation) => {
      const route = routes[operation];
      if (!route) throw new InputError(`no model route for operation "${operation}"`);
      return { operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
    }),
    planGroupingCall(routes),
  ];
}

/**
 * Generates one sheet and imports it. The run reserves the sheet call and the grouping call
 * against the cap before any provider call, and refuses when they would exceed it.
 */
export async function generateSheet(options: GenerateSheetOptions): Promise<{
  record: ImportRecord;
  importDir: string;
  grouping: Grouping;
  spentUsd: number;
  contactSheet?: string;
}> {
  const { spec, bible, profile, routes } = options;
  // planSheet refuses a spec without an animationFamily, so it is set below.
  const plan = planSheet(spec, profile, routes);
  const grid = frameGrid(spec, profile, 1);
  const budget =
    options.budget ??
    new Budget(
      options.capUsd ?? DEFAULT_CAP_USD,
      ledgerFor(options.ledger, options.provider, profile),
    );
  const scoring = options.identity !== undefined && options.identity.settings.mode !== "off";
  const estimate =
    plan.reduce((sum, c) => sum + c.estimatedCostUsd, 0) +
    (scoring
      ? (options.identity!.settings.question === "cast"
          ? routes[IDENTITY_CAST_OPERATION]!.estimatedCostUsd
          : routes.identity.estimatedCostUsd) +
        (options.identity!.settings.mode === "enforce"
          ? routes[IDENTITY_CHECK_OPERATION]!.estimatedCostUsd
          : 0)
      : 0);
  budget.check(estimate, "a sheet and its grouping proposal");

  const call = new Caller({
    provider: options.provider,
    ...(options.providerName !== undefined && { providerName: options.providerName }),
    budget,
    routes,
    ...(options.log !== undefined && { log: options.log }),
    ...(options.now !== undefined && { now: options.now }),
    ...(options.styleReferences && { styleReferences: options.styleReferences }),
  });
  const inputs = await loadBibleInputs(spec, bible, options.bibleDir);
  if (spec.keyPose) requireInsideProject([spec.keyPose], options.specDir, "the spec's keyPose");
  const keyPose: LoadedReference[] = spec.keyPose
    ? [await loadReference(spec.keyPose, "key pose (approved)", options.specDir)]
    : [];
  // The sheet prompt states the family's motion; a family nothing declares or names is decided.
  // The record check (enforce mode) needs none of the choice, so both run together before the sheet.
  let recordCheck = undefined as IdentityRecordCheck | undefined;
  let chosen!: Awaited<ReturnType<TemplateChooser["choose"]>>;
  await concurrentCalls([
    async () => {
      chosen = await new TemplateChooser(templatesFor(profile), call).choose(templateRequest(spec));
    },
    async () => {
      if (options.identity !== undefined && options.identity.settings.mode === "enforce")
        recordCheck = await checkIdentityRecord({
          caller: call,
          record: options.identity.record,
          references: options.identity.references,
          edges: resolveStyle(profile.style, bible.palette).edges,
        });
    },
  ]);
  const choice = chosen;
  const template = choice.template;
  const loop = promptLoops(template);
  const motion = motionLines(template, options.brief);
  const directions = options.directions ?? [];
  const fill = options.directions !== undefined;
  if (!nativeAlphaRoute(call.route("sheet")))
    inputs.ground = await groundColour(bible.palette, [
      ...keyPose,
      ...inputs.subject,
      ...directions,
    ]);
  const prompt = withNote(
    buildSheetPrompt(
      spec,
      bible,
      grid,
      inputs,
      keyPose.length > 0,
      motion,
      fill ? directions.map((r) => r.role) : undefined,
      loop,
    ),
    options.note,
  );
  const seed = Number.parseInt(sha256(new TextEncoder().encode(prompt)).slice(0, 8), 16);
  const refs = [...keyPose, ...inputs.subject, ...directions, inputs.perspective, inputs.palette];
  // Enforce mode checks the record against its references before the sheet is paid for: a check
  // that cannot run stops here, before any generation spend.
  if (recordCheck !== undefined && !recordCheck.checked)
    throw new ProviderError(`the identity record check could not run: ${recordCheck.reason}`);
  const { image, prompt: sentPrompt } = await call.imageSent("sheet", prompt, refs, seed, {
    transparent: true,
    layout: sheetLayout(
      spec,
      bible,
      grid,
      inputs,
      keyPose.length > 0,
      [...motion, ...frameGuidance(template, grid.count)],
      fill ? directions.map((r) => r.role) : undefined,
      options.note,
      loop,
    ),
  });
  // The record check, when one ran, is recorded with the sheet's own calls.
  const generationCalls = [...call.records];

  return importGenerated(options, {
    call,
    budget,
    inputs,
    grid,
    choice,
    keyPose,
    ...(recordCheck && { recordCheck }),
    sheet: image.bytes,
    sheetPath: `(generated by ${routes.sheet.model})`,
    tool: routes.sheet.model,
    slice: { ...options.slice, count: grid.count },
    generation: {
      prompt: sentPrompt,
      parameters: {
        animationFamily: spec.animationFamily,
        requestedFrames: grid.count,
        columns: sheetColumns(grid.count),
        ...(keyPose[0] && { keyPose: sourcePath(keyPose[0]) }),
      },
      calls: generationCalls,
    },
  });
}

/** What a route hands the shared import: the sheet it made and the record of how. */
export interface GeneratedSheet {
  call: Caller;
  budget: Budget;
  inputs: BibleInputs;
  grid: FrameGrid;
  choice: TemplateChoice;
  keyPose: LoadedReference[];
  recordCheck?: IdentityRecordCheck;
  sheet: Uint8Array;
  sheetPath: string;
  tool: string;
  slice: SliceOptions;
  generation: NonNullable<ImportRecord["generation"]>;
}

/**
 * Writes `<runDir>/contact.png`: one candidate, the sheet, as a row of its key frames beside the
 * key pose it was made from. Returns the file written, if any.
 */
export async function writeSheetContact(
  runDir: string,
  imported: { importDir: string; record: ImportRecord },
  spec: AssetSpec,
  specDir: string,
): Promise<string | undefined> {
  const frames = await Promise.all(
    imported.record.frames.map(async (f) =>
      decodeImage(new Uint8Array(await readFile(join(imported.importDir, f.file)))),
    ),
  );
  // Frames whose checks failed (background, pixel-grid, pixel-fit) are always on the row the person
  // picks from.
  const flagged = imported.record.frames.flatMap((f, i) =>
    f.checks.some((c) => !c.passed) ? [i] : [],
  );
  const shown = keyIndexes(frames.length, MAX_KEY_FRAMES, flagged).map((i) => frames[i] as Raster);
  const references = spec.keyPose
    ? [decodeImage((await loadReference(spec.keyPose, "key pose (approved)", specDir)).bytes)]
    : [];
  // A generated sheet is imported, never picked: it needs no comparison picture.
  return (
    await writeContactRows(runDir, [{ number: 1, images: shown }], references, {
      comparisons: false,
    })
  )?.file;
}

/** Imports a generated sheet and writes the run's contact-sheet row; every generation route ends here. */
export async function importGenerated(
  options: GenerateSheetOptions,
  made: GeneratedSheet,
): Promise<{
  record: ImportRecord;
  importDir: string;
  grouping: Grouping;
  spentUsd: number;
  contactSheet?: string;
}> {
  const { spec, bible, profile } = options;
  const { call, budget, inputs, grid, choice, recordCheck } = made;
  const template = choice.template;
  const description = bible.subjects?.[subjectOf(spec)]?.description;
  let imported: Awaited<ReturnType<typeof importSheet>>;
  try {
    imported = await importSheet({
      sheet: made.sheet,
      sheetPath: made.sheetPath,
      tool: made.tool,
      assetId: spec.assetId,
      ...(spec.subject !== undefined && { subject: spec.subject }),
      ...(spec.gait !== undefined && { gait: spec.gait }),
      // A declared or decided template is the family's from here on: write-families reads it,
      // the decided one as judged (its call is in the generation's calls).
      ...(choice.source === "declared" && {
        templates: { [spec.animationFamily as string]: template?.name ?? NO_TEMPLATE },
      }),
      ...(choice.source === "judged" && {
        judgedTemplates: { [spec.animationFamily as string]: template?.name ?? NO_TEMPLATE },
      }),
      ...((spec.fields !== undefined || spec.facing !== undefined) && {
        spec: {
          animationFamily: spec.animationFamily as string,
          ...(spec.fields !== undefined && { fields: spec.fields }),
          ...(spec.action !== undefined &&
            isFacing(spec.facing) && { action: spec.action, facing: spec.facing }),
        },
      }),
      profile,
      bible: { version: bible.version, palette: bible.palette },
      importsDir: options.importsDir,
      ...(options.importId !== undefined && { importId: options.importId }),
      // The sheet must hold exactly the frames the spec asks for, or the import is refused.
      slice: made.slice,
      blobs: call,
      ...(options.matte !== undefined && { matte: options.matte }),
      ...(options.identity !== undefined && {
        identity: { ...options.identity, caller: call, ...(recordCheck && { recordCheck }) },
      }),
      frame: grid.frame,
      // Under pixel rendering, each frame's art is fitted to the asked art height.
      ...(grid.artHeight !== undefined && { artHeight: grid.artHeight }),
      ...(spec.frames?.durationMs !== undefined && { durationMs: spec.frames.durationMs }),
      ...(spec.anchor !== undefined && { anchor: spec.anchor }),
      propose: {
        call,
        hints: [spec.animationFamily as string],
        ...(description !== undefined && { subjectDescription: description }),
        references: inputs.subject,
      },
      generation: made.generation,
      ...(options.now !== undefined && { now: options.now }),
    });
  } catch (error) {
    if (error instanceof SliceError) error.spentUsd = budget.spentUsd;
    throw error;
  }
  const contactSheet =
    options.runDir === undefined
      ? undefined
      : await writeSheetContact(options.runDir, imported, spec, options.specDir);
  return { ...imported, spentUsd: budget.spentUsd, ...(contactSheet && { contactSheet }) };
}
