/**
 * The live probe of a gateway decision model's input (src/decision-models.ts): which typed
 * questions it answers about an image, how many images one call takes, and whether it refuses
 * small images. Every image is drawn in code, so each answer can be checked: a red disc or a blue
 * square, on white.
 *
 * - **Questions.** One call per question type on one 512 px image: Boolean ("a red disc?") on the
 *   disc and on the square, Choice (disc, square or triangle) on the disc and Score (how much of
 *   the image the shape covers) on the disc. An answer counts as read when it names the shape drawn.
 * - **Images per call.** A call of N images, all blue squares but the last, a red disc, asked a
 *   Boolean on image N, and the same call with the last a square: the model saw image N when the
 *   disc gets the higher probability. N climbs `IMAGE_COUNTS` until a call is refused, then halves
 *   the gap to the largest count taken. Each count's reported cost is recorded beside it, so a
 *   count whose cost does not grow with N shows images dropped.
 * - **Small images.** One Boolean call on the disc drawn at each side of `SIDES`, sent as drawn
 *   (no upscaling, unlike the product's `forDecision`).
 *
 * Every call goes through the product's own `Caller.decide` under the real checks' spend controls
 * (test/real/budget.ts), so each reserves first and settles at the gateway's reported cost. A
 * refused call is recorded with the reason the provider gave, through the product's error.
 *
 *   node scripts/decision-model-probe.ts --model <id> [--model <id> ...] [--dry]
 *   node scripts/decision-model-probe.ts --tables   (the README from results.json, no call)
 *
 * Writes `bench/decision-models/results.json` (one entry per model, replaced on a rerun) and its
 * README. Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint.
 * The real checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import type { Caller } from "../src/calls.ts";
import { failureFacts } from "../src/gateway/failure.ts";
import type { DecisionQuestion } from "../src/gateway/provider.ts";
import { createRaster, encodePng, setPixel } from "../src/image/raster.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes, type Routes } from "../src/routes.ts";
import type { LoadedReference } from "../src/types.ts";
import { realBudget } from "../test/real/budget.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "bench/decision-models");
const RESULTS = join(OUT, "results.json");
const README = join(OUT, "README.md");
const OPERATION = "decision-probe";
/** The counts tried, in turn, until one is refused. */
const IMAGE_COUNTS = [1, 8, 9, 16, 32, 64];
/** The sides a lone image is drawn at; the product upscales below 384 (`MIN_DECISION_EDGE`). */
const SIDES = [16, 32, 64, 128, 256, 299, 300, 383, 384, 512];
/** One call's ceiling: 64 images at about 1,100 tokens each and $0.10 per million, with room. */
const ESTIMATE_USD = 0.02;
/** One model's cap: every planned call at its ceiling. */
const CAP_USD = 0.8;

type Shape = "disc" | "square";

/** A shape on white at `side` px: a red disc or a blue square, filling the middle 60%. */
function drawn(shape: Shape, side: number, role: string): LoadedReference {
  const r = createRaster(side, side);
  const c = (side - 1) / 2;
  const radius = side * 0.3;
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const inside =
        shape === "disc"
          ? (x - c) ** 2 + (y - c) ** 2 <= radius ** 2
          : Math.abs(x - c) <= radius && Math.abs(y - c) <= radius;
      const rgb: [number, number, number] = !inside
        ? [255, 255, 255]
        : shape === "disc"
          ? [220, 30, 30]
          : [30, 60, 220];
      setPixel(r, x, y, [...rgb, 255]);
    }
  const bytes = encodePng(r);
  return {
    role,
    path: `${shape}-${side}.png`,
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
}

const DISC_QUESTION = (image: string): DecisionQuestion => ({
  type: "boolean",
  instructions: `Does ${image} show a red disc (a filled red circle)?`,
  whenTrue: `${image} shows a red disc`,
  whenFalse: `${image} shows no red disc`,
});
const SHAPE_CHOICE: DecisionQuestion = {
  type: "choice",
  instructions: "Which shape does the image show?",
  options: { disc: "a filled circle", square: "a filled square", triangle: "a filled triangle" },
};
const COVER_SCORE: DecisionQuestion = {
  type: "score",
  instructions: "How much of the image does the coloured shape cover?",
  levels: [
    "none of it: the image is blank",
    "a speck: under a tenth of the image",
    "a fair part: about a quarter to a third of the image",
    "most of it: over half the image",
    "all of it: the shape fills the image edge to edge",
  ],
};

interface Asked {
  /** What was sent and asked, so the answer can be checked. */
  what: string;
  images: number;
  side: number;
  ok: boolean;
  /** The answer as the product records it (`record.decision`): label, value, probabilities. */
  label?: string;
  value?: number;
  probabilities?: Record<string, number>;
  confidence?: number;
  requestId?: string;
  costUsd?: number;
  costSource?: string;
  latencyMs?: number;
  /** The provider's reason for a refused call, with its HTTP status and code when given. */
  refused?: { message: string; status?: number; code?: string };
}

