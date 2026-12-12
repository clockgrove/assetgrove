/**
 * #1013's measured sample: on Nano Banana 3 (`google/gemini-nano-banana-3`, the `still` default),
 * does stage's cut-out fail less when the model draws the transparency itself (native alpha) than
 * when it draws on a plain background and stage removes it (today's matting)?
 *
 * #914's test 1 subjects (`bench/best-vs-best/sprite`, #867's 20 props and small creatures), each
 * made `REPEATS` times per arm with the same prompt: #913's pixel-art ask (48 px art in a 96 px
 * frame) on a plain background, as the still generator asks it. Arm `native` is the `still` route
 * with `nativeAlpha` and the call's `transparent` option, so it asks a transparent background
 * (`nativeAlphaRoute`); arm `matting` is the route as it ships without it. Each image is delivered
 * as stage delivers a pixel-profile still (`styleFrames`: regrid, matte at the stage tolerance,
 * which keeps an image already cut out, fit to the frame), and judged by stage's own checks:
 *
 * - `cutout`: `judgeCutout` (src/generators/image.ts), one decision on the image before and after.
 * - `holes`: `checkHoles` (src/animation/holes.ts), its before-and-after view on every candidate:
 *   the frame the matte read (the model's image, regridded), and the matte.
 *
 * A candidate fails when either check does. Native alpha becomes the default only if its arm fails
 * less (`decision`). Every call goes through the product's `Caller` against the sample's own run cap
 * and spend ledger (`<work>/state/spend.jsonl`, work item `native-alpha`); it refuses to start while
 * a spend hold is not acknowledged (#1000). Each step resumes from the work directory's checkpoint
 * (`<work>/candidates.json`, beside the model images it cached in `<work>/made/`): a candidate already
 * made or judged is not paid for again. The published results are only written, never read, so a
 * fresh work directory (a fresh checkout) makes and judges every candidate anew.
 *
 *   node scripts/native-alpha-sample.ts [--dry-run]
 *
 * Writes `bench/native-alpha/results.json` and each delivered frame and model image (`<arm>-<n>-
 * <subject>.png`, `.made.png`, the model's image scaled to 256 px). Needs AI_GATEWAY_API_KEY (or
 * VERCEL_AI_GATEWAY_API_KEY); AI_GATEWAY_BASE_URL, else PENDULUM_GATEWAY_URL, is the endpoint.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHoles } from "../src/animation/holes.ts";
import { Budget } from "../src/budget.ts";
import { Caller, collectCalls } from "../src/calls.ts";
import { digestOf } from "../src/confirm/records.ts";
import { VercelGateway } from "../src/gateway/vercel.ts";
import { judgeCutout } from "../src/generators/image.ts";
import { decodeImage, encodePng } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { STAGE_BACKGROUND_TOLERANCE, styleFrames } from "../src/postprocess.ts";
import { pixelAskLines } from "../src/request.ts";
import { CUTOUT_OPERATION, defaultRoutes } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { assertNoOpenHold, ledgerFor, SpendLedger } from "../src/spend.ts";
import { resolveStyle } from "../src/style.ts";
import type { CallRecord } from "../src/types.ts";
import { withConfirmedSpend } from "../test/fixtures/clearance.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "bench/native-alpha");
const NB3 = "google/gemini-nano-banana-3";
const DRY = process.argv.includes("--dry-run");
const REPEATS = 2;
const CONCURRENCY = 4;
/** The sample's whole cap: every planned call at its worst case. */
const BENCH_USD = 14;
const WORK_ITEM = "native-alpha";

/** #914's test 1 subjects, as `scripts/best-vs-best.ts` lists them (#867's 20). */
const SUBJECTS = [
  "a round clay pot",
  "a wooden barrel",
  "a red mushroom",
  "a small green shrub",
  "a stone lantern",
  "a treasure chest",
  "a blue potion bottle",
  "a wooden signpost",
  "a yellow chick",
  "a grey cat sitting",
  "a garden gnome hat on a post",
  "a leafy tree",
  "a brass key",
  "a loaf of bread",
  "a watering can",
  "a campfire",
  "a snail",
  "an apple",
  "a wooden chair",
  "a lit candle",
];
const FRAME = { width: 96, height: 96 };
const ART_HEIGHT = 48;
const PIXEL = resolveStyle({ rendering: "pixel" });
const ARMS = ["native", "matting"] as const;
type Arm = (typeof ARMS)[number];

const still = defaultRoutes["still"]!;
if (still.model !== NB3 || still.imageModel?.transparentBackground !== true)
  throw new Error(`the still default is not ${NB3} drawing transparency`);

