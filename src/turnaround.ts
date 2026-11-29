/**
 * Turnaround: from photos of a subject, one image edit per candidate asks for a single sheet of
 * four views (front, three-quarter, side, back) in the bible's look. Each sheet is cut by its exact
 * 2 x 2 grid and matted; a person picks one candidate, and its views become the subject's
 * references and identity lock in the bible. The photos are read where they are and sent only to
 * the route's provider; Assetgrove never copies them.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { ArtBible, IdentityLock } from "./bible.ts";
import { biblePalette, loadBible, serializeBible } from "./bible.ts";
import { Budget } from "./budget.ts";
import { Caller } from "./calls.ts";
import { writeContactRows } from "./contact.ts";
import { InputError, ProviderError } from "./errors.ts";
import type { PlannedCall } from "./generators/generator.ts";
import type { GenerationProvider } from "./gateway/provider.ts";
import { decodeImage, encodePng } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import type { ReferenceView } from "./model3d/views.ts";
import { referenceImageProblem, sha256, sniffMediaType } from "./request.ts";
import type { Routes } from "./routes.ts";
import { matteChecks, matteFigure } from "./sheet/matte.ts";
import { sliceSheet } from "./sheet/slice.ts";
import { ledgerFor } from "./spend.ts";
import type { SpendLedger } from "./spend.ts";
import { resolveStyle } from "./style.ts";
import type { ResolvedStyle } from "./style.ts";
import type { CallRecord, LoadedReference, Reason, StyleBible, TargetProfile } from "./types.ts";

export const TURNAROUND_FILE = "turnaround.json";
export const TURNAROUND_FORMAT = "assetgrove-turnaround/1";
export const TURNAROUND_OPERATION = "edit";
export const DEFAULT_TURNAROUND_CANDIDATES = 3;

const VIEW_FORMAT = "assetgrove-turnaround-view/1";
const CELL_CHECK = "turnaround-cell";
const SUBJECT_SLUG = /^[a-z0-9][a-z0-9._-]*$/i;

/** The four views, in the sheet's reading order: row 0 holds the first two, row 1 the last two. */
export const TURNAROUND_VIEWS = ["front", "three-quarter", "side", "back"] as const;
export type TurnaroundView = (typeof TURNAROUND_VIEWS)[number];

/** The bible's reference view each turnaround view is recorded as; the side is the subject's own left. */
export const VIEW_OF: Record<TurnaroundView, ReferenceView> = {
  front: "front",
  "three-quarter": "three-quarter",
  side: "left",
  back: "back",
};

export interface TurnaroundCandidate {
  id: string;
  sheet: { file: string; sha256: string };
  views: Partial<Record<TurnaroundView, { file: string; sha256: string }>>;
  passed: boolean;
  reasons: Reason[];
  costUsd: number;
  calls: CallRecord[];
  error?: string;
}

export interface TurnaroundRecord {
  format: string;
  runId: string;
  subject: string;
  bible: { path: string; sha256: string };
  photos: { label: string; sha256: string; mediaType: string }[];
  candidates: TurnaroundCandidate[];
  contactSheet?: string;
  spentUsd: number;
  createdAt: string;
  promptPolicy?: unknown;
}

function requireSubject(subject: string): void {
  if (!SUBJECT_SLUG.test(subject))
    throw new InputError(
      `subject "${subject}" must be a plain name: letters, digits, dot, dash and underscore`,
    );
}

/** The sheet request, composed from the bible and the subject, never typed freehand. */
export function turnaroundPrompt(
  bible: StyleBible,
  subject: string,
  candidate: number,
  count: number,
  photoCount: number,
): string {
  const description = bible.subjects?.[subject]?.description;
  return [
    `Turnaround sheet for the style bible version ${bible.version}.`,
    description ? `Subject: ${subject}, ${description}.` : `Subject: ${subject}.`,
    `Reference images 1 to ${photoCount} are photos of the subject.`,
    `Draw one sheet of 2 columns and 2 rows of equal cells, holding four views of the subject in reading order (left to right, then top to bottom): front, three-quarter, side, back. The side view shows the subject's own left side, in profile.`,
    "The same subject in every cell: identical design, colours, proportions and scale. One whole, uncropped figure per cell, centred in its cell with a margin around it, never touching the cell's edge.",
    `Redraw the subject in the bible's look, not as the photos look. Palette: ${bible.palette.join(", ")}.`,
    ...(bible.mood?.length ? [`Mood: ${bible.mood.join(", ")}.`] : []),
    ...(bible.notes ?? []).map((note) => `Style note: ${note}`),
    "Plain flat uniform light background across the whole sheet, no grid lines, no borders, no text, no numbers, no shadow on the ground.",
    `Candidate ${candidate} of ${count}.`,
  ].join("\n");
}

