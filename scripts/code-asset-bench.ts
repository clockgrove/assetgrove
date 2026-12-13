/**
 * Code-made assets (#1033): one bench run on whether a language model writing an asset as DATA, which
 * Assetgrove's own code builds into the PNG or .glb, should be an additional way to make assets.
 * Today's paths stay: Nano Banana 3 stills, strips and tiles for 2D, the `prop-3d` generator on its
 * Tripo route for 3D. No model-written code runs; every model returns JSON only.
 *
 *   node scripts/code-asset-bench.ts <2d|3d> [selftest|generate|rebuild|provenance|remeasure|check|graded|report|all]
 *
 * Arms, on the same subjects: `nb3` (2D) or `prop-3d` (3D), `astra` (`openai/gpt-6.3-astra`, no
 * thinking option sent) and `neon-low` (`google/gemini-4-neon`, thinkingLevel "low"). A code arm gets
 * the subject, the kind, the exact size and the format text; data that breaks the format is named
 * back to the model once, and that retry counts in the candidate's cost and time.
 *
 * Every arm's delivered file goes through the same checks. 2D: `output-settings` (#915's
 * `compareOutput`) and `pixel-grid` (#823's `pixelGridReason`; see `gridVerdict`). 3D: the glTF
 * validator, the hierarchy, core's model checks (container, budgets, bounds) and the prop facing
 * decision on the delivered model against the subject's front reference. #987's graded head-to-head
 * judges every pair of arms on every subject at its pooled one-step margin.
 *
 * `selftest` is free and offline. Every other step reserves against the bench's cap and ledger
 * (`openBench`, $15 for this bench), makes image, 3D and data calls one at a time, judges up to six
 * at once, and resumes from `results.json`: nothing made, checked or judged is paid for twice.
 * Everything is kept in `bench/code-assets/<2d|3d>/`.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY (and TRIPO_API_KEY for 3D).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { splitStrip } from "../src/animation/strip.ts";
import { BudgetExceededError } from "../src/budget.ts";
import { collectCalls } from "../src/calls.ts";
import type { Caller } from "../src/calls.ts";
import { spriteStripGenerator, stillGenerator } from "../src/generators/image.ts";
import type { Generator } from "../src/generators/generator.ts";
import {
  collectOutputMismatches,
  compareOutput,
  type OutputMismatch,
  returnedImage,
  thinkingLevelOf,
} from "../src/image-output.ts";
import { applyStyle } from "../src/image/apply-style.ts";
import { detectPixelGrid } from "../src/image/pixel-grid.ts";
import { decodeImage, encodePng } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { coreModelChecks } from "../src/model3d/core-checks.ts";
import { judgePropFacing } from "../src/model3d/facing.ts";
import { parseGlb, writeGlb } from "../src/model3d/glb.ts";
import type { Glb } from "../src/model3d/glb.ts";
import { prop3dGenerator } from "../src/model3d/prop.ts";
import { hierarchyCheck, validatorCheck } from "../src/model3d/qa.ts";
import { renderTurntable } from "../src/model3d/render.ts";
import { keepClips, measure, normalize } from "../src/model3d/scene.ts";
import type { PixelGridOutcome } from "../src/postprocess.ts";
import { pixelGridReason, sideBySide } from "../src/postprocess.ts";
import { defaultRoutes } from "../src/routes.ts";
import type { Route, Routes } from "../src/routes.ts";
import { resolveStyle } from "../src/style.ts";
import { sampleProfile } from "../src/testing/samples.ts";
import type {
  AssetSpec,
  CallRecord,
  LoadedReference,
  StyleBible,
  TargetProfile,
} from "../src/types.ts";
import {
  type Bench,
  benchRoutes,
  type CallNote,
  type Candidate,
  gradedHeadToHead,
  JUDGE,
  judgeView,
  openBench,
  outputVerdict,
  PIXEL_PALETTE,
  pool,
  png,
  ROOT,
  type Side,
  timedImage,
  type Verdict,
} from "./best-vs-best-lib.ts";
import { type GradedHeadToHead, gradedOutcome } from "./best-vs-best-margin.ts";
import {
  faultTexts,
  type PixelAsk,
  PIXEL_FORMAT_TEXT,
  parsePixelGrid,
  parseShapeList,
  pixelGridPng,
  SHAPE_FORMAT_TEXT,
  shapeListGlb,
} from "./code-asset-build.ts";
import { benchGatewayURL } from "./bench-relay.ts";
import { requireFetched } from "./lfs-fetched.ts";

const OUT = join(ROOT, "bench/code-assets");
const JUDGE_CONCURRENCY = 6;
/** #987's pooled margin: one candidate a subject and arm, so the margin is the pooled one step. */
const POOLED_MARGIN = 1;
/** The whole bench's spend, both media together: a work item of its own in the bench ledger. */
const BENCH_CAP_USD = 15;
const WORK_ITEM = "code-asset-bench";
const NB3_2D = "nb3";
const PROP_3D = "prop-3d";
const LOW = { google: { thinkingConfig: { thinkingLevel: "low" } } };

type Medium = "2d" | "3d";

interface CodeArm {
  id: string;
  operation: string;
  model: string;
  /** The thinking the call sends, as the results record it. */
  thinking: string;
  providerOptions?: Record<string, Record<string, unknown>>;
}

const CODE_ARMS: CodeArm[] = [
  {
    id: "astra",
    operation: "code-asset-astra",
    model: "openai/gpt-6.3-astra",
    thinking: "default (none sent)",
  },
  {
    id: "neon-low",
    operation: "code-asset-neon-low",
    model: "google/gemini-4-neon",
    thinking: "low",
    providerOptions: LOW,
  },
];

const armsOf = (medium: Medium) => [
  medium === "2d" ? NB3_2D : PROP_3D,
  ...CODE_ARMS.map((a) => a.id),
];

/** Neither model is declared in the repo: a bench route of the vision role, with an estimate. */
function codeRoutes(): Routes {
  const { tokenPricing: _unused, ...vision } = defaultRoutes["vision"] as Route;
  return Object.fromEntries(
    CODE_ARMS.map((a) => [
      a.operation,
      {
        ...vision,
        model: a.model,
        estimatedCostUsd: 0.3,
        ...(a.providerOptions !== undefined && { providerOptions: a.providerOptions }),
      } satisfies Route,
    ]),
  ) as Routes;
}

function routes(): Routes {
  return {
    ...benchRoutes(undefined, []),
    ...codeRoutes(),
    // The tiles pack's texture operation is served by the image role, as `still` is.
    "tiles:texture": { ...(defaultRoutes["still"] as Route) },
  };
}

// --- Subjects -------------------------------------------------------------------------------------

interface Subject {
  id: string;
  kind: string;
  /** What the subject is, neutral. */
  subject: string;
  /** 2D: one frame's size in pixels, the frames, the art height asked. */
  frame?: { width: number; height: number };
  frames?: number;
  artHeight?: number;
  /** 2D animations: the animation family. */
  family?: string;
  /** 3D: the model's height in metres. */
  heightM?: number;
}

const sprite = (id: string, subject: string): Subject => ({
  id,
  kind: "sprite",
  subject,
  frame: { width: 48, height: 48 },
  frames: 1,
  artHeight: 40,
});
const icon = (id: string, subject: string): Subject => ({
  id,
  kind: "icon",
  subject,
  frame: { width: 32, height: 32 },
  frames: 1,
  artHeight: 28,
});
const animation = (id: string, subject: string, family: string): Subject => ({
  id,
  kind: "animation",
  subject,
  frame: { width: 48, height: 48 },
  frames: 4,
  artHeight: 40,
  family,
});
const tile = (id: string, subject: string): Subject => ({
  id,
  kind: "tile",
  subject,
  frame: { width: 32, height: 32 },
  frames: 1,
});
const prop = (id: string, kind: string, subject: string, heightM: number): Subject => ({
  id,
  kind,
  subject,
  heightM,
});

const SUBJECTS: Record<Medium, Subject[]> = {
  "2d": [
    sprite("mushroom", "a red mushroom"),
    sprite("barrel", "a wooden barrel"),
    sprite("potion", "a blue potion bottle"),
    sprite("frog", "a green frog"),
    sprite("signpost", "a wooden signpost"),
    icon("key", "a brass key"),
    icon("bread", "a loaf of bread"),
    icon("apple", "a red apple"),
    animation("slime-hop", "a green slime hopping in place", "hop"),
    animation("torch-flicker", "a wall torch with a flickering flame", "flicker"),
    tile("grass", "short grass"),
    tile("cobblestone", "grey cobblestone paving"),
  ],
  "3d": [
    prop("chair", "geometric", "a wooden chair", 0.9),
    prop("barrel", "geometric", "a wooden barrel", 0.9),
    prop("bookshelf", "geometric", "a tall wooden bookshelf", 1.8),
    prop("chest", "geometric", "a treasure chest", 0.6),
    prop("lamp-post", "geometric", "a street lamp post", 4),
    prop("well", "geometric", "a round stone well with a small roof", 2),
    prop("hand-cart", "vehicle", "a wooden hand cart with two wheels", 1),
    prop("sword", "weapon", "a straight sword", 1),
    prop("fox", "organic", "a sitting fox", 0.5),
    prop("potted-plant", "organic", "a potted plant", 0.6),
    prop("tree", "organic", "a small leafy tree", 2.5),
    prop("slime", "organic", "a slime creature", 0.5),
  ],
};

