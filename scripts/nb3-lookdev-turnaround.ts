/**
 * Nano Banana 3 for `lookdev` and `turnaround` (#1015): one bench run per operation, three arms on
 * the same 12 neutral subjects: `openai/gpt-image-2` (the default), `google/gemini-nano-banana-3`
 * and Nano Banana 3 with `thinkingLevel: "low"`. Each candidate is scored by its operation's own
 * check, and #987's graded head-to-head judges every pair of arms on every subject.
 *
 *   node scripts/nb3-lookdev-turnaround.ts <lookdev|turnaround> [generate|check|graded|report|all]
 *   node scripts/nb3-lookdev-turnaround.ts <lookdev|turnaround> provenance <made-at> <its source>
 *   node scripts/nb3-lookdev-turnaround.ts <lookdev|turnaround> live
 *
 * `live` (#1020) makes one candidate on the operation's default route, Nano Banana 3 at low
 * thinking, with no route settings, and scores it by the same checks; a candidate that fails is
 * kept and the next subject tried, at most three. Each call's cost, thinking level and thinking
 * tokens are kept in `bench/default-nb3-low/<op>/`.
 *
 * - `lookdev`: code-drawn creatures. Each subject has a reference view with its identity markings
 *   and a flat render of the same creature (other proportions, one flat colour, no markings). The
 *   restyle sends the product's request (`restylePrompt`, the render and the reference); the check
 *   is the product's `lookdev-markings`: one box call on its route, then one `lookdev-marking`
 *   decision per marking, on the restyle registered onto the render and cut to the figure.
 * - `turnaround`: the committed `turnaround-subject` set's 12 subject-alone subjects, two cells of
 *   each subject's sheet sent as its photos. The checks are `runTurnaround`'s: the cell cut and
 *   matte, the `turnaround-subject` decisions and `output-settings`, through `applyStability`.
 *
 * Every paid call reserves against the bench's cap and ledger (`openBench`). Image calls run one at
 * a time, the arms interleaved per subject. Each step resumes from `results.json`: nothing made,
 * checked or judged is paid for again. Everything is kept in `bench/nb3-lookdev-turnaround/<op>/`.
 *
 * Each candidate keeps its provenance: the prompt it was made from, its route and when it was made
 * (`provenance` backfills the first run's records from the same generation inputs).
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; the endpoint is AI_GATEWAY_BASE_URL, else PENDULUM_GATEWAY_URL's
 * relay, which settings take only over https or on a loopback host.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { collectCalls } from "../src/calls.ts";
import type { Caller } from "../src/calls.ts";
import { outputSettingsReason } from "../src/image-output.ts";
import { createRaster, decodeImage, encodeModelPng, encodePng } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { figureCrop, register, restylePrompt } from "../src/model3d/lookdev/command.ts";
import {
  MARKING_VERDICTS,
  type MarkingMeasure,
  markingCrop,
  markingDecisionPrompt,
  markingsPrompt,
  markingsReason,
  markingsFiltering,
  measureBox,
  deltaE,
  parseMarkingsReply,
} from "../src/model3d/lookdev/markings.ts";
import { applyStability } from "../src/qa/stability.ts";
import { thinkingLevelOf } from "../src/image-output.ts";
import {
  defaultRoutes,
  LOOKDEV_MARKING_OPERATION,
  LOOKDEV_MARKINGS_OPERATION,
  LOOKDEV_OPERATION,
  TURNAROUND_OPERATION,
} from "../src/routes.ts";
import type { Route, Routes } from "../src/routes.ts";
import { resolveStyle } from "../src/style.ts";
import {
  cutTurnaround,
  judgeSubject,
  turnaroundCells,
  turnaroundPrompt,
} from "../src/turnaround.ts";
import type { CallRecord, LoadedReference, Reason, StyleBible } from "../src/types.ts";
import {
  benchRoutes,
  type Candidate,
  gradedHeadToHead,
  type JudgeContext,
  JUDGE,
  metadataOf,
  NB3,
  benchLedgerPath,
  ledgerTimes,
  openBench,
  pool,
  png,
  ROOT,
  type Side,
  timedImage,
  judgeView,
} from "./best-vs-best-lib.ts";
import { gradedOutcome, type GradedHeadToHead } from "./best-vs-best-margin.ts";
import { requireFetched } from "./lfs-fetched.ts";

const OPERATIONS = { lookdev: LOOKDEV_OPERATION, turnaround: TURNAROUND_OPERATION } as const;
type Op = keyof typeof OPERATIONS;
const OUT = join(ROOT, "bench/nb3-lookdev-turnaround");
const JUDGE_CONCURRENCY = 6;
/** #987's pooled margin: these tests have one candidate a subject and arm, so it is unmeasured. */
const POOLED_MARGIN = 1;
const LOW = { google: { thinkingConfig: { thinkingLevel: "low" } } };

interface Arm {
  id: string;
  model: string;
  settings: string;
  routes: Routes;
}

/**
 * `live` (#1020): one subject per operation on the product's default route with no route settings,
 * written to `bench/default-nb3-low/<op>/`.
 */
const LIVE = process.argv[3] === "live";
const LIVE_OUT = join(ROOT, "bench/default-nb3-low");
/** Subjects tried in turn until one passes its checks. */
const LIVE_ATTEMPTS = 3;

function arms(op: Op): Arm[] {
  const operation = OPERATIONS[op];
  if (LIVE)
    return [
      {
        id: "live",
        model: NB3,
        settings: "the default route with no route settings: 1:1 at 1K, thinkingLevel low",
        routes: benchRoutes(undefined, [operation]),
      },
    ];
  return [
    {
      // gpt-image-2 by name: the default before #1020, which #1015 measured as `default`.
      id: "default",
      model: "openai/gpt-image-2",
      settings: "the default route: quality high, 1024x1024, opaque, png",
      routes: benchRoutes("openai/gpt-image-2", [operation]),
    },
    {
      id: "nb3",
      model: NB3,
      settings: "as a settings route would move it: 1:1 at 1K, thinking level unset",
      // Unset: since #1020 the default pair's options ask low thinking.
      routes: benchRoutes(NB3, [operation], { providerOptions: undefined }),
    },
    {
      id: "nb3-low",
      model: NB3,
      settings: 'as nb3, with providerOptions.google.thinkingConfig.thinkingLevel "low"',
      routes: benchRoutes(NB3, [operation], { providerOptions: LOW }),
    },
  ];
}

