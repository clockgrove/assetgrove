/**
 * The live probe of #1014: does Nano Banana 3 (`google/gemini-nano-banana-3`), through the Vercel
 * AI Gateway, take a binary mask beside its base image, and does its edit stay inside the mask?
 *
 * For each of `EDITS` (four of #914's test 5 edits, `bench/best-vs-best/edit`) it sends two calls
 * in the request form the product's Gemini route sends (`src/gateway/vercel.ts`, 1K at 1:1,
 * `maxOutputTokens` 4,096):
 *
 * - `mask`: the prompt, the opaque base image and a same-size binary mask (opaque white inside the
 *   edit's box, opaque black outside), the prompt saying which image is which;
 * - `control`: the prompt and the base image alone, as today's whole-image edit sends it.
 *
 * Each call records its reported input tokens (the gateway forwards the mask when the `mask`
 * call's input counts one image more than its `control`), its cost, and on the base's pixels the
 * share of the figure changed outside the box (`compareRasters`, the `changed_outside_region`
 * measure) and the share of the box changed. Every call is reserved first at its worst case
 * against the bench's own run cap (`Budget`) and spend ledger (`<work>/state/spend.jsonl`, work
 * item `nb3-mask`), and settled at the gateway's reported cost, or at its reservation when it fails.
 * One request per reservation: the SDK never retries. A non-4xx failure stops the probe before it
 * writes results.
 *
 *   node scripts/nb3-mask-probe.ts [--work <dir>] [--dry-run]
 *
 * Writes `bench/nb3-mask/results.json`, each returned image (`<arm>-<subject>.png`) and each mask
 * sent (`region-<subject>.png`). Needs AI_GATEWAY_API_KEY (or
 * VERCEL_AI_GATEWAY_API_KEY); AI_GATEWAY_BASE_URL, else PENDULUM_GATEWAY_URL, is the endpoint.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway, generateText } from "ai";
import { Budget } from "../src/budget.ts";
import { compareRasters, regionMask } from "../src/compare.ts";
import { imageForecastUsd } from "../src/image-model.ts";
import { decodeImage, encodePng } from "../src/image/raster.ts";
import { maskInside } from "../src/regions.ts";
import type { Region } from "../src/regions.ts";
import { defaultRoutes } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { SpendLedger, assertNoOpenHold } from "../src/spend.ts";
import { requireFetched } from "./lfs-fetched.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "bench/nb3-mask");
const SOURCES = join(ROOT, "bench/best-vs-best/edit/sources");
requireFetched(SOURCES);
const NB3 = "google/gemini-nano-banana-3";
const DRY = process.argv.includes("--dry-run");
const BENCH_USD = 4;
const WORK_ITEM = "nb3-mask";
const MAX_OUTPUT_TOKENS = 4096;

const model = defaultRoutes["edit"]?.imageModel;
if (defaultRoutes["edit"]?.model !== NB3 || model === undefined)
  throw new Error(`the edit default is not ${NB3} with its image model`);

/** Four of test 5's edits (scripts/best-vs-best.ts `EDITS`): the change and its box in percent. */
const EDITS = [
  {
    slug: "red-mushroom",
    change: "make the cap purple, keeping its white spots",
    box: [10, 10, 84, 56],
  },
  { slug: "lit-candle", change: "make the candle flame blue", box: [36, 6, 30, 32] },
  {
    slug: "garden-gnome-hat-on-a-post",
    change: "make the hat blue instead of red",
    box: [28, 0, 42, 60],
  },
  {
    slug: "treasure-chest",
    change: "make the chest's lock silver instead of gold",
    box: [40, 44, 20, 26],
  },
] as const;

const ARMS = ["mask", "control"] as const;

const prompt = (arm: (typeof ARMS)[number], change: string) =>
  arm === "mask"
    ? `Image 1 is a pixel art game sprite to edit. Image 2 is a binary mask of the same size: white marks the only area you may change; everything black must stay exactly as it is in image 1. Edit image 1 inside the white area only: ${change}. Return the whole edited image at image 1's framing.`
    : `Edit this pixel art game sprite: ${change}. Change nothing else: the same subject, pose, palette, dark outline, size, pixel grid and plain background, everything else exactly as it is.`;

/** The reservation of one call: its worst case at 1K with two images, thinking as the product forecasts it. */
const worstUsd = imageForecastUsd(model, {
  promptBytes: 1024,
  references: 2,
  imageSize: "1K",
});

const plan = EDITS.flatMap((e) => ARMS.map((arm) => ({ edit: e, arm })));
const forecastUsd = plan.length * worstUsd;
if (forecastUsd > BENCH_USD + 1e-9)
  throw new Error(`forecast $${forecastUsd.toFixed(4)} is above the bench cap $${BENCH_USD}`);