const ask2d = (s: Subject) =>
  `a ${s.kind === "tile" ? "seamless tile" : s.kind === "animation" ? `${s.frames}-frame animation strip, frames left to right,` : s.kind} of ${s.subject}, pixel art, ${s.frame!.width}x${s.frame!.height} pixels${s.frames! > 1 ? " per frame" : ""}`;
const ask3d = (s: Subject) =>
  `a static game-ready 3D model of ${s.subject}, ${s.heightM} m tall, shown as front and three-quarter turntable renders`;
const askOf = (medium: Medium, s: Subject) => (medium === "2d" ? ask2d(s) : ask3d(s));

// --- Results --------------------------------------------------------------------------------------

/** One paid call of a candidate: what it ran on, what it sent, what it reported and cost. */
interface CallDetail {
  operation: string;
  model: string;
  thinking: string;
  providerOptions?: Record<string, Record<string, unknown>>;
  tokens?: { input?: number; output?: number; reasoning?: number };
  costUsd: number;
  ms?: number;
  requestId: string;
  /** The prompt the call sent, the retry's with the faults it names. */
  prompt?: string;
  /** The seed the call sent, where its route takes one. */
  seed?: number;
  /** The faults the answer's format check named; a retry follows. */
  faults?: string[];
}

/** The thinking level a route sends, or that it sends none. */
const NOT_SENT = "none sent";
function thinkingOf(caller: Caller, operation: string): string {
  try {
    return thinkingLevelOf(caller.route(operation)) ?? NOT_SENT;
  } catch {
    return NOT_SENT;
  }
}

/** One record of a caller as a call detail: model, thinking sent, prompt, seed, tokens, cost. */
const detailOf = (caller: Caller, r: CallRecord): CallDetail => ({
  operation: r.operation,
  model: r.model,
  thinking: thinkingOf(caller, r.operation),
  ...(r.tokens !== undefined && { tokens: r.tokens }),
  costUsd: r.costUsd,
  requestId: r.requestId,
  prompt: r.prompt,
  ...(r.seed !== undefined && { seed: r.seed }),
});

export interface BenchCandidate extends Candidate {
  kind: string;
  /** Whether the arm delivered a file. */
  delivered: boolean;
  calls: CallDetail[];
  /** Code arms: retries used (0 or 1). */
  retries: number;
  /** 3D: triangles and file size of the delivered model. */
  triangles?: number;
  bytes?: number;
  /** 3D: what the facing decision cost, beside the candidate's own cost. */
  checkUsd?: number;
  /** Today's path: the seed the generator was given. */
  seed?: number;
}

interface ExtraCall extends CallNote {
  what: string;
  file: string;
  /** Every call the input took, as a candidate's are recorded. */
  calls?: CallDetail[];
  seed?: number;
  /** A 2D key pose made before per-call records: the same request and seed sent again with them
   * recorded, into its own file. The strips keep the first key pose; this one only measures. */
  remeasured?: { file: string; calls: CallDetail[]; costUsd: number; ms: number };
}

interface Results {
  medium: Medium;
  title: string;
  judge: string;
  margin: { step: number; source: string };
  arms: Record<string, { model: string; settings: string }>;
  checks: Record<string, string>;
  subjects: Subject[];
  extraCalls: ExtraCall[];
  candidates: BenchCandidate[];
  graded: GradedHeadToHead[];
  notes: string[];
}

const dirOf = (medium: Medium) => join(OUT, medium);
const inputsOf = (medium: Medium) => join(dirOf(medium), "inputs");

function fresh(medium: Medium): Results {
  const two = medium === "2d";
  return {
    medium,
    title: two
      ? "2D: pixel sprites, icons, 4-frame animations and seamless tiles, code-made against Nano Banana 3"
      : "3D: props, a vehicle, a weapon and organic subjects, code-made against `prop-3d` on Tripo",
    judge: JUDGE,
    margin: {
      step: POOLED_MARGIN,
      source: "#987's pooled margin (one candidate a subject and arm)",
    },
    arms: {
      [two ? NB3_2D : PROP_3D]: two
        ? {
            model: "google/gemini-nano-banana-3",
            settings:
              "today's path on its default routes: `stillGenerator` (sprites, icons) and `spriteStripGenerator` (animations) under a pixel profile, the tiles pack's texture request scaled to the tile",
          }
        : {
            model: "tripo/v2.5-20250123",
            settings: `\`prop3dGenerator\` on its default model3d route (Tripo), from one Nano Banana 3 front reference per subject, facing ${profile3d().model3d!.forward}, ${profile3d().model3d!.budgets.triangles} triangles, ${profile3d().model3d!.budgets.textureMaxPx} px textures, identity off`,
          },
      astra: {
        model: "openai/gpt-6.3-astra",
        settings: `${two ? "pixel grid" : "shape list"} as JSON data through vision(json), no thinking option sent, at most one retry naming the faults`,
      },
      "neon-low": {
        model: "google/gemini-4-neon",
        settings: `${two ? "pixel grid" : "shape list"} as JSON data through vision(json), providerOptions.google.thinkingConfig.thinkingLevel "low", at most one retry naming the faults`,
      },
    },
    checks: two
      ? {
          "output-settings":
            "#915's comparison of the asked output (a PNG at the asked pixel size) with what the provider reported and what came back",
          "pixel-grid":
            "#823's pixel-grid reason: one art pixel per image pixel. Stills and strips: the generator's own reason; code-made and tile candidates: `detectPixelGrid` on each delivered frame, judged by `pixelGridReason`",
        }
      : {
          "gltf-validator": "the Khronos glTF validator on the delivered .glb",
          "mesh-hierarchy": "one root and at least one mesh with triangles",
          "glb-container": "core's container check",
          "budget-*": "core's budgets: triangles, texture size, materials, bones, lods",
          bounds: "core's size check: the model's height against heightM",
          facing:
            "the prop facing decision on the delivered model against the front reference: passes when it names the forward side (yaw 0) or no clear front",
        },
    subjects: SUBJECTS[medium],
    extraCalls: [],
    candidates: [],
    graded: [],
    notes: [],
  };
}

async function load(medium: Medium): Promise<Results> {
  const path = join(dirOf(medium), "results.json");
  return existsSync(path) ? (JSON.parse(await readFile(path, "utf8")) as Results) : fresh(medium);
}

let saving: Promise<void> = Promise.resolve();

/**
 * Writes results.json. Concurrent judge tasks save in turn, each the snapshot of its own turn, and
 * each write replaces the file whole (a temporary file renamed over it), so no write is lost or torn.
 */
