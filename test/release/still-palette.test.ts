import "../fixtures/temporary-cwd.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { shelterSpec, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

for (const kind of ["still", "sprite-strip"])
  test(`${kind} dry runs show the bible, profile and full colour rules and effective palettes`, async () => {
    const world = await syntheticWorld();
    const script = join(import.meta.dirname, "../fixtures/script.ts");
    approve(script);
    const spec = join(world.dir, "spec.json");
    const profile = join(world.dir, "profile.json");
    const template = join(world.dir, "template.md");
    await writeFile(
      spec,
      JSON.stringify(
        kind === "sprite-strip"
          ? shelterSpec
          : {
              kind: "still",
              assetId: "fern",
              animationFamily: "idle",
              description: "a yellow knob",
            },
      ),
    );
    await writeFile(template, "{{constitution}}");
    for (const mode of ["bible", "profile", "full"] as const) {
      const palette = mode === "profile" ? world.bible.palette.slice(0, 2) : world.bible.palette;
      const style =
        mode === "bible"
          ? undefined
          : { color: mode === "profile" ? { rule: "palette", palette } : { rule: "full" } };
      await writeFile(profile, JSON.stringify({ ...world.profile, style }));
      for (const command of kind === "still" ? ["stage", "plan"] : ["stage"]) {
        const bible = await syntheticBibleMd(world, (data) => {
          data.colorRule = mode === "bible" ? "palette" : "full";
          if (command === "plan") {
            data.anchors.positive = [];
            delete data.perspective;
          }
        });
        const args = [
          command,
          "--spec",
          spec,
          "--profile",
          profile,
          "--bible",
          bible,
          "--provider-script",
          script,
          "--dry-run",
        ];
        if (command === "plan")
          args.push("--template", template, "--out", join(world.dir, "plan.json"));
        const result = await cli([...args, "--json"]);
        assert.equal(result.code, 0, result.stdout + result.stderr);
        const doc = JSON.parse(result.stdout);
        assert.equal(doc.paletteOnly, mode !== "full");
        assert.deepEqual(doc.palette, palette);
        const human = await cli(args);
        assert.ok(human.stdout.includes(doc.palette.join(", ")), human.stdout + human.stderr);
      }
    }
  });