interface BenchCandidate extends Candidate {
  /** Every reason the operation's checks gave, as the product records them. */
  reasons?: Reason[];
  /** lookdev: each marking's verdict. */
  markings?: MarkingMeasure[];
  /** lookdev: the restyle's figure overlap with the render after `register` (evidence only). */
  overlap?: number;
  /** The check calls' spend (decisions and the box call), beside the image call's. */
  checkUsd?: number;
  /** Provenance: the generation prompt the image call sent, as sent. */
  prompt?: string;
  /** Provenance: the operation's route the image call ran on. */
  route?: Route;
  /** Provenance: when the image was made (ISO 8601); see `atSource`. */
  at?: string;
  /** Set when `at` was backfilled rather than taken at the call. */
  atSource?: string;
}

interface BenchResults {
  operation: Op;
  title: string;
  ask: string;
  judge: string;
  margin: { step: number; source: string };
  arms: Record<string, { model: string; settings: string }>;
  subjects: string[];
  candidates: BenchCandidate[];
  graded: GradedHeadToHead[];
  notes: string[];
}

const dirOf = (op: Op) => join(LIVE ? LIVE_OUT : OUT, op);

async function load(op: Op): Promise<BenchResults> {
  const path = join(dirOf(op), "results.json");
  if (existsSync(path)) return JSON.parse(await readFile(path, "utf8")) as BenchResults;
  return {
    operation: op,
    title:
      op === "lookdev"
        ? "lookdev: repaint a flat render in its reference's identity markings"
        : "turnaround: a four-view sheet redrawn from two photos",
    ask: op === "lookdev" ? LOOKDEV_ASK : TURNAROUND_ASK,
    judge: JUDGE,
    margin: {
      step: POOLED_MARGIN,
      source: "#987's pooled margin (one candidate a subject and arm)",
    },
    arms: Object.fromEntries(arms(op).map((a) => [a.id, { model: a.model, settings: a.settings }])),
    subjects: (op === "lookdev" ? CREATURES : TURNAROUND_SUBJECTS)
      .map((s) => s.id)
      .slice(0, LIVE ? LIVE_ATTEMPTS : undefined),
    candidates: [],
    graded: [],
    notes: [],
  };
}

let saving: Promise<void> = Promise.resolve();

/**
 * Checkpoints `results`: saves run one at a time, each writing the latest snapshot to a temporary
 * file and renaming it over `results.json`, so concurrent workers never interleave or roll back.
 */
function save(results: BenchResults): Promise<void> {
  const write = async () => {
    await mkdir(dirOf(results.operation), { recursive: true });
    const path = join(dirOf(results.operation), "results.json");
    await writeFile(`${path}.tmp`, `${JSON.stringify(results, null, 2)}\n`);
    await rename(`${path}.tmp`, path);
  };
  saving = saving.then(write, write);
  return saving;
}

const ref = (image: Raster, role: string, path: string): LoadedReference =>
  png(encodePng(image), role, path);

// --- lookdev subjects: code-drawn creatures ------------------------------------------------------

type RGB = readonly [number, number, number];
type Shape = "fox" | "round" | "long";
type MarkingKind =
  | "pale-belly"
  | "dark-socks"
  | "banded-tail"
  | "eye-mask"
  | "back-stripe"
  | "pale-tail-tip"
  | "spots"
  | "chest-blaze"
  | "dark-ear-tips"
  | "saddle"
  | "pale-muzzle"
  | "dark-tail";

interface Creature {
  id: string;
  shape: Shape;
  base: RGB;
  pale: RGB;
  dark: RGB;
  markings: MarkingKind[];
  description: string;
}

const ORANGE: RGB = [214, 120, 52];
const GREY: RGB = [128, 134, 140];
const TAN: RGB = [190, 150, 100];
const TEAL: RGB = [70, 140, 140];
const CREAM: RGB = [246, 232, 205];
const WHITE: RGB = [248, 248, 244];
const BROWN: RGB = [74, 46, 30];
const BLACK: RGB = [36, 34, 38];

const SETS: Array<{ markings: MarkingKind[]; says: string }> = [
  {
    markings: ["pale-belly", "dark-socks", "banded-tail"],
    says: "a pale belly, dark socks on all four legs and a tail of four dark and four coat-coloured bands",
  },
  {
    markings: ["eye-mask", "back-stripe", "pale-tail-tip"],
    says: "a dark mask around the eye, a dark stripe along the back and a pale tail tip",
  },
  {
    markings: ["spots", "chest-blaze", "dark-ear-tips"],
    says: "five dark round spots on the body, a pale blaze on the chest and dark ear tips",
  },
  {
    markings: ["saddle", "pale-muzzle", "dark-tail"],
    says: "two broad dark bands across the body, a pale muzzle and a dark tail",
  },
];
const SHAPES: Array<{ shape: Shape; says: string }> = [
  { shape: "fox", says: "a small fox-like creature with a long tail" },
  { shape: "round", says: "a round, short-legged hamster-like creature with a short tail" },
  { shape: "long", says: "a long-bodied, short-legged otter-like creature" },
];
const COATS: Array<{ base: RGB; pale: RGB; dark: RGB; says: string }> = [
  { base: ORANGE, pale: CREAM, dark: BROWN, says: "orange" },
  { base: GREY, pale: WHITE, dark: BLACK, says: "grey" },
  { base: TAN, pale: CREAM, dark: BROWN, says: "tan" },
  { base: TEAL, pale: WHITE, dark: BLACK, says: "teal" },
];

