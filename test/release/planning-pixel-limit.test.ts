import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { encodePng } from "../../src/image/raster.ts";
import { planDigest, type SavedPlan } from "../../src/planning.ts";
import { sha256 } from "../../src/request.ts";
import { cli, type CliCallResult } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { drawSubject, syntheticProfile } from "../fixtures/synthetic.ts";

async function setup(t: TestContext) {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "planned-strip-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const init = await cli([
    "init",
    "--directory",
    gitTarget(dir),
    "--world",
    "Synthetic Grove",
    "--profile-preset",
    "sprite-32",
    "--style-preset",
    "flat-cartoon-kids",
    "--json",
  ]);
  assert.equal(init.code, 0, init.stdout);
  const files: { role: string; path: string }[] = JSON.parse(init.stdout).files;
  const bible = files.find((f) => f.role === "bible")!.path;
  const options = join(dir, "options.json");
  await writeFile(options, JSON.stringify({ candidates: 1 }));
  const profile = join(dir, "profile.json");
  const spec = join(dir, "spec.json");
  const plan = join(dir, "plan.json");
  const script = join(dir, "provider.mjs");
  const called = join(dir, "called");
  await writeFile(
    profile,
    JSON.stringify(syntheticProfile({ frames: { width: 2048, height: 2048, maxEdge: 2048 } })),
  );
  await writeFile(join(dir, "key.png"), encodePng(drawSubject(32)));
  await writeFile(
    script,
    `
    import { readFileSync, writeFileSync } from "node:fs";
    function record(kind) { writeFileSync(${JSON.stringify(called)},kind); }
    export default {
      vision() {
        record("compiler");
        const spec = JSON.parse(readFileSync(${JSON.stringify(spec)}, "utf8"));
        return {text:JSON.stringify({prompt:"A round icon",negativePrompt:"No text",violations:[],clamps:[],framePrompts:Array(spec.kind === "still" ? 1 : spec.frames.count).fill("A resting pose")})};
      },
      image() { record("image"); throw new Error("unexpected image call"); }
    };
  `,
  );
  approve(script);
  const provider = ["--provider-script", script, "--json"];
  async function writeSpec(count: number, size = 2048, kind = "sprite-strip", artHeight?: number) {
    await writeFile(
      spec,
      JSON.stringify({
        kind,
        assetId: "icon",
        subject: "icon",
        animationFamily: "idle",
        ...(kind === "sprite-strip" && { keyPose: "key.png" }),
        frames: { width: size, height: size, count, artHeight },
      }),
    );
  }
  const inputs = ["--spec", spec, "--profile", profile, "--bible", bible, "--run-options", options];
  return {
    spec,
    plan,
    called,
    writeSpec,
    compile: (...args: string[]) => cli(["plan", ...inputs, "--out", plan, ...provider, ...args]),
    apply: (...args: string[]) =>
      cli(["apply", plan, "--out", join(dir, "runs"), ...provider, ...args]),
  };
}

function oversized(result: CliCallResult, called: string) {
  assert.equal(existsSync(called), false);
  assert.equal(result.code, 2, result.stdout);
  const { error } = JSON.parse(result.stdout);
  assert.equal(error.code, "invalid_input");
  assert.match(error.message, /34816x2048.*71303168.*67108864/);
}

test("plan rejects an oversized strip before compilation", async (t) => {
  const f = await setup(t);
  await f.writeSpec(17);
  oversized(await f.compile("--dry-run"), f.called);
  oversized(await f.compile(), f.called);
  assert.equal(existsSync(f.plan), false);
});

test("apply rejects an oversized saved strip before generation", async (t) => {
  const f = await setup(t);
  await f.writeSpec(17, 32);
  const result = await f.compile();
  assert.equal(result.code, 0, result.stdout);
  assert.equal(await readFile(f.called, "utf8"), "compiler");
  await rm(f.called);
  // Reproduce a plan saved before the strip limit was enforced, with matching input hashes.
  const saved: SavedPlan = JSON.parse(await readFile(f.plan, "utf8"));
  await f.writeSpec(17);
  saved.inputs["spec"]!.sha256 = sha256(await readFile(f.spec));
  saved.digest = planDigest(saved);
  await writeFile(f.plan, JSON.stringify(saved));
  oversized(await f.apply("--dry-run"), f.called);
  oversized(await f.apply(), f.called);
});

test("planning preserves the inclusive strip limit", async (t) => {
  const f = await setup(t);
  await f.writeSpec(16);
  const result = await f.compile();
  assert.equal(result.code, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).plan.prompts.images.length, 16);
});

test("planning preserves a single frame for stills", async (t) => {
  const f = await setup(t);
  await f.writeSpec(17, 2048, "still");
  const result = await f.compile();
  assert.equal(result.code, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).plan.prompts.images.length, 1);
});

test("planning preserves the art height bound", async (t) => {
  const f = await setup(t);
  await f.writeSpec(16, 2048, "sprite-strip", 2049);
  const result = await f.compile();
  assert.equal(result.code, 2, result.stdout);
  assert.equal(JSON.parse(result.stdout).error.code, "invalid_input");
  assert.equal(existsSync(f.called), false);
});
