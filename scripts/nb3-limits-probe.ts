/**
 * The live probe of #1000: does Nano Banana 3 (`google/gemini-nano-banana-3`) honour a limit on its
 * thinking or output? At each size tier the defaults use (1K: `still` and `edit`; 2K: `sheet`), it
 * sends each limit variant (`VARIANTS`) `REPEATS` times, on one image prompt with one reference
 * image, in the request form the product's Gemini route sends (`src/gateway/vercel.ts`). For each
 * call it records the limits asked, whether the gateway took them, the reported output and thinking
 * tokens, the raw usage, the cost and whether an image came back.
 *
 * A limit with a token count is honoured when every call that asked it was taken, returned an
 * image, reported thinking and text tokens at or under the count, and cost no more than the
 * reservation that count would give (`limitReservationUsd`: the tier price, the prompt and the
 * reference at the input price, and the count at the output price). A `thinkingLevel` alone names
 * no count, so it is recorded but never judged honoured on its own.
 *
 * The probe calls the gateway itself, because the product's route fixes `maxOutputTokens`. Every
 * call is still reserved first, at its worst case (thinking at the listed 65,536), against the bench's own run
 * cap (`Budget`) and spend ledger (`<work>/state/spend.jsonl`, work item `nb3-limits`), and is
 * settled at the cost the gateway reports, or at its reservation when the call fails. A 4xx answer
 * is recorded as the limits refused; any other failure, or a cap or ledger refusal, stops the probe
 * before it writes results. One request per reservation: the SDK never retries.
 *
 *   node scripts/nb3-limits-probe.ts [--work <dir>] [--dry-run]
 *
 * Writes `bench/nb3-limits/results.json`. Needs AI_GATEWAY_API_KEY (or VERCEL_AI_GATEWAY_API_KEY);
 * AI_GATEWAY_BASE_URL, else PENDULUM_GATEWAY_URL, is the gateway endpoint. `--dry-run` prints the
 * planned calls and their forecast, checks it against the bench cap, and calls nothing.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway, generateText } from "ai";
import { Budget } from "../src/budget.ts";
import { imageForecastUsd } from "../src/image-model.ts";
import { defaultRoutes } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { SpendLedger } from "../src/spend.ts";
import { requireFetched } from "./lfs-fetched.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "bench/nb3-limits");
const NB3 = "google/gemini-nano-banana-3";
const DRY = process.argv.includes("--dry-run");
const REPEATS = 3;
/** The bench's whole cap: every planned call at its worst case, about $0.57 each. */
const BENCH_USD = 24;
const WORK_ITEM = "nb3-limits";

const model = defaultRoutes["still"]?.imageModel;
if (defaultRoutes["still"]?.model !== NB3 || model === undefined)
  throw new Error(`the still default is not ${NB3} with its image model`);

/** The tiers the defaults use: `still` (1024x1024) and `edit` at 1K, `sheet` (1536x1024) at 2K. */
const TIERS = [
  { tier: "1K", aspectRatio: "1:1", uses: ["still", "edit"] },
  { tier: "2K", aspectRatio: "3:2", uses: ["sheet"] },
] as const;

interface Variant {
  name: string;
  maxOutputTokens?: number;
  thinkingConfig?: { thinkingBudget?: number; thinkingLevel?: string };
}

/** Each limit on thinking or output the gateway's Gemini models document, and a control. */
const VARIANTS: readonly Variant[] = [
  { name: "none" },
  { name: "maxOutputTokens-1024", maxOutputTokens: 1024 },
  { name: "maxOutputTokens-4096", maxOutputTokens: 4096 },
  { name: "thinkingBudget-1024", thinkingConfig: { thinkingBudget: 1024 } },
  { name: "thinkingLevel-low", thinkingConfig: { thinkingLevel: "low" } },
  {
    name: "thinkingLevel-low+maxOutputTokens-4096",
    maxOutputTokens: 4096,
    thinkingConfig: { thinkingLevel: "low" },
  },
];

/** The token count a variant bounds thinking and text by: the smallest it names, if any. */
function limitTokens(v: Variant): number | undefined {
  const counts = [v.maxOutputTokens, v.thinkingConfig?.thinkingBudget].filter(
    (n): n is number => n !== undefined,
  );
  return counts.length > 0 ? Math.min(...counts) : undefined;
}

const PROMPT =
  "Draw the character in the reference image as a full-body game sprite, facing the viewer, on a plain white background. Keep its colours and proportions.";
const REFERENCE = join(ROOT, "bench", "best-vs-best", "poses", "default-pose-1.png");
requireFetched(REFERENCE);
const promptBytes = Buffer.byteLength(PROMPT);

/** The model's most output tokens (the gateway's `GET /v1/models`), the bound of an unlimited call. */
const LISTED_MAX_OUTPUT_TOKENS = 65536;