/** 12 creatures: each shape with each marking set, the coats rotating so no two look alike. */
const CREATURES: Creature[] = SHAPES.flatMap((s, i) =>
  SETS.map((set, j) => {
    const coat = COATS[(i + j) % COATS.length]!;
    return {
      id: `${s.shape}-${j + 1}`,
      shape: s.shape,
      ...coat,
      markings: set.markings,
      description: `${s.says}, ${coat.says} coat, with ${set.says}; side view, facing left`,
    };
  }),
);

const SIDE = 1024;
const REFERENCE_BG: RGB = [246, 243, 236];
const RENDER_BG: RGB = [216, 216, 216];
const OUTLINE: RGB = [40, 32, 30];

/** A canvas that records which pixels the figure covers. */
class Canvas {
  readonly image: Raster;
  readonly mask: Uint8Array;
  constructor(bg: RGB) {
    this.image = createRaster(SIDE, SIDE);
    this.mask = new Uint8Array(SIDE * SIDE);
    for (let i = 0; i < this.image.data.length; i += 4) this.image.data.set([...bg, 255], i);
  }
  fill(inside: (x: number, y: number) => boolean, rgb: RGB, box: number[]): void {
    const [x0, y0, x1, y1] = box.map((v) => Math.round(v)) as [number, number, number, number];
    for (let y = Math.max(0, y0); y < Math.min(SIDE, y1); y++)
      for (let x = Math.max(0, x0); x < Math.min(SIDE, x1); x++)
        if (inside(x + 0.5, y + 0.5)) {
          this.image.data.set([...rgb, 255], (y * SIDE + x) * 4);
          this.mask[y * SIDE + x] = 1;
        }
  }
  ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rgb: RGB,
    clip?: (x: number, y: number) => boolean,
  ) {
    this.fill(
      (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 && (!clip || clip(x, y)),
      rgb,
      [cx - rx, cy - ry, cx + rx + 1, cy + ry + 1],
    );
  }
  rect(x0: number, y0: number, x1: number, y1: number, rgb: RGB) {
    this.fill(() => true, rgb, [x0, y0, x1, y1]);
  }
  triangle(p: [number, number][], rgb: RGB, clip?: (x: number, y: number) => boolean) {
    const [a, b, c] = p as [[number, number], [number, number], [number, number]];
    const side = (p1: number[], p2: number[], x: number, y: number) =>
      (x - p2[0]!) * (p1[1]! - p2[1]!) - (p1[0]! - p2[0]!) * (y - p2[1]!);
    this.fill(
      (x, y) => {
        const d1 = side(a, b, x, y);
        const d2 = side(b, c, x, y);
        const d3 = side(c, a, x, y);
        const inside = !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
        return inside && (!clip || clip(x, y));
      },
      rgb,
      [
        Math.min(a[0], b[0], c[0]),
        Math.min(a[1], b[1], c[1]),
        Math.max(a[0], b[0], c[0]) + 1,
        Math.max(a[1], b[1], c[1]) + 1,
      ],
    );
  }
  /** A dark outline on the figure's edge, as a drawn turnaround has. */
  outline(width: number) {
    const edge: number[] = [];
    for (let y = 0; y < SIDE; y++)
      for (let x = 0; x < SIDE; x++) {
        if (!this.mask[y * SIDE + x]) continue;
        let near = false;
        for (let dy = -width; dy <= width && !near; dy++)
          for (let dx = -width; dx <= width && !near; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (dx * dx + dy * dy > width * width) continue;
            if (nx < 0 || ny < 0 || nx >= SIDE || ny >= SIDE || !this.mask[ny * SIDE + nx])
              near = true;
          }
        if (near) edge.push(y * SIDE + x);
      }
    for (const p of edge) this.image.data.set([...OUTLINE, 255], p * 4);
  }
}

/** The creature's geometry; `render` is the flat render's, with other proportions. */
function geometry(shape: Shape, render: boolean) {
  const g = {
    fox: { rx: 230, ry: 120, head: 105, leg: 180, legW: 44, tail: 300, tailR: 42, ear: 90 },
    round: { rx: 220, ry: 175, head: 120, leg: 90, legW: 60, tail: 110, tailR: 40, ear: 60 },
    long: { rx: 300, ry: 92, head: 90, leg: 100, legW: 46, tail: 300, tailR: 38, ear: 40 },
  }[shape];
  const k = render
    ? { rx: 0.94, ry: 1.04, head: 1.1, leg: 1.12 }
    : { rx: 1, ry: 1, head: 1, leg: 1 };
  const rx = g.rx * k.rx;
  const ry = g.ry * k.ry;
  const head = g.head * k.head;
  const leg = g.leg * k.leg;
  const cx = (shape === "long" ? 450 : 520) + (render ? 18 : 0);
  const cy = 560 - leg / 2 + (render ? -12 : 0);
  return { ...g, rx, ry, head, leg, cx, cy, hx: cx - rx * 0.92, hy: cy - ry * 0.75 - head * 0.35 };
}

