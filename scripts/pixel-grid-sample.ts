/**
 * The live sample behind `regrid` (#823, measured in docs/decisions.md): how many generated pixel
 * art candidates pass the `pixel-grid` check before and after the grid is recovered. Each image is
 * paid through the product's spend controls (test/real/budget.ts).
 *
 * `node scripts/pixel-grid-sample.ts generate <out> [count]` makes up to `count` (default 5, one
 * run's cap) still candidates on the default `still` route, one per neutral subject below not yet
 * in `<out>`, and writes `<out>/<subject>.png`. Run it again for more.
 *
 * `node scripts/pixel-grid-sample.ts measure <out> [frame]` runs `stage`'s post-process under
 * `style.rendering: "pixel"` on every image in `<out>`, at a square frame of `frame` px (default
 * 64), without and with `regrid`, and prints one line per image (file sha256, the grid found or
 * why none was, both verdicts) and the pass rate both ways.
 *
 * Needs AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 * `ASSETGROVE_REAL_LEDGER` overrides the ledger directory.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeImage } from "../src/image/raster.ts";
import { pixelGridReason, STAGE_BACKGROUND_TOLERANCE, styleFrames } from "../src/postprocess.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes } from "../src/routes.ts";
import { resolveStyle } from "../src/style.ts";
import { realBudget } from "../test/real/budget.ts";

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

const IMAGE_ESTIMATE_USD = defaultRoutes.still.estimatedCostUsd;

const fileOf = (subject: string) => `${subject.replace(/^an? /, "").replace(/\W+/g, "-")}.png`;

const promptOf = (subject: string) =>
  `Pixel art game sprite of ${subject}, about 48 pixels tall, drawn on a visible pixel grid with a ` +
  "limited palette and a dark outline, centred on a plain flat white background, the whole " +
  "subject in view, no text, no shadow on the ground.";

async function generate(out: string, count: number): Promise<void> {
  await mkdir(out, { recursive: true });
  const missing = SUBJECTS.filter((s) => !existsSync(join(out, fileOf(s)))).slice(0, count);
  console.log(`${missing.length} candidate(s) to generate`);
  if (missing.length === 0) return;
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  const rb = realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: 8 },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
  const gateway = rb.provider("vercel-ai-gateway");
  const { caller } = rb.caller(gateway, missing.length * IMAGE_ESTIMATE_USD, "pixel grid sample");
  for (const subject of missing) {
    const image = await rb.cleared("pixel grid sample", () =>
      caller.image("still", promptOf(subject), []),
    );
    await writeFile(join(out, fileOf(subject)), image.bytes);
    console.log(`generated ${fileOf(subject)}`);
  }
  console.log(`budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

async function measure(out: string, side: number): Promise<void> {
  const FRAME = { width: side, height: side };
  const style = resolveStyle({ rendering: "pixel" });
  const anchor = { x: FRAME.width / 2, y: FRAME.height - 1 };
  const files = (await readdir(out)).filter((f) => f.endsWith(".png")).sort();
  let before = 0;
  let after = 0;
  for (const file of files) {
    const bytes = new Uint8Array(await readFile(join(out, file)));
    const raster = decodeImage(bytes);
    const run = (recover: boolean) =>
      styleFrames([raster], {
        frame: FRAME,
        anchor,
        style,
        backgroundTolerance: STAGE_BACKGROUND_TOLERANCE,
        pixel: { recover },
      });
    const without = run(false);
    const withGrid = run(true);
    const b = without?.grid ? pixelGridReason(without.grid) : undefined;
    const a = withGrid?.grid ? pixelGridReason(withGrid.grid) : undefined;
    if (b?.passed) before++;
    if (a?.passed) after++;
    const found = withGrid?.grid?.frames[0];
    console.log(
      JSON.stringify({
        file,
        sha256: sha256(bytes),
        size: `${raster.width}x${raster.height}`,
        grid: found?.grid ?? found?.reason ?? "no subject",
        before: b?.passed ?? false,
        after: a?.passed ?? false,
        ...(a && !a.passed && { why: a.reason }),
      }),
    );
  }
  console.log(
    `pixel-grid pass rate: before ${before}/${files.length}, after ${after}/${files.length}`,
  );
}

const [command, out, count] = process.argv.slice(2);
if (command === "generate" && out) await generate(out, Number(count ?? 5));
else if (command === "measure" && out) await measure(out, Number(count ?? 64));
else {
  console.error("usage: pixel-grid-sample.ts generate <out> [count] | measure <out> [frame]");
  process.exitCode = 2;
}