async function ask(
  caller: Caller,
  what: string,
  images: LoadedReference[],
  question: DecisionQuestion,
): Promise<Asked> {
  const base = { what, images: images.length, side: images[0]?.path ? sideOf(images[0]) : 0 };
  const started = performance.now();
  try {
    const { record } = await caller.decide(
      OPERATION,
      "Images drawn for a probe; judge only what each shows.",
      images,
      question,
    );
    const d = record.decision!;
    const asked: Asked = {
      ...base,
      ok: true,
      label: d.label,
      ...(d.value !== undefined && { value: d.value }),
      ...(d.probabilities !== undefined && { probabilities: d.probabilities }),
      ...(d.confidence !== undefined && { confidence: d.confidence }),
      requestId: record.requestId,
      costUsd: record.costUsd,
      costSource: record.costSource,
      latencyMs: Math.round(performance.now() - started),
    };
    console.log(`${what}: ${d.label} ${d.value?.toFixed(3) ?? ""} $${record.costUsd.toFixed(6)}`);
    return asked;
  } catch (error) {
    const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
    const facts = failureFacts(cause);
    const message = error instanceof Error ? error.message : String(error);
    console.log(`${what}: refused: ${message}`);
    return {
      ...base,
      ok: false,
      refused: {
        message,
        ...(facts.status !== undefined && { status: facts.status }),
        ...(facts.code !== undefined && { code: facts.code }),
      },
    };
  }
}

const sideOf = (r: LoadedReference) => Number(/-(\d+)\.png$/.exec(r.path)?.[1] ?? 0);

/** N images, all squares but the last, which is `last`. */
const strip = (n: number, last: Shape) =>
  Array.from({ length: n }, (_, i) =>
    drawn(i === n - 1 ? last : "square", 512, `image ${i + 1} of ${n}`),
  );

async function probe(caller: Caller) {
  const disc = drawn("disc", 512, "probe");
  const square = drawn("square", 512, "probe");
  const questions = [
    await ask(caller, "boolean: red disc? on the disc", [disc], DISC_QUESTION("the image")),
    await ask(caller, "boolean: red disc? on the square", [square], DISC_QUESTION("the image")),
    await ask(caller, "choice: which shape? on the disc", [disc], SHAPE_CHOICE),
    await ask(caller, "score: how much covered? on the disc", [disc], COVER_SCORE),
  ];
  const read = {
    boolean:
      questions[0]!.ok &&
      questions[1]!.ok &&
      (questions[0]!.value ?? 0) > 0.5 &&
      (questions[1]!.value ?? 1) < 0.5,
    choice: questions[2]!.ok && questions[2]!.label === "disc",
    // The disc covers about 28% of the image: level 2 is the right one.
    score: questions[3]!.ok && Math.round((questions[3]!.value ?? 0) * 4) === 2,
  };

  // Images per call: climb until refused, then halve the gap to the largest count taken.
  const counts: Array<{ n: number; disc: Asked; square: Asked; sawLast: boolean }> = [];
  const tryCount = async (n: number) => {
    const q = DISC_QUESTION(`image ${n} (the last image)`);
    const withDisc = await ask(caller, `${n} images, the last a disc`, strip(n, "disc"), q);
    const withSquare = withDisc.ok
      ? await ask(caller, `${n} images, the last a square`, strip(n, "square"), q)
      : withDisc;
    const sawLast = withDisc.ok && withSquare.ok && (withDisc.value ?? 0) > (withSquare.value ?? 1);
    counts.push({ n, disc: withDisc, square: withSquare, sawLast });
    return withDisc.ok;
  };
  let taken = 0;
  let refusedAt: number | undefined;
  for (const n of IMAGE_COUNTS) {
    if (await tryCount(n)) taken = n;
    else {
      refusedAt = n;
      break;
    }
  }
  while (refusedAt !== undefined && refusedAt - taken > 1) {
    const mid = Math.floor((taken + refusedAt) / 2);
    if (await tryCount(mid)) taken = mid;
    else refusedAt = mid;
  }

  const sides = [];
  for (const side of SIDES)
    sides.push(
      await ask(
        caller,
        `one ${side} px disc`,
        [drawn("disc", side, "probe")],
        DISC_QUESTION("the image"),
      ),
    );
  return {
    questions,
    read,
    images: {
      tried: counts.sort((a, b) => a.n - b.n),
      mostTaken: taken,
      ...(refusedAt !== undefined && { refusedAt }),
      allSeen: counts.filter((c) => c.disc.ok).every((c) => c.sawLast),
    },
    sides: {
      tried: sides,
      refused: sides.filter((s) => !s.ok).map((s) => s.side),
      wrong: sides.filter((s) => s.ok && (s.value ?? 0) <= 0.5).map((s) => s.side),
    },
  };
}