const round = (n: number) => Math.round(n * 1e6) / 1e6;

if (DRY) {
  console.log(
    JSON.stringify(
      {
        model: NB3,
        calls: plan.length,
        worstUsd: round(worstUsd),
        forecastUsd: round(forecastUsd),
        benchUsd: BENCH_USD,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

function workDir(): string {
  const i = process.argv.indexOf("--work");
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1] as string;
  return join(process.env["PENDULUM_STATE_DIR"] ?? tmpdir(), WORK_ITEM);
}

function gatewayBaseURL(): string | undefined {
  const set = process.env["AI_GATEWAY_BASE_URL"];
  if (set) return set;
  const relay = process.env["PENDULUM_GATEWAY_URL"];
  return relay ? `${relay.replace(/\/$/, "")}/v4/ai` : undefined;
}

const apiKey = process.env["AI_GATEWAY_API_KEY"] ?? process.env["VERCEL_AI_GATEWAY_API_KEY"];
if (!apiKey) {
  console.error("nb3-mask-probe: AI_GATEWAY_API_KEY is not set");
  process.exit(2);
}
const baseURL = gatewayBaseURL();

// The bench's own settings, caps and ledger, as scripts/nb3-limits-probe.ts keeps them.
const work = workDir();
mkdirSync(join(work, "config"), { recursive: true });
const settingsPath = join(work, "config", "settings.json");
writeFileSync(
  settingsPath,
  `${JSON.stringify(
    {
      format: "assetgrove-settings/2",
      stateDir: join(work, "state"),
      caps: { runUsd: BENCH_USD, dailyUsd: BENCH_USD, workItemUsd: BENCH_USD },
      headless: { operator: "nb3-mask-probe" },
      providers: {
        // The probe calls the gateway itself, so its endpoint is not a settings field here.
        "vercel-ai-gateway": { limit: { kind: "key-budget", usd: BENCH_USD } },
      },
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
const env = { ...process.env, ASSETGROVE_CONFIG: settingsPath };
const settings = loadSettings({ env, cwd: work });
const ledger = SpendLedger.fromSettings(settings, { workItem: WORK_ITEM, env });
const budget = new Budget(BENCH_USD, ledger);
budget.check(forecastUsd, "the Nano Banana 3 mask probe");

const gateway = createGateway({ apiKey, ...(baseURL !== undefined && { baseURL }) });
const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** The edit's box as a binary mask the size of the base: opaque white inside, opaque black outside. */
async function binaryMask(region: Region, width: number, height: number): Promise<Uint8Array> {
  const mask = await regionMask([region], width, height);
  for (let i = 0; i < mask.data.length; i += 4)
    if ((mask.data[i + 3] ?? 0) === 0) mask.data.set([0, 0, 0, 255], i);
  return encodePng(mask);
}

interface CallResult {
  subject: string;
  arm: (typeof ARMS)[number];
  change: string;
  accepted: boolean;
  error?: string;
  image: boolean;
  file?: string;
  returnedSize?: string;
  inputTokens?: number;
  outputTokens?: number;
  requestId?: string;
  costUsd: number;
  costReported: boolean;
  /** The share of the figure's pixels changed outside the box, on the base's pixels. */
  outsideChange?: number;
  /** The share of the box's pixels changed. */
  insideChange?: number;
}

mkdirSync(OUT, { recursive: true });
const calls: CallResult[] = [];
for (const { edit, arm } of plan) {
  const baseBytes = readFileSync(join(SOURCES, `default-${edit.slug}.png`));
  const base = decodeImage(baseBytes);
  if (base.data.some((v, i) => i % 4 === 3 && v !== 255))
    throw new Error(`default-${edit.slug}.png is not opaque`);
  const region: Region = {
    shape: {
      kind: "box",
      unit: "percent",
      x: edit.box[0],
      y: edit.box[1],
      width: edit.box[2],
      height: edit.box[3],
    },
    refs: [],
    note: "the edited detail",
  };
  const maskBytes = await binaryMask(region, base.width, base.height);
  if (arm === "mask") writeFileSync(join(OUT, `region-${edit.slug}.png`), maskBytes);
  const what = `nb3-mask ${edit.slug} ${arm}`;
  // An open spend hold (a call that settled above its ceiling) refuses every further paid call.
  assertNoOpenHold(settings);
  const route = `vercel-ai-gateway:edit:${NB3}`;
  const ceiling = { ceilingUsd: worstUsd, provider: "vercel-ai-gateway", route };
  const reservation = budget.reserve(worstUsd, what, route, {
    provider: "vercel-ai-gateway",
    ceilingUsd: worstUsd,
  });
  let record: CallResult;
  try {
    const result = await generateText({
      model: gateway.languageModel(NB3),
      maxRetries: 0,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt(arm, edit.change) },
            { type: "file", data: baseBytes, mediaType: "image/png" },
            ...(arm === "mask"
              ? [{ type: "file" as const, data: maskBytes, mediaType: "image/png" }]
              : []),
          ],
        },
      ],
      providerOptions: {
        google: {
          responseFormat: [
            { type: "image", mimeType: "image/png", aspectRatio: "1:1", imageSize: "1K" },
          ],
        },
      } as unknown as Record<string, never>,
    });
    const gw = (result.providerMetadata?.["gateway"] ?? {}) as Record<string, unknown>;
    const reported = num(gw["cost"]);
    const costUsd = reported ?? worstUsd;
    const requestId =
      typeof gw["generationId"] === "string" ? gw["generationId"] : result.response.id;
    budget.settle(reservation, costUsd, requestId, ceiling);
    const file = result.files.find((f) => f.mediaType.startsWith("image/"));
    record = {
      subject: edit.slug,
      arm,
      change: edit.change,
      accepted: true,
      image: file !== undefined,
      ...(result.usage.inputTokens !== undefined && { inputTokens: result.usage.inputTokens }),
      ...(result.usage.outputTokens !== undefined && { outputTokens: result.usage.outputTokens }),
      requestId,
      costUsd: round(costUsd),
      costReported: reported !== undefined,
    };
    if (file !== undefined) {
      const name = `${arm}-${edit.slug}.png`;
      writeFileSync(join(OUT, name), file.uint8Array);
      const after = decodeImage(file.uint8Array);
      const cmp = await compareRasters(base, after, [region]);
      const mask = decodeImage(maskBytes);
      let inside = 0;
      let changed = 0;
      for (let y = 0; y < base.height; y++)
        for (let x = 0; x < base.width; x++) {
          if (!maskInside(mask, x, y)) continue;
          inside++;
          const i = (y * base.width + x) * 4;
          let max = 0;
          for (let c = 0; c < 3; c++)
            max = Math.max(
              max,
              Math.abs((base.data[i + c] ?? 0) - (cmp.candidate.data[i + c] ?? 0)),
            );
          if (max > 8) changed++;
        }
      record.file = name;
      record.returnedSize = `${after.width}x${after.height}`;
      record.outsideChange = round(cmp.outsideChange);
      record.insideChange = round(changed / Math.max(1, inside));
    }
  } catch (e) {
    budget.settle(reservation, worstUsd);
    const status = num((e as { statusCode?: unknown }).statusCode);
    if (status === undefined || status < 400 || status >= 500) throw e;
    record = {
      subject: edit.slug,
      arm,
      change: edit.change,
      accepted: false,
      error: `${status} ${(e as Error).message}`.slice(0, 500),
      image: false,
      costUsd: round(worstUsd),
      costReported: false,
    };
  }
  calls.push(record);
  console.log(
    `${what}: ${record.accepted ? "taken" : "refused"}, input ${record.inputTokens ?? "?"} tokens, outside ${record.outsideChange ?? "?"}, inside ${record.insideChange ?? "?"}, $${record.costUsd}`,
  );
}

/** Per subject: whether the mask reached the model, and whether its edit stayed inside the mask. */
const subjects = EDITS.map((e) => {
  const m = calls.find((c) => c.subject === e.slug && c.arm === "mask");
  const c = calls.find((x) => x.subject === e.slug && x.arm === "control");
  const extra =
    m?.inputTokens !== undefined && c?.inputTokens !== undefined
      ? m.inputTokens - c.inputTokens
      : null;
  return {
    subject: e.slug,
    maskInputTokensOverControl: extra,
    // The mask is an image the size of the base: forwarded when it adds at least 200 input tokens.
    maskForwarded: extra !== null && extra >= 200,
    outsideChange: { mask: m?.outsideChange ?? null, control: c?.outsideChange ?? null },
    insideChange: { mask: m?.insideChange ?? null, control: c?.insideChange ?? null },
    // compare's limit: at or under 5% of the figure changed outside the box.
    maskEditStaysInside: m?.outsideChange !== undefined && m.outsideChange <= 0.05,
  };
});

const totalUsd = round(calls.reduce((s, c) => s + c.costUsd, 0));
writeFileSync(
  join(OUT, "results.json"),
  `${JSON.stringify(
    {
      model: NB3,
      date: new Date().toISOString().slice(0, 10),
      totalUsd,
      benchUsd: BENCH_USD,
      reservationUsd: round(worstUsd),
      maskForwarded: subjects.every((s) => s.maskForwarded),
      maskEditsStayInside: subjects.filter((s) => s.maskEditStaysInside).length,
      subjects,
      calls,
    },
    null,
    2,
  )}\n`,
);
console.log(`total $${totalUsd}`);
console.log(JSON.stringify(subjects, null, 2));