/** The creature drawn: its markings and outline for the reference, one flat colour for the render. */
function drawCreature(c: Creature, render: boolean): { image: Raster; mask: Uint8Array } {
  const g = geometry(c.shape, render);
  const canvas = new Canvas(render ? RENDER_BG : REFERENCE_BG);
  const has = (m: MarkingKind) => !render && c.markings.includes(m);
  const inBody = (x: number, y: number) => ((x - g.cx) / g.rx) ** 2 + ((y - g.cy) / g.ry) ** 2 <= 1;
  // Tail: a chain of discs from the rump, rising.
  const tailAt = (t: number) =>
    [g.cx + g.rx * 0.85 + t * g.tail * 0.8, g.cy - g.ry * 0.2 - t * g.tail * 0.6] as const;
  const STEPS = 48;
  for (let s = 0; s <= STEPS; s++) {
    const t = s / STEPS;
    const [x, y] = tailAt(t);
    const band = Math.floor(t * 8) % 2 === 1;
    const colour =
      (has("banded-tail") && band) || has("dark-tail")
        ? c.dark
        : has("pale-tail-tip") && t > 0.78
          ? c.pale
          : c.base;
    canvas.ellipse(x, y, g.tailR * (1 - t * 0.25), g.tailR * (1 - t * 0.25), colour);
  }
  // Legs: two far, two near.
  const legXs = [-0.62, -0.38, 0.38, 0.62].map((f) => g.cx + f * g.rx);
  for (const x of legXs) {
    const top = g.cy + g.ry * 0.3;
    const bottom = g.cy + g.ry * 0.55 + g.leg;
    canvas.rect(x - g.legW / 2, top, x + g.legW / 2, bottom, c.base);
    if (has("dark-socks"))
      canvas.rect(x - g.legW / 2, bottom - g.leg * 0.38, x + g.legW / 2, bottom, c.dark);
  }
  // Body and its markings.
  canvas.ellipse(g.cx, g.cy, g.rx, g.ry, c.base);
  if (has("pale-belly"))
    canvas.ellipse(g.cx, g.cy, g.rx, g.ry, c.pale, (_x, y) => y > g.cy + g.ry * 0.25);
  if (has("back-stripe"))
    canvas.ellipse(g.cx, g.cy, g.rx, g.ry, c.dark, (_x, y) => y < g.cy - g.ry * 0.62);
  if (has("chest-blaze"))
    canvas.ellipse(g.cx - g.rx * 0.72, g.cy + g.ry * 0.1, g.rx * 0.22, g.ry * 0.45, c.pale, inBody);
  if (has("saddle"))
    for (const f of [-0.15, 0.35])
      canvas.fill((x, y) => inBody(x, y), c.dark, [
        g.cx + f * g.rx,
        g.cy - g.ry,
        g.cx + (f + 0.18) * g.rx,
        g.cy + g.ry,
      ]);
  if (has("spots"))
    for (const [fx, fy] of [
      [-0.35, -0.3],
      [0.0, -0.45],
      [0.35, -0.25],
      [0.1, 0.1],
      [0.5, 0.2],
    ] as const)
      canvas.ellipse(g.cx + fx * g.rx, g.cy + fy * g.ry, g.ry * 0.13, g.ry * 0.13, c.dark, inBody);
  // Ears, head, muzzle, eye mask, eye, nose.
  const ear = (dx: number) =>
    [
      [g.hx + dx - g.ear * 0.35, g.hy - g.head * 0.6],
      [g.hx + dx + g.ear * 0.35, g.hy - g.head * 0.6],
      [g.hx + dx, g.hy - g.head * 0.6 - g.ear],
    ] as [number, number][];
  for (const dx of [-g.head * 0.25, g.head * 0.3]) {
    canvas.triangle(ear(dx), c.base);
    if (has("dark-ear-tips")) {
      const tipY = g.hy - g.head * 0.6 - g.ear * 0.55;
      canvas.triangle(ear(dx), c.dark, (_x, y) => y < tipY);
    }
  }
  canvas.ellipse(g.hx, g.hy, g.head, g.head * 0.9, c.base);
  const snoutX = g.hx - g.head * 0.85;
  const snoutY = g.hy + g.head * 0.25;
  canvas.ellipse(
    snoutX,
    snoutY,
    g.head * 0.45,
    g.head * 0.32,
    has("pale-muzzle") ? c.pale : c.base,
  );
  const eyeX = g.hx - g.head * 0.3;
  const eyeY = g.hy - g.head * 0.15;
  if (has("eye-mask")) canvas.ellipse(eyeX, eyeY, g.head * 0.36, g.head * 0.24, c.dark);
  canvas.ellipse(eyeX, eyeY, g.head * 0.12, g.head * 0.14, BLACK);
  canvas.ellipse(eyeX - g.head * 0.04, eyeY - g.head * 0.05, g.head * 0.04, g.head * 0.04, WHITE);
  canvas.ellipse(
    snoutX - g.head * 0.4,
    snoutY - g.head * 0.08,
    g.head * 0.09,
    g.head * 0.07,
    BLACK,
  );
  if (!render) canvas.outline(5);
  return { image: canvas.image, mask: canvas.mask };
}

const LOOKDEV_ASK =
  "repaint the flat-lit render of the character so it carries every identity marking of its approved reference, at the same place on the body, in the same shape, colour and contrast, keeping the render's exact silhouette, pose, framing and features, as evenly lit albedo on the plain background";
const LOOKDEV_VIEW = "side";
const REFERENCE_ROLE = "approved turnaround, side view";

const lookdevBible = (): StyleBible => ({
  version: "1015",
  palette: ["#d67834", "#80868c", "#be9664", "#468c8c", "#f6e8cd", "#4a2e1e", "#242226"],
  references: [],
  notes: ["Flat cartoon colours with clean edges."],
  subjects: Object.fromEntries(CREATURES.map((c) => [c.id, { description: c.description }])),
});

async function lookdevInputs(c: Creature) {
  const reference = drawCreature(c, false);
  const render = drawCreature(c, true);
  const dir = join(dirOf("lookdev"), "inputs");
  await mkdir(dir, { recursive: true });
  const referencePath = join(dir, `${c.id}-reference.png`);
  const renderPath = join(dir, `${c.id}-render.png`);
  if (!existsSync(referencePath)) await writeFile(referencePath, encodePng(reference.image));
  if (!existsSync(renderPath)) await writeFile(renderPath, encodePng(render.image));
  return { reference, render };
}

// --- turnaround subjects: the committed set's subject-alone sheets -------------------------------

