/**
 * The live sample behind `regrid` (#823, measured in docs/decisions.md): how many generated pixel
 * art candidates pass the `pixel-grid` check before and after the grid is recovered. Each image is
 * paid through the product's spend controls (test/real/budget.ts).
 *
 * `node scripts/pixel-grid-sample.ts generate <out> [count]` makes up to `count` (default 5, one
 * run's cap) still candidates on the `still` route, one per neutral subject below not yet in
 * `<out>`, and writes `<out>/<subject>.png`. Run it again for more.
 *
 * `node scripts/pixel-grid-sample.ts edit <from> <out> [count]` edits up to `count` (default 5) of
 * the stills in `<from>` not yet in `<out>` on the `edit` route, each turned to face the left in
 * the same pixel style, and writes `<out>/<subject>.png`. Both arms edit the same `<from>`.
 *
 * `--model <id>` (#864) makes `generate` and `edit` sample on that model instead of the route's
 * default (scripts/sample-model.ts); give each arm its own `<out>`. Each call's model, cost and
 * wall-clock time are kept in `<out>/calls.json`.
 *
 * `node scripts/pixel-grid-sample.ts measure <out> [frame]` runs `stage`'s post-process under
 * `style.rendering: "pixel"` on every image in `<out>`, at a square frame of `frame` px (default
 * 64), without and with `regrid`, and prints one line per image (its model, cost and time, file
 * sha256, the grid found or why none was, both verdicts, and whether the art missed the frame's
 * size) and the pass rate of `pixel-grid` and `pixel-fit` together both ways per model, the size
 * misses after `regrid` (#872), and the cost per passing candidate.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 * `ASSETGROVE_REAL_LEDGER` overrides the ledger directory.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeImage } from "../src/image/raster.ts";
import {
  pixelFitReason,
  pixelGridReason,
  STAGE_BACKGROUND_TOLERANCE,
  styleFrames,
} from "../src/postprocess.ts";
import type { PixelGridOutcome } from "../src/postprocess.ts";
import { loadReference, sha256 } from "../src/request.ts";
import type { Routes } from "../src/routes.ts";
import { resolveStyle } from "../src/style.ts";
import type { LoadedReference } from "../src/types.ts";
import { realBudget } from "../test/real/budget.ts";
import { armRoutes, takeModel } from "./sample-model.ts";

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

const fileOf = (subject: string) => `${subject.replace(/^an? /, "").replace(/\W+/g, "-")}.png`;

const promptOf = (subject: string) =>
  `Pixel art game sprite of ${subject}, about 48 pixels tall, drawn on a visible pixel grid with a ` +
  "limited palette and a dark outline, centred on a plain flat white background, the whole " +
  "subject in view, no text, no shadow on the ground.";

const EDIT_PROMPT =
  "Redraw this pixel art game sprite turned to face the viewer's left: the same subject, palette, " +
  "dark outline, size and visible pixel grid, centred on the same plain flat white background, the " +
  "whole subject in view, no text, no shadow on the ground.";

/** One call's record in `<out>/calls.json`, by file. */
interface Call {
  model: string;
  operation: string;
  costUsd: number;
  ms: number;
  requestId: string;
}

const CALLS = "calls.json";

async function readCalls(out: string): Promise<Record<string, Call>> {
  return existsSync(join(out, CALLS)) ? JSON.parse(await readFile(join(out, CALLS), "utf8")) : {};
}