/** The reservation of one call: its worst case at the tier, thinking at the listed maximum. */
const worstUsd = (tier: string) =>
  imageForecastUsd(
    { ...model, forecastOutputTokens: LISTED_MAX_OUTPUT_TOKENS },
    { promptBytes, references: 1, imageSize: tier },
  );

/** What a call would reserve with `tokens` as its thinking and text bound. */
const limitReservationUsd = (tier: string, tokens: number) =>
  imageForecastUsd(
    { ...model, maxOutputTokens: tokens, forecastOutputTokens: tokens },
    {
      promptBytes,
      references: 1,
      imageSize: tier,
    },
  );

const plan = TIERS.flatMap((t) =>
  VARIANTS.flatMap((v) =>
    Array.from({ length: REPEATS }, (_, i) => ({ tier: t, variant: v, repeat: i + 1 })),
  ),
);
const forecastUsd = plan.reduce((s, p) => s + worstUsd(p.tier.tier), 0);
if (forecastUsd > BENCH_USD + 1e-9)
  throw new Error(`forecast $${forecastUsd.toFixed(4)} is above the bench cap $${BENCH_USD}`);

if (DRY) {
  console.log(
    JSON.stringify(
      {
        model: NB3,
        calls: plan.length,
        forecastUsd: round(forecastUsd),
        benchUsd: BENCH_USD,
        tiers: TIERS.map((t) => ({ ...t, reservationUsd: round(worstUsd(t.tier)) })),
        variants: VARIANTS.map((v) => ({ ...v, limitTokens: limitTokens(v) ?? null })),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function workDir(): string {
  const i = process.argv.indexOf("--work");
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1] as string;
  return join(process.env["PENDULUM_STATE_DIR"] ?? tmpdir(), "nb3-limits");
}

function gatewayBaseURL(): string | undefined {
  const set = process.env["AI_GATEWAY_BASE_URL"];
  if (set) return set;
  const relay = process.env["PENDULUM_GATEWAY_URL"];
  return relay ? `${relay.replace(/\/$/, "")}/v4/ai` : undefined;
}

const apiKey = process.env["AI_GATEWAY_API_KEY"] ?? process.env["VERCEL_AI_GATEWAY_API_KEY"];
if (!apiKey) {
  console.error("nb3-limits-probe: AI_GATEWAY_API_KEY is not set");
  process.exit(2);
}
const baseURL = gatewayBaseURL();

// The bench's own settings, caps and ledger, as scripts/best-vs-best-lib.ts keeps them.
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
      headless: { operator: "nb3-limits-probe" },
      providers: {
        "vercel-ai-gateway": {
          limit: { kind: "key-budget", usd: BENCH_USD },
          ...(baseURL !== undefined && { baseURL }),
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
const ledger = SpendLedger.fromSettings(settings, { workItem: WORK_ITEM, env });
const budget = new Budget(BENCH_USD, ledger);
budget.check(forecastUsd, "the Nano Banana 3 limits probe");

const gateway = createGateway({ apiKey, ...(baseURL !== undefined && { baseURL }) });
const reference = readFileSync(REFERENCE);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

interface CallResult {
  tier: string;
  variant: string;
  repeat: number;
  asked: { maxOutputTokens: number | null; thinkingConfig: Variant["thinkingConfig"] | null };
  accepted: boolean;
  error?: string;
  image: boolean;
  finishReason?: string;
  tokens: { input?: number; output?: number; text?: number; thinking?: number };
  rawUsage?: unknown;
  requestId?: string;
  costUsd: number;
  costReported: boolean;
  reservationUsd: number;
}

const calls: CallResult[] = [];
for (const { tier, variant, repeat } of plan) {
  const reservationUsd = worstUsd(tier.tier);
  const route = `vercel-ai-gateway:${tier.uses[0]}:${NB3}`;
  const what = `nb3-limits ${tier.tier} ${variant.name} #${repeat}`;
  const reservation = budget.reserve(reservationUsd, what, route, {
    provider: "vercel-ai-gateway",
    ceilingUsd: reservationUsd,
  });
  const asked = {
    maxOutputTokens: variant.maxOutputTokens ?? null,
    thinkingConfig: variant.thinkingConfig ?? null,
  };
  const google = {
    responseFormat: [
      { type: "image", mimeType: "image/png", aspectRatio: tier.aspectRatio, imageSize: tier.tier },
    ],
    ...(variant.thinkingConfig !== undefined && { thinkingConfig: variant.thinkingConfig }),
  };
  let record: CallResult;
  try {
    const result = await generateText({
      model: gateway.languageModel(NB3),
      maxRetries: 0,
      ...(variant.maxOutputTokens !== undefined && { maxOutputTokens: variant.maxOutputTokens }),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: PROMPT },
            { type: "file", data: reference, mediaType: "image/png" },
          ],
        },
      ],
      providerOptions: { google } as unknown as Record<string, never>,
    });
    const gw = (result.providerMetadata?.["gateway"] ?? {}) as Record<string, unknown>;
    const reported = num(typeof gw["cost"] === "string" ? Number(gw["cost"]) : gw["cost"]);
    const costUsd = reported ?? reservationUsd;
    const requestId =
      typeof gw["generationId"] === "string" ? gw["generationId"] : result.response.id;
    budget.settle(reservation, costUsd, requestId);
    const u = result.usage;
    record = {
      tier: tier.tier,
      variant: variant.name,
      repeat,
      asked,
      accepted: true,
      image: result.files.some((f) => f.mediaType.startsWith("image/")),
      finishReason: result.finishReason,
      tokens: {
        ...(u.inputTokens !== undefined && { input: u.inputTokens }),
        ...(u.outputTokens !== undefined && { output: u.outputTokens }),
        ...(u.outputTokenDetails?.textTokens !== undefined && {
          text: u.outputTokenDetails.textTokens,
        }),
        ...(u.outputTokenDetails?.reasoningTokens !== undefined && {
          thinking: u.outputTokenDetails.reasoningTokens,
        }),
      },
      rawUsage: u.raw ?? null,
      requestId,
      costUsd: round(costUsd),
      costReported: reported !== undefined,
      reservationUsd: round(reservationUsd),
    };
  } catch (e) {
    // A failed call settles at its reservation, as a failed product call does.
    budget.settle(reservation, reservationUsd);
    const status = num((e as { statusCode?: unknown }).statusCode);
    // Only a 4xx answer says what the gateway or model made of the limits asked. Anything else (no
    // answer, a 5xx, which is also how the SDK reports an unreachable gateway) says nothing about
    // them, so the probe stops with what it spent in the ledger and writes no results.
    if (status === undefined || status < 400 || status >= 500) throw e;
    record = {
      tier: tier.tier,
      variant: variant.name,
      repeat,
      asked,
      accepted: false,
      error: `${status ?? ""} ${(e as Error).message}`.trim().slice(0, 500),
      image: false,
      tokens: {},
      costUsd: round(reservationUsd),
      costReported: false,
      reservationUsd: round(reservationUsd),
    };
  }
  calls.push(record);
  console.log(
    `${what}: ${record.accepted ? "taken" : "refused"}, image ${record.image}, thinking ${record.tokens.thinking ?? "?"}, $${record.costUsd}`,
  );
}

/** Per tier and variant: what was seen, and whether its token count was honoured. */
const verdicts = TIERS.flatMap((t) =>
  VARIANTS.map((v) => {
    const mine = calls.filter((c) => c.tier === t.tier && c.variant === v.name);
    const tokens = limitTokens(v);
    const bound = tokens === undefined ? undefined : limitReservationUsd(t.tier, tokens);
    const used = (c: CallResult) =>
      c.tokens.thinking === undefined ? undefined : c.tokens.thinking + (c.tokens.text ?? 0);
    const max = (xs: (number | undefined)[]) =>
      xs.every((x) => x !== undefined) && xs.length > 0 ? Math.max(...(xs as number[])) : null;
    const honoured =
      tokens !== undefined &&
      mine.length > 0 &&
      mine.every(
        (c) =>
          c.accepted &&
          c.image &&
          c.costReported &&
          used(c) !== undefined &&
          (used(c) as number) <= tokens &&
          c.costUsd <= (bound as number) + 1e-9,
      );
    return {
      tier: t.tier,
      variant: v.name,
      limitTokens: tokens ?? null,
      limitReservationUsd: bound === undefined ? null : round(bound),
      calls: mine.length,
      accepted: mine.every((c) => c.accepted),
      images: mine.filter((c) => c.image).length,
      maxThinkingTokens: max(mine.map((c) => c.tokens.thinking)),
      maxThinkingAndTextTokens: max(mine.map(used)),
      maxCostUsd: mine.length > 0 ? Math.max(...mine.map((c) => c.costUsd)) : null,
      honoured,
    };
  }),
);

mkdirSync(OUT, { recursive: true });
const totalUsd = round(calls.reduce((s, c) => s + c.costUsd, 0));
writeFileSync(
  join(OUT, "results.json"),
  `${JSON.stringify(
    {
      model: NB3,
      date: new Date().toISOString().slice(0, 10),
      totalUsd,
      benchUsd: BENCH_USD,
      worstCaseUsd: Object.fromEntries(TIERS.map((t) => [t.tier, round(worstUsd(t.tier))])),
      verdicts,
      calls,
    },
    null,
    2,
  )}\n`,
);
console.log(
  `total $${totalUsd}; honoured: ${
    verdicts
      .filter((v) => v.honoured)
      .map((v) => `${v.tier} ${v.variant}`)
      .join(", ") || "none"
  }`,
);
