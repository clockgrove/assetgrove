import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { imageGenerators } from "../../src/generators/image.ts";
import { createRaster, setPixel } from "../../src/image/raster.ts";
import { loadStyleBible } from "../../src/inputs.ts";
import { stage } from "../../src/loop.ts";
import { defaultRoutes as routes } from "../../src/routes.ts";
import type { Reason } from "../../src/types.ts";
import { approveProfile } from "../fixtures/env.ts";
import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { scriptedProvider, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

isolatedCli();

async function paint(
  t: TestContext,
  shadows: number[],
  colorRule: "palette" | "full" = "palette",
  sigma = 0,
) {
  const w = await syntheticWorld();
  if (sigma) w.profile.frames!.maxEdge = 640;
  t.after(() => rm(w.dir, { recursive: true, force: true }));
  w.profile.style = { color: { rule: "full" } };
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
    ].map((check) => ({ check, passed: true, reason: "ok" }));
    return {
      ...result,
      text: JSON.stringify({
        checks,
        contents: { missing: [], forbidden: [], copied: [], differences: [] },
      }),
    };
  };
  const { run } = await stage({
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
    steps: { reasons: Reason[] }[];
  };
  const prompts = provider.calls.filter((c) => c.kind === "image").map((c) => c.request.prompt);
  return {
    candidate,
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
    const { record, prompts } = await paint(t, [0, 10, 0], "palette", sigma);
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

test("closest picture survives repeated shade faults with a review reason", async (t) => {
  for (const [first, second, selected] of [
    [10, 5, 0],
    [1, 5, 1],
    [5, 1, 2],
  ] as const) {
    const { candidate, record } = await paint(t, [0, first, second]);
    assert.equal(record.selected, selected);
    assert.ok(
      candidate.reasons.some((r) => r.check === "relight" && r.reason.includes("lighting-inks")),
    );
  }
});

test("full colour keeps the usual request and cost even with new shades", async (t) => {
  const { calls, cost, prompts, record } = await paint(t, [0, 10], "full");
  assert.ok(!prompts[1]!.includes("swatch-0"));
  assert.ok(prompts[1]!.includes("Falloff: brightest near the source"));
  assert.equal(record.selected, 1);
  assert.deepEqual(calls, ["image", "vision", "image", "vision"]);
  assert.equal(cost, 0.01 + 0.005 + 0.01 + 0.005);
});
