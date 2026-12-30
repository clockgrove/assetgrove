import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { stillGenerator } from "../../src/generators/image.ts";
import { AUDIO_CHECKS } from "../../src/audio/checks.ts";
import { AUDIO_SCRIPT, audioProject, cleanAudioProjects } from "../fixtures/audio-project.ts";
import { Caller } from "../../src/calls.ts";
import { PNG } from "pngjs";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { cli } from "../../src/testing/cli.ts";
import { passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { inProject, project } from "../fixtures/request-change.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

isolatedCli();

async function stillFixture() {
  const world = await syntheticWorld();
  const args = await stageArgs(world, {
    kind: "still",
    assetId: "lantern",
    subject: "fern",
    animationFamily: "idle",
  });
  const script = join(world.dir, "paid.mjs");
  await writeFile(
    script,
    `import script from "${pathToFileURL(passingScript).href}";
export default {...script, paid:true};`,
  );
  args[args.indexOf(passingScript)] = script;
  return { script, args, world };
}

// Share read-only inputs, never a retry directory or an approval.
let fixture: ReturnType<typeof stillFixture> | undefined;
async function still() {
  const { script, args, world } = await (fixture ??= stillFixture());
  approve(script);
  const runs = await mkdtemp(join(world.dir, "runs-"));
  return args.map((arg) => (arg === world.runsDir ? runs : arg));
}

async function crash(t: TestContext, args: string[]) {
  const images = t.mock.method(ScriptedProvider.prototype, "generateImage");
  let made: Uint8Array | undefined;
  const image = Caller.prototype.image;
  t.mock.method(
    Caller.prototype,
    "image",
    async function (this: Caller, ...args: Parameters<Caller["image"]>) {
      const result = await image.apply(this, args);
      made = result.bytes;
      return result;
    },
  );
  const read = PNG.sync.read;
  const decoder = t.mock.method(PNG.sync, "read", function failInsideDecoder(bytes: Buffer) {
    if (made && bytes.equals(made))
      throw new RangeError("Authorization: Bearer synthetic-private-value");
    return read(bytes);
  });
  const result = await cli(args);
  decoder.mock.restore();
  const doc = JSON.parse(result.stdout);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.equal(doc.error.code, "candidate_error", result.stdout);
  assert.equal(images.mock.callCount(), 1);
  const stack = await readFile(join(doc.runDir, "candidate-1.stack.txt"), "utf8");
  assert.match(stack, /failInsideDecoder.*:\d+:\d+/);
  assert.doesNotMatch(stack + result.stdout + result.stderr, /synthetic-private-value/);
  assert.doesNotMatch(result.stdout + result.stderr, /failInsideDecoder/);
  return { images, doc };
}

test("stage keeps a redacted crash stack and reuses the paid image on retry", async (t) => {
  const args = await still();
  const { images, doc } = await crash(t, args);
  assert.equal(doc.crashes[0].step, "still image decoding");
  assert.ok(doc.error.message.includes(doc.crashes[0].step));
  const retry = await cli(args);
  assert.equal(retry.code, 0, retry.stdout + retry.stderr);
  assert.equal(JSON.parse(retry.stdout).runDir, doc.runDir);
  assert.equal(images.mock.callCount(), 1);
});

function failChecks(t: TestContext, checks = stillGenerator.checks!, fail = () => true) {
  checks.push({
    name: "synthetic-check",
    mode: "exact",
    run() {
      if (fail()) throw new RangeError("synthetic failure");
      return [];
    },
  });
  t.after(() => {
    checks.pop();
  });
}

test("stage names the exact check that crashed on every candidate", async (t) => {
  const args = await still();
  args[args.indexOf("--candidates") + 1] = "2";
  failChecks(t);
  const result = await cli(args);
  const doc = JSON.parse(result.stdout);
  assert.equal(doc.error?.code, "candidate_error", result.stdout);
  assert.deepEqual(
    doc.crashes.map((c: { step: string }) => c.step),
    ["synthetic-check check", "synthetic-check check"],
  );
  assert.ok(doc.error.message.includes("synthetic-check"));
});

test("a failed vision check filters the saved picture without reporting a local crash", async (t) => {
  t.mock.method(ScriptedProvider.prototype, "analyzeImages", async () => {
    throw new Error("provider unavailable");
  });
  const result = await cli(await still());
  const doc = JSON.parse(result.stdout);
  assert.equal(result.code, 4, result.stdout);
  assert.equal(doc.error.code, "provider_error");
  assert.ok(doc.previews.some((p: { candidate: string }) => p.candidate === "c1"));
  assert.ok(
    doc.filtered[0].reasons.some(
      (r: { check: string; notMade?: boolean }) => r.check === "vision" && r.notMade,
    ),
  );
  assert.equal(doc.crashes?.length ?? 0, 0);
});

test("vary reports a local crash after the edit", async (t) => {
  const args = await still();
  const staged = await cli(args);
  assert.equal(staged.code, 0, staged.stdout);
  await crash(t, [
    "vary",
    ...["--run", JSON.parse(staged.stdout).runDir],
    ...["--candidate", "c1", "--count", "1"],
    ...args.slice(args.indexOf("--provider-script")),
  ]);
});

test("request-change reports a local crash after the edit", async (t) => {
  const p = await project();
  approve(passingScript);
  await inProject(p.dir, () =>
    crash(t, [
      "request-change",
      p.card,
      ...["--region", "0,0,10,10 : redder", "--runs", p.runs],
      ...["--candidates", "1", "--provider-script", passingScript, "--json"],
    ]),
  );
});

test("stage records an audio check crash without an image call", async (t) => {
  const p = await audioProject();
  t.after(cleanAudioProjects);
  const spec = await p.spec({ kind: "sfx", assetId: "door", brief: "a creak", maxDurationS: 2 });
  approve(AUDIO_SCRIPT);
  failChecks(t, AUDIO_CHECKS);
  const result = await cli([
    ...["stage", "--spec", spec, "--bible", p.bible, "--profile", p.profilePath],
    ...["--runs", p.runs, "--candidates", "1", "--provider-script", AUDIO_SCRIPT, "--json"],
  ]);
  const doc = JSON.parse(result.stdout);
  assert.equal(doc.error?.code, "candidate_error", result.stdout);
  assert.equal(doc.crashes[0].saved, "audio");
  assert.equal(doc.crashes[0].step, "synthetic-check check");
  assert.match(await readFile(join(doc.runDir, doc.crashes[0].file), "utf8"), /RangeError/);
});

test("partial success omits the failed run's retry instruction", async (t) => {
  const args = await still();
  let index = 0;
  failChecks(t, stillGenerator.checks, () => index++ === 0);
  const failed = JSON.parse((await cli(args)).stdout);
  index = 0;
  args[args.indexOf("--candidates") + 1] = "2";
  const partial = JSON.parse((await cli(args)).stdout);
  assert.equal(partial.exitCode, 0);
  assert.equal(partial.errors[0], failed.errors[0]);
  assert.notEqual(partial.errors[0], failed.error.message);
  assert.equal(JSON.parse((await cli(args)).stdout).reused, true);
  assert.equal(index, 2);
});

test("a picture with no subject is a failed candidate with its reason, not a crash", async (t) => {
  const generate = ScriptedProvider.prototype.generateImage;
  t.mock.method(
    ScriptedProvider.prototype,
    "generateImage",
    async function (this: ScriptedProvider, ...args: Parameters<typeof generate>) {
      const result = await generate.apply(this, args);
      const blank = PNG.sync.write(new PNG({ width: 64, height: 64 }));
      return { ...result, images: [{ mediaType: "image/png", bytes: new Uint8Array(blank) }] };
    },
  );
  const result = await cli(await still());
  const doc = JSON.parse(result.stdout);
  assert.match(result.stdout, /no subject after background removal/);
  assert.equal(doc.crashes?.length ?? 0, 0);
});