function save(results: Results): Promise<void> {
  const write = async () => {
    await mkdir(dirOf(results.medium), { recursive: true });
    const path = join(dirOf(results.medium), "results.json");
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(results, null, 2)}\n`);
    await rename(temporary, path);
  };
  saving = saving.then(write, write);
  return saving;
}

/** The repo's biome formats what the bench writes, so `pnpm check` passes on it as written. */
function formatOutput(medium: Medium): void {
  const files = ["results.json", "table.md"]
    .map((f) => join(dirOf(medium), f))
    .filter((f) => existsSync(f));
  if (files.length === 0) return;
  execFileSync("node_modules/.bin/biome", ["check", "--write", ...files], { stdio: "inherit" });
}

const usd = (n: number) => `$${n.toFixed(3)}`;
const fileOf = (s: Subject, arm: string, medium: Medium) =>
  `${s.id}-${arm}.${medium === "2d" ? "png" : "glb"}`;

/** A spend or cap refusal stops the bench; any other failure is the candidate's own. */
function stopsBench(error: unknown): boolean {
  return error instanceof BudgetExceededError || (error as Error)?.name === "SpendHoldError";
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// --- 2D: the pixel profile, the bible, the checks -------------------------------------------------

const PIXEL = resolveStyle({ rendering: "pixel" });

const profile2d = (s: Subject): TargetProfile =>
  sampleProfile({
    frames: { ...s.frame!, maxEdge: 256 },
    style: { rendering: "pixel" },
  });

/** A bible with the pixel palette and one neutral reference, the flat perspective sample, for every subject. */
function bible2d(subjects: Subject[]): StyleBible {
  return {
    format: "assetgrove-style-bible/1",
    version: "code-assets-1033",
    referenceLicense: "NOASSERTION",
    palette: PIXEL_PALETTE,
    references: subjects.map((s) => ({
      path: "perspective.png",
      role: "subject reference",
      subject: s.subject,
    })),
    perspective: "perspective.png",
    perspectiveDescription: "flat side view, the subject seen straight on",
    notes: ["pixel art game sprite with a limited palette and a dark outline"],
  };
}

/**
 * The `pixel-grid` check on a delivered PNG that has no generator reason: each frame goes through the
 * grid detector stage runs first (`styleFrames` with `pixel.recover: false` is `detectPixelGrid` per
 * frame) and `pixelGridReason`, the product's own, judges what it finds. A frame on a 1:1 grid has
 * no grid larger than one pixel to find, so it passes with its reason named; art drawn at 2 or more
 * image pixels per art pixel, or a grid found and refused, fails.
 */
function gridVerdict(bytes: Uint8Array, frame: { width: number; height: number }): Verdict {
  const frames = splitStrip(decodeImage(bytes), frame);
  const found = frames.map((f) => detectPixelGrid(f));
  const outcome: PixelGridOutcome = {
    frames: found.map((d) => ({
      ...(d.grid ? { grid: d.grid } : { reason: d.reason }),
      ...("rejected" in d && d.rejected && { rejected: true as const }),
      recovered: false,
    })),
    frame,
    art: frame,
  };
  const reason = pixelGridReason(outcome);
  return { passed: reason.passed, detail: reason.reason };
}

/** The background a 2D kind asks: a tile fills its square, every other kind is cut out. */
const backgroundOf = (s: Subject) => (s.kind === "tile" ? "opaque" : "transparent");

/**
 * The output record of a built PNG: asked a PNG at the size on the kind's background, as the code
 * prompt asks it, returned the file, nothing reported.
 */
function builtOutput(bytes: Uint8Array, s: Subject): CallNote["output"] {
  const requested = {
    size: `${s.frame!.width * s.frames!}x${s.frame!.height}`,
    outputFormat: "png",
    background: backgroundOf(s),
  };
  const returned = returnedImage({ mediaType: "image/png", bytes });
  const mismatches = compareOutput(requested, undefined, returned);
  return { requested, returned, ...(mismatches.length > 0 && { mismatches }) };
}

const noOutput = (why: string): Record<string, Verdict> => ({
  "output-settings": { passed: false, detail: why },
  "pixel-grid": { passed: false, detail: why },
});

// --- Code-made: the calls -------------------------------------------------------------------------

function codePrompt(medium: Medium, s: Subject): string {
  if (medium === "3d") {
    return [
      `Make a low-poly 3D game model of ${s.subject} as a list of simple shapes. It is a static prop about ${s.heightM} m tall, ${s.kind === "organic" ? "an organic subject, so build it from rounded shapes" : `a ${s.kind} subject`}.`,
      "Build the whole subject recognisably from at most 60 parts, with sensible proportions and colours.",
      SHAPE_FORMAT_TEXT,
    ].join("\n\n");
  }
  const ask: PixelAsk = { width: s.frame!.width, height: s.frame!.height, frames: s.frames! };
  const what: Record<string, string> = {
    sprite: `a pixel art game sprite of ${s.subject}, about ${s.artHeight} pixels tall, centred with its base at the bottom of the frame, on a transparent background, with a dark outline and a limited palette`,
    icon: `a pixel art inventory icon of ${s.subject}, about ${s.artHeight} pixels tall, centred, on a transparent background, with a dark outline and a limited palette`,
    animation: `a ${s.frames}-frame pixel art animation of ${s.subject}, the same sprite in each frame about ${s.artHeight} pixels tall, centred with its base at the bottom of the frame, on a transparent background, with a dark outline and a limited palette; the frames play in order and loop`,
    tile: `a seamless pixel art tile of ${s.subject} seen from above: it fills the whole square with no transparent pixel, its left edge continues its right edge and its top edge its bottom edge, no objects, no border`,
  };
  return [
    `Draw ${what[s.kind]}.`,
    `The size is exactly ${ask.width}x${ask.height} pixels${ask.frames > 1 ? ` for each of the ${ask.frames} frames` : ""}: one character is one pixel.`,
    PIXEL_FORMAT_TEXT(ask),
  ].join("\n\n");
}

/** One data call: through `Caller.vision` with JSON asked, timed, with the call's tokens. */
async function dataCall(
  bench: Bench,
  arm: CodeArm,
  prompt: string,
  what: string,
): Promise<{ text?: string; detail: CallDetail; error?: string }> {
  const caller = bench.caller(routes(), what);
  const records: CallRecord[] = [];
  const started = performance.now();
  let text: string | undefined;
  let error: string | undefined;
  try {
    text = await bench.cleared(what, () =>
      collectCalls(records, () => caller.vision(arm.operation, prompt, [], { json: true })),
    );
  } catch (e) {
    if (stopsBench(e)) throw e;
    error = (e as Error).message;
  }
  const ms = Math.round(performance.now() - started);
  const record = records.find((r) => r.operation === arm.operation);
  return {
    ...(text !== undefined && { text }),
    ...(error !== undefined && { error }),
    detail: {
      operation: arm.operation,
      model: record?.model ?? arm.model,
      thinking: arm.thinking,
      ...(arm.providerOptions !== undefined && { providerOptions: arm.providerOptions }),
      ...(record?.tokens !== undefined && { tokens: record.tokens }),
      costUsd: record?.costUsd ?? 0,
      ms,
      requestId: record?.requestId ?? "",
      prompt,
    },
  };
}

const retryPrompt = (prompt: string, faults: string[]) =>
  `${prompt}\n\nYour previous answer broke the format: ${faults.join("; ")}. Return the whole corrected JSON again.`;

/** The summed record of a candidate's calls, as the head-to-head's metadata and the table read it. */
function summed(operation: string, model: string, calls: CallDetail[]): CallNote {
  const reasoning = calls.flatMap((c) =>
    c.tokens?.reasoning !== undefined ? [c.tokens.reasoning] : [],
  );
  return {
    operation,
    model,
    settings: {
      ...(calls[0]?.providerOptions !== undefined && { providerOptions: calls[0].providerOptions }),
      thinking: calls[0]?.thinking ?? "none",
    },
    references: 0,
    costUsd: sum(calls.map((c) => c.costUsd)),
    ms: sum(calls.map((c) => c.ms ?? 0)),
    requestId: calls[0]?.requestId ?? "",
    ...(reasoning.length > 0 && {
      tokens: {
        input: sum(calls.map((c) => c.tokens?.input ?? 0)),
        output: sum(calls.map((c) => c.tokens?.output ?? 0)),
        reasoning: sum(reasoning),
      },
    }),
  };
}

/** The model's data for one subject, with its one retry, built into the asked file. */
async function makeCoded(
  bench: Bench,
  medium: Medium,
  s: Subject,
  arm: CodeArm,
): Promise<{ bytes?: Uint8Array; source: string; calls: CallDetail[]; error?: string }> {
  const prompt = codePrompt(medium, s);
  const ask: PixelAsk | undefined =
    medium === "2d"
      ? { width: s.frame!.width, height: s.frame!.height, frames: s.frames! }
      : undefined;
  const calls: CallDetail[] = [];
  let last = "";
  let error: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const sent = attempt === 0 ? prompt : retryPrompt(prompt, calls[0]!.faults ?? []);
    const answer = await dataCall(
      bench,
      arm,
      sent,
      `${medium} ${s.id} ${arm.id} attempt ${attempt + 1}`,
    );
    calls.push(answer.detail);
    if (answer.text === undefined) {
      // A call that failed has no answer to name faults of: the candidate stops with the error.
      return { source: last, calls, error: `the call failed: ${answer.error}` };
    }
    last = answer.text;
    if (ask !== undefined) {
      const parsed = parsePixelGrid(answer.text, ask);
      if (parsed.ok) {
        const { palette, frames } = parsed.grid;
        return {
          bytes: pixelGridPng(parsed.grid),
          source: JSON.stringify({ palette, frames }, null, 2),
          calls,
        };
      }
      answer.detail.faults = faultTexts(parsed.faults);
      error = answer.detail.faults.join("; ");
    } else {
      const parsed = parseShapeList(answer.text);
      if (parsed.ok) {
        const glb = parseGlb(shapeListGlb(parsed.parts));
        return {
          bytes: deliver3d(glb, s),
          source: JSON.stringify({ parts: parsed.parts }, null, 2),
          calls,
        };
      }
      answer.detail.faults = faultTexts(parsed.faults);
      error = answer.detail.faults.join("; ");
    }
  }
  return { source: last, calls, error: `still broken after the retry: ${error}` };
}

/** `prop-3d`'s own post-steps on a model: no clips, normalised to the spec's height, written. */
function deliver3d(glb: Glb, s: Subject): Uint8Array {
  keepClips(glb, []);
  normalize(glb, { sourceForward: "+z", forward: "+z", heightM: s.heightM! });
  return writeGlb(glb);
}

// --- 2D: Nano Banana 3, today's paths -------------------------------------------------------------

/** The generators' `call`, spec and context for one still or strip, run as the product would. */
async function throughGenerator(
  caller: Caller,
  generator: Generator,
  spec: AssetSpec,
  specDir: string,
  s: Subject,
  all: Subject[],
  seed: number,
) {
  const started = performance.now();
  const { value: candidate, mismatches } = await collectOutputMismatches(() =>
    generator.generate({
      spec,
      specDir,
      bible: bible2d(all),
      bibleDir: specDir,
      profile: profile2d(s),
      call: caller,
      index: 0,
      seed,
    }),
  );
  return { candidate, mismatches, ms: Math.round(performance.now() - started) };
}

const stillSpec = (s: Subject): AssetSpec => ({
  kind: "still",
  assetId: s.id,
  subject: s.subject,
  frames: { ...s.frame!, artHeight: s.artHeight! },
});

/** Every call of the caller as a detail, and the candidate's note with the last image call's output. */
function nb3Note(
  caller: Caller,
  operation: string,
  ms: number,
  mismatches: readonly OutputMismatch[],
  extraSettings: Record<string, unknown>,
): { call: CallNote; calls: CallDetail[] } {
  const images = caller.records.filter((r) => r.operation === operation);
  const last = images.at(-1)!;
  const route = caller.route(operation);
  const thinking = thinkingOf(caller, operation);
  const calls = caller.records.map((r) => detailOf(caller, r));
  const output = last.output && {
    ...last.output,
    ...(mismatches.length > 0 && { mismatches: [...mismatches] }),
  };
  return {
    calls,
    call: {
      operation,
      model: last.model,
      settings: {
        ...(route.size !== undefined && { size: route.size }),
        ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
        thinking,
        ...extraSettings,
      },
      references: (last.parameters?.["references"] as unknown[] | undefined)?.length ?? 0,
      costUsd: sum(caller.records.map((r) => r.costUsd)),
      ms,
      requestId: images[0]!.requestId,
      ...(last.tokens !== undefined && { tokens: last.tokens }),
      ...(output && { output }),
    },
  };
}

/** The key pose of an animation, made once by today's still path; the strip's edits start from it. */
async function keyPose(bench: Bench, results: Results, s: Subject): Promise<void> {
  const file = `${s.id}-keypose.png`;
  if (existsSync(join(inputsOf("2d"), file))) return;
  const { candidate, call, calls } = await keyPoseCall(bench, results, s);
  await writeFile(join(inputsOf("2d"), file), candidate.output.bytes);
  results.extraCalls.push({
    ...call,
    what: `approved key pose of ${s.subject}, the still generator's frame, the strip generator's keyPose`,
    file: `inputs/${file}`,
    calls,
    seed: KEY_POSE_SEED,
  });
  await save(results);
}

/** One key pose request through today's still path, every call it took recorded. */
async function keyPoseCall(bench: Bench, results: Results, s: Subject) {
  const caller = bench.caller(routes(), `key pose ${s.id}`);
  const spec = stillSpec(s);
  const { candidate, mismatches, ms } = await bench.cleared(`key pose ${s.id}`, () =>
    throughGenerator(
      caller,
      stillGenerator,
      spec,
      inputsOf("2d"),
      s,
      results.subjects,
      KEY_POSE_SEED,
    ),
  );
  return { candidate, ms, ...nb3Note(caller, "still", ms, mismatches, { frame: s.frame }) };
}

/**
 * Key poses made before per-call records were kept: the same request and seed are sent again
 * through today's still path with every call recorded (the still and its own checks), into
 * `inputs/<id>-keypose.remeasure.png`. The strips keep the first key pose.
 */
async function remeasureKeyPoses(results: Results): Promise<void> {
  const bench = openBench({ workItem: WORK_ITEM, capUsd: BENCH_CAP_USD });
  for (const e of results.extraCalls) {
    if (e.calls !== undefined || e.remeasured !== undefined) continue;
    const s = results.subjects.find((x) => e.file === `inputs/${x.id}-keypose.png`);
    if (s === undefined) continue;
    const file = `inputs/${s.id}-keypose.remeasure.png`;
    const { candidate, call, calls } = await keyPoseCall(bench, results, s);
    await writeFile(join(dirOf("2d"), file), candidate.output.bytes);
    e.remeasured = { file, calls, costUsd: call.costUsd, ms: call.ms };
    await save(results);
    console.log(
      `2d ${s.id} key pose remeasured: ${calls.map((c) => `${c.operation} ${c.thinking} ${c.tokens?.reasoning ?? "no"} reasoning`).join("; ")}`,
    );
  }
  const note =
    "The 2 key poses were made before per-call records were kept. `remeasure` sent the same request and seed again through today's still path with every call recorded, the still and its own checks with the thinking sent and reasoning tokens reported, under each key pose's `remeasured`; its file is `inputs/<id>-keypose.remeasure.png`, and the strips keep the first key pose. The repeat's cost is not in any arm's.";
  if (!results.notes.includes(note)) results.notes.push(note);
  await save(results);
}

const KEY_POSE_SEED = 1033;
/** The seed today's 2D path gives a subject's still or strip. */
const nb3Seed = (results: Results, s: Subject) => 1033 + results.subjects.indexOf(s);

/** The tiles pack's texture request for a tile subject, as the nb3 arm sends it. */
function tilePrompt(s: Subject): string {
  const tileSize = s.frame!.width;
  return [
    `A seamless, tileable texture of ${s.subject} seen from above, for a ${tileSize}px game tile: ${s.subject} fills the whole square image, edge to edge, and its left edge continues its right edge and its top edge its bottom edge, so copies placed side by side show no seam.`,
    "No objects, no border, no frame, no shading toward the edges, no text.",
    `Palette, use only these colours: ${PIXEL_PALETTE.join(", ")}.`,
    "Style note: pixel art with a limited palette, drawn on a visible pixel grid.",
  ].join("\n");
}

async function makeNb3(
  bench: Bench,
  results: Results,
  s: Subject,
): Promise<{
  bytes: Uint8Array;
  call: CallNote;
  calls: CallDetail[];
  grid?: Verdict;
  seed?: number;
}> {
  const specDir = inputsOf("2d");
  if (s.kind === "tile") {
    const tileSize = s.frame!.width;
    const prompt = tilePrompt(s);
    const caller = bench.caller(routes(), `tile ${s.id}`);
    const started = performance.now();
    const made = await bench.cleared(`tile ${s.id}`, () =>
      timedImage(caller, "tiles:texture", prompt, []),
    );
    const source = decodeImage(made.bytes);
    const scale = Math.max(tileSize / source.width, tileSize / source.height);
    const fitted = resampleTo(
      source,
      scale,
      { x: (tileSize - source.width * scale) / 2, y: (tileSize - source.height * scale) / 2 },
      { width: tileSize, height: tileSize },
      PIXEL.edges,
    );
    const bytes = encodePng(applyStyle(fitted, PIXEL));
    const call = { ...made.call, ms: Math.round(performance.now() - started) };
    const thinking = thinkingOf(caller, "tiles:texture");
    return {
      bytes,
      call: { ...call, settings: { ...call.settings, thinking } },
      calls: [
        {
          operation: call.operation,
          model: call.model,
          thinking,
          ...(call.tokens !== undefined && { tokens: call.tokens }),
          costUsd: call.costUsd,
          ms: call.ms,
          requestId: call.requestId,
          prompt,
        },
      ],
    };
  }
  const strip = s.kind === "animation";
  if (strip) await keyPose(bench, results, s);
  const spec: AssetSpec = strip
    ? {
        kind: "sprite-strip",
        assetId: s.id,
        subject: s.subject,
        animationFamily: s.family!,
        template: "none",
        keyPose: `${s.id}-keypose.png`,
        frames: { count: s.frames!, ...s.frame!, artHeight: s.artHeight! },
      }
    : stillSpec(s);
  const caller = bench.caller(routes(), `${s.kind} ${s.id}`);
  const ran = await bench
    .cleared(`${s.kind} ${s.id}`, () =>
      throughGenerator(
        caller,
        strip ? spriteStripGenerator : stillGenerator,
        spec,
        specDir,
        s,
        results.subjects,
        nb3Seed(results, s),
      ),
    )
    .catch((e: unknown) => {
      // A generator that threw has still spent: the failed candidate keeps what its calls cost.
      throw Object.assign(e as Error, { spentUsd: sum(caller.records.map((r) => r.costUsd)) });
    });
  const { call, calls } = nb3Note(caller, strip ? "edit" : "still", ran.ms, ran.mismatches, {
    frame: s.frame,
    artHeight: s.artHeight,
    frames: s.frames,
  });
  const reason = ran.candidate.qa.reasons.find((r) => r.check === "pixel-grid");
  return {
    bytes: ran.candidate.output.bytes,
    call,
    calls,
    seed: nb3Seed(results, s),
    grid: reason
      ? { passed: reason.passed, detail: reason.reason }
      : { passed: false, detail: "the generator gave no pixel-grid reason" },
  };
}

// --- 3D: Tripo through prop-3d, the front references, the profile ---------------------------------

const profile3d = (): TargetProfile =>
  ({
    name: "code-assets-1033",
    license: "MIT",
    frames: { width: 32, height: 32 },
    identity: { mode: "off" },
    model3d: {
      format: "glb",
      // Tripo, the default `prop-3d` route, returns 2048 px textures: the target is today's own output.
      budgets: { triangles: 20000, textureMaxPx: 2048, materials: 8, bones: 80, lods: 1 },
      forward: "+z",
      units: "m",
    },
    layout: {
      media: "props/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "props/{{spec.assetId}}/manifest.json",
    },
    manifest: { assetId: "{{spec.assetId}}" },
  }) as unknown as TargetProfile;

const spec3d = (s: Subject): AssetSpec => ({
  kind: "prop-3d",
  assetId: s.id,
  subject: s.id,
  heightM: s.heightM!,
});

const frontFile = (s: Subject) => `${s.id}-front.png`;

/** The bible of one subject: its front reference, declared as front so no view call is made. */
const bible3d = (s: Subject): StyleBible => ({
  format: "assetgrove-style-bible/1",
  version: "code-assets-1033",
  referenceLicense: "NOASSERTION",
  palette: PIXEL_PALETTE,
  references: [{ path: frontFile(s), role: "front", subject: s.id, view: "front" }],
  perspective: frontFile(s),
  subjects: { [s.id]: { description: s.subject } },
});

const frontPrompt = (s: Subject) =>
  `${s.subject[0]!.toUpperCase()}${s.subject.slice(1)}, front view, the whole subject in frame, centred, on a plain white background, no text, no shadow on the ground.`;

async function frontReference(bench: Bench, results: Results, s: Subject): Promise<void> {
  const file = frontFile(s);
  if (existsSync(join(inputsOf("3d"), file))) return;
  const caller = bench.caller(routes(), `front ${s.id}`);
  const { bytes, call } = await bench.cleared(`front ${s.id}`, () =>
    timedImage(caller, "still", frontPrompt(s), []),
  );
  await writeFile(join(inputsOf("3d"), file), bytes);
  results.extraCalls.push({
    ...call,
    settings: { ...call.settings, thinking: thinkingOf(caller, "still") },
    what: `front reference of ${s.subject}`,
    file: `inputs/${file}`,
    calls: caller.records.map((r) => detailOf(caller, r)),
  });
  await save(results);
}

async function makeProp3d(
  bench: Bench,
  s: Subject,
  seed: number,
): Promise<{ bytes: Uint8Array; call: CallNote; calls: CallDetail[]; seed: number }> {
  const caller = bench.caller(routes(), `prop-3d ${s.id}`);
  const started = performance.now();
  const dir = inputsOf("3d");
  const made = await bench.cleared(`prop-3d ${s.id}`, () =>
    prop3dGenerator.generate({
      spec: spec3d(s),
      specDir: dir,
      bible: bible3d(s),
      bibleDir: dir,
      profile: profile3d(),
      call: caller,
      index: 0,
      seed,
    }),
  );
  const ms = Math.round(performance.now() - started);
  const route = caller.route("model3d");
  const calls = caller.records.map((r) => detailOf(caller, r));
  const model = caller.records.find((r) => r.operation === "model3d");
  return {
    bytes: made.output.bytes,
    calls,
    seed,
    call: {
      operation: "model3d",
      model: model?.model ?? route.model,
      settings: {
        ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
        forward: "+z",
        heightM: s.heightM,
      },
      references: 1,
      costUsd: sum(caller.records.map((r) => r.costUsd)),
      ms,
      requestId: model?.requestId ?? "",
    },
  };
}

// --- Generate -------------------------------------------------------------------------------------

async function generate(
  medium: Medium,
  results: Results,
  only?: string,
  onlyArms?: string[],
): Promise<void> {
  await mkdir(inputsOf(medium), { recursive: true });
  if (medium === "2d") {
    requireFetched("bench/pixel-size/perspective.png");
    await copyFile(
      join(ROOT, "bench/pixel-size/perspective.png"),
      join(inputsOf("2d"), "perspective.png"),
    );
  }
  const bench = openBench({ tripo: medium === "3d", workItem: WORK_ITEM, capUsd: BENCH_CAP_USD });
  for (const s of results.subjects) {
    if (only !== undefined && s.id !== only) continue;
    for (const arm of armsOf(medium)) {
      if (onlyArms !== undefined && !onlyArms.includes(arm)) continue;
      if (results.candidates.some((c) => c.subject === s.id && c.arm === arm)) continue;
      const file = fileOf(s, arm, medium);
      let cand: BenchCandidate;
      try {
        if (medium === "3d") await frontReference(bench, results, s);
        const code = CODE_ARMS.find((a) => a.id === arm);
        if (code !== undefined) {
          const made = await makeCoded(bench, medium, s, code);
          // The parsed data is the editable source; an answer that did not parse stays text.
          if (made.source)
            await writeFile(
              join(dirOf(medium), made.bytes !== undefined ? `${file}.json` : `${file}.answer.txt`),
              `${made.source}\n`,
            );
          const base = summed(code.operation, code.model, made.calls);
          if (made.bytes !== undefined) await writeFile(join(dirOf(medium), file), made.bytes);
          cand = {
            subject: s.id,
            kind: s.kind,
            arm,
            file,
            delivered: made.bytes !== undefined,
            call:
              made.bytes !== undefined && medium === "2d"
                ? { ...base, output: builtOutput(made.bytes, s) }
                : base,
            calls: made.calls,
            retries: made.calls.length - 1,
            checks: {},
            passed: false,
            ...(made.error !== undefined && { error: made.error }),
          };
        } else {
          const made =
            medium === "2d"
              ? await makeNb3(bench, results, s)
              : await makeProp3d(bench, s, 1033 + results.candidates.length);
          await writeFile(join(dirOf(medium), file), made.bytes);
          const grid = (made as { grid?: Verdict }).grid;
          const seed = (made as { seed?: number }).seed;
          cand = {
            subject: s.id,
            kind: s.kind,
            arm,
            file,
            delivered: true,
            call: made.call,
            calls: made.calls,
            retries: 0,
            ...(seed !== undefined && { seed }),
            checks: {},
            passed: false,
            ...(grid && { stage: { "pixel-grid": grid } }),
          };
        }
      } catch (e) {
        if (stopsBench(e)) throw e;
        cand = {
          subject: s.id,
          kind: s.kind,
          arm,
          file,
          delivered: false,
          call: {
            operation: arm,
            model: "",
            settings: {},
            references: 0,
            costUsd: (e as { spentUsd?: number }).spentUsd ?? 0,
            ms: 0,
            requestId: "",
          },
          calls: [],
          retries: 0,
          checks: {},
          passed: false,
          error: (e as Error).message,
        };
      }
      results.candidates.push(cand);
      await save(results);
      console.log(
        `${medium} ${s.id} ${arm}: ${cand.delivered ? "delivered" : `no file (${cand.error})`}, ${usd(cand.call.costUsd)}, ${(cand.call.ms / 1000).toFixed(1)} s`,
      );
    }
  }
}

// --- Check ----------------------------------------------------------------------------------------

function checks2d(c: BenchCandidate, s: Subject, bytes: Uint8Array): Record<string, Verdict> {
  const stageGrid = c.stage?.["pixel-grid"];
  return {
    "output-settings": outputVerdict(c),
    "pixel-grid": stageGrid ?? gridVerdict(bytes, s.frame!),
  };
}

const reasonVerdict = (r: { passed: boolean; reason: string }): Verdict => ({
  passed: r.passed,
  detail: r.reason,
});

/** The front and three-quarter renders of a model side by side, one PNG. */
function turntableOf(glb: Glb): Uint8Array {
  const views = renderTurntable(glb, { sizePx: 512, framesPerClip: 0 }).filter((v) =>
    ["front", "three-quarter"].includes(v.view),
  );
  return encodePng(sideBySide(views.map((v) => decodeImage(v.png))));
}

/** 3D checks on a delivered model: the same on every arm. */
async function checks3d(
  caller: Caller,
  s: Subject,
  bytes: Uint8Array,
  front: LoadedReference,
  kept?: Verdict,
): Promise<{ checks: Record<string, Verdict>; triangles: number; checkUsd: number }> {
  const parsed = parseGlb(bytes);
  const measures = measure(parsed);
  const reasons = [
    await validatorCheck(bytes),
    hierarchyCheck(parsed, measures),
    ...(await coreModelChecks({ bytes, profile: profile3d(), spec: spec3d(s) })),
  ];
  const checks: Record<string, Verdict> = {};
  for (const r of reasons) checks[r.check] = reasonVerdict(r);
  let checkUsd = 0;
  if (kept) checks["facing"] = kept;
  else {
    const before = caller.records.length;
    try {
      const facing = await judgePropFacing(caller, parsed, front, 512);
      // The delivered model faces +z, so the render at yaw 0 shows the front reference's side.
      checks["facing"] = {
        passed: facing.facing === undefined || facing.facing === "+z",
        detail:
          facing.facing === undefined
            ? `no clear front (${facing.choice}), kept`
            : `the facing decision answers ${facing.facing} (yaw ${facing.choice})${facing.probability !== undefined ? `, probability ${facing.probability.toFixed(2)}` : ""}`,
        ...(facing.probability !== undefined && { value: facing.probability }),
      };
    } catch (e) {
      if (stopsBench(e)) throw e;
      checks["facing"] = {
        passed: false,
        detail: `the facing decision failed: ${(e as Error).message}`,
      };
    }
    checkUsd = sum(caller.records.slice(before).map((r) => r.costUsd));
  }
  return { checks, triangles: measures.triangles, checkUsd };
}

async function check(medium: Medium, results: Results): Promise<void> {
  const bench = openBench({ tripo: medium === "3d", workItem: WORK_ITEM, capUsd: BENCH_CAP_USD });
  for (const c of results.candidates) {
    // The deterministic checks re-run on every delivered file (the profile or the asked output may
    // have changed); a 3D facing verdict already decided is kept, and nothing else is paid for.
    if (Object.keys(c.checks).length > 0 && !c.delivered) continue;
    const s = results.subjects.find((x) => x.id === c.subject)!;
    if (!c.delivered) {
      c.checks =
        medium === "2d"
          ? noOutput(c.error ?? "no file was delivered")
          : Object.fromEntries(
              Object.keys(results.checks).map((k) => [
                k,
                { passed: false, detail: c.error ?? "no file was delivered" },
              ]),
            );
      c.passed = false;
    } else {
      try {
        const bytes = new Uint8Array(await readFile(join(dirOf(medium), c.file)));
        if (medium === "2d") {
          // A code-made PNG's output record is the built file against what its prompt asked.
          if (c.arm !== NB3_2D) c.call = { ...c.call, output: builtOutput(bytes, s) };
          c.checks = checks2d(c, s, bytes);
        } else {
          const frontPath = join(inputsOf("3d"), frontFile(s));
          const front = png(
            new Uint8Array(await readFile(frontPath)),
            "approved front reference",
            frontFile(s),
          );
          const caller = bench.caller(routes(), `facing ${s.id} ${c.arm}`);
          // A facing verdict already decided is kept: the model's orientation has not changed.
          const decided = c.checks["facing"];
          const kept =
            decided !== undefined &&
            /^(the facing decision answers|no clear front)/.test(decided.detail);
          const done = kept
            ? await checks3d(caller, s, bytes, front, decided!)
            : await bench.cleared(`facing ${s.id} ${c.arm}`, () =>
                checks3d(caller, s, bytes, front),
              );
          c.checks = done.checks;
          c.triangles = done.triangles;
          c.bytes = bytes.length;
          c.checkUsd = kept ? (c.checkUsd ?? 0) : done.checkUsd;
          const turntable = `${c.file}.turntable.png`;
          await writeFile(join(dirOf(medium), turntable), turntableOf(parseGlb(bytes)));
          c.shown = turntable;
        }
      } catch (e) {
        if (stopsBench(e)) throw e;
        c.error = `the checks failed: ${(e as Error).message}`;
        c.checks = Object.fromEntries(
          Object.keys(results.checks).map((k) => [k, { passed: false, detail: c.error as string }]),
        );
      }
      c.passed = Object.values(c.checks).every((v) => v.passed);
    }
    await save(results);
    console.log(
      `${medium} ${c.subject} ${c.arm}: ${
        c.passed
          ? "pass"
          : `fail (${Object.entries(c.checks)
              .filter(([, v]) => !v.passed)
              .map(([k]) => k)
              .join(", ")})`
      }`,
    );
  }
}

/**
 * Free: fills the provenance a results file written before it was recorded can be given exactly from
 * this script: the arms' settings, each code-made call's prompt (the retry's with the faults it named),
 * the thinking level each route sends, the tile and front-reference prompts and the generators' seeds
 * as `generate` passes them. No provider call; what only the run knew stays as recorded, and a note
 * says what was filled.
 */
async function provenance(medium: Medium, results: Results): Promise<void> {
  const bench = openBench({ tripo: medium === "3d", workItem: WORK_ITEM, capUsd: BENCH_CAP_USD });
  const caller = bench.caller(routes(), "provenance");
  results.arms = fresh(medium).arms;
  const thinking = (d: { operation: string; thinking: string }) => {
    if (d.thinking === "n/a" || d.thinking === "default")
      d.thinking = thinkingOf(caller, d.operation);
  };
  results.candidates.forEach((c, index) => {
    const s = results.subjects.find((x) => x.id === c.subject)!;
    const code = CODE_ARMS.find((a) => a.id === c.arm);
    if (c.call.settings["thinking"] === "default")
      c.call.settings["thinking"] = thinkingOf(caller, c.call.operation);
    for (const [attempt, d] of c.calls.entries()) {
      thinking(d);
      if (d.prompt !== undefined) continue;
      if (code !== undefined) {
        const first = codePrompt(medium, s);
        d.prompt = attempt === 0 ? first : retryPrompt(first, c.calls[0]!.faults ?? []);
      } else if (s.kind === "tile") d.prompt = tilePrompt(s);
    }
    if (code === undefined && c.seed === undefined && s.kind !== "tile")
      c.seed = medium === "2d" ? nb3Seed(results, s) : 1033 + index;
  });
  for (const e of results.extraCalls) {
    const s = results.subjects.find(
      (x) => e.file === `inputs/${frontFile(x)}` || e.file === `inputs/${x.id}-keypose.png`,
    )!;
    if (e.settings["thinking"] === undefined || e.settings["thinking"] === "default")
      e.settings["thinking"] = thinkingOf(caller, e.operation);
    if (medium === "3d" && e.calls === undefined)
      e.calls = [
        {
          operation: e.operation,
          model: e.model,
          thinking: thinkingOf(caller, e.operation),
          ...(e.tokens !== undefined && { tokens: e.tokens }),
          costUsd: e.costUsd,
          ms: e.ms,
          requestId: e.requestId,
          prompt: frontPrompt(s),
        },
      ];
    if (medium === "2d" && e.seed === undefined) e.seed = KEY_POSE_SEED;
  }
  const note =
    medium === "2d"
      ? "Provenance filled after the run from this script (`provenance`, no provider call): each code-made call's prompt, the tile prompt, the thinking each route sends (`none sent` where it sends none) and the stills', strips' and key poses' seeds. The prompts today's generators build inside `still` and `sprite-strip`, and the per-call details of the key poses' own checks (their cost is in the key pose's), were not recorded at the run."
      : "Provenance filled after the run from this script (`provenance`, no provider call): each code-made call's prompt, the front-reference prompts, the thinking each route sends (`none sent` where it sends none) and `prop-3d`'s seed, 1033 plus the candidate's place in the run as `generate` gave it. The prompts `prop-3d` builds for its own calls were not recorded at the run.";
  if (!results.notes.includes(note)) results.notes.push(note);
  await save(results);
}

/**
 * Free: rebuild each code-made 3D model from its saved shape list with the current builder and the
 * same post-steps as `generate`, redraw its turntable, and clear its deterministic checks (the
 * facing verdict stays, the orientation is unchanged) for `check` to re-run. No provider call.
 */
async function rebuild(results: Results): Promise<void> {
  for (const c of results.candidates) {
    if (c.arm === PROP_3D || !c.delivered) continue;
    const s = results.subjects.find((x) => x.id === c.subject)!;
    const listPath = join(dirOf("3d"), `${c.file}.json`);
    if (!existsSync(listPath)) continue;
    const parsed = parseShapeList(await readFile(listPath, "utf8"));
    if (!parsed.ok) throw new Error(`${c.file}.json: ${faultTexts(parsed.faults).join("; ")}`);
    const bytes = deliver3d(parseGlb(shapeListGlb(parsed.parts)), s);
    await writeFile(join(dirOf("3d"), c.file), bytes);
    await writeFile(join(dirOf("3d"), `${c.file}.turntable.png`), turntableOf(parseGlb(bytes)));
    c.triangles = measure(parseGlb(bytes)).triangles;
    c.bytes = bytes.length;
    c.checks = c.checks["facing"] ? { facing: c.checks["facing"] } : {};
    console.log(
      `3d ${c.subject} ${c.arm}: rebuilt, ${c.triangles} triangles, ${bytes.length} bytes`,
    );
  }
  const note =
    "The first check used textureMaxPx 1024 and one material per colour: every prop-3d failed budget-textureMaxPx and the code-made models failed budget-materials. The bench profile was set to Tripo's 2048 px output and the builder to one palette-texture material, and the candidates were rebuilt from their saved shape lists and re-checked with no new model call.";
  if (!results.notes.includes(note)) results.notes.push(note);
  await save(results);
}

// --- Graded head-to-head --------------------------------------------------------------------------

/**
 * A 2D candidate's metadata as the judge reads it: the delivered file, measured the same way on
 * every arm, against what was asked of it, and the `output-settings` verdict. A provider-level
 * return (a 1024x1024 image a generator then fitted to the frame) is named apart from the file.
 */
export function deliveredMetadata(c: BenchCandidate, bytes: Uint8Array): string {
  const s = SUBJECTS["2d"].find((x) => x.id === c.subject)!;
  const asked = `${s.frame!.width * s.frames!}x${s.frame!.height}${s.frames! > 1 ? ` (${s.frames} frames of ${s.frame!.width}x${s.frame!.height})` : ""}, png, ${backgroundOf(s)}`;
  const file = returnedImage({ mediaType: "image/png", bytes });
  const delivered = `${file.size}, ${file.outputFormat}, ${file.transparent ? "transparent" : "opaque"}`;
  const provider = c.call.output?.returned.size;
  const verdict = c.checks["output-settings"] ?? outputVerdict(c);
  return [
    `asked ${asked}; delivered file ${delivered}`,
    ...(provider !== undefined && provider !== file.size
      ? [`the provider returned ${provider} before the path fitted it to the file`]
      : []),
    verdict.passed ? "the output matches the asked settings" : `OFF SPEC: ${verdict.detail}`,
  ].join("; ");
}

function pairsOf(medium: Medium): Array<[string, string]> {
  const own = armsOf(medium)[0]!;
  return [
    [own, "astra"],
    [own, "neon-low"],
    ["astra", "neon-low"],
  ];
}

async function graded(medium: Medium, results: Results): Promise<void> {
  const bench = openBench({ tripo: medium === "3d", workItem: WORK_ITEM, capUsd: BENCH_CAP_USD });
  const caller = bench.caller(routes(), `${medium} graded head-to-head`);
  const side = async (c: BenchCandidate): Promise<Side> => {
    const bytes = new Uint8Array(await readFile(join(dirOf(medium), c.shown ?? c.file)));
    return {
      arm: c.arm,
      image: png(judgeView(bytes), `candidate ${c.arm}`, c.shown ?? c.file),
      ...(medium === "2d" && { metadata: deliveredMetadata(c, bytes) }),
    };
  };
  const find = (subject: string, arm: string) =>
    results.candidates.find((c) => c.subject === subject && c.arm === arm && c.delivered);
  // A pair recorded with no image stands only while the same candidates are still missing; once
  // the set of delivered candidates changes it is judged again.
  results.graded = results.graded.filter((g) => {
    if (!g.noImage) return true;
    const missing = g.arms.filter((a) => find(g.subject, a) === undefined);
    return missing.length === g.noImage.length && missing.every((a) => g.noImage!.includes(a));
  });
  const tasks = results.subjects.flatMap((s) =>
    pairsOf(medium)
      .filter(
        ([a, b]) =>
          !results.graded.some((g) => g.subject === s.id && g.arms[0] === a && g.arms[1] === b),
      )
      .map(([a, b]) => async () => {
        const ca = find(s.id, a);
        const cb = find(s.id, b);
        let entry: GradedHeadToHead;
        if (!ca || !cb) {
          entry = {
            subject: s.id,
            arms: [a, b],
            noImage: [...(ca ? [] : [a]), ...(cb ? [] : [b])],
            costUsd: 0,
          };
        } else {
          const ask = askOf(medium, s);
          const { orders, costUsd } = await bench.cleared(`${medium} graded ${s.id}`, async () =>
            gradedHeadToHead(caller, await side(ca), await side(cb), ask),
          );
          entry = { subject: s.id, arms: [a, b], ask, orders, costUsd };
        }
        results.graded.push(entry);
        await save(results);
        console.log(
          `${medium} ${s.id} ${a} vs ${b}: ${gradedOutcome(entry, results.margin.step).winner}`,
        );
      }),
  );
  await pool(tasks, JUDGE_CONCURRENCY);
}

// --- Report ---------------------------------------------------------------------------------------

const mean = (xs: number[]) => (xs.length === 0 ? "-" : (sum(xs) / xs.length).toFixed(1));
const range = (xs: number[], digits = 1) =>
  xs.length === 0
    ? "-"
    : `${Math.min(...xs).toFixed(digits)} to ${Math.max(...xs).toFixed(digits)}`;

async function report(medium: Medium, results: Results): Promise<string> {
  const arms = armsOf(medium);
  const kinds = [...new Set(results.subjects.map((s) => s.kind))];
  const lines = [
    `## ${results.title}`,
    "",
    `${results.subjects.length} subjects, every arm on each. A candidate passes when every check passes: ${Object.keys(results.checks).join(", ")}. Cost per pass is the arm's whole spend, failures included, over its passes${medium === "3d" ? '; the facing decision\'s spend is in "check spend" and not in the cost' : ""}.`,
    "",
    "| Arm | Model | Passes | Pass rate | Spend | Cost per pass | Time per candidate (mean, range s) | Retries used | Reasoning tokens (mean) |" +
      (medium === "3d"
        ? " Triangles (mean, range) | File size KB (mean, range) | Check spend |"
        : ""),
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- |${medium === "3d" ? " --- | --- | --- |" : ""}`,
  ];
  for (const arm of arms) {
    const cs = results.candidates.filter((c) => c.arm === arm);
    const passes = cs.filter((c) => c.passed).length;
    const spend = sum(cs.map((c) => c.call.costUsd));
    const secs = cs.map((c) => c.call.ms / 1000);
    const reasoning = cs.flatMap((c) => {
      const r = c.calls.flatMap((k) =>
        k.tokens?.reasoning !== undefined ? [k.tokens.reasoning] : [],
      );
      return r.length > 0 ? [sum(r)] : [];
    });
    const tri = cs.flatMap((c) => (c.triangles !== undefined ? [c.triangles] : []));
    const kb = cs.flatMap((c) => (c.bytes !== undefined ? [c.bytes / 1024] : []));
    lines.push(
      `| ${arm} | \`${results.arms[arm]!.model}\` | ${passes}/${cs.length} | ${cs.length ? Math.round((100 * passes) / cs.length) : 0}% | ${usd(spend)} | ${passes ? usd(spend / passes) : "no pass"} | ${mean(secs)} (${range(secs)}) | ${CODE_ARMS.some((a) => a.id === arm) ? sum(cs.map((c) => c.retries)) : "n/a"} | ${reasoning.length ? mean(reasoning) : "not reported"} |` +
        (medium === "3d"
          ? ` ${mean(tri)} (${range(tri, 0)}) | ${mean(kb)} (${range(kb)}) | ${usd(sum(cs.map((c) => c.checkUsd ?? 0)))} |`
          : ""),
    );
  }
  const extra = sum(results.extraCalls.map((c) => c.costUsd));
  if (results.extraCalls.length > 0) {
    const own = arms[0]!;
    const cs = results.candidates.filter((c) => c.arm === own);
    const passes = cs.filter((c) => c.passed).length;
    lines.push(
      "",
      `Inputs made once for the \`${own}\` arm (${results.extraCalls.length} Nano Banana 3 call(s), ${usd(extra)}, ${(sum(results.extraCalls.map((c) => c.ms)) / 1000).toFixed(0)} s) are not in its candidates' cost. With them its cost per pass is ${passes ? usd((sum(cs.map((c) => c.call.costUsd)) + extra) / passes) : "no pass"}.`,
    );
  }
  lines.push(
    "",
    "Passes by kind:",
    "",
    `| Kind | ${arms.join(" | ")} |`,
    `| --- |${arms.map(() => " --- |").join("")}`,
  );
  for (const kind of kinds) {
    const cells = arms.map((arm) => {
      const cs = results.candidates.filter((c) => c.arm === arm && c.kind === kind);
      return `${cs.filter((c) => c.passed).length}/${cs.length}`;
    });
    lines.push(`| ${kind} | ${cells.join(" | ")} |`);
  }
  lines.push(
    "",
    `Graded head-to-head (#987): a win needs both orders to favour one arm by at least ${results.margin.step} step (${results.margin.source}). A candidate with no file is no image; one with a file beats it.`,
    "",
    `| Pair | Subjects | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) |`,
    "| --- | --- | --- | --- | --- |",
  );
  const tally = (a: string, b: string, kind?: string) => {
    const gs = results.graded.filter(
      (g) =>
        g.arms[0] === a &&
        g.arms[1] === b &&
        (kind === undefined || results.subjects.find((s) => s.id === g.subject)?.kind === kind),
    );
    const out = gs.map((g) => gradedOutcome(g, results.margin.step));
    const count = (r: string) => out.filter((o) => o.reason === r).length;
    return `| ${kind === undefined ? `${a} vs ${b}` : `${a} vs ${b}, ${kind}`} | ${gs.length} | ${out.filter((o) => o.winner === a).length} | ${out.filter((o) => o.winner === b).length} | ${out.filter((o) => o.winner === "tie").length} (${count("within-margin")} / ${count("orders-disagree")} / ${count("no-image")}) |`;
  };
  for (const [a, b] of pairsOf(medium)) {
    lines.push(tally(a, b));
    for (const kind of kinds) lines.push(tally(a, b, kind));
  }
  lines.push("", `Head-to-head spend: ${usd(sum(results.graded.map((g) => g.costUsd)))}.`, "");
  const text = lines.join("\n");
  await mkdir(dirOf(medium), { recursive: true });
  await writeFile(join(dirOf(medium), "table.md"), `${text}\n`);
  return text;
}