const prompt = (subject: string) =>
  [
    `Pixel art game sprite of ${subject}. Draw a single still image of the subject.`,
    "One whole subject, uncropped and centred, on a plain background.",
    ...pixelAskLines({ frame: FRAME, count: 1, artHeight: ART_HEIGHT }),
    "No text, no shadow on the ground.",
  ].join("\n");

const slug = (s: string) => s.replace(/^an? /, "").replace(/\W+/g, "-");
const round = (n: number) => Math.round(n * 1e6) / 1e6;

const jobs = ARMS.flatMap((arm) =>
  SUBJECTS.flatMap((subject) =>
    Array.from({ length: REPEATS }, (_, i) => ({
      arm,
      subject,
      repeat: i + 1,
      id: `${arm}-${i + 1}-${slug(subject)}`,
    })),
  ),
);
const perJobUsd =
  still.estimatedCostUsd +
  defaultRoutes[CUTOUT_OPERATION]!.estimatedCostUsd +
  defaultRoutes["holes"]!.estimatedCostUsd;
const forecastUsd = jobs.length * perJobUsd;
if (forecastUsd > BENCH_USD + 1e-9)
  throw new Error(`forecast $${forecastUsd.toFixed(4)} is above the cap $${BENCH_USD}`);
if (DRY) {
  console.log(
    JSON.stringify({
      candidates: jobs.length,
      forecastUsd: round(forecastUsd),
    }),
  );
  process.exit(0);
}

const apiKey = process.env["AI_GATEWAY_API_KEY"] ?? process.env["VERCEL_AI_GATEWAY_API_KEY"];
if (!apiKey) {
  console.error("native-alpha-sample: AI_GATEWAY_API_KEY is not set");
  process.exit(2);
}
const relay = process.env["PENDULUM_GATEWAY_URL"];
const baseURL =
  process.env["AI_GATEWAY_BASE_URL"] ||
  (relay ? `${relay.replace(/\/$/, "")}/v4/ai` : VercelGateway.defaultBaseURL);

// The sample's own settings, caps and ledger. The endpoint goes to the adapter below, not to the
// settings, which take only https or loopback.
const work = join(process.env["PENDULUM_STATE_DIR"] ?? tmpdir(), WORK_ITEM);
mkdirSync(join(work, "config"), { recursive: true });
const settingsPath = join(work, "config", "settings.json");
// Written only into a work directory that has none: a resumed one keeps its own settings, the
// operator's edits and the ledger's acknowledged holds with them (#1000).
if (!existsSync(settingsPath))
  writeFileSync(
    settingsPath,
    `${JSON.stringify({
      format: "assetgrove-settings/2",
      stateDir: join(work, "state"),
      caps: { runUsd: BENCH_USD, dailyUsd: BENCH_USD, workItemUsd: BENCH_USD },
      headless: { operator: "native-alpha-sample" },
      providers: {
        "vercel-ai-gateway": { limit: { kind: "key-budget", usd: BENCH_USD } },
      },
    })}\n`,
    { mode: 0o600 },
  );
const env = { ...process.env, ASSETGROVE_CONFIG: settingsPath };
const settings = loadSettings({ env, cwd: work });
// No paid call while a spend hold is open, as every paid run (#1000).
assertNoOpenHold(settings);
const ledger = SpendLedger.fromSettings(settings, { workItem: WORK_ITEM, env });
const spent = () => ledger.status().limits.find((l) => l.limit === "work-item")?.spentUsd ?? 0;
const provider = new VercelGateway({
  apiKey,
  baseURL,
  billing: {
    adapter: "vercel-ai-gateway",
    providerId: "vercel-ai-gateway",
    paid: true,
    settle: "reported",
    reconcile: "lookup",
    limit: { kind: "key-budget" as const, usd: BENCH_USD },
  },
});

const routesOf = (arm: Arm): Routes => ({
  ...defaultRoutes,
  still: { ...still, nativeAlpha: arm === "native" },
});

// One budget for the whole run, shared by every concurrent candidate: what is left of the bench
// cap, never above the settings' `caps.runUsd` (the lowest run cap applies, docs/settings.md).
const budget = new Budget(
  Math.min(Math.max(0, BENCH_USD - spent()), settings.caps.runUsd),
  ledgerFor(ledger, provider, undefined),
);

function caller(arm: Arm): Caller {
  return new Caller({
    provider,
    providerName: "vercel-ai-gateway",
    budget,
    routes: routesOf(arm),
    log: () => {},
  });
}

