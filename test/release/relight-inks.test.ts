import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, rm } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { imageGenerators } from "../../src/generators/image.ts";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { loadStyleBible } from "../../src/inputs.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { stage } from "../../src/loop.ts";
import { defaultRoutes as routes } from "../../src/routes.ts";
import type { Reason } from "../../src/types.ts";
import { approveProfile } from "../fixtures/env.ts";
import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { scriptedProvider, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

isolatedCli();

const inks = ["#000000", "#f07800", "#322850", "#f0f0f0"];

function scene(shadow: number, width = 32, height = 32, flat = false) {
  const frame = createRaster(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let rgb = [240, 120, 0];
      if (x < shadow) {
        // Blue is nearer than either endpoint of this orange-black mix.
        rgb = x === 3 && y === 8 ? [210, 105, 0] : [96, 48, 0];
      } else if (shadow && x < 12) rgb = [180, 90, 0];
      else if (shadow && x < 16) rgb = [182, 91, 0];
      else if (shadow && x >= 18 && x < 23) rgb = [240, 216, 192];
      else if (x === 24) rgb = [240, 180, 120];
      else if (x > 24) rgb = [240 - ((x + y) % 2) * 20, 240, 240];
      if (shadow && y >= 16 && x < 16) {
        const noise = Math.round(3 * Math.sin(7 * x + 5 * y));
        if (x < 8) rgb = [180 + 2 * noise, 90 + noise, 0];
        else if (x < 8 + (y - 16) / 2) rgb = [144, 72, 0];
        else rgb = [240, 120, 0];
      }
      if (flat && x < 24) rgb = [156, 90, 40];
      setPixel(frame, x, y, [...rgb, 255]);
    }
  return frame;
}

async function paint(
  t: TestContext,
  shadows: number[],
  colorRule: "palette" | "full" = "palette",
  sigma = 0,
  sample?: "scene" | "remap" | "reject",
) {
  const w = await syntheticWorld();
  if (sigma) w.profile.frames!.maxEdge = 640;
  t.after(() => rm(w.dir, { recursive: true, force: true }));
  if (sample) w.bible.palette = inks;
  w.profile.style = {
    color:
      sample === "remap"
        ? { rule: "palette", palette: ["#200000", "#9c5a28", ...inks.slice(1)] }
        : { rule: "full" },
  };
  approveProfile(w.profile, { targetDir: w.targetDir });
  const path = await syntheticBibleMd(w, (b) => {
    b.colorRule = colorRule;
  });
  const { value: bible } = await loadStyleBible(path);
  const frames = sigma ? { width: 640, height: 360 } : { width: 32, height: 32 };
  let round = 0;
  const provider = scriptedProvider({
    imageCostUsd: 0.01,
    visionCostUsd: 0.005,
    drawFrame: () => {
      const width = shadows[round++]!;
      if (sample)
        return scene(width, frames.width, frames.height, sample === "remap" && round === 1);
      const frame = createRaster(frames.width, frames.height);
      // Independent, reproducible paper samples on each repaint.
      let seed = round;
      function uniform() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (seed + 1) / 2 ** 32;
      }
      const edge = frames.width / 2 + (round === 1 ? 0 : 1);
      for (let y = 0; y < frames.height; y++)
        for (let x = 0; x < frames.width; x++) {
          // Repaint the paper grain and shift the soft boundary by a pixel.
          let rgb = [38, 36, 44];
          if (x < width) rgb = [78, 50, 45];
          else if (width === 0 && x === edge) rgb = [117, 119, 127];
          else if (sigma && x > edge + 1) {
            const grain = Math.round(
              sigma * Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform()),
            );
            rgb = [196 + grain, 201 + grain, 210 + grain];
          } else if (width === 0 && x > edge) rgb = [196 - ((y + round) % 2) * 19, 201, 210];
          // A new ink shadow with antialiased edges.
          else if (width === 0 && round > 1 && x >= 5 && x <= 9)
            rgb = x === 5 || x === 9 ? [90, 92, 101] : [141, 147, 158];
          else if (round > 1 && x === 15) rgb = [95, 100, 112];
          setPixel(frame, x, y, [...rgb, 255]);
        }
      return frame;
    },
  });
  const judge = provider.analyzeImages.bind(provider);
  provider.analyzeImages = async (request) => {
    const result = await judge(request);
    const checks = [
      "identity",
      "perspective",
      "frame-count",
      "light-only",
      "shadow-direction",
      "shadow-contact",
    ].map((check) => ({
      check,
      passed: !(sample === "reject" && round > 1 && check === "light-only"),
      reason: "ok",
    }));
    return {
      ...result,
      text: JSON.stringify({
        checks,
        contents: { missing: [], forbidden: [], copied: [], differences: [] },
      }),
    };
  };
  const { run, runDir } = await stage({
    ...w,
    bible,
    spec: {
      kind: "still",
      assetId: "fern",
      animationFamily: "idle",
      fullFrame: true,
      description: "Sun on the left.",
      frames,
    },
    specDir: w.dir,
    provider,
    providerName: "scripted",
    routes,
    generators: imageGenerators,
    candidates: 1,
  });
  assert.deepEqual(run.errors, []);
  const candidate = run.candidates[0]!;
  const record = candidate.provenance.parameters["relight"] as {
    selected: number;
    steps: { reasons: Reason[]; painted?: string; file: string }[];
  };
  const prompts = provider.calls.filter((c) => c.kind === "image").map((c) => c.request.prompt);
  return {
    candidate,
    read: (file: string) => readFile(join(runDir, file)),
    reviews: provider.calls.filter((c) => c.kind === "vision").map((c) => c.request.images),
    record,
    prompts,
    calls: provider.calls.map((c) => c.kind),
    cost: run.spentUsd,
    bible,
  };
}

