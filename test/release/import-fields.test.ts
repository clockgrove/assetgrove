import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeRequest } from "../../src/commands/write-families.ts";
import { checkConfirmed } from "../../src/sheet/group.ts";
import type { Grouping } from "../../src/sheet/types.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

test("an imported strip's manifest reads the spec's fields and its family's own, and they are digested", async () => {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-fields-"));
  const target = join(root, "target");
  await mkdir(target);
  approveProfile(syntheticProfile(), { targetDir: target });
  const base = syntheticProfile();
  const profile = {
    ...base,
    style: { alpha: { mode: "soft" }, color: { rule: "full" } },
    manifest: {
      ...(base.manifest as Record<string, unknown>),
      style: "{{profile.style?}}",
      semantic: "{{spec.fields.semantic?}}",
      footprint: "{{spec.fields.footprint?}}",
    },
  };
  await writeFile(join(root, "profile.json"), JSON.stringify(profile));
  await writeFile(join(root, "sheet.png"), syntheticSheet().png);
  await writeFile(
    join(root, "spec.json"),
    JSON.stringify({
      kind: "sprite-strip",
      assetId: "fern",
      fields: { semantic: "creature", footprint: "1x1" },
    }),
  );
  const env = { ...process.env, VERCEL_AI_GATEWAY_API_KEY: "" };
  const imported = await cli(
    [
      "import",
      ...["--spec", join(root, "spec.json"), "--sheet", join(root, "sheet.png")],
      ...["--profile", join(root, "profile.json"), "--asset", "fern", "--tool", "hand drawn"],
      ...["--no-propose", "--digital-source-type", "digitalCreation"],
      ...["--imports", join(root, "imports"), "--json"],
    ],
    { env },
  );
  assert.equal(imported.code, 0, imported.stdout + imported.stderr);
  const { importDir } = JSON.parse(imported.stdout) as { importDir: string };

  const grouping = (footprint: string, leftFields?: Record<string, unknown>): Grouping => ({
    status: "confirmed",
    unassigned: [],
    families: [
      {
        name: "walk-right",
        frames: [5, 6, 7, 8, 9, 10],
        reason: "legs swing",
        fields: { footprint },
      },
      {
        name: "walk-left",
        mirrorOf: "walk-right",
        reason: "mirror of walk-right",
        ...(leftFields && { fields: leftFields }),
      },
    ],
  });
  const groupingPath = join(root, "grouping.json");
  await writeFile(groupingPath, JSON.stringify(grouping("2x1")));
  const written = await cli(
    ["write-families", "--import", importDir, "--target", target, "--grouping", groupingPath],
    { env },
  );
  assert.equal(written.code, 0, written.stdout + written.stderr);
  const manifest = async (family: string) =>
    JSON.parse(await readFile(join(target, `assets/manifests/fern/${family}.json`), "utf8")) as {
      semantic?: string;
      footprint?: string;
    };
  const right = await manifest("walk-right");
  const left = await manifest("walk-left");
  assert.deepEqual([right.semantic, right.footprint], ["creature", "2x1"]);
  // A mirror that states no fields of its own takes its source's.
  assert.deepEqual([left.semantic, left.footprint], ["creature", "2x1"]);

  const request = (footprint: string) =>
    writeRequest({ importDir, grouping: grouping(footprint), targetDir: target, jitterBoundPx: 1 });
  const two = await request("2x1");
  assert.deepEqual(two.details.fields, {
    "walk-right": { semantic: "creature", footprint: "2x1" },
    "walk-left": { semantic: "creature", footprint: "2x1" },
  });
  assert.deepEqual((two.body as { fields?: unknown }).fields, two.details.fields);
  assert.notEqual(two.id, (await request("3x1")).id);

  // A mirror that states fields of its own keeps its source's other keys under them.
  const own = grouping("2x1", { semantic: "shadow" });
  const left2 = checkConfirmed(structuredClone(own), [5, 6, 7, 8, 9, 10]).families[1];
  assert.deepEqual(left2?.fields, { footprint: "2x1", semantic: "shadow" });
  const ownRequest = await writeRequest({
    importDir,
    grouping: own,
    targetDir: target,
    jitterBoundPx: 1,
  });
  assert.deepEqual((ownRequest.details.fields as Record<string, unknown>)["walk-left"], {
    semantic: "shadow",
    footprint: "2x1",
  });
});