const SET_DIR = join(ROOT, "test/fixtures/turnaround-subject");
const TURNAROUND_SUBJECTS: Array<{
  id: string;
  file: string;
  kind?: "prop" | "structure";
  description: string;
}> = [
  {
    id: "bowl",
    file: "bowl-a.png",
    kind: "prop",
    description: "a round ceramic pet food bowl, pale blue",
  },
  {
    id: "fence-panel",
    file: "fence-panel-a.png",
    kind: "structure",
    description: "a white wooden picket fence panel",
  },
  {
    id: "garage",
    file: "garage-a.png",
    kind: "structure",
    description: "a small single-car wooden garage with a red door",
  },
  {
    id: "lantern",
    file: "lantern-a.png",
    kind: "prop",
    description: "a garden lantern on a short black iron post",
  },
  {
    id: "wheelbarrow",
    file: "wheelbarrow-a.png",
    kind: "prop",
    description: "a green metal wheelbarrow with one wheel",
  },
  {
    id: "mailbox",
    file: "mailbox-a.png",
    kind: "prop",
    description: "a red mailbox on a wooden post",
  },
  { id: "fox", file: "fox-a.png", description: "a small orange fox with a white-tipped tail" },
  { id: "owl", file: "owl-a.png", description: "a small brown owl" },
  { id: "rabbit", file: "rabbit.png", description: "a small grey rabbit" },
  { id: "armchair", file: "armchair.png", kind: "prop", description: "an armchair" },
  { id: "easel-sign", file: "easel-sign.png", kind: "prop", description: "a folding easel sign" },
  {
    id: "grill-counter",
    file: "grill-counter.png",
    kind: "structure",
    description: "a grill counter",
  },
];

const turnaroundBible = (): StyleBible => ({
  version: "1015",
  palette: ["#2b2b2b", "#f2efe6", "#c8553d", "#6b9080", "#a4c3d2", "#e0b356", "#8a6f5a"],
  references: [],
  notes: ["Flat cartoon style with bold dark outlines and flat colours."],
  subjects: Object.fromEntries(
    TURNAROUND_SUBJECTS.map((s) => [
      s.id,
      { description: s.description, ...(s.kind && { kind: s.kind }) },
    ]),
  ),
});

const TURNAROUND_ASK =
  "a turnaround sheet of the subject in the photos: one image of 2 x 2 equal cells holding the front, three-quarter, side and back views in reading order, the same subject alone in each, whole and clear of its cell's edges, on a plain flat background, redrawn in a flat cartoon style with bold dark outlines";

/** The two photos of a subject: the front and three-quarter cells of its committed sheet, at 512 px. */
async function photosOf(s: (typeof TURNAROUND_SUBJECTS)[number]): Promise<LoadedReference[]> {
  const sheet = decodeImage(await readFile(join(SET_DIR, s.file)));
  const cells = turnaroundCells(sheet);
  return (["front", "three-quarter"] as const).map((view, i) => {
    const cell = cells[view]!;
    const k = 512 / cell.width;
    const big = resampleTo(
      cell,
      k,
      { x: 0, y: 0 },
      { width: 512, height: Math.round(cell.height * k) },
      "antialiased",
    );
    return { ...ref(big, "photo", `photo ${i + 1}`) };
  });
}

// --- steps ---------------------------------------------------------------------------------------

const fileOf = (subject: string, arm: string) => `${subject}-${arm}.png`;

/** The image call's request for one subject on one arm: the prompt and references it sends. */
async function requestOf(
  op: Op,
  subject: string,
  arm: Arm,
): Promise<{ prompt: string; references: LoadedReference[] }> {
  if (op === "lookdev") {
    const c = CREATURES.find((x) => x.id === subject)!;
    const { reference, render } = await lookdevInputs(c);
    return {
      prompt: restylePrompt({ kind: "character", assetId: c.id }, lookdevBible(), LOOKDEV_VIEW, [
        REFERENCE_ROLE,
      ]),
      references: [
        ref(render.image, `flat-lit render, ${LOOKDEV_VIEW} view`, `${c.id}-render.png`),
        ref(reference.image, REFERENCE_ROLE, `${c.id}-reference.png`),
      ],
    };
  }
  const s = TURNAROUND_SUBJECTS.find((x) => x.id === subject)!;
  const references = await photosOf(s);
  const size = arm.routes[OPERATIONS[op]]?.size;
  return {
    prompt: turnaroundPrompt(turnaroundBible(), s.id, 1, 1, references.length, {
      ...(size !== undefined && { routeSize: size }),
    }),
    references,
  };
}

async function generate(op: Op, results: BenchResults, only?: string): Promise<void> {
  const bench = openBench();
  const operation = OPERATIONS[op];
  for (const subject of only === undefined ? results.subjects : [only])
    for (const arm of arms(op)) {
      if (results.candidates.some((c) => c.subject === subject && c.arm === arm.id)) continue;
      const caller = bench.caller(arm.routes, `${op} ${subject} ${arm.id}`);
      const { prompt, references } = await requestOf(op, subject, arm);
      const at = new Date().toISOString();
      let made;
      try {
        made = await bench.cleared(`${op} ${subject} ${arm.id}`, () =>
          timedImage(caller, operation, prompt, references),
        );
      } catch (error) {
        console.error(`${subject} ${arm.id}: ${(error as Error).message}`);
        results.notes.push(`${subject} ${arm.id}: no image (${(error as Error).message})`);
        throw error;
      }
      const file = fileOf(subject, arm.id);
      await mkdir(dirOf(op), { recursive: true });
      await writeFile(join(dirOf(op), file), made.bytes);
      results.candidates.push({
        subject,
        arm: arm.id,
        file,
        call: made.call,
        prompt,
        route: arm.routes[operation]!,
        at,
        checks: {},
        passed: false,
      });
      await save(results);
      console.log(
        `${op} ${subject} ${arm.id}: $${made.call.costUsd.toFixed(6)}, ${made.call.ms} ms`,
      );
    }
}

/** The `atSource` of a time taken from the bench ledger, which says which entry it is. */
const LEDGER_AT_SOURCE =
  "bench ledger: the reservation time of the call this requestId settled (just before it was sent)";

/**
 * Backfills the provenance of candidates made before it was recorded: the prompt from the same
 * generation inputs `generate` sends, the route from the arm, and `at` from the bench ledger's
 * reservation of the call its `requestId` settled, else from `madeAt` (each marked by `atSource`).
 * A time already taken from the ledger is kept; one backfilled from `madeAt` gives way to the
 * ledger's once the ledger has the call.
 */
