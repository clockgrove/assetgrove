/**
 * The live sample behind `tiles:corners` (#787): how many of a generated corner-16 sheet's cells
 * are where the table puts them.
 *
 * `node --conditions=assetgrove-source scripts/corner16-sample.ts run <count> <out-dir>` asks the
 * shipped `tiles:terrain` kind for `count` candidates of a grass-over-dirt set on the painted
 * (default) profile at 16 px tiles, through the `image` role's default route, each call reserved
 * against the real checks' ledger (test/real/budget.ts). It writes each sheet to `<out-dir>`, never
 * into the repository, and judges it. `judge <out-dir>` judges what a run wrote again, for free.
 *
 * The judgement is the kind's own exact checks, what `stage` filters by, and per sheet the cells
 * whose four corners match their table entry (`readCorners`). The record is this script and the
 * counts in docs/decisions.md.
 *
 * Needs AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). `ASSETGROVE_REAL_LEDGER` overrides the ledger directory.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultRoutes } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import type { AssetKind, ExtensionContext } from "../src/extension/api.ts";
import { decodeImage } from "../src/image/raster.ts";
import { extensionContext, sampleBible, sampleProfile } from "../src/testing/index.ts";
import { realBudget } from "../test/real/budget.ts";

const TILE = 16;
/** Measured upper bound of one 1024x1024 image call on the `image` role's default route. */
const IMAGE_ESTIMATE_USD = 0.08;

/**
 * The pack imports core by its package name, which only the pack resolves (run with
 * `--conditions=assetgrove-source`), so it is loaded by a path core's type check does not follow.
 */
const PACK_KIND: string = "../packages/assetgrove-tiles/src/kind.ts";
const PACK_CORNERS: string = "../packages/assetgrove-tiles/src/corner16.ts";
const { tilesTerrainKind } = (await import(PACK_KIND)) as {
  tilesTerrainKind: (context: ExtensionContext) => AssetKind;
};
const { readCorners, corner16Grid } = (await import(PACK_CORNERS)) as {
  readCorners: (
    image: { width: number; height: number; data: Uint8Array },
    grid: unknown,
  ) => Array<{ address: string; matches: boolean }>;
  corner16Grid: (tileSize: number) => unknown;
};

const kind = tilesTerrainKind(extensionContext("tiles"));
const bible = sampleBible();
const profile = sampleProfile({ kinds: { "tiles:terrain": { tileSize: TILE } } });
const spec = {
  kind: "tiles:terrain",
  assetId: "grass-dirt",
  fields: { terrains: { lower: "dirt", upper: "grass" } },
};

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

async function run(count: number, out: string): Promise<void> {
  await mkdir(out, { recursive: true });
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const routes: Routes = {
    ...defaultRoutes,
    "tiles:atlas": { ...defaultRoutes["still"]!, estimatedCostUsd: IMAGE_ESTIMATE_USD },
  };
  const { caller } = rb.caller(gateway, count * IMAGE_ESTIMATE_USD, "#787 corner-16", routes);
  for (let index = 0; index < count; index++) {
    const file = join(out, `c${index + 1}.png`);
    if (existsSync(file)) continue;
    const generated = await rb.cleared("#787 corner-16", () =>
      kind.generate({
        spec,
        specDir: out,
        bible,
        bibleDir: out,
        profile,
        call: caller,
        index,
        seed: index,
      }),
    );
    await writeFile(file, generated.output.bytes);
  }
  console.log(
    `model ${routes["tiles:atlas"]!.model}; budget left $${rb.budgetLeftUsd().toFixed(4)}`,
  );
  await judge(out);
}

async function judge(out: string): Promise<void> {
  const files = (await readdir(out)).filter((f) => /^c\d+\.png$/u.test(f)).sort();
  for (const file of files) {
    const bytes = new Uint8Array(await readFile(join(out, file)));
    const output = { mediaType: "image/png", extension: "png", bytes, fields: {} };
    const failing: string[] = [];
    for (const check of kind.checks ?? []) {
      if (check.mode !== "exact") continue;
      const reasons = await check.run!({ spec, profile, bible, output }, undefined as never);
      if (reasons.some((r) => !r.passed)) failing.push(check.name);
    }
    const cells = readCorners(decodeImage(bytes), corner16Grid(TILE));
    const right = cells.filter((c) => c.matches).map((c) => c.address);
    console.log(
      `${file}: ${right.length} of 16 cells right (${right.join(", ") || "none"}); ${
        failing.length === 0 ? "passes every exact check" : `fails ${failing.join(", ")}`
      }`,
    );
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === "run" && args.length === 2) await run(Number(args[0]), args[1]!);
else if (command === "judge" && args.length === 1) await judge(args[0]!);
else {
  console.error("usage: corner16-sample.ts run <count> <out-dir> | judge <out-dir>");
  process.exitCode = 2;
}
