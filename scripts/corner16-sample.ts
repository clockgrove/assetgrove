/**
 * The live sample of composed terrain sets (#798, after #787): a `tiles:terrain` set is two
 * generated seamless textures composed into the corner-16 cells, so its cells should be where the
 * table puts them by construction. This measures that on real textures.
 *
 * `node --conditions=assetgrove-source scripts/corner16-sample.ts run <count> <out-dir>` asks the
 * shipped `tiles:terrain` kind for `count` candidates of each neutral terrain pair (`PAIRS`) on the
 * painted (default) profile at 16 px tiles, through the `image` role's default route, each call
 * reserved against the real checks' ledger (test/real/budget.ts). It writes each sheet and its two
 * textures to `<out-dir>`, never into the repository, and judges them. `judge <out-dir>` judges what
 * a run wrote again: free, except the advisory `tiles:seam-quality`, one `decisions` call per sheet,
 * which `judge` makes only with `--seams`.
 *
 * Per sheet: the cells whose four corners match their table entry (`readCorners`), the kind's exact
 * checks on the painted sheet, `tiles:class-uniformity` on the same two textures composed under a
 * pixel-art palette profile (the rule it applies under), `tiles:seam-quality`, and the cost of its
 * calls from their records, with where each cost came from (`provider`, the vendor's record, or
 * `estimate`). The record is this script and the counts in docs/decisions.md.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). `ASSETGROVE_REAL_LEDGER` overrides the ledger directory.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultRoutes } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import type { AssetKind, ExtensionContext } from "../src/extension/api.ts";
import type { Caller } from "../src/calls.ts";
import { decodeImage } from "../src/image/raster.ts";
import { extensionContext, sampleBible, sampleProfile } from "../src/testing/index.ts";
import { realBudget } from "../test/real/budget.ts";

const TILE = 16;
/** Measured upper bound of one 1024x1024 image call on the `image` role's default route. */
const IMAGE_ESTIMATE_USD = 0.08;
const DECISION_ESTIMATE_USD = 0.02;
/** Neutral terrain pairs, lower then upper. */
const PAIRS: Array<[string, string]> = [
  ["dirt", "grass"],
  ["water", "sand"],
  ["stone", "snow"],
];

type Pixels = { width: number; height: number; data: Uint8Array };
/**
 * The pack imports core by its package name, which only the pack resolves (run with
 * `--conditions=assetgrove-source`), so it is loaded by a path core's type check does not follow.
 */
const PACK_KIND: string = "../packages/assetgrove-tiles/src/kind.ts";
const PACK_CORNERS: string = "../packages/assetgrove-tiles/src/corner16.ts";
const PACK_COMPOSE: string = "../packages/assetgrove-tiles/src/compose.ts";
const { tilesTerrainKind } = (await import(PACK_KIND)) as {
  tilesTerrainKind: (context: ExtensionContext) => AssetKind;
};
const { readCorners, corner16Grid } = (await import(PACK_CORNERS)) as {
  readCorners: (image: Pixels, grid: unknown) => Array<{ address: string; matches: boolean }>;
  corner16Grid: (tileSize: number) => unknown;
};
const { composeSheet } = (await import(PACK_COMPOSE)) as {
  composeSheet: (
    lower: Pixels,
    upper: Pixels,
    composition: { layout: string; transition: string; seed: number },
  ) => Pixels;
};

const context = extensionContext("tiles");
const kind = tilesTerrainKind(context);
const bible = sampleBible();
const profile = sampleProfile({ kinds: { "tiles:terrain": { tileSize: TILE } } });
/** The pixel-art profile class uniformity is judged under: a palette, binary alpha, crisp edges. */
const paletteProfile = sampleProfile({
  style: { color: { rule: "palette" }, alpha: { mode: "binary" }, edges: "crisp" },
  kinds: { "tiles:terrain": { tileSize: TILE } },
});
const specOf = ([lower, upper]: [string, string]) => ({
  kind: "tiles:terrain",
  assetId: `${upper}-${lower}`,
  fields: { terrains: { lower, upper } },
});

function budgetFor() {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  return realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: 8 },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
}

const routes: Routes = {
  ...defaultRoutes,
  "tiles:texture": { ...defaultRoutes["still"]!, estimatedCostUsd: IMAGE_ESTIMATE_USD },
  "tiles:seams": { ...defaultRoutes["identity"]!, estimatedCostUsd: DECISION_ESTIMATE_USD },
};

const slug = ([lower, upper]: [string, string]) => `${upper}-${lower}`;

