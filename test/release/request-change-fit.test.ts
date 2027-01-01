/**
 * `request-change` on a framed still: an edit that comes back at the model's size is fitted
 * back to the frame by the still's own matte, fit and style steps, and a profile with no frame size
 * keeps the edit as it came back.
 */
import { approve, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { test } from "node:test";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import {
  createRaster,
  decodePng,
  encodePng,
  getPixel,
  setPixel,
  stripBounds,
} from "../../src/image/raster.ts";
import { readRun } from "../../src/loop.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import type { TargetProfile } from "../../src/types.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { context, inProject, project, script, walkStrip } from "../fixtures/request-change.ts";

const RASTER = new URL("../../src/image/raster.ts", import.meta.url).href;

/** Answers an edit with the reference enlarged, its cap red, opaque on white or cut out. */
const SCRIPT = `import { readFileSync, writeFileSync } from "node:fs";
const data = JSON.parse(readFileSync(import.meta.filename + ".json", "utf8"));
const { createRaster, decodeImage, encodePng, getPixel, setPixel } = await import(data.raster);
export default {
  paid: true,
  capabilities: ["image", "edit", "vision", "decide", ...(data.mask ? ["mask"] : [])],
  image: (r) => {
    const src = decodeImage(r.references[0].bytes);
    const k = data.size / src.width;
    const out = createRaster(data.size, Math.round(src.height * k));
    for (let y = 0; y < out.height; y++)
      for (let x = 0; x < out.width; x++) {
        let p = getPixel(src, Math.floor(x / k), Math.floor(y / k));
        if (p[3] > 0 && y < out.height * 0.4) p = [220, 30, 30, 255];
        if (p[3] === 0 && data.opaque) p = [255, 255, 255, 255];
        setPixel(out, x, y, p);
      }
    if (data.cut) for (let y = 0; y < out.height / 4; y++) setPixel(out, out.width / 2, y, [220,30,30,255]);
    const bytes = encodePng(out);
    writeFileSync(import.meta.filename + ".out.png", bytes);
    return { images: [{ mediaType: "image/png", bytes }] };
  },
  vision: () => ({ text: "ok" }),
  decide: () => ({ answer: { type: "boolean", probability: 0 } }),
  promptPolicy: () => ({ answer: { type: "boolean", probability: 0 } }),
};`;

/** A 128x128 cut-out mushroom: a brown cap over a tan stem on a transparent background. */
function mushroom() {
  const r = createRaster(128, 128);
  for (let y = 20; y < 50; y++)
    for (let x = 24; x < 104; x++) setPixel(r, x, y, [120, 70, 40, 255]);
  for (let y = 50; y < 120; y++)
    for (let x = 52; x < 76; x++) setPixel(r, x, y, [150, 110, 70, 255]);
  return r;
}

/** The library profile with 128x128 frames and crisp binary alpha, or with no frame size at all. */
function profileOf(framed: boolean): TargetProfile {
  const profile = libraryProfile();
  if (!framed) {
    delete profile.frames;
    profile.style = { alpha: { mode: "soft" }, color: { rule: "full" }, edges: "antialiased" };
    return profile;
  }
  profile.frames = { width: 128, height: 128, maxEdge: 1024, durationMs: 250 };
  profile.style = {
    alpha: { mode: "binary", threshold: 128 },
    color: { rule: "full" },
    edges: "crisp",
  };
  return profile;
}

test("pixel alpha change rejects one partial pixel in an unframed picture", async () => {
  const profile = profileOf(false);
  profile.style = { rendering: "pixel" };
  const p = await project({ kind: "still", assetId: "lamp" }, mushroom(), { profile });
  const edited = mushroom();
  setPixel(edited, 24, 20, [120, 70, 40, 100]);
  const { path } = await script(p.dir, {
    mask: false,
    reply: Buffer.from(encodePng(edited)).toString("base64"),
  });
  const outcome = await inProject(p.dir, () =>
    runCommand(
      requestChangeCommand,
      {
        address: p.card,
        region: ["0%,0%,100%,40% : soften the cap"],
        candidates: 1,
        runs: p.runs,
        providerScript: path,
      },
      context(),
    ),
  );
  assert.equal(outcome.error?.code, "qa_found_nothing");
  const run = await readRun(outcome.fields["runDir"] as string);
  const check = run.rejections?.[0]?.reasons.find((r) => r.check === "transparency");
  assert.equal(check?.passed, false);
});

async function edit(framed: boolean, opaque: boolean, mask = false, size = 1024, cut = false) {
  const p = await project({ kind: "still", assetId: "lamp" }, mushroom(), {
    profile: profileOf(framed),
    // A staged still records the frame `frame-count` checks its edits against.
    ...(framed && { parameters: { frame: { width: 128, height: 128 }, frameCount: 1 } }),
  });
  const path = join(p.dir, "edit.mjs");
  await writeFile(`${path}.json`, JSON.stringify({ raster: RASTER, opaque, mask, size, cut }));
  await writeFile(path, SCRIPT);
  approve(path);
  return inProject(p.dir, async () => {
    const outcome = await runCommand(
      requestChangeCommand,
      {
        address: p.card,
        region: ["0%,0%,100%,40% : make the cap red"],
        candidates: 1,
        runs: p.runs,
        providerScript: path,
      },
      context(),
    );
    return { outcome, path };
  });
}

async function change(framed: boolean, opaque: boolean, mask: boolean, size: number) {
  const { outcome, path } = await edit(framed, opaque, mask, size);
  assert.equal(outcome.exitCode, 0, outcome.error?.message);
  const dir = outcome.fields["runDir"] as string;
  const bytes = new Uint8Array(await readFile(join(dir, "c1.png")));
  const returned = new Uint8Array(await readFile(`${path}.out.png`));
  return { run: await readRun(dir), bytes, returned };
}

test("request-change keeps a crash inside edit fitting", async (t) => {
  const read = PNG.sync.read;
  t.mock.method(PNG.sync, "read", (bytes: Buffer) => {
    const png = read(bytes);
    // Fail when the fit starts arithmetic on the returned size, after decoding.
    if (png.width === 1024)
      Object.defineProperty(png, "width", {
        value: {
          valueOf() {
            throw new RangeError();
          },
        },
      });
    return png;
  });
  const { outcome } = await edit(true, false);
  assert.equal(outcome.error?.code, "candidate_error", outcome.error?.message);
  const dir = outcome.fields["runDir"] as string;
  assert.equal((await readRun(dir)).crashes?.[0]?.step, "edit fitting");
  assert.match(await readFile(join(dir, "candidate-1.stack.txt"), "utf8"), /fitEditedStill/);
});

/** The default `edit` route (no route settings), and Flux Kontext Pro selected through `settings.routes`. */
const ROUTES = [
  {
    name: "the default edit route (Nano Banana 3)",
    model: "google/gemini-nano-banana-3",
    routes: {},
  },
  {
    name: "bfl/flux-kontext-pro (settings.routes)",
    model: "bfl/flux-kontext-pro",
    routes: { edit: { provider: "scripted", model: "bfl/flux-kontext-pro" } },
  },
];

// On a route that takes a mask, the fitted cut-out is delivered in place, its own alpha
// inside the region, and the staged bounds are the delivered figure's.
for (const route of ROUTES)
  for (const opaque of [true, false])
    for (const mask of [false, true]) {
      const size = route === ROUTES[0] && opaque && mask ? 1024 : 256;
      test(`a framed still's ${opaque ? "opaque" : "cut-out"} ${size}x${size} ${mask ? "masked " : ""}edit on ${route.name} is fitted to its 128x128 frame, background transparent`, async () => {
        writeSettings({ routes: route.routes });
        const { run, bytes } = await change(true, opaque, mask, size);
        const [candidate] = run.candidates;
        assert.ok(candidate);
        assert.deepEqual(candidate.provenance.models, [route.model]);
        const image = decodePng(bytes);
        assert.deepEqual([image.width, image.height], [128, 128]);
        assert.equal(getPixel(image, 0, 0)[3], 0, "the background is transparent");
        assert.equal(getPixel(image, 64, 100)[3], 255, "the stem is kept");
        const check = (name: string) => candidate.reasons.find((r) => r.check === name);
        assert.equal(check("frame-count")?.passed, true);
        assert.equal(check("transparency")?.passed, true);
        assert.equal(check("fit")?.passed, true);
        const fit = candidate.provenance.parameters["fit"] as Record<string, unknown>;
        assert.deepEqual(fit["from"], { width: size, height: size });
        assert.deepEqual(fit["to"], { width: 128, height: 128 });
        assert.deepEqual(fit["matteBackgrounds"], [opaque ? "#ffffff" : null]);
        assert.ok(candidate.provenance.steps?.some((s) => s.op === "apply-style"));
        assert.equal(candidate.provenance.parameters["mask"] !== undefined, mask);
        const bounds = stripBounds(image, { width: 128, height: 128 }, 1, 128);
        assert.deepEqual(candidate.fields["bounds"], bounds, "the staged bounds are the figure's");
      });
    }

test("a profile with no frame size delivers the edit at the size it came back, byte for byte", async () => {
  const { run, bytes, returned } = await change(false, false, false, 256);
  const [candidate] = run.candidates;
  assert.ok(candidate);
  const expected = embedDigitalSourceType(returned, "image/png", DIGITAL_SOURCE_TYPES.generated);
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  assert.equal(sha(bytes), sha(expected));
  assert.equal(decodePng(bytes).width, 256);
  assert.equal(candidate.provenance.parameters["fit"], undefined);
  assert.ok(!candidate.reasons.some((r) => r.check === "fit"));
});

test("an edit cut off before fitting is filtered", async () => {
  const { outcome } = await edit(true, false, false, 256, true);
  assert.equal(outcome.error?.code, "qa_found_nothing");
  const run = await readRun(outcome.fields["runDir"] as string);
  assert.equal(run.rejections?.[0]?.reasons.find((r) => r.check === "figure-edge")?.passed, false);
});

async function repair(strip = walkStrip(), mask = false, inset = false, asked?: string) {
  const spec = { kind: "sprite-strip", assetId: "walker", animationFamily: "walk" };
  const p = await project(spec, strip);
  const { path } = await script(p.dir, { mask, inset });
  const region = [
    asked ?? (inset ? "0,0,32,32 frame 3 : repair feet" : "0,0,16,16 frame 3 : lift"),
  ];
  const args = { address: p.card, region, candidates: 1, runs: p.runs, providerScript: path };
  return inProject(p.dir, () => runCommand(requestChangeCommand, args, context()));
}

/** A figure on the last row of its 128x128 frame, with a lantern beside it or its right arm out. */
function standing(size: number, beside?: "lantern" | "arm") {
  const r = createRaster(size, size);
  const k = size / 128;
  const box = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0 * k; y < y1 * k; y++)
      for (let x = x0 * k; x < x1 * k; x++) setPixel(r, x, y, [120, 70, 40, 255]);
  };
  box(36, 20, 92, 90);
  box(56, 90, 70, 128);
  if (beside === "lantern") box(100, 70, 114, 128);
  if (beside === "arm") box(92, 72, 128, 80);
  return r;
}