export function planTurnaround(routes: Routes, candidates: number): PlannedCall[] {
  if (!Number.isInteger(candidates) || candidates < 1)
    throw new InputError("candidates must be a whole number of at least 1");
  const route = routes[TURNAROUND_OPERATION];
  if (!route) throw new InputError(`no model route for operation "${TURNAROUND_OPERATION}"`);
  return Array.from({ length: candidates }, () => ({
    operation: TURNAROUND_OPERATION,
    model: route.model,
    estimatedCostUsd: route.estimatedCostUsd,
  }));
}

/** Reads the photos where they are. Their labels, never their paths, go on into the record. */
export async function loadPhotos(paths: string[]): Promise<LoadedReference[]> {
  if (paths.length === 0) throw new InputError("a turnaround needs at least one photo");
  const photos: LoadedReference[] = [];
  for (const [i, path] of paths.entries()) {
    const full = resolve(path);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(full));
    } catch (error) {
      throw new InputError(`cannot read the photo ${full}`, { cause: error });
    }
    const problem = referenceImageProblem(bytes);
    if (problem !== undefined) throw new InputError(`the photo ${full} ${problem}`);
    // The contact sheet shows every photo, and only PNG and JPEG decode here: refuse any
    // other photo now, before an edit is paid for, not after.
    try {
      decodeImage(bytes);
    } catch (error) {
      throw new InputError(
        `the photo ${full} cannot be shown on the contact sheet; give it as a PNG or JPEG`,
        { cause: error },
      );
    }
    photos.push({
      role: "photo",
      path: `photo ${i + 1}`,
      mediaType: sniffMediaType(bytes),
      bytes,
      sha256: sha256(bytes),
    });
  }
  return photos;
}

function touchesCellEdge(
  mask: Uint8Array,
  box: { x: number; y: number; width: number },
  cell: {
    x: number;
    y: number;
    width: number;
    height: number;
  },
): boolean {
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const x = box.x + (p % box.width);
    const y = box.y + Math.floor(p / box.width);
    if (
      x === cell.x ||
      y === cell.y ||
      x === cell.x + cell.width - 1 ||
      y === cell.y + cell.height - 1
    )
      return true;
  }
  return false;
}

/** Cuts a sheet by its exact 2 x 2 grid and judges each view: whole figure in its cell, clean matte. */
export function cutTurnaround(
  sheet: Raster,
  style: ResolvedStyle,
  options: { maxHaloFraction?: number } = {},
): { views: Partial<Record<TurnaroundView, Raster>>; reasons: Reason[] } {
  const sliced = sliceSheet(sheet, {
    grid: {
      columns: 2,
      rows: 2,
      cellWidth: Math.floor(sheet.width / 2),
      cellHeight: Math.floor(sheet.height / 2),
      origin: { x: 0, y: 0 },
    },
  });
  const views: Partial<Record<TurnaroundView, Raster>> = {};
  const reasons: Reason[] = [];
  const fail = (reason: string): Reason => ({
    check: CELL_CHECK,
    passed: false,
    reason,
    source: "deterministic",
  });
  TURNAROUND_VIEWS.forEach((view, index) => {
    const figure = sliced.figures.find(
      (f) => f.cell.row === Math.floor(index / 2) && f.cell.column === index % 2,
    );
    if (!figure) {
      reasons.push(fail(`the ${view} cell is empty`));
      return;
    }
    const matted = matteFigure(figure, style);
    views[view] = matted.image;
    if (touchesCellEdge(figure.mask, figure.box, figure.cell.box)) {
      reasons.push(fail(`the ${view} figure touches its cell's edge`));
      return;
    }
    reasons.push({
      check: CELL_CHECK,
      passed: true,
      reason: `the ${view} cell holds a whole figure clear of its edge`,
      source: "deterministic",
    });
    for (const r of matteChecks(matted.quality, options))
      reasons.push({ ...r, check: `${view}:${r.check}`, reason: `${view}: ${r.reason}` });
  });
  return { views, reasons };
}

export interface RunTurnaroundOptions {
  subject: string;
  photos: LoadedReference[];
  bible: StyleBible;
  biblePath: string;
  bibleSha256: string;
  profile: TargetProfile;
  routes: Routes;
  provider: GenerationProvider;
  providerName?: string;
  ledger?: SpendLedger;
  capUsd: number;
  runDir: string;
  candidates: number;
  maxHaloFraction?: number;
  promptPolicy?: unknown;
  now?: () => Date;
}