/** Makes each of `files` with one `operation` call on `routes`, recording each call. */
async function sample(
  out: string,
  files: Array<{ file: string; prompt: string; references: LoadedReference[] }>,
  operation: "still" | "edit",
  routes: Routes,
): Promise<void> {
  await mkdir(out, { recursive: true });
  console.log(`${files.length} candidate(s) to make on ${routes[operation]!.model}`);
  if (files.length === 0) return;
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
  const forecast = files.length * routes[operation]!.estimatedCostUsd;
  const { caller } = rb.caller(gateway, forecast, "pixel grid sample", routes);
  const calls = await readCalls(out);
  for (const { file, prompt, references } of files) {
    const started = performance.now();
    const image = await rb.cleared("pixel grid sample", () =>
      caller.image(operation, prompt, references),
    );
    const ms = Math.round(performance.now() - started);
    const record = caller.records.at(-1)!;
    await writeFile(join(out, file), image.bytes);
    const { model, costUsd, requestId } = record;
    calls[file] = { model, operation, costUsd, ms, requestId };
    await writeFile(join(out, CALLS), `${JSON.stringify(calls, null, 2)}\n`);
    console.log(`made ${file} on ${model}: $${costUsd.toFixed(4)}, ${ms} ms`);
  }
  console.log(`budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

async function generate(out: string, count: number, model: string | undefined): Promise<void> {
  const missing = SUBJECTS.filter((s) => !existsSync(join(out, fileOf(s)))).slice(0, count);
  const files = missing.map((s) => ({ file: fileOf(s), prompt: promptOf(s), references: [] }));
  await sample(out, files, "still", armRoutes(model, ["still"]));
}

async function edit(from: string, out: string, count: number, model: string | undefined) {
  const sources = (await readdir(from)).filter((f) => f.endsWith(".png")).sort();
  const missing = sources.filter((f) => !existsSync(join(out, f))).slice(0, count);
  const files = await Promise.all(
    missing.map(async (file) => ({
      file,
      prompt: EDIT_PROMPT,
      references: [await loadReference(file, "the sprite to redraw", from)],
    })),
  );
  await sample(out, files, "edit", armRoutes(model, ["edit"]));
}

async function measure(out: string, side: number): Promise<void> {
  const FRAME = { width: side, height: side };
  const style = resolveStyle({ rendering: "pixel" });
  const anchor = { x: FRAME.width / 2, y: FRAME.height - 1 };
  const files = (await readdir(out)).filter((f) => f.endsWith(".png")).sort();
  const calls = await readCalls(out);
  const arms = new Map<
    string,
    { n: number; before: number; after: number; sizeMisses: number; costUsd: number }
  >();
  const verdict = (o: PixelGridOutcome | undefined) =>
    o && { grid: pixelGridReason(o), fit: pixelFitReason(o) };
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
    const b = verdict(without?.grid);
    const a = verdict(withGrid?.grid);
    const passed = (v: typeof a) => v !== undefined && v.grid.passed && v.fit.passed;
    const call = calls[file];
    const model = call?.model ?? "unrecorded";
    const arm = arms.get(model) ?? { n: 0, before: 0, after: 0, sizeMisses: 0, costUsd: 0 };
    arms.set(model, arm);
    arm.n++;
    arm.costUsd += call?.costUsd ?? 0;
    if (passed(b)) arm.before++;
    if (passed(a)) arm.after++;
    if (a && !a.fit.passed) arm.sizeMisses++;
    const found = withGrid?.grid?.frames[0];
    console.log(
      JSON.stringify({
        file,
        model,
        ...(call && { operation: call.operation, costUsd: call.costUsd, ms: call.ms }),
        sha256: sha256(bytes),
        size: `${raster.width}x${raster.height}`,
        grid: found?.grid ?? found?.reason ?? "no subject",
        before: passed(b),
        after: passed(a),
        sizeMiss: a !== undefined && !a.fit.passed,
        ...(a &&
          !passed(a) && {
            why: [a.grid, a.fit]
              .filter((r) => !r.passed)
              .map((r) => r.reason)
              .join("; "),
          }),
      }),
    );
  }
  for (const [model, arm] of arms) {
    const perPass = arm.after > 0 ? `$${(arm.costUsd / arm.after).toFixed(4)}` : "none";
    console.log(
      `${model}: pixel-grid and pixel-fit pass rate before ${arm.before}/${arm.n}, after ${arm.after}/${arm.n} ` +
        `(${arm.sizeMisses} size misses after); ` +
        `$${arm.costUsd.toFixed(4)} spent, ${perPass} per passing candidate`,
    );
  }
}

const { model, args } = takeModel(process.argv.slice(2));
const [command, out, a, b] = args;
if (command === "generate" && out) await generate(out, Number(a ?? 5), model);
else if (command === "edit" && out && a) await edit(out, a, Number(b ?? 5), model);
else if (command === "measure" && out) await measure(out, Number(a ?? 64));
else {
  console.error(
    "usage: pixel-grid-sample.ts generate <out> [count] | edit <from> <out> [count] | measure <out> [frame] [--model <id>]",
  );
  process.exitCode = 2;
}