function cleared<T>(what: string, body: () => Promise<T>): Promise<T> {
  const request = {
    command: "native-alpha-sample",
    what,
    inputs: {},
    forecastUsd: 0,
    capUsd: 0,
  };
  return withConfirmedSpend(
    {
      kind: "spend",
      id: digestOf(request),
      summary: what,
      details: {},
      body: request,
    },
    { settings },
    body,
  );
}

interface Check {
  failed: boolean;
  probability: number;
  detail: string;
}

interface Candidate {
  id: string;
  arm: Arm;
  subject: string;
  repeat: number;
  made?: {
    requestId: string;
    costUsd: number;
    asked: Record<string, unknown>;
    returned: Record<string, unknown>;
    ms: number;
  };
  /** The model's image had real transparency stage kept: `native-alpha`; else `matting`. */
  alphaPath?: "native-alpha" | "matting";
  matteBackground?: string | null;
  artSize?: { width: number; height: number };
  /** Stage could not deliver a frame: the matte left no subject. */
  undelivered?: string;
  cutout?: Check & { costUsd: number };
  holes?: Check & { costUsd: number };
  failed?: boolean;
}

const RESULTS = join(OUT, "results.json");
mkdirSync(OUT, { recursive: true });
/** The resumable state: the candidates this work directory made and judged, beside their images. */
const CHECKPOINT = join(work, "candidates.json");
const madeOf = (id: string) => join(work, "made", `${id}.png`);
// A candidate whose cached model image is gone is made again, with both judgments.
const previous: Candidate[] = existsSync(CHECKPOINT)
  ? (JSON.parse(readFileSync(CHECKPOINT, "utf8")) as Candidate[]).filter((c) =>
      existsSync(madeOf(c.id)),
    )
  : [];
const candidates = new Map(previous.map((c) => [c.id, c]));

function deliver(made: Raster) {
  return styleFrames([made], {
    frame: FRAME,
    anchor: { x: FRAME.width / 2, y: FRAME.height - 1 },
    style: PIXEL,
    backgroundTolerance: STAGE_BACKGROUND_TOLERANCE,
    pixel: { artHeight: ART_HEIGHT },
  });
}

async function run(job: (typeof jobs)[number]): Promise<void> {
  const c: Candidate = candidates.get(job.id) ?? {
    id: job.id,
    arm: job.arm,
    subject: job.subject,
    repeat: job.repeat,
  };
  candidates.set(job.id, c);
  const call = caller(job.arm);
  const stateMade = madeOf(job.id);
  mkdirSync(dirname(stateMade), { recursive: true });
  if (!c.made) {
    const records: CallRecord[] = [];
    const started = performance.now();
    const image = await cleared(job.id, () =>
      collectCalls(records, () =>
        call.image("still", prompt(job.subject), [], undefined, {
          transparent: job.arm === "native",
        }),
      ),
    );
    const record = records.find((r) => r.operation === "still")!;
    writeFileSync(stateMade, image.bytes);
    c.made = {
      requestId: record.requestId,
      costUsd: record.costUsd,
      asked: { ...(record.output?.requested ?? {}) },
      returned: { ...(record.output?.returned ?? {}) },
      ms: Math.round(performance.now() - started),
    };
    save();
  }
  const made = decodeImage(new Uint8Array(readFileSync(stateMade)));
  // The model's image, scaled to 256 px, nearest pixel, kept beside the delivered frame.
  writeFileSync(
    join(OUT, `${job.id}.made.png`),
    encodePng(
      resampleTo(made, 256 / made.width, { x: 0, y: 0 }, { width: 256, height: 256 }, "crisp"),
    ),
  );
  const styled = deliver(made);
  if (!styled) {
    c.undelivered = "the matte left no subject";
    c.failed = true;
    save();
    return;
  }
  const delivered = styled.strip;
  const matte = styled.matted[0]!;
  c.alphaPath = styled.backgrounds[0] === null ? "native-alpha" : "matting";
  c.matteBackground = styled.backgrounds[0] ?? null;
  c.artSize = styled.grid?.art ?? { width: 0, height: 0 };
  writeFileSync(join(OUT, `${job.id}.png`), encodePng(delivered));
  if (!c.cutout) {
    const records: CallRecord[] = [];
    const reason = await cleared(`${job.id} cutout`, () =>
      collectCalls(records, () =>
        judgeCutout(call, {
          subject: job.subject,
          frames: [made],
          cutout: delivered,
        }),
      ),
    );
    const p = Number(/probability(?: of a fault)? ([\d.]+)/.exec(reason.reason)?.[1] ?? NaN);
    c.cutout = {
      failed: !reason.passed,
      probability: p,
      detail: reason.reason,
      costUsd: records.reduce((s, r) => s + r.costUsd, 0),
    };
    save();
  }
  if (!c.holes) {
    const records: CallRecord[] = [];
    const found = await cleared(`${job.id} holes`, () =>
      collectCalls(records, () =>
        checkHoles({
          frames: [matte],
          family: "still",
          subject: job.subject,
          threshold: 128,
          minShare: 0,
          cutoff: 0.5,
          call,
          sources: [{ before: styled.unmatted[0]!, after: matte }],
        }),
      ),
    );
    const d = found.decisions[0]!;
    c.holes = {
      failed: d.label === "holes",
      probability: d.probability,
      detail:
        d.label === "holes"
          ? "part of the subject is missing after background removal"
          : "nothing of the subject is missing after background removal",
      costUsd: records.reduce((s, r) => s + r.costUsd, 0),
    };
  }
  c.failed = c.cutout.failed || c.holes.failed;
  save();
  console.log(
    `${job.id}: ${c.alphaPath}, cutout ${c.cutout.failed ? "FAIL" : "pass"}, holes ${c.holes.failed ? "FAIL" : "pass"}`,
  );
}