// --- Selftest: free, offline ----------------------------------------------------------------------

/** A canned pixel sprite: a filled circle of two colours, with a transparent corner. */
function cannedGrid(size: number): string {
  const rows = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const d = Math.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5);
      return d > size / 2 - 1 ? "." : d > size / 2 - 3 ? "a" : (x + y) % 5 === 0 ? "c" : "b";
    }).join(""),
  );
  return JSON.stringify({
    palette: { a: "#1a1c2c", b: "#e84a3a", c: "#f7c64a" },
    frames: [rows],
  });
}

async function selftest2d(): Promise<void> {
  const ask: PixelAsk = { width: 24, height: 24, frames: 1 };
  const good = parsePixelGrid(cannedGrid(24), ask);
  assert.ok(good.ok, "the canned pixel grid parses");
  const bytes = pixelGridPng(good.grid);
  const s = { ...SUBJECTS["2d"][0]!, frame: { width: 24, height: 24 }, frames: 1 };
  const output = builtOutput(bytes, s);
  assert.equal(output?.mismatches, undefined, "the built PNG is the asked size and format");
  const grid = gridVerdict(bytes, s.frame);
  assert.ok(grid.passed, `the 1:1 art passes the pixel-grid check: ${grid.detail}`);
  // The same art drawn at four image pixels per art pixel is what the check exists to refuse.
  const small = decodeImage(bytes);
  const big = resampleTo(small, 4, { x: 0, y: 0 }, { width: 96, height: 96 }, "crisp");
  const coarse = gridVerdict(encodePng(big), { width: 96, height: 96 });
  console.log(
    `2d selftest: 1:1 art ${grid.passed ? "passes" : "fails"}; the same art at 4x ${coarse.passed ? "passes" : "fails"} (${coarse.detail})`,
  );
  assert.ok(!coarse.passed, "art at 4 image pixels per art pixel fails the pixel-grid check");
  // A frame that is the wrong size is named back, and the retry prompt carries the faults.
  const broken = parsePixelGrid(
    JSON.stringify({ palette: { a: "#000000" }, frames: [["aaa", "aa"]] }),
    ask,
  );
  assert.ok(!broken.ok && broken.faults.length > 0);
  assert.ok(!broken.ok && broken.faults.some((f) => f.code === "row-width"));
  assert.ok(retryPrompt("p", faultTexts(broken.faults)).includes(broken.faults[0]!.text));
  // A wrong-sized PNG fails output-settings.
  const wrong = builtOutput(bytes, { ...s, frame: { width: 32, height: 32 } });
  assert.ok((wrong?.mismatches?.length ?? 0) > 0, "a PNG of another size fails output-settings");
  // The subjects and today's generators' requests are valid: planned, nothing sent.
  assert.equal(SUBJECTS["2d"].length, 12);
  const all = SUBJECTS["2d"];
  for (const subject of all.filter((x) => x.kind === "sprite" || x.kind === "icon"))
    stillGenerator.planCandidate!(stillSpec(subject), profile2d(subject), defaultRoutes);
  for (const subject of all.filter((x) => x.kind === "animation"))
    spriteStripGenerator.planCandidate!(
      {
        kind: "sprite-strip",
        assetId: subject.id,
        subject: subject.subject,
        animationFamily: subject.family!,
        template: "none",
        keyPose: `${subject.id}-keypose.png`,
        frames: { count: subject.frames!, ...subject.frame!, artHeight: subject.artHeight! },
      },
      profile2d(subject),
      defaultRoutes,
    );
  const prompts = all.map((x) => codePrompt("2d", x));
  assert.ok(prompts.every((p) => p.includes("one character is one pixel")));
  console.log("2d selftest passed");
}