test("an edit answers for its region's edge, or for a side the picture did not meet before", async () => {
  for (const size of [128, 1024])
    for (const mask of [true, false])
      for (const beside of [undefined, "lantern", "arm"] as const) {
        const p = await project(undefined, standing(128), {
          profile: profileOf(true),
          parameters: { frame: { width: 128, height: 128 }, frameCount: 1 },
        });
        const reply = Buffer.from(encodePng(standing(size, beside))).toString("base64");
        const { path } = await script(p.dir, { mask, reply });
        // The feet stand outside the region, which stops at the picture's edge.
        const region = ["75,55,53,73 : change this side"];
        const args = { address: p.card, region, candidates: 1, runs: p.runs, providerScript: path };
        const done = await inProject(p.dir, () =>
          runCommand(requestChangeCommand, args, context()),
        );
        const label = `${beside} ${size} mask ${mask}: ${done.error?.message}`;
        const offered = beside === undefined || (beside === "lantern" && !mask);
        assert.equal(done.exitCode, offered ? 0 : 5, label);
        const run = await readRun(done.fields["runDir"] as string);
        const made = offered ? run.candidates[0] : run.rejections?.[0];
        const edge = made?.reasons.find((r) => r.check === "figure-edge");
        if (mask && offered) assert.equal(edge, undefined, label);
        else if (offered) {
          assert.match(edge?.reason ?? "", /\(bottom\), as the picture/, label);
          assert.ok(done.human?.includes(edge!.reason), label);
        } else
          assert.match(edge?.reason ?? "", beside === "arm" ? /\(right\)/ : /\(bottom\)\. /, label);
      }
});

