import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { cli } from "../../src/testing/cli.ts";

import { gitTarget } from "../fixtures/git.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { inProject } from "../fixtures/request-change.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const json = async (dir: string, name = "run.json") =>
  JSON.parse(await readFile(join(dir, name), "utf8"));

async function staged(t: TestContext, strip = false) {
  const world = await syntheticWorld();
  const { dir, runsDir, bibleDir } = world;
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = gitTarget(world.targetDir);
  const bible = join(bibleDir, "BIBLE.md");
  await writeStyleBible(bible, world.bible);
  const spec = join(dir, "spec.json");
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(libraryProfile()));
  await writeFile(
    spec,
    JSON.stringify({
      assetId: "lamp",
      subject: "fern",
      kind: strip ? "sprite-strip" : "still",
      ...(strip && {
        animationFamily: "walk",
        frames: { count: 4 },
        keyPose: join(dir, "key-pose.png"),
      }),
    }),
  );
  const provider = async (score: number) => {
    const path = join(dir, `script-${score}.mjs`);
    await writeFile(
      path,
      `import base from "${new URL("../fixtures/script.ts", import.meta.url).href}";
export default { ...base, promptPolicy: () => ({ answer: { type: "boolean", probability: ${score} } }) };`,
    );
    approve(path);
    return ["--provider-script", path, "--runs", runsDir];
  };
  const run = async (...args: string[]) => {
    const result = await inProject(target, () => cli([...args, "--json"]));
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const source = await run(
    "stage",
    "--spec",
    spec,
    "--profile",
    profile,
    "--bible",
    bible,
    "--candidates",
    "1",
    ...(await provider(0.05)),
  );
  const original = (await json(source.runDir)).candidates[0].provenance;
  assert.equal(original.promptPolicy.probability, 0.05);
  const pick = (path: string) =>
    run("pick", "--run", path, "--candidate", "c1", "--target", target);
  const change = async (score: number) => {
    const picked = await pick(source.runDir);
    return [
      "request-change",
      picked.library.files.find((path: string) => path.endsWith(".review.json")),
      "--region",
      "0,0,16,16" + (strip ? " frame 3" : "") + " : darken the base",
      "--candidates",
      "1",
      ...(await provider(score)),
    ];
  };
  return { run, source, original, bible, provider, pick, change, target };
}

test("a fixed frame keeps previous calls and records the latest check", async (t) => {
  const { run, change, original } = await staged(t, true);
  const { runDir } = await run(...(await change(0.1)));
  const fixed = await json(runDir, "c1.provenance.json");
  assert.ok(original.calls.length > 0 && fixed.calls.length > original.calls.length);
  assert.deepEqual(fixed.calls.slice(0, original.calls.length), original.calls);
  assert.equal(fixed.promptPolicy.probability, 0.1);
});