type Probe = Awaited<ReturnType<typeof probe>>;
interface Saved {
  models: Record<string, Probe & { measuredAt: string; spendUsd: number }>;
}

function readme(saved: Saved): string {
  const yes = (b: boolean) => (b ? "yes" : "no");
  const usd = (v: number) => v.toFixed(4);
  const rows = Object.entries(saved.models).sort(([a], [b]) => a.localeCompare(b));
  const lines = [
    "# Decision models: what one call takes",
    "",
    "`scripts/decision-model-probe.ts` asks each model typed questions about images drawn in code (a red disc or a blue square on white), so every answer can be checked. It writes `results.json`; this file is generated from it. A model counts as reading a question type when its answer names the shape drawn: the Boolean is over 0.5 on the disc and under 0.5 on the square, the Choice picks the disc, the Score puts the disc's cover (about 28%) at level 2 of 5.",
    "",
    "Images per call: N images, all squares but the last; the model saw image N when a disc there gets a higher probability than a square. The count climbs 1, 8, 9, 16, 32, 64 until a call is refused, then halves the gap. Small images: one disc at each side, sent as drawn.",
    "",
    "| model | Boolean | Choice | Score | most images taken | refused at | saw image N at every count | sides refused (px) | sides answered wrong (px) | spend (USD) | measured (UTC) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      ([m, p]) =>
        `| \`${m}\` | ${yes(p.read.boolean)} | ${yes(p.read.choice)} | ${yes(p.read.score)} | ${p.images.mostTaken} | ${p.images.refusedAt ?? "none up to 64"} | ${yes(p.images.allSeen)} | ${p.sides.refused.join(", ") || "none"} | ${p.sides.wrong.join(", ") || "none"} | ${usd(p.spendUsd)} | ${p.measuredAt.slice(0, 10)} |`,
    ),
    "",
    "## Each call",
    "",
    ...rows.flatMap(([m, p]) => [
      `### \`${m}\``,
      "",
      "| asked | images | answer | value | confidence | cost (USD) | ms | refused |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...[...p.questions, ...p.images.tried.flatMap((c) => [c.disc, c.square]), ...p.sides.tried]
        .filter((a, i, all) => all.indexOf(a) === i)
        .map(
          (a) =>
            `| ${a.what} | ${a.images} | ${a.label ?? "-"} | ${a.value?.toFixed(3) ?? "-"} | ${a.confidence?.toFixed(2) ?? "-"} | ${a.costUsd?.toFixed(6) ?? "-"} | ${a.latencyMs ?? "-"} | ${a.refused ? `${a.refused.status ?? ""} ${a.refused.message}`.trim() : "-"} |`,
        ),
      "",
    ]),
  ];
  return lines.join("\n");
}

function modelsOf(args: string[]): string[] {
  const models = args.flatMap((a, i) => (a === "--model" && args[i + 1] ? [args[i + 1]!] : []));
  if (models.length === 0) {
    console.error(
      "usage: node scripts/decision-model-probe.ts --model <id> [--model <id> ...] [--dry]",
    );
    process.exit(2);
  }
  return [...new Set(models)];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const models = args.includes("--tables") ? [] : modelsOf(args);
  const saved: Saved = existsSync(RESULTS)
    ? (JSON.parse(await readFile(RESULTS, "utf8")) as Saved)
    : { models: {} };
  if (args.includes("--tables")) {
    await writeFile(README, readme(saved));
    return;
  }
  if (args.includes("--dry")) {
    const most = IMAGE_COUNTS.length * 2 + 6 + 4 + SIDES.length;
    for (const m of models)
      console.log(
        `would probe ${m}: at most ${most} calls at a $${ESTIMATE_USD} ceiling each (cap $${CAP_USD}); no call made`,
      );
    return;
  }
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  const rb = realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: 1.5 },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
  const gateway = rb.provider("vercel-ai-gateway");
  for (const model of models) {
    const provider = defaultRoutes.identity.provider;
    const routes: Routes = {
      ...defaultRoutes,
      [OPERATION]: {
        ...(provider !== undefined && { provider }),
        model,
        estimatedCostUsd: ESTIMATE_USD,
      },
    };
    const { caller } = rb.caller(gateway, CAP_USD, `decision probe ${model}`, routes);
    const p = await rb.cleared(`decision probe ${model}`, () => probe(caller));
    saved.models[model] = {
      ...p,
      measuredAt: new Date().toISOString(),
      spendUsd: caller.records.reduce((s, r) => s + r.costUsd, 0),
    };
    await mkdir(OUT, { recursive: true });
    await writeFile(RESULTS, `${JSON.stringify(saved, null, 2)}\n`);
    await writeFile(README, readme(saved));
    console.log(
      `${model}: read ${JSON.stringify(p.read)}, most images ${p.images.mostTaken}${p.images.refusedAt ? `, refused at ${p.images.refusedAt}` : ""}, sides refused ${p.sides.refused.join(",") || "none"}`,
    );
  }
}

await main();
