import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { isPaid } from "../../src/commands/context.ts";
import { commands } from "../../src/commands/registry.ts";
import { cli } from "../../src/testing/cli.ts";
import { shelterSpec, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

for (const command of commands.filter(isPaid)) {
  const { name } = command;
  if (name === "mcp") continue; // Server transport, not a planned run.
  test(`${name}: dry run matches the real refusal before the first provider call`, async (t) => {
    const world = await syntheticWorld();
    const { dir, targetDir, runsDir: runs } = world;
    const cwd = process.cwd();
    process.chdir(dir);
    t.after(() => {
      process.chdir(cwd);
      return rm(dir, { recursive: true, force: true });
    });
    const spec = join(dir, "spec.json");
    const profile = join(dir, "profile.json");
    const bible = await syntheticBibleMd(world);
    delete world.profile.validator;
    if (name === "stage") {
      world.profile.layout = {
        media: "assets/{{spec.assetId}}.{{output.extension}}",
        manifest: "manifests/{{spec.assetId}}.json",
      };
      world.profile.manifest = {
        assetId: "{{spec.assetId}}",
        review: { status: "pending" },
        contentHash: "{{output.sha256}}",
      };
    }
    await writeFile(spec, JSON.stringify(shelterSpec));
    await writeFile(profile, JSON.stringify(world.profile));
    const script = join(dir, "provider.mjs");
    const called = join(dir, "called");
    await writeFile(
      script,
      `
      import { writeFileSync } from 'node:fs';
      function stop() { writeFileSync(${JSON.stringify(called)}, "called"); throw Error("provider reached"); }
      export default { image: stop, vision: stop, decide: stop, audio: stop, video: stop };
    `,
    );
    approve(script);
    const common = ["--provider-script", script, "--json"];
    const config = ["--profile", profile];
    const inputs = ["--bible", bible, ...config];
    const sprite = ["--spec", spec, ...inputs];
    const strip = ["--strip", join(dir, "strip.png"), "--family", "walk-right", ...config];
    const target = ["--target", targetDir];
    const asset = join(dir, "fern.png");
    const out = ["--out", join(dir, "out")];
    const cases: Record<string, string[]> = {
      plan: [...sprite, ...out],
      apply: [join(dir, "plan.json")],
      materials: ["--albedo", asset, "--spec", spec, ...config, "--derivation", spec, ...out],
      "card describe": [asset, ...target],
      "look-dev": ["--model", join(dir, "fern.glb"), "--provenance", spec, ...sprite],
      import: ["--sheet", asset, "--profile", profile, "--asset", "fern", "--tool", "hand"],
      "fill-facings": [...target, ...sprite],
      turnaround: ["--subject", "fern", ...inputs],
      "identity-eval": ["--cases", spec, "--bible", bible],
      "identity-check": ["--bible", bible],
      "animation-qa": strip,
      "fix-frame": [...strip, "--frame", "3", "--from", "2", ...out],
      vary: ["--run", runs, "--candidate", "c1"],
      "edit-track": ["--track", join(dir, "fern.wav"), "--extend", "5", ...inputs],
      audit: ["asset://grove/by-tag/prop/", ...target],
      "request-change": [asset, "--region", "0,0,1,1 : red"],
      "library judge-stale": [...target],
    };

    assert.ok(command.plan);
    const plan = t.mock.method(command, "plan", {});
    async function compare(args: string[], remedy?: string) {
      const flags = [...name.split(" "), ...args, ...common];
      const before = plan.mock.callCount();
      const real = await cli(flags);
      assert.equal(real.code, 2, real.stdout);
      assert.ok(plan.mock.callCount() > before, real.stdout);
      const { error } = JSON.parse(real.stdout);
      assert.equal(error.code, "invalid_input", real.stdout);
      const checks = [await cli([...flags, "--dry-run"])];
      if (remedy) {
        checks.push(
          await cli([
            "estimate",
            name,
            "--args",
            JSON.stringify({ spec, bible, profile, runs }),
            ...common,
          ]),
        );
      }
      assert.ok(!existsSync(called));
      for (const check of checks) {
        assert.equal(check.code, real.code, check.stdout);
        assert.deepEqual(JSON.parse(check.stdout).error, error);
      }
      if (remedy) {
        assert.ok(error.message.includes(remedy), error.message);
        assert.ok(error.message.includes(remedy === "bible anchor add" ? "fern" : "perspective"));
      }
    }

    if (name === "stage" || name === "generate-sheet") {
      const flags = [...sprite, "--runs", runs];
      const still = { kind: "still", assetId: "lantern", subject: "fern" };
      for (const input of name === "stage" ? [still, shelterSpec] : [shelterSpec]) {
        await writeFile(spec, JSON.stringify(input));
        await syntheticBibleMd(world, (data) => {
          data.anchors.positive = data.anchors.positive.filter((a) => a.subject !== "fern");
        });
        await compare(flags, "bible anchor add");
        await syntheticBibleMd(world, (data) => {
          delete data.perspective;
        });
        await compare(flags, "bible perspective");
      }
    } else {
      const args = cases[name];
      assert.ok(args, name);
      await compare(args);
    }
  });
}
