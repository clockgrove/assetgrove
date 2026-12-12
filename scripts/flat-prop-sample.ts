/**
 * The live sample behind `bounds`' shape floor (#654) and the flat-subject input (#658, measured in
 * docs/decisions.md: today's `lock` input stays). Each step is paid
 * through the product's spend controls (test/real/budget.ts): every Tripo call and every facing
 * decision reserves against the real checks' ledger.
 *
 * `node scripts/flat-prop-sample.ts run <subject> <variant> <count> <out>` makes `count` candidates
 * of a subject with one input variant on the `model3d` route (Tripo), asks the product's prop
 * facing decision of each (the `model3d-facing` route, through the gateway), fits each into the
 * subject's bounds with the product's `normalize`, and writes `<out>/<subject>-<variant>-c<n>.glb`,
 * a `.png` of its front, three-quarter and side renders, and one JSON line per candidate in
 * `<out>/results.jsonl`: each fitted extent's share of its bound. `report <out>` prints them.
 *
 * Subjects: `gate` and `sign`, flat (depth under a tenth of the width, #645), whose three-view lock
 * is #638's neutral synthetic sheets in test/fixtures/turnaround-subject (front, three-quarter,
 * back); and `bench`, `cabinet`, `bookshelf`, `armchair`, neutral props that are not flat, sent
 * their committed front reference (bench/prop-facing) with the bounds of the procedural model it
 * was painted from (scripts/prop-facing-set.ts).
 *
 * Variants of a flat subject's input:
 * - `lock`: every lock view, as `prop-3d` sends them today (Tripo's multiview takes front and back);
 * - `front`: the front view alone (`image_to_model`);
 * - `edges`: the lock views plus a left and right view drawn from the bounds, an edge-on strip of
 *   the front figure's height, depth ÷ height as wide, in the figure's median colour.
 *
 * Needs TRIPO_API_KEY and VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway
 * endpoint (a relay). `ASSETGROVE_REAL_LEDGER` overrides the ledger directory.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRaster, decodeImage, encodePng } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { judgePropFacing } from "../src/model3d/facing.ts";
import { parseGlb } from "../src/model3d/glb.ts";
import { MODEL_OPERATION } from "../src/model3d/generator.ts";
import { renderView } from "../src/model3d/render.ts";
import { boundsOf, normalize, posedPrimitives } from "../src/model3d/scene.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes } from "../src/routes.ts";
import type { LoadedReference } from "../src/types.ts";
import { turnaroundCells } from "../src/turnaround.ts";
import type { TurnaroundView } from "../src/turnaround.ts";
import { legOf, realBudget, SHARES } from "../test/real/budget.ts";
import { requireFetched } from "./lfs-fetched.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TRIANGLES = 20000;
const FLAT_VIEWS: TurnaroundView[] = ["front", "three-quarter", "back"];
const FLAT_LAYOUT = { columns: 1, rows: 3, views: FLAT_VIEWS };

type Box = { widthM: number; heightM: number; depthM: number };
interface Subject {
  box: Box;
  description: string;
  sheet?: string;
  front?: string;
}

const SUBJECTS: Record<string, Subject> = {
  gate: {
    box: { widthM: 2.4, heightM: 1.2, depthM: 0.1 },
    description: "a wide white wooden garden gate panel",
    sheet: "test/fixtures/turnaround-subject/garden-gate.png",
  },
  sign: {
    box: { widthM: 1.2, heightM: 0.5, depthM: 0.05 },
    description: "a flat painted wooden shop sign board, wider than tall",
    sheet: "test/fixtures/turnaround-subject/shop-sign.png",
  },
  bench: {
    box: { widthM: 1.46, heightM: 0.99, depthM: 0.45 },
    description: "a park bench",
    front: "bench/prop-facing/bench.png",
  },
  cabinet: {
    box: { widthM: 0.96, heightM: 1.055, depthM: 0.53 },
    description: "a cabinet with two green doors",
    front: "bench/prop-facing/cabinet.png",
  },
  bookshelf: {
    box: { widthM: 0.9, heightM: 1.8, depthM: 0.405 },
    description: "a wooden bookshelf",
    front: "bench/prop-facing/bookshelf.png",
  },
  armchair: {
    box: { widthM: 0.84, heightM: 1.05, depthM: 0.81 },
    description: "a red armchair",
    front: "bench/prop-facing/armchair.png",
  },
};

function reference(view: string, raster: Raster, name: string): LoadedReference & { view: string } {
  const bytes = encodePng(raster);
  return {
    view,
    role: `${name} ${view}`,
    path: `(${name} ${view})`,
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
}

const upscale = (r: Raster, k: number) =>
  resampleTo(r, k, { x: 0, y: 0 }, { width: r.width * k, height: r.height * k }, "antialiased");

/** A left or right view of a flat subject: an edge-on strip of the front figure's height. */
function edgeView(front: Raster, box: Box): Raster {
  const at = (x: number, y: number) => (y * front.width + x) * 4;
  const bg = [0, 1, 2].map((c) => front.data[c]!);
  let [x0, y0, x1, y1] = [front.width, front.height, -1, -1];
  const colours: number[][] = [];
  for (let y = 0; y < front.height; y++) {
    for (let x = 0; x < front.width; x++) {
      const i = at(x, y);
      const d = [0, 1, 2].reduce((s, c) => s + Math.abs(front.data[i + c]! - bg[c]!), 0);
      if (d < 60) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      colours.push([front.data[i]!, front.data[i + 1]!, front.data[i + 2]!]);
    }
  }
  const median = [0, 1, 2].map(
    (c) => colours.map((p) => p[c]!).sort((a, b) => a - b)[colours.length >> 1]!,
  );
  const height = y1 - y0 + 1;
  const width = Math.max(3, Math.round((height * box.depthM) / box.heightM));
  const out = createRaster(front.width, front.height);
  const cx = Math.round(front.width / 2 - width / 2);
  for (let y = 0; y < front.height; y++) {
    for (let x = 0; x < front.width; x++) {
      const i = at(x, y);
      const inside = y >= y0 && y <= y1 && x >= cx && x < cx + width;
      const c = inside ? median : bg;
      out.data[i] = c[0]!;
      out.data[i + 1] = c[1]!;
      out.data[i + 2] = c[2]!;
      out.data[i + 3] = 255;
    }
  }
  return out;
}