async function run(count: number, out: string): Promise<void> {
  await mkdir(out, { recursive: true });
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const forecast = PAIRS.length * count * (2 * IMAGE_ESTIMATE_USD + DECISION_ESTIMATE_USD);
  const { caller } = rb.caller(gateway, forecast, "#798 composed terrain", routes);
  for (const pair of PAIRS)
    for (let index = 0; index < count; index++) {
      const name = `${slug(pair)}-c${index + 1}`;
      if (existsSync(join(out, `${name}.png`))) continue;
      const from = caller.records.length;
      const generated = await rb.cleared("#798 composed terrain", () =>
        kind.generate({
          spec: specOf(pair),
          specDir: out,
          bible,
          bibleDir: out,
          profile,
          call: caller,
          index,
          seed: index,
        }),
      );
      await writeFile(join(out, `${name}.png`), generated.output.bytes);
      for (const artifact of generated.artifacts ?? [])
        await writeFile(join(out, `${name}.${artifact.name}`), artifact.bytes);
      await writeFile(
        join(out, `${name}.calls.json`),
        JSON.stringify(caller.records.slice(from), null, 2),
      );
    }
  console.log(
    `model ${routes["tiles:texture"]!.model}; budget left $${rb.budgetLeftUsd().toFixed(4)}`,
  );
  await judge(out, caller, rb);
}

async function judge(
  out: string,
  caller?: Caller,
  rb?: ReturnType<typeof budgetFor>,
): Promise<void> {
  const files = (await readdir(out)).filter((f) => /-c\d+\.png$/u.test(f)).sort();
  for (const pair of PAIRS) {
    const spec = specOf(pair);
    let pairCost = 0;
    const sources = new Set<string>();
    for (const file of files.filter((f) => f.startsWith(`${slug(pair)}-c`))) {
      const name = file.slice(0, -".png".length);
      const bytes = new Uint8Array(await readFile(join(out, file)));
      const output = { mediaType: "image/png", extension: "png", bytes, fields: {} };
      const failing: string[] = [];
      for (const check of kind.checks ?? []) {
        if (check.mode !== "exact") continue;
        const reasons = await check.run!({ spec, profile, bible, output }, undefined as never);
        if (reasons.some((r) => !r.passed)) failing.push(check.name);
      }
      const cells = readCorners(decodeImage(bytes), corner16Grid(TILE));
      const right = cells.filter((c) => c.matches).length;
      // The same textures under the pixel-art palette profile, where class uniformity applies.
      const [lower, upper] = await Promise.all(
        ["lower", "upper"].map(async (t) =>
          decodeImage(new Uint8Array(await readFile(join(out, `${name}.${t}.png`)))),
        ),
      );
      const style = context.raster.resolveStyle(paletteProfile.style, bible.palette);
      const pixelArt = context.raster.applyStyle(
        composeSheet(lower!, upper!, { layout: "corner-16", transition: "hard", seed: 0 }),
        style,
      );
      const classes = kind.checks!.find((c) => c.name === "tiles:class-uniformity")!;
      const classReasons = await classes.run!(
        {
          spec,
          profile: paletteProfile,
          bible,
          output: { ...output, bytes: context.raster.encodePng(pixelArt) },
        },
        undefined as never,
      );
      let seams = "not judged";
      if (caller !== undefined && rb !== undefined) {
        const check = kind.checks!.find((c) => c.name === "tiles:seam-quality")!;
        const reasons = await rb.cleared("#798 seams", async () =>
          check.run!({ spec, profile, bible, output }, caller as never),
        );
        seams = reasons[0]?.passed === true ? "continuous" : "a visible break";
      }
      const calls = existsSync(join(out, `${name}.calls.json`))
        ? (JSON.parse(await readFile(join(out, `${name}.calls.json`), "utf8")) as Array<{
            costUsd: number;
            costSource: string;
          }>)
        : [];
      const cost = calls.reduce((sum, c) => sum + c.costUsd, 0);
      for (const c of calls) sources.add(c.costSource);
      pairCost += cost;
      console.log(
        `${name}: ${right} of 16 cells right; ${
          failing.length === 0 ? "passes every exact check" : `fails ${failing.join(", ")}`
        }; class uniformity under a palette: ${
          classReasons.every((r) => r.passed) ? "passes" : `${classReasons.length} strips off`
        }; seam-quality: ${seams}; texture calls $${cost.toFixed(4)} (${calls
          .map((c) => c.costSource)
          .join(", ")})`,
      );
    }
    console.log(`${slug(pair)}: $${pairCost.toFixed(4)} (${[...sources].join(", ")})`);
  }
  if (caller !== undefined) {
    const seamCalls = caller.records.filter((r) => r.operation === "tiles:seams");
    console.log(
      `seam-quality calls: ${seamCalls.length}, $${seamCalls
        .reduce((s, r) => s + r.costUsd, 0)
        .toFixed(4)} (${[...new Set(seamCalls.map((r) => r.costSource))].join(", ")})`,
    );
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === "run" && args.length === 2) await run(Number(args[0]), args[1]!);
else if (
  command === "judge" &&
  (args.length === 1 || (args.length === 2 && args[1] === "--seams"))
) {
  if (args[1] === "--seams") {
    const rb = budgetFor();
    const forecast = PAIRS.length * 2 * DECISION_ESTIMATE_USD;
    const { caller } = rb.caller(rb.provider("vercel-ai-gateway"), forecast, "#798 seams", routes);
    await judge(args[0]!, caller, rb);
  } else await judge(args[0]!);
} else {
  console.error("usage: corner16-sample.ts run <count> <out-dir> | judge <out-dir> [--seams]");
  process.exitCode = 2;
}