async function selftest3d(): Promise<void> {
  const s: Subject = SUBJECTS["3d"][0]!;
  const text = JSON.stringify({
    parts: [
      { shape: "box", size: [0.5, 0.05, 0.5], color: "#8a4b2a", position: [0, 0.45, 0] },
      ...[-0.2, 0.2].flatMap((x) =>
        [-0.2, 0.2].map((z) => ({
          shape: "cylinder",
          radiusTop: 0.03,
          radiusBottom: 0.03,
          height: 0.45,
          segments: 8,
          color: "#5a2d1a",
          position: [x, 0.225, z],
        })),
      ),
      { shape: "box", size: [0.5, 0.4, 0.04], color: "#8a4b2a", position: [0, 0.7, -0.23] },
    ],
  });
  const parsed = parseShapeList(text);
  assert.ok(parsed.ok, "the canned shape list parses");
  const glb = parseGlb(shapeListGlb(parsed.parts));
  const bytes = deliver3d(glb, s);
  const profile = profile3d();
  const parsedOut = parseGlb(bytes);
  const measures = measure(parsedOut);
  const reasons = [
    await validatorCheck(bytes),
    hierarchyCheck(parsedOut, measures),
    ...(await coreModelChecks({ bytes, profile, spec: spec3d(s) })),
  ];
  const failed = reasons.filter((r) => !r.passed);
  assert.deepEqual(
    failed,
    [],
    `the canned model passes every deterministic check: ${JSON.stringify(failed)}`,
  );
  const turntable = turntableOf(parsedOut);
  assert.ok(decodeImage(turntable).width > 0, "the turntable renders");
  // A model the wrong size fails the bounds check.
  const tall = prop("tall", "geometric", "x", 3);
  const wrongSize = await coreModelChecks({ bytes, profile, spec: spec3d(tall) });
  assert.ok(
    wrongSize.some((r) => !r.passed),
    "a model of another height fails core's bounds",
  );
  const broken = parseShapeList(JSON.stringify({ parts: [{ shape: "box", color: "red" }] }));
  assert.ok(!broken.ok && broken.faults.length > 0);
  // The request is valid, and Tripo is composed beside the gateway.
  assert.equal(SUBJECTS["3d"].length, 12);
  prop3dGenerator.planCandidate!(spec3d(s), profile, defaultRoutes);
  const bench = openBench({ tripo: true, workItem: WORK_ITEM, capUsd: BENCH_CAP_USD });
  const caller = bench.caller(routes(), "selftest");
  assert.equal(caller.route("model3d").provider, "tripo");
  assert.equal(caller.route("still").provider, "vercel-ai-gateway");
  assert.equal(caller.route(CODE_ARMS[0]!.operation).provider, "vercel-ai-gateway");
  console.log(
    `3d selftest passed: ${measures.triangles} triangles, ${bytes.length} bytes, turntable ${decodeImage(turntable).width}x${decodeImage(turntable).height}`,
  );
}