export async function runTurnaround(options: RunTurnaroundOptions): Promise<TurnaroundRecord> {
  const { subject, photos, bible, profile, routes, runDir, candidates } = options;
  requireSubject(subject);
  const plan = planTurnaround(routes, candidates);
  const style = resolveStyle(profile.style, bible.palette);
  const budget = new Budget(options.capUsd, ledgerFor(options.ledger, options.provider, profile));
  budget.check(
    plan.reduce((sum, c) => sum + c.estimatedCostUsd, 0),
    `${candidates} turnaround sheet${candidates === 1 ? "" : "s"}`,
  );
  const call = new Caller({
    provider: options.provider,
    ...(options.providerName !== undefined && { providerName: options.providerName }),
    budget,
    routes,
    ...(options.now !== undefined && { now: options.now }),
  });
  const now = options.now ?? (() => new Date());
  const results: TurnaroundCandidate[] = [];
  const rows: { number: number; images: Raster[] }[] = [];
  let seen = 0;
  for (let i = 1; i <= candidates; i++) {
    const id = `c${i}`;
    const dir = join(runDir, id);
    await mkdir(dir, { recursive: true });
    const prompt = turnaroundPrompt(bible, subject, i, candidates, photos.length);
    const seed = Number.parseInt(sha256(new TextEncoder().encode(prompt)).slice(0, 8), 16);
    const candidate: TurnaroundCandidate = {
      id,
      sheet: { file: `${id}/sheet.png`, sha256: "" },
      views: {},
      passed: false,
      reasons: [],
      costUsd: 0,
      calls: [],
    };
    try {
      const image = await call.image(TURNAROUND_OPERATION, prompt, photos, seed);
      await writeFile(join(dir, "sheet.png"), image.bytes);
      candidate.sheet.sha256 = sha256(image.bytes);
      const cut = cutTurnaround(decodeImage(image.bytes), style, {
        ...(options.maxHaloFraction !== undefined && { maxHaloFraction: options.maxHaloFraction }),
      });
      candidate.reasons = cut.reasons;
      const shown: Raster[] = [];
      for (const view of TURNAROUND_VIEWS) {
        const raster = cut.views[view];
        if (!raster) continue;
        const bytes = encodePng(raster);
        await writeFile(join(dir, `${view}.png`), bytes);
        candidate.views[view] = { file: `${id}/${view}.png`, sha256: sha256(bytes) };
        shown.push(raster);
      }
      if (shown.length > 0) rows.push({ number: i, images: shown });
      candidate.passed =
        cut.reasons.every((r) => r.passed) && TURNAROUND_VIEWS.every((v) => cut.views[v]);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      candidate.error = error.message;
      candidate.reasons = [
        { check: "provider", passed: false, reason: error.message, source: "deterministic" },
      ];
    }
    candidate.calls = call.records.slice(seen);
    seen = call.records.length;
    candidate.costUsd = candidate.calls.reduce((sum, r) => sum + r.costUsd, 0);
    results.push(candidate);
  }
  const contact = await writeContactRows(
    runDir,
    rows,
    photos.map((p) => decodeImage(p.bytes)),
  );
  const record: TurnaroundRecord = {
    format: TURNAROUND_FORMAT,
    runId: basename(runDir),
    subject,
    bible: { path: resolve(options.biblePath), sha256: options.bibleSha256 },
    photos: photos.map((p) => ({ label: p.path, sha256: p.sha256, mediaType: p.mediaType })),
    candidates: results,
    ...(contact && { contactSheet: contact.file }),
    spentUsd: budget.spentUsd,
    createdAt: now().toISOString(),
    ...(options.promptPolicy !== undefined && { promptPolicy: options.promptPolicy }),
  };
  await writeFile(join(runDir, TURNAROUND_FILE), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export function isTurnaroundRun(runDir: string): boolean {
  return existsSync(join(runDir, TURNAROUND_FILE));
}

export async function readTurnaround(runDir: string): Promise<TurnaroundRecord> {
  let record: TurnaroundRecord;
  try {
    record = JSON.parse(await readFile(join(runDir, TURNAROUND_FILE), "utf8")) as TurnaroundRecord;
  } catch (error) {
    throw new InputError(`${runDir} holds no readable ${TURNAROUND_FILE}`, { cause: error });
  }
  if (record?.format !== TURNAROUND_FORMAT)
    throw new InputError(`${join(runDir, TURNAROUND_FILE)} is not a ${TURNAROUND_FORMAT} record`);
  return record;
}

export interface PickedView {
  view: TurnaroundView;
  file: string;
  provenance: string;
  sha256: string;
}

export interface TurnaroundPickOptions {
  runDir: string;
  candidate: string;
  confirmation?: unknown;
  now?: () => Date;
}

export interface TurnaroundPickResult {
  bible: string;
  subject: string;
  views: PickedView[];
  lock: IdentityLock;
}

/** Writes the picked candidate's views into the bible's references and sets the subject's identity lock. */
export async function pickTurnaround(
  options: TurnaroundPickOptions,
): Promise<TurnaroundPickResult> {
  return (await prepareTurnaroundPick(options)).commit();
}

/** Checks a turnaround pick and reads its views, writing nothing; `commit` writes them and the bible. */
export async function prepareTurnaroundPick(
  options: TurnaroundPickOptions,
): Promise<{ commit(): Promise<TurnaroundPickResult> }> {
  const record = await readTurnaround(options.runDir);
  const chosen = record.candidates.find((c) => c.id === options.candidate);
  if (!chosen) {
    const passing = record.candidates.filter((c) => c.passed).map((c) => c.id);
    throw new InputError(
      `no candidate ${options.candidate} in this run; ` +
        (passing.length > 0 ? `passing: ${passing.join(", ")}` : "none passed"),
    );
  }
  if (!chosen.passed) {
    const passing = record.candidates.filter((c) => c.passed).map((c) => c.id);
    throw new InputError(
      `candidate ${chosen.id} did not pass; ` +
        (passing.length > 0 ? `passing: ${passing.join(", ")}` : "none passed"),
    );
  }
  const { subject } = record;
  requireSubject(subject);
  const bytesOf = new Map<TurnaroundView, Uint8Array>();
  for (const view of TURNAROUND_VIEWS) {
    const entry = chosen.views[view];
    if (!entry) throw new InputError(`candidate ${chosen.id} has no ${view} view`);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(join(options.runDir, entry.file)));
    } catch (error) {
      throw new InputError(`cannot read ${join(options.runDir, entry.file)}`, { cause: error });
    }
    if (sha256(bytes) !== entry.sha256)
      throw new InputError(`${entry.file} no longer matches its recorded hash`);
    bytesOf.set(view, bytes);
  }
  await loadBible(record.bible.path);
  return { commit: () => commitTurnaroundPick(options, record, chosen, subject, bytesOf) };
}