async function provenance(op: Op, results: BenchResults, madeAt: string, source: string) {
  const byArm = new Map(arms(op).map((a) => [a.id, a]));
  const times = ledgerTimes(benchLedgerPath());
  let fromLedger = 0;
  for (const c of results.candidates) {
    const arm = byArm.get(c.arm)!;
    c.prompt ??= (await requestOf(op, c.subject, arm)).prompt;
    c.route ??= arm.routes[OPERATIONS[op]]!;
    const logged = c.call.requestId === undefined ? undefined : times.get(c.call.requestId);
    const backfilled = c.at === undefined || c.atSource?.startsWith("backfilled:") === true;
    if (logged !== undefined && backfilled) {
      Object.assign(c, {
        at: logged.reservedAt,
        atSource: `${LEDGER_AT_SOURCE}; settled ${logged.settledAt}`,
      });
      fromLedger++;
    } else if (c.at === undefined) Object.assign(c, { at: madeAt, atSource: source });
  }
  console.log(
    `provenance: ${fromLedger} of ${results.candidates.length} times from ${benchLedgerPath()}`,
  );
  await save(results);
}

/** The spend of every call `body` makes through its caller. */
async function spent<T>(body: () => Promise<T>): Promise<{ value: T; usd: number }> {
  const calls: CallRecord[] = [];
  const value = await collectCalls(calls, body);
  return { value, usd: calls.reduce((sum, r) => sum + r.costUsd, 0) };
}

async function checkLookdev(caller: Caller, c: BenchCandidate): Promise<Partial<BenchCandidate>> {
  const creature = CREATURES.find((x) => x.id === c.subject)!;
  const { reference, render } = await lookdevInputs(creature);
  const edited = decodeImage(await readFile(join(dirOf("lookdev"), c.file)));
  const { image: aligned, overlap } = register(edited, render.image, render.mask);
  const crop = figureCrop(aligned, render.mask);
  const referenceRef = ref(reference.image, REFERENCE_ROLE, `${creature.id}-reference.png`);
  const measures: MarkingMeasure[] = [];
  const unmeasured: string[] = [];
  const unreadable: string[] = [];
  const text = await caller.vision(
    LOOKDEV_MARKINGS_OPERATION,
    markingsPrompt({
      subject: creature.id,
      description: creature.description,
      view: LOOKDEV_VIEW,
      referenceRole: REFERENCE_ROLE,
      seasons: ["default"],
    }),
    [
      referenceRef,
      {
        ...png(
          encodeModelPng(crop.image),
          `lit render after look-dev, ${LOOKDEV_VIEW} view, default`,
          "render.png",
        ),
      },
    ],
  );
  let markings: ReturnType<typeof parseMarkingsReply> = [];
  try {
    markings = parseMarkingsReply(text, 2);
  } catch {
    unreadable.push(`${LOOKDEV_VIEW} (the markings reply held no JSON)`);
  }
  if (unreadable.length === 0 && markings.length === 0)
    unmeasured.push(`${LOOKDEV_VIEW} (no marking was named)`);
  const judged = await Promise.all(
    markings.map(async (m) => {
      const refBoxes = m.boxes[0];
      const refMark = refBoxes && measureBox(reference.image, refBoxes.mark, undefined);
      const refGround = refBoxes && measureBox(reference.image, refBoxes.ground, undefined);
      if (!refBoxes || !refMark || !refGround) {
        unmeasured.push(`${m.name} in ${LOOKDEV_VIEW} (not located on the reference)`);
        return undefined;
      }
      const boxes = m.boxes[1] ?? null;
      const renderMark = boxes && measureBox(crop.image, boxes.mark, crop.mask);
      const { result, record } = await caller.decide(
        LOOKDEV_MARKING_OPERATION,
        markingDecisionPrompt({
          subject: creature.id,
          marking: m.name,
          against: m.against,
          view: LOOKDEV_VIEW,
          season: "default",
        }),
        [
          png(
            encodeModelPng(markingCrop(reference.image, refBoxes)),
            `reference crop: ${m.name}, ${LOOKDEV_VIEW}`,
            "ref-crop.png",
          ),
          png(
            encodeModelPng(markingCrop(crop.image, boxes)),
            `render crop: ${m.name}, ${LOOKDEV_VIEW}, default`,
            "render-crop.png",
          ),
        ],
        {
          type: "choice",
          instructions:
            "Is the marking still there in the render, in the same colour and contrast as in the reference?",
          options: MARKING_VERDICTS,
        },
      );
      if (result.answer.type !== "choice" || !Object.hasOwn(MARKING_VERDICTS, result.answer.choice))
        throw new Error(`the marking decision for ${m.name} did not choose an option`);
      const verdict = result.answer.choice as MarkingMeasure["verdict"];
      const probability = record.decision?.value;
      return {
        marking: m.name,
        view: LOOKDEV_VIEW,
        image: "default",
        verdict,
        ...(probability !== undefined && { probability }),
        ...(renderMark && { deltaE: deltaE(refMark, renderMark) }),
        drifts: verdict !== "kept",
      } satisfies MarkingMeasure;
    }),
  );
  for (const m of judged) if (m) measures.push(m);
  const reason = markingsReason(
    measures,
    { unmeasured, unreadable },
    markingsFiltering(caller.route(LOOKDEV_MARKING_OPERATION).model),
  );
  const named = markings.length;
  return {
    reasons: [reason],
    markings: measures,
    overlap,
    checks: {
      "lookdev-markings": {
        // The product's verdict: a view whose box call names no marking passes, named.
        passed: reason.passed,
        detail: reason.reason,
        value:
          measures.length === 0 ? 0 : measures.filter((m) => !m.drifts).length / measures.length,
      },
      "markings-named": {
        passed: named > 0,
        detail: `${named} markings named, ${measures.length} judged`,
        value: named,
      },
    },
  };
}

