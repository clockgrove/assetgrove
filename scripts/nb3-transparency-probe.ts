/**
 * The live probe of #1013: does the Vercel AI Gateway forward Google's transparent-background output
 * option to Nano Banana 3 (`google/gemini-nano-banana-3`), and does an RGBA PNG with real
 * transparency come back? Each variant (`VARIANTS`) is sent `REPEATS` times at the `still` default's
 * 1K tier, in the request form the product's Gemini route sends (`src/gateway/vercel.ts`: a
 * `responseFormat` image entry asking PNG, the ratio and the tier, thinking capped at 4,096), with
 * Google's `background` setting in that entry or, for the control, none.
 *
 * Each returned image is read as it came: its PNG colour type (6 is RGBA), the share of pixels with
 * alpha 0 and below 255, and whether stage would take it as already cut out (`isCutOut`, its border
 * transparent): that is real transparency. A variant is forwarded when every call was taken and came
 * back an RGBA PNG with real transparency.
 *
 * Every call is reserved first at its worst case against the probe's own run cap (`Budget`) and
 * spend ledger (`<work>/state/spend.jsonl`, work item `nb3-transparency`), and settled at the cost
 * the gateway reports, or at its reservation when it fails. A cost above the reservation settles
 * with a spend hold (#1000), and the probe refuses to start while a hold is not acknowledged. A 4xx answer is recorded as the option
 * refused; any other failure stops the probe before it writes results. The SDK never retries.
 *
 *   node scripts/nb3-transparency-probe.ts [--work <dir>] [--dry-run]
 *
 * Writes `bench/nb3-transparency/results.json` and each image as `<variant>-<n>.png`. Needs
 * AI_GATEWAY_API_KEY (or VERCEL_AI_GATEWAY_API_KEY); AI_GATEWAY_BASE_URL, else PENDULUM_GATEWAY_URL,
 * is the gateway endpoint. `--dry-run` prints the planned calls and their forecast and calls nothing.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway, generateText } from "ai";
import { PNG } from "pngjs";
import { Budget } from "../src/budget.ts";
import { decodeImage } from "../src/image/raster.ts";
import { imageForecastUsd } from "../src/image-model.ts";
import { isCutOut } from "../src/postprocess.ts";
import { defaultRoutes } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { assertNoOpenHold, SpendLedger } from "../src/spend.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "bench/nb3-transparency");
const NB3 = "google/gemini-nano-banana-3";
const DRY = process.argv.includes("--dry-run");
const REPEATS = 2;
const BENCH_USD = 3;
const WORK_ITEM = "nb3-transparency";
const TIER = "1K";

const model = defaultRoutes["still"]?.imageModel;
if (defaultRoutes["still"]?.model !== NB3 || model === undefined)
  throw new Error(`the still default is not ${NB3} with its image model`);

/** Google's background setting as its API names it, in both cases, and a control without it. */
const VARIANTS: ReadonlyArray<{ name: string; background?: string }> = [
  { name: "none" },
  { name: "transparent", background: "transparent" },
  { name: "TRANSPARENT", background: "TRANSPARENT" },
];

const SUBJECTS = ["a wooden barrel", "a red mushroom"];
const prompt = (subject: string) =>
  `Pixel art game sprite of ${subject}, about 48 pixels tall, drawn on a visible pixel grid with a limited palette and a dark outline. One whole subject, uncropped and centred, on a plain background. No text, no shadow on the ground.`;

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const worstUsd = (text: string) =>
  imageForecastUsd(model, {
    promptBytes: Buffer.byteLength(text),
    references: 0,
    imageSize: TIER,
  });

const plan = VARIANTS.flatMap((variant) =>
  Array.from({ length: REPEATS }, (_, i) => ({
    variant,
    repeat: i + 1,
    subject: SUBJECTS[i % SUBJECTS.length] as string,
  })),
);
const forecastUsd = plan.reduce((s, p) => s + worstUsd(prompt(p.subject)), 0);
if (forecastUsd > BENCH_USD + 1e-9)
  throw new Error(`forecast $${forecastUsd.toFixed(4)} is above the bench cap $${BENCH_USD}`);