test("a masked repair of a frame already cut off is offered with a note", async () => {
  const strip = walkStrip();
  for (let x = 64; x < 74; x++) setPixel(strip, x, 5, [60, 90, 140, 255]);
  const done = await repair(strip, true, true, "0,1,32,31 frame 3 : thicken the arm");
  assert.equal(done.exitCode, 0, done.error?.message);
  const [candidate] = (await readRun(done.fields["runDir"] as string)).candidates;
  const edge = candidate?.reasons.find((r) => r.check === "figure-edge");
  assert.equal(edge?.passed, true);
  assert.match(edge.reason, /\(left\), as the picture/);
  assert.ok(done.human?.includes(edge.reason));
});

test("a frame repair touching the edge is rejected before registration", async () => {
  const done = await repair();
  assert.equal(done.error?.code, "qa_found_nothing");
  const run = await readRun(done.fields["runDir"] as string);
  assert.equal(run.rejections?.[0]?.reasons[0]?.check, "figure-edge");
});

test("a strip repair may keep feet on the bottom anchor with or without a mask", async () => {
  const strip = walkStrip();
  strip.data.copyWithin(2 * strip.width * 4, 0);
  for (const mask of [true, false]) {
    const done = await repair(strip, mask, true);
    assert.equal(done.exitCode, 0, done.error?.message);
  }
});