async function checkTurnaround(
  caller: Caller,
  c: BenchCandidate,
  routes: Routes,
): Promise<Partial<BenchCandidate>> {
  const s = TURNAROUND_SUBJECTS.find((x) => x.id === c.subject)!;
  const bible = turnaroundBible();
  const sheet = decodeImage(await readFile(join(dirOf("turnaround"), c.file)));
  const cut = cutTurnaround(sheet, resolveStyle(undefined, bible.palette));
  const subject = await judgeSubject(caller, {
    subject: s.id,
    description: s.description,
    cells: turnaroundCells(sheet),
  });
  const failedOutput = outputSettingsReason(c.call.output?.mismatches ?? []);
  const stable = applyStability<Reason>(
    [...cut.reasons, subject, ...(failedOutput ? [failedOutput] : [])],
    routes,
  );
  const allViews = Object.keys(cut.views).length === 4;
  const group = (pick: (r: Reason) => boolean) => {
    const rs = stable.reasons.filter(pick);
    const failed = rs.filter((r) => !r.passed && !r.shadow);
    return {
      passed: failed.length === 0,
      detail: (failed.length ? failed : rs).map((r) => r.reason).join("; ") || "none",
    };
  };
  return {
    reasons: stable.reasons,
    passed: stable.passed && allViews,
    checks: {
      "turnaround-subject": { passed: subject.passed, detail: subject.reason },
      cells: group((r) => r.check !== subject.check && r.check !== "output-settings"),
      "output-settings": failedOutput
        ? { passed: false, detail: failedOutput.reason }
        : {
            passed: c.call.output !== undefined,
            detail: c.call.output ? "the output matches the asked settings" : "no output record",
          },
    },
  };
}

async function check(op: Op, results: BenchResults): Promise<void> {
  const bench = openBench();
  const byArm = new Map(arms(op).map((a) => [a.id, a]));
  const todo = results.candidates.filter((c) => Object.keys(c.checks).length === 0);
  await pool(
    todo.map((c) => async () => {
      const arm = byArm.get(c.arm)!;
      const caller = bench.caller(arm.routes, `${op} check ${c.subject} ${c.arm}`);
      const { value, usd } = await bench.cleared(`${op} check ${c.subject}`, () =>
        spent(() =>
          op === "lookdev" ? checkLookdev(caller, c) : checkTurnaround(caller, c, arm.routes),
        ),
      );
      Object.assign(c, value, { checkUsd: usd });
      if (op === "lookdev") c.passed = c.checks["lookdev-markings"]!.passed;
      await save(results);
      console.log(
        `${op} ${c.subject} ${c.arm}: ${c.passed ? "pass" : "fail"} (${Object.entries(c.checks)
          .map(([k, v]) => `${k} ${v.passed ? "ok" : "no"}`)
          .join(", ")})`,
      );
    }),
    JUDGE_CONCURRENCY,
  );
}

const PAIRS: Array<[string, string]> = [
  ["default", "nb3"],
  ["default", "nb3-low"],
  ["nb3", "nb3-low"],
];

async function contextOf(op: Op, subject: string): Promise<JudgeContext> {
  if (op === "lookdev") {
    const c = CREATURES.find((x) => x.id === subject)!;
    const { reference, render } = await lookdevInputs(c);
    return {
      images: [
        ref(reference.image, REFERENCE_ROLE, "reference.png"),
        ref(render.image, "flat-lit render", "render.png"),
      ],
      says: "the character's approved reference and the flat-lit render of its 3D model that was to be repainted, in that order",
    };
  }
  const s = TURNAROUND_SUBJECTS.find((x) => x.id === subject)!;
  return {
    images: await photosOf(s),
    says: `the two photos of the subject (${s.description}) the sheet was drawn from`,
  };
}

async function graded(op: Op, results: BenchResults): Promise<void> {
  const bench = openBench();
  const caller = bench.caller(benchRoutes(undefined, []), `${op} graded head-to-head`);
  const side = async (c: BenchCandidate): Promise<Side> => ({
    arm: c.arm,
    image: png(judgeView(await readFile(join(dirOf(op), c.file))), `candidate ${c.arm}`, c.file),
    metadata: metadataOf(c),
  });
  const has = (subject: string, arm: string) =>
    results.candidates.some((c) => c.subject === subject && c.arm === arm);
  // A pair recorded with no image is judged again once both its candidates exist.
  results.graded = results.graded.filter(
    (g) => !g.noImage || g.arms.some((a) => !has(g.subject, a)),
  );
  const tasks = results.subjects.flatMap((subject) =>
    PAIRS.filter(
      ([a, b]) =>
        !results.graded.some((g) => g.subject === subject && g.arms[0] === a && g.arms[1] === b),
    ).map(([a, b]) => async () => {
      const ca = results.candidates.find((c) => c.subject === subject && c.arm === a);
      const cb = results.candidates.find((c) => c.subject === subject && c.arm === b);
      let entry: GradedHeadToHead;
      if (!ca || !cb) {
        entry = {
          subject,
          arms: [a, b],
          noImage: [...(ca ? [] : [a]), ...(cb ? [] : [b])],
          costUsd: 0,
        };
      } else {
        const context = await contextOf(op, subject);
        const { orders, costUsd } = await bench.cleared(`${op} graded ${subject}`, async () =>
          gradedHeadToHead(caller, await side(ca), await side(cb), results.ask, { context }),
        );
        entry = { subject, arms: [a, b], ask: results.ask, orders, costUsd };
      }
      results.graded.push(entry);
      await save(results);
      console.log(
        `${op} ${subject} ${a} vs ${b}: ${gradedOutcome(entry, results.margin.step).winner}`,
      );
    }),
  );
  await pool(tasks, JUDGE_CONCURRENCY);
}

const usd = (n: number) => `$${n.toFixed(3)}`;