async function views(name: string, subject: Subject, variant: string) {
  if (subject.front) requireFetched(subject.front);
  if (subject.front) {
    if (variant !== "front") throw new Error(`${name} has only a front reference`);
    return [
      reference(
        "front",
        decodeImage(new Uint8Array(await readFile(join(ROOT, subject.front)))),
        name,
      ),
    ];
  }
  const sheet = decodeImage(new Uint8Array(await readFile(join(ROOT, subject.sheet!))));
  const cells = turnaroundCells(sheet, FLAT_LAYOUT);
  const lock = FLAT_LAYOUT.views.map((v) => reference(v, upscale(cells[v]!, 3), name));
  if (variant === "lock") return lock;
  if (variant === "front") return lock.slice(0, 1);
  if (variant === "edges") {
    const edge = edgeView(upscale(cells.front!, 3), subject.box);
    return [...lock, reference("left", edge, name), reference("right", edge, name)];
  }
  throw new Error(`unknown variant ${variant}`);
}

function sheetOf(images: Raster[]): Raster {
  const size = images[0]!.width;
  const out = createRaster(size * images.length, size);
  images.forEach((img, k) => {
    for (let y = 0; y < size; y++)
      out.data.set(
        img.data.subarray(y * size * 4, (y + 1) * size * 4),
        (y * size * images.length + k * size) * 4,
      );
  });
  return out;
}

