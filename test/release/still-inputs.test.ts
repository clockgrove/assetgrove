import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("still refusals collect missing fields and give the design route through stage, plan and estimate", async () => {
  const world = await syntheticWorld();
  const script = join(import.meta.dirname, "../fixtures/script.ts");
  approve(script);
  const spec = join(world.dir, "spec.json");
  const profile = join(world.dir, "profile.json");
  const out = join(world.dir, "plan.json");
  const bible = await syntheticBibleMd(world, (data) => {
    data.anchors.positive = [];
    delete data.perspective;
    delete data.perspectiveDescription;
  });
  await writeFile(spec, JSON.stringify({ kind: "still", assetId: "fern", look: "absent" }));
  await writeFile(
    profile,
    JSON.stringify({
      ...world.profile,
      frames: undefined,
      rules: [
        {
          id: "role",
          kind: "required",
          source: "spec",
          field: "fields.role",
          values: ["prop", "actor"],
        },
        { id: "note", kind: "required", source: "spec", field: "fields.note", severity: "warning" },
      ],
      manifest: { slot: "{{spec.fields.slot}}" },
    }),
  );
  for (const command of ["stage", "plan"]) {
    const args = { spec, profile, bible, ...(command === "plan" && { out }) };
    const flags = Object.entries(args).flatMap(([k, v]) => ["--" + k, v]);
    for (const argv of [
      [command, ...flags],
      [command, ...flags, "--dry-run"],
      ["estimate", command, "--args", JSON.stringify(args)],
    ]) {
      const result = await cli([...argv, "--provider-script", script, "--json"]);
      assert.equal(result.code, 2, result.stdout + result.stderr);
      const { error } = JSON.parse(result.stdout);
      assert.equal(error.code, "invalid_input");
      const gaps: { field: string; fix: string; optional?: boolean }[] = error.missingInputs;
      assert.deepEqual(
        gaps.map((g) => g.field).sort(),
        [
          "spec.animationFamily",
          "spec.fields.slot",
          "spec.look",
          "frames",
          "references",
          "perspective",
          "perspectiveDescription",
          ...(command === "plan" ? ["template", "spec.fields.role"] : []),
        ].sort(),
      );
      for (const { field, fix } of gaps) {
        assert.ok(fix.length && error.message.includes(field) && error.message.includes(fix));
      }
      if (command === "plan") {
        const role = gaps.find((g) => g.field === "spec.fields.role")!;
        for (const value of ["prop", "actor"]) assert.ok(role.fix.includes(value));
      }
      const refs = gaps.find((g) => g.field === "references")!;
      assert.equal(!!refs.optional, command === "plan");
      assert.ok(refs.fix.includes("bible anchor add"));
      assert.match(refs.fix, /\bplan\b.*\bapply\b/);
      for (const key of ["frames.width", "frames.height", "bible perspective"])
        assert.ok(error.message.includes(key));
    }
  }
});

test("unreadable style, subject and plan files share one refusal", async () => {
  const world = await syntheticWorld();
  const script = join(import.meta.dirname, "../fixtures/script.ts");
  approve(script);
  const spec = join(world.dir, "spec.json");
  const profile = join(world.dir, "profile.json");
  const bible = await syntheticBibleMd(world, (data) => {
    data.anchors.positive = [{ path: "missing.png", role: "prop", subject: "fern" }];
    data.styleReferences = [{ anchor: "missing.png", rights: "own" }];
    delete data.perspective;
  });
  await writeFile(
    spec,
    JSON.stringify({
      kind: "still",
      assetId: "fern",
      animationFamily: "idle",
      keyPose: "absent.png",
    }),
  );
  await writeFile(profile, JSON.stringify(world.profile));
  for (const command of ["stage", "plan"]) {
    const flags =
      command === "stage"
        ? []
        : [
            "--brief",
            join(world.dir, "missing.json"),
            "--run-options",
            join(world.dir, "options.json"),
            "--out",
            join(world.dir, "plan.json"),
          ];
    const result = await cli([
      command,
      "--spec",
      spec,
      "--profile",
      profile,
      "--bible",
      bible,
      ...flags,
      "--provider-script",
      script,
      "--dry-run",
      "--json",
    ]);
    assert.equal(result.code, 2, result.stdout + result.stderr);
    const fields = JSON.parse(result.stdout).error.missingInputs.map(
      (g: { field: string }) => g.field,
    );
    for (const field of [
      "styleReferences.0.anchor",
      ...(command === "stage"
        ? ["references.0.path"]
        : ["anchors.positive.0.path", "spec.keyPose", "brief", "run-options", "template"]),
    ])
      assert.ok(fields.includes(field), result.stdout);
  }
});