function summary() {
  const all = [...candidates.values()];
  const arms = ARMS.map((arm) => {
    const mine = all.filter((c) => c.arm === arm && c.failed !== undefined);
    const n = mine.length;
    const imageUsd = mine.reduce((s, c) => s + (c.made?.costUsd ?? 0), 0);
    const judgeUsd = mine.reduce(
      (s, c) => s + (c.cutout?.costUsd ?? 0) + (c.holes?.costUsd ?? 0),
      0,
    );
    const passes = mine.filter((c) => !c.failed).length;
    const count = (f: (c: Candidate) => boolean) => mine.filter(f).length;
    return {
      arm,
      candidates: n,
      nativeAlpha: count((c) => c.alphaPath === "native-alpha"),
      matting: count((c) => c.alphaPath === "matting"),
      undelivered: count((c) => c.undelivered !== undefined),
      cutoutFailures: count((c) => c.cutout?.failed === true),
      holesFailures: count((c) => c.holes?.failed === true),
      failures: count((c) => c.failed === true),
      failureRate: n === 0 ? null : round(count((c) => c.failed === true) / n),
      cutoutFailureRate: n === 0 ? null : round(count((c) => c.cutout?.failed === true) / n),
      holesFailureRate: n === 0 ? null : round(count((c) => c.holes?.failed === true) / n),
      passes,
      imageUsd: round(imageUsd),
      judgeUsd: round(judgeUsd),
      totalUsd: round(imageUsd + judgeUsd),
      costPerPassUsd: passes === 0 ? null : round((imageUsd + judgeUsd) / passes),
    };
  });
  const [native, matting] = arms as [(typeof arms)[0], (typeof arms)[0]];
  const complete =
    native.candidates === SUBJECTS.length * REPEATS && matting.candidates === native.candidates;
  return {
    arms,
    decision: !complete
      ? "incomplete"
      : native.failures < matting.failures
        ? "native alpha fails less: it becomes the default"
        : "native alpha does not fail less: matting stays the default",
    nativeDefault: complete && native.failures < matting.failures,
  };
}

function save(): void {
  const ordered = jobs.map((j) => candidates.get(j.id)).filter((c) => c !== undefined);
  writeFileSync(CHECKPOINT, `${JSON.stringify(ordered, null, 2)}\n`);
  writeFileSync(
    RESULTS,
    `${JSON.stringify(
      {
        objective: "#1013",
        model: NB3,
        route: "the `still` default (1:1, 1K), through the product's Caller on the gateway",
        date: new Date().toISOString().slice(0, 10),
        subjects: SUBJECTS.length,
        repeats: REPEATS,
        frame: FRAME,
        artHeight: ART_HEIGHT,
        prompt: prompt("<subject>"),
        armSettings: {
          native:
            "`nativeAlpha` on: a transparent background asked; stage keeps the alpha, and mattes an opaque answer",
          matting:
            "the route as shipped before #1013: no background asked, opaque image, stage's matte",
        },
        checks: {
          cutout:
            "stage's `cutout` decision (judgeCutout) on the model's image and the delivered frame",
          holes:
            "the `holes` decision (checkHoles), its before-and-after view: the model's image at the matte's resolution and the matte",
        },
        judge: defaultRoutes[CUTOUT_OPERATION]!.model,
        benchUsd: BENCH_USD,
        ...summary(),
        candidates: ordered,
      },
      null,
      2,
    )}\n`,
  );
}

const queue = [...jobs];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) await run(job);
  }),
);
save();
console.log(JSON.stringify(summary(), null, 2));