async function run(name: string, variant: string, count: number, out: string): Promise<void> {
  const subject = SUBJECTS[name];
  if (!subject) throw new Error(`unknown subject ${name}`);
  await mkdir(out, { recursive: true });
  const sent = await views(name, subject, variant);
  for (const v of sent)
    await writeFile(join(out, `${name}-${variant}-input-${v.view}.png`), v.bytes);
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  // The leg's own share of the real checks' budget (docs/decisions.md), never an override.
  const share = SHARES[legOf()];
  const rb = realBudget({
    providers: {
      ...(baseURL !== undefined &&
        baseURL !== "" && {
          "vercel-ai-gateway": { limit: { kind: "key-budget", usd: share }, baseURL },
        }),
    },
  });
  const route = defaultRoutes[MODEL_OPERATION]!;
  const tripo = rb.caller(
    rb.provider("tripo"),
    count * route.estimatedCostUsd,
    `#654 ${name} ${variant}`,
  );
  const decide = rb.caller(rb.provider("vercel-ai-gateway"), count * 0.002, `#654 facing ${name}`);
  const prompt = `A static real-time 3D game prop. Subject: ${name}, ${subject.description}. Size: ${subject.box.widthM} m wide, ${subject.box.heightM} m tall and ${subject.box.depthM} m deep. Match the approved reference views exactly.`;
  const front = sent[0]!;
  await Promise.all(
    Array.from({ length: count }, async (_, k) => {
      const id = `${name}-${variant}-c${Date.now().toString(36)}${k + 1}`;
      try {
        const made = await rb.cleared("#654 sample", () =>
          tripo.caller.model3d(MODEL_OPERATION, prompt, sent, undefined, TRIANGLES),
        );
        await writeFile(join(out, `${id}.glb`), made.glb);
        const raw = boundsOf(posedPrimitives(parseGlb(made.glb)))!;
        const rawExtents = [0, 1, 2].map((a) => raw.max[a]! - raw.min[a]!);
        const facing = await rb.cleared("#654 facing", () =>
          judgePropFacing(decide.caller, parseGlb(made.glb), front, 256),
        );
        const sourceForward = facing.facing ?? route.forward ?? "+x";
        const glb = parseGlb(made.glb);
        const b = normalize(glb, { sourceForward, forward: "+z", box: subject.box });
        const size = [b.max[0]! - b.min[0]!, b.max[1]! - b.min[1]!, b.max[2]! - b.min[2]!];
        const bound = [subject.box.widthM, subject.box.heightM, subject.box.depthM];
        const shares = size.map((s, i) => Number((s / bound[i]!).toFixed(4)));
        const framing = boundsOf(posedPrimitives(glb))!;
        const renders = [0, 45, 90].map((yawDeg) =>
          renderView(glb, { sizePx: 256, yawDeg, framing }),
        );
        await writeFile(join(out, `${id}.png`), encodePng(sheetOf(renders)));
        const line = {
          id,
          subject: name,
          variant,
          views: sent.map((v) => v.view),
          facing: facing.choice,
          sourceForward,
          rawExtents: rawExtents.map((e) => Number(e.toFixed(4))),
          fitted: size.map((s) => Number(s.toFixed(4))),
          shares,
          minShare: Math.min(...shares),
          glbBytes: made.glb.byteLength,
        };
        await appendFile(join(out, "results.jsonl"), `${JSON.stringify(line)}\n`);
        console.log(JSON.stringify(line));
      } catch (error) {
        console.log(`${id}: failed: ${(error as Error).message}`);
        await appendFile(
          join(out, "results.jsonl"),
          `${JSON.stringify({ id, subject: name, variant, error: (error as Error).message })}\n`,
        );
      }
    }),
  );
  console.log(`budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

async function report(out: string): Promise<void> {
  const lines = (await readFile(join(out, "results.jsonl"), "utf8")).trim().split("\n");
  for (const l of lines) {
    const r = JSON.parse(l);
    console.log(
      r.error
        ? `${r.id}: error ${r.error}`
        : `${r.id}\tfacing ${r.facing}\tshares ${r.shares.join(" / ")}\tmin ${r.minShare}`,
    );
  }
}

const [step, a, b, c, d] = process.argv.slice(2);
if (step === "run" && a && b && c && d) await run(a, b, Number(c), d);
else if (step === "report" && a) await report(a);
else if (step === "inputs" && a && b && c) {
  await mkdir(c, { recursive: true });
  for (const v of await views(a, SUBJECTS[a]!, b))
    await writeFile(join(c, `${a}-${b}-input-${v.view}.png`), v.bytes);
} else {
  console.error(
    "usage: node scripts/flat-prop-sample.ts run <subject> <variant> <count> <out> | report <out>",
  );
  process.exitCode = 2;
}