/** The table: per arm, passes, cost per pass and time; per pair, the graded head-to-head. */
async function report(op: Op, results: BenchResults): Promise<string> {
  const lines = [
    `## ${results.title}`,
    "",
    "| Arm | Model | Passes | Image spend | Cost per pass | Mean time per call | Total time | " +
      (op === "lookdev" ? "Markings kept | Check spend |" : "`turnaround-subject` | Check spend |"),
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const arm of arms(op)) {
    const cs = results.candidates.filter((c) => c.arm === arm.id);
    const passes = cs.filter((c) => c.passed).length;
    const spend = cs.reduce((s, c) => s + c.call.costUsd, 0);
    const ms = cs.reduce((s, c) => s + c.call.ms, 0);
    const extra =
      op === "lookdev"
        ? (() => {
            const ms2 = cs.flatMap((c) => c.markings ?? []);
            return `${ms2.filter((m) => !m.drifts).length}/${ms2.length}`;
          })()
        : `${cs.filter((c) => c.checks["turnaround-subject"]?.passed).length}/${cs.length}`;
    const checkUsd = cs.reduce((s, c) => s + (c.checkUsd ?? 0), 0);
    lines.push(
      `| ${arm.id} | \`${arm.model}\`${arm.id === "nb3-low" ? " (low)" : ""} | ${passes}/${cs.length} | ${usd(spend)} | ${passes ? usd(spend / passes) : "no pass"} | ${cs.length ? (ms / cs.length / 1000).toFixed(1) : "-"} s | ${(ms / 1000 / 60).toFixed(1)} min | ${extra} | ${usd(checkUsd)} |`,
    );
  }
  lines.push(
    "",
    `Graded head-to-head (#987), win needs both orders to favour one arm by at least ${results.margin.step} step (${results.margin.source}); forced pick in brackets (both orders' sign agree):`,
    "",
    "| Pair | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) | Forced: first / second / split |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const [a, b] of PAIRS) {
    const gs = results.graded.filter((g) => g.arms[0] === a && g.arms[1] === b);
    const out = gs.map((g) => gradedOutcome(g, results.margin.step));
    const forced = gs.map((g) => {
      if (!g.orders) return "split";
      const [x, y] = g.orders.map((o) => o.toward) as [number, number];
      return x > 0 && y > 0 ? a : x < 0 && y < 0 ? b : "split";
    });
    const count = (r: string) => out.filter((o) => o.reason === r).length;
    lines.push(
      `| ${a} vs ${b} | ${out.filter((o) => o.winner === a).length} | ${out.filter((o) => o.winner === b).length} | ${out.filter((o) => o.winner === "tie").length} (${count("within-margin")} / ${count("orders-disagree")} / ${count("no-image")}) | ${forced.filter((f) => f === a).length} / ${forced.filter((f) => f === b).length} / ${forced.filter((f) => f === "split").length} |`,
    );
  }
  const judgeUsd = results.graded.reduce((s, g) => s + g.costUsd, 0);
  lines.push("", `Head-to-head spend: ${usd(judgeUsd)}.`, "");
  const text = lines.join("\n");
  await writeFile(join(dirOf(op), "table.md"), `${text}\n`);
  return text;
}

/**
 * #1020's live proof: the operation's default route (Nano Banana 3, low thinking, checked before any
 * spend), one subject at a time, each checked before the next is made, until one passes.
 */
async function live(op: Op, results: BenchResults): Promise<string> {
  const route = defaultRoutes[OPERATIONS[op]];
  if (route?.model !== NB3 || thinkingLevelOf(route) !== "low")
    throw new Error(`the ${op} default is not ${NB3} at low thinking`);
  for (const subject of results.subjects) {
    if (results.candidates.some((c) => c.passed)) break;
    await generate(op, results, subject);
    await check(op, results);
  }
  const lines = [
    `## ${results.title}, on the default route`,
    "",
    "| Subject | Passed | Image cost | Check spend | Thinking level | Thinking tokens | Time |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...results.candidates.map(
      (c) =>
        `| ${c.subject} | ${c.passed ? "yes" : "no"} | $${c.call.costUsd.toFixed(6)} | $${(c.checkUsd ?? 0).toFixed(6)} | ${c.call.output?.requested.thinkingLevel ?? "none"} | ${c.call.tokens?.reasoning ?? "not reported"} | ${(c.call.ms / 1000).toFixed(1)} s |`,
    ),
  ];
  const text = lines.join("\n");
  await writeFile(join(dirOf(op), "table.md"), `${text}\n`);
  return text;
}

async function main(): Promise<void> {
  const [opArg, step = "all"] = process.argv.slice(2);
  if (opArg !== "lookdev" && opArg !== "turnaround") {
    console.error(
      "usage: node scripts/nb3-lookdev-turnaround.ts <lookdev|turnaround> [generate|check|graded|report|all|live|provenance <made-at> <its source>]",
    );
    process.exit(2);
  }
  const op = opArg as Op;
  const results = await load(op);
  // Checking and grading read the committed candidate images; stop before any call when one is
  // still a Git LFS pointer. Reporting and the other steps read only results JSON or write.
  if (["check", "graded", "all", "live"].includes(step))
    requireFetched(...results.candidates.map((c) => join(dirOf(op), c.file)));
  if (step === "live") {
    console.log(await live(op, results));
    console.log(`bench ledger spend so far: ${usd(openBench().spentUsd())}`);
    return;
  }
  if (step === "generate" || step === "all") await generate(op, results);
  if (step === "check" || step === "all") await check(op, results);
  if (step === "graded" || step === "all") await graded(op, results);
  if (step === "provenance") {
    const [madeAt, source] = process.argv.slice(4);
    if (!madeAt || !source) throw new Error("provenance needs <made-at ISO time> <its source>");
    await provenance(op, results, madeAt, source);
  }
  if (step === "inputs") {
    for (const c of CREATURES) await lookdevInputs(c);
    return;
  }
  console.log(await report(op, results));
  // Reporting reads only the committed results: no bench settings, no gateway, no ledger.
  if (step !== "report") console.log(`bench ledger spend so far: ${usd(openBench().spentUsd())}`);
}

await main();