async function commitTurnaroundPick(
  options: TurnaroundPickOptions,
  record: TurnaroundRecord,
  chosen: TurnaroundRecord["candidates"][number],
  subject: string,
  bytesOf: ReadonlyMap<TurnaroundView, Uint8Array>,
): Promise<TurnaroundPickResult> {
  const doc = await loadBible(record.bible.path);
  const createdAt = (options.now ?? (() => new Date()))().toISOString();
  const folder = `turnarounds/${subject}`;
  await mkdir(join(doc.dir, "turnarounds", subject), { recursive: true });
  const views: PickedView[] = [];
  for (const view of TURNAROUND_VIEWS) {
    const bytes = bytesOf.get(view) as Uint8Array;
    const file = `${folder}/${view}.png`;
    const provenance = `${folder}/${view}.provenance.json`;
    await writeFile(join(doc.dir, "turnarounds", subject, `${view}.png`), bytes);
    await writeFile(
      join(doc.dir, "turnarounds", subject, `${view}.provenance.json`),
      `${JSON.stringify(
        {
          format: VIEW_FORMAT,
          subject,
          view,
          file,
          sha256: sha256(bytes),
          sheet: { sha256: chosen.sheet.sha256 },
          run: record.runId,
          candidate: chosen.id,
          photos: record.photos,
          calls: chosen.calls,
          reasons: chosen.reasons,
          createdAt,
          ...(options.confirmation !== undefined && { confirmation: options.confirmation }),
        },
        null,
        2,
      )}\n`,
    );
    views.push({ view, file, provenance, sha256: sha256(bytes) });
  }

  const data = structuredClone(doc.data) as ArtBible;
  const license = chosen.calls[0]?.outputGrant?.license;
  data.anchors.positive = [
    ...data.anchors.positive.filter(
      (a) => !(a.subject === subject && a.path.startsWith(`${folder}/`)),
    ),
    ...TURNAROUND_VIEWS.map((view) => ({
      path: `${folder}/${view}.png`,
      role: `turnaround ${view}`,
      subject,
      view: VIEW_OF[view],
      ...(license !== undefined && { license }),
    })),
  ];
  const existing = data.identities[subject];
  const lock: IdentityLock = {
    version: `${record.runId}/${chosen.id}`,
    approved: true,
    turnaround: `${folder}/three-quarter.png`,
    references: [`${folder}/front.png`, `${folder}/side.png`, `${folder}/back.png`],
    signatureFeatures: existing?.signatureFeatures ?? [
      data.subjects?.[subject]?.description ?? subject,
    ],
    proportions: existing?.proportions ?? data.axes.proportions,
    palette: existing?.palette ?? biblePalette(data),
  };
  data.identities[subject] = lock;
  if (data.referenceLicense === undefined) data.referenceLicense = "NOASSERTION";
  await writeFile(doc.path, serializeBible(data, doc.prose));
  return { bible: doc.path, subject, views, lock };
}