test("request names every ink for lighting", async (t) => {
  const { prompts, bible } = await paint(t, [0, 0]);
  assert.ok(
    prompts[1]!.includes("Falloff: step from a lighter ink near the source to a darker ink"),
  );
  assert.ok(!prompts[1]!.includes("brightest near the source"));
  bible.palette.forEach((hex, i) => assert.ok(prompts[1]!.includes(`swatch-${i} ${hex}`)));
});

test("retry receives the new shade fault and can correct it", async (t) => {
  for (const sigma of [0, 10]) {
    const { record, prompts } = await paint(t, [0, 10, 0], "palette", sigma, "remap");
    const fault = record.steps[1]!.reasons.find((r) => r.check === "lighting-inks");
    assert.equal(fault?.passed, false);
    assert.ok(prompts[2]!.includes(`${fault.check}: ${fault.reason}`));
    assert.equal(record.selected, 2);
  }
});

test("edges and paper shared with the flat frame cost no extra calls", async (t) => {
  for (const sigma of [0, 6, 8, 10]) {
    const { calls, record, cost } = await paint(t, [0, 0, 0], "palette", sigma);
    assert.equal(record.selected, 1);
    assert.deepEqual(calls, ["image", "vision", "image", "vision"]);
    assert.equal(cost, 0.01 + 0.005 + 0.01 + 0.005);
  }
});

test("repeated ink faults keep the original even when a try is closer", async (t) => {
  for (const [first, second] of [
    [10, 5],
    [1, 5],
    [5, 1],
  ] as const) {
    const { candidate, record } = await paint(t, [0, first, second], "palette", 0, "remap");
    assert.equal(record.selected, 0);
    assert.deepEqual(
      record.steps.slice(1).map((s) => s.reasons.find((r) => r.check === "lighting-inks")?.passed),
      [false, false],
    );
    assert.ok(
      candidate.reasons.some((r) => r.check === "relight" && r.reason.includes("lighting-inks")),
    );
  }
});

test("converted lighting passes on the first paid edit", async (t) => {
  for (const sigma of [0, 10]) {
    const { record, calls, cost } = await paint(t, [0, 10, 0], "palette", sigma);
    assert.equal(record.selected, 1);
    assert.ok(record.steps[1]!.painted);
    assert.deepEqual(calls, ["image", "vision", "image", "vision"]);
    assert.equal(cost, 0.01 + 0.005 + 0.01 + 0.005);
  }
});

test("pair projection keeps orange shadows black and light tints white", async (t) => {
  const { candidate, read } = await paint(t, [0, 8, 8], "palette", 0, "scene");
  const frame = decodePng(await read(candidate.file));
  for (const [x, rgb] of [
    [2, [0, 0, 0]],
    [9, [0, 0, 0]],
    [14, [240, 120, 0]],
    [20, [240, 240, 240]],
  ] as const)
    assert.deepEqual(getPixel(frame, x, 4), [...rgb, 255]);
});

test("texture and soft edges survive beside a solid shadow", async (t) => {
  const { candidate, read } = await paint(t, [0, 8, 8], "palette", 0, "scene");
  const frame = decodePng(await read(candidate.file));
  const original = scene(0);
  const edge = getPixel(frame, 12, 25);
  assert.ok(edge[0] > 0 && edge[0] < 240);
  assert.equal(edge[2], 0);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 7; x++) assert.deepEqual(getPixel(frame, x, y), [0, 0, 0, 255]);
    for (let x = 24; x < 32; x++) assert.deepEqual(getPixel(frame, x, y), getPixel(original, x, y));
  }
});

test("reviewed conversion keeps the painted try and requires both checks", async (t) => {
  for (const sample of ["scene", "reject", "remap"] as const) {
    const { reviews, candidate, record, read } = await paint(t, [0, 8, 8], "palette", 0, sample);
    const step = record.steps[1]!;
    assert.ok(step.painted);
    assert.deepEqual(await read(step.painted), Buffer.from(encodePng(scene(8))));
    assert.ok((await read("c1-still/review.html")).includes("lighting-1-painted.png"));
    assert.deepEqual(decodePng(reviews[1]![0]!.bytes), decodePng(await read(step.file)));
    assert.deepEqual(
      decodePng(reviews[1]![1]!.bytes),
      decodePng(await read(record.steps[0]!.file)),
    );
    assert.equal(step.reasons.find((r) => r.check === "lighting-inks")?.passed, sample !== "remap");
    assert.equal(step.reasons.find((r) => r.check === "light-only")?.passed, sample !== "reject");
    assert.equal(record.selected, sample === "scene" ? 1 : 0);
    assert.equal(record.steps[record.selected]!.file, candidate.file);
  }
});

test("unrestricted lighting delivers the painted bytes", async (t) => {
  const { candidate, read, record } = await paint(t, [0, 8], "full", 0, "scene");
  const expected = embedDigitalSourceType(
    encodePng(scene(8)),
    "image/png",
    DIGITAL_SOURCE_TYPES.generated,
    { models: candidate.provenance.models },
  );
  assert.deepEqual(await read(candidate.file), Buffer.from(expected));
  assert.equal(record.steps[1]!.painted, undefined);
});

test("full colour keeps the usual request and cost even with new shades", async (t) => {
  const { calls, cost, prompts, record } = await paint(t, [0, 10], "full");
  assert.ok(!prompts[1]!.includes("swatch-0"));
  assert.ok(prompts[1]!.includes("Falloff: brightest near the source"));
  assert.equal(record.selected, 1);
  assert.deepEqual(calls, ["image", "vision", "image", "vision"]);
  assert.equal(cost, 0.01 + 0.005 + 0.01 + 0.005);
});