if (DRY) {
  console.log(
    JSON.stringify({ model: NB3, calls: plan.length, forecastUsd: round(forecastUsd) }, null, 2),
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
  console.error("nb3-transparency-probe: AI_GATEWAY_API_KEY is not set");
  process.exit(2);
}
const baseURL = gatewayBaseURL();

const work = workDir();
mkdirSync(join(work, "config"), { recursive: true });
const settingsPath = join(work, "config", "settings.json");
// The probe's settings are written only into a work directory that has none: a resumed one keeps
// its own, the operator's edits and the ledger's acknowledged holds with them (#1000).
if (!existsSync(settingsPath))
  writeFileSync(
    settingsPath,
    `${JSON.stringify(
      {
        format: "assetgrove-settings/2",
        stateDir: join(work, "state"),
        caps: {
          runUsd: BENCH_USD,
          dailyUsd: BENCH_USD,
          workItemUsd: BENCH_USD,
        },
        headless: { operator: "nb3-transparency-probe" },
        providers: {
          // The endpoint goes to the SDK below, not here: settings take only https or loopback.
          "vercel-ai-gateway": {
            limit: { kind: "key-budget", usd: BENCH_USD },
          },
        },
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
const env = { ...process.env, ASSETGROVE_CONFIG: settingsPath };
const settings = loadSettings({ env, cwd: work });
// No paid call while a spend hold is open, as every paid run (#1000).
assertNoOpenHold(settings);
const ledger = SpendLedger.fromSettings(settings, { workItem: WORK_ITEM, env });
// The lowest run cap applies (docs/settings.md, Caps and ledger): the bench cap or the settings'
// `caps.runUsd`, which a resumed work directory's operator may have lowered.
const budget = new Budget(Math.min(BENCH_USD, settings.caps.runUsd), ledger);
budget.check(forecastUsd, "the Nano Banana 3 transparency probe");
const gateway = createGateway({
  apiKey,
  ...(baseURL !== undefined && { baseURL }),
});
const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

interface CallResult {
  variant: string;
  background: string | null;
  repeat: number;
  subject: string;
  accepted: boolean;
  error?: string;
  file?: string;
  mediaType?: string;
  pngColourType?: number | null;
  rgba?: boolean;
  size?: string;
  clearShare?: number;
  notOpaqueShare?: number;
  cutOut?: boolean;
  requestId?: string;
  costUsd: number;
  costReported: boolean;
  reservationUsd: number;
}

mkdirSync(OUT, { recursive: true });
const calls: CallResult[] = [];
for (const { variant, repeat, subject } of plan) {
  const text = prompt(subject);
  const reservationUsd = worstUsd(text);
  const what = `nb3-transparency ${variant.name} #${repeat}`;
  const route = `vercel-ai-gateway:still:${NB3}`;
  const ceiling = {
    provider: "vercel-ai-gateway",
    route,
    ceilingUsd: reservationUsd,
  };
  const reservation = budget.reserve(reservationUsd, what, route, {
    provider: "vercel-ai-gateway",
    ceilingUsd: reservationUsd,
  });
  const base = {
    variant: variant.name,
    background: variant.background ?? null,
    repeat,
    subject,
    reservationUsd: round(reservationUsd),
  };
  let record: CallResult;
  try {
    const result = await generateText({
      model: gateway.languageModel(NB3),
      maxRetries: 0,
      maxOutputTokens: model.maxOutputTokens,
      messages: [{ role: "user", content: [{ type: "text", text }] }],
      providerOptions: {
        google: {
          responseFormat: [
            {
              type: "image",
              mimeType: "image/png",
              aspectRatio: "1:1",
              imageSize: TIER,
              ...(variant.background !== undefined && {
                background: variant.background,
              }),
            },
          ],
        },
      } as unknown as Record<string, never>,
    });
    const gw = (result.providerMetadata?.["gateway"] ?? {}) as Record<string, unknown>;
    const reported = num(gw["cost"]);
    const costUsd = reported ?? reservationUsd;
    const requestId =
      typeof gw["generationId"] === "string" ? gw["generationId"] : result.response.id;
    // A cost above the reservation settles with a spend hold, which refuses the next paid run.
    const hold = budget.settle(reservation, costUsd, requestId, ceiling);
    if (hold !== undefined) console.error(`${what}: spend hold ${hold.id}, cost above reservation`);
    const image = result.files.find((f) => f.mediaType.startsWith("image/"));
    const measured: Partial<CallResult> = {};
    if (image !== undefined) {
      const bytes = image.uint8Array;
      const file = `${variant.name}-${repeat}.png`;
      writeFileSync(join(OUT, file), bytes);
      // The PNG's colour type as pngjs reads it (6: RGBA, 2: RGB); null for anything not a PNG.
      const png = image.mediaType === "image/png" ? PNG.sync.read(Buffer.from(bytes)) : undefined;
      const colourType = png?.colorType ?? null;
      const raster =
        png === undefined
          ? decodeImage(bytes)
          : {
              width: png.width,
              height: png.height,
              data: new Uint8Array(png.data),
            };
      const total = raster.width * raster.height;
      let clear = 0;
      let notOpaque = 0;
      for (let i = 3; i < raster.data.length; i += 4) {
        const a = raster.data[i] as number;
        if (a === 0) clear++;
        if (a < 255) notOpaque++;
      }
      Object.assign(measured, {
        file,
        mediaType: image.mediaType,
        pngColourType: colourType,
        rgba: colourType === 6,
        size: `${raster.width}x${raster.height}`,
        clearShare: round(clear / total),
        notOpaqueShare: round(notOpaque / total),
        cutOut: isCutOut(raster),
      });
    }
    record = {
      ...base,
      accepted: true,
      ...measured,
      requestId,
      costUsd: round(costUsd),
      costReported: reported !== undefined,
    };
  } catch (e) {
    // A failure after the call settled (writing or decoding its image) is thrown as it is.
    if (reservation.settled) throw e;
    budget.settle(reservation, reservationUsd);
    const status = num((e as { statusCode?: unknown }).statusCode);
    if (status === undefined || status < 400 || status >= 500) throw e;
    record = {
      ...base,
      accepted: false,
      error: `${status} ${(e as Error).message}`.slice(0, 500),
      costUsd: round(reservationUsd),
      costReported: false,
    };
  }
  calls.push(record);
  console.log(
    `${what}: ${record.accepted ? "taken" : "refused"}, rgba ${record.rgba ?? "-"}, clear ${record.clearShare ?? "-"}, cut out ${record.cutOut ?? "-"}, $${record.costUsd}`,
  );
}

const verdicts = VARIANTS.map((v) => {
  const mine = calls.filter((c) => c.variant === v.name);
  return {
    variant: v.name,
    background: v.background ?? null,
    calls: mine.length,
    rgbaWithRealTransparency: mine.filter((c) => c.rgba === true && c.cutOut === true).length,
    forwarded:
      v.background !== undefined &&
      mine.length > 0 &&
      mine.every((c) => c.accepted && c.rgba === true && c.cutOut === true),
  };
});
const totalUsd = round(calls.reduce((s, c) => s + c.costUsd, 0));
writeFileSync(
  join(OUT, "results.json"),
  `${JSON.stringify(
    {
      model: NB3,
      route: "vercel-ai-gateway (languageModel, responseFormat image entry)",
      date: new Date().toISOString().slice(0, 10),
      tier: TIER,
      totalUsd,
      benchUsd: BENCH_USD,
      forwarded: verdicts.some((v) => v.forwarded),
      verdicts,
      calls,
    },
    null,
    2,
  )}\n`,
);
console.log(JSON.stringify({ totalUsd, verdicts }, null, 2));