// --- Main -----------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const [mediumArg, step = "all", only, arms] = process.argv.slice(2);
  if (mediumArg !== "2d" && mediumArg !== "3d") {
    console.error(
      "usage: node scripts/code-asset-bench.ts <2d|3d> [selftest|generate|rebuild|provenance|remeasure|check|graded|report|all] [subject] [arm,arm]",
    );
    process.exit(2);
  }
  const medium: Medium = mediumArg;
  // Settings take the relay's plain-http endpoint only on a loopback host: forward to it from one.
  const gateway = await benchGatewayURL();
  if (gateway.baseURL !== undefined) process.env["AI_GATEWAY_BASE_URL"] = gateway.baseURL;
  try {
    await run(medium, step, only, arms?.split(","));
  } finally {
    await gateway.close();
  }
}

async function run(
  medium: Medium,
  step: string,
  only: string | undefined,
  onlyArms: string[] | undefined,
): Promise<void> {
  if (step === "selftest") {
    await (medium === "2d" ? selftest2d() : selftest3d());
    return;
  }
  const results = await load(medium);
  if (["check", "graded", "all"].includes(step))
    requireFetched(...results.candidates.map((c) => join("bench/code-assets", medium, c.file)));
  try {
    if (step === "generate" || step === "all") {
      await generate(medium, results, only, onlyArms);
      formatOutput(medium);
    }
    if (step === "rebuild" && medium === "3d") await rebuild(results);
    if (step === "provenance") await provenance(medium, results);
    if (step === "remeasure" && medium === "2d") await remeasureKeyPoses(results);
    if (step === "check" || step === "all") {
      await check(medium, results);
      formatOutput(medium);
    }
    if (step === "graded" || step === "all") {
      await graded(medium, results);
      formatOutput(medium);
    }
    console.log(await report(medium, results));
  } finally {
    formatOutput(medium);
  }
  if (step !== "report")
    console.log(
      `bench spend so far: ${usd(openBench({ workItem: WORK_ITEM, capUsd: BENCH_CAP_USD }).spentUsd())}`,
    );
}

if (import.meta.main) await main();
