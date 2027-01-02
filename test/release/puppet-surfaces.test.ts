import "../fixtures/command-directory.ts";
import { fileURLToPath } from "node:url";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { syntheticWorld, syntheticBibleMd } from "../fixtures/synthetic.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import { image } from "../../src/puppet/paint.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { checked, drawing, plan } from "../fixtures/painted-script.ts";

for (const [name, outer, inner, repair] of [
  ["hand", "bare knuckles", "open palm", false],
  ["boot", "plain leather", "plain leather", false],
  ["shoe", "outer star", "no mark", false],
  ["paw", "fur", "pads", false],
  ["hand", "bare knuckles", "open palm", true],
] as const) {
  test((repair ? "repair a falsely shared " : "plan a hidden far ") + name, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pair-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const side = decodePng(drawing());
    const view = image(side, "turnaround");
    const input = await project({});
    const distinct = outer !== inner;
    const split = distinct && !repair;
    const far = "far_" + name;
    const ids = ["body", name, ...(split ? [far] : [])];
    const names = ["body", name, far];
    const data = plan([
      { name: "body", pictures: { body: "body" } },
      { name, pictures: { [name]: name } },
    ]);
    const pair = data.parts[1]!;
    Object.assign(pair, {
      side: "near",
      comparison: {
        appearance: split ? "different" : "same",
        outer,
        inner: repair ? outer : inner,
      },
    });
    const events: unknown[] = [];
    let checks = 0;
    const stage = await makePuppet(
      input,
      side,
      dir,
      async (prompt, images, schema, kind) => {
        if (images[1] === view) return schema.parse(data);
        if (images[1]?.role === "shapes") {
          const labels = JSON.parse(prompt.split("<data>")[1]!.split("</data>")[0]!);
          assert.deepEqual(
            labels.map((p: { id: string }) => p.id),
            ids,
          );
          assert.ok(labels[1].value.includes(outer));
          if (split) assert.ok(labels[2].value.includes(inner));
          return schema.parse({
            warnings: [],
            faults: [],
            labels: ids.map((name, i) => ({ name, value: !split && i === 0 ? [1, 3] : [i + 1] })),
          });
        }
        if (images[0]?.role === "cutouts") {
          assert.equal(images.length, 1);
          const first = checks++ === 0;
          const reply = JSON.parse(checked(first ? ids.length : 1).text);
          if (distinct) {
            if (first)
              Object.assign(reply.readings[1], { pair: true, side: "right", shows: outer });
            if (!first || split)
              Object.assign(reply.readings.at(-1), { pair: true, side: "left", shows: inner });
          }
          return schema.parse(reply);
        }
        if (kind === "correction") return schema.parse({ faults: [], change: {} });
        return schema.parse({
          height: 24,
          warnings: [],
          parts: names.map((name, i) => ({
            name,
            parent: i ? "body" : null,
            pin: [0.5, 0.5],
            attach: [0, 0],
            rest: 0,
            size: null,
            offsets: null,
            far: i === 2,
            soft: false,
            bends: false,
          })),
          cycles: [
            {
              name: "walk",
              value: {
                travels: false,
                moments: [
                  {
                    angles: names.map((name) => ({ name, value: 0 })),
                    contact: null,
                    height: 24,
                    rise: null,
                  },
                ],
              },
            },
          ],
        });
      },
      async (prompt) => {
        events.push("paint");
        if (checks) {
          assert.ok(prompt.includes(far + " / " + far));
          assert.ok(!prompt.includes("body / body"));
        }
        return drawing();
      },
      true,
      undefined,
      undefined,
      (count) => events.push(count),
      [view],
      (ids) => events.push(ids),
    );
    assert.deepEqual(events, [
      split ? [far] : [],
      "paint",
      Number(repair),
      ...(repair ? ["paint"] : []),
    ]);
    assert.equal(checks, repair ? 2 : 1);
    assert.deepEqual(
      stage.rig.parts.map((p) => p.pictures),
      [["body"], [name], [distinct ? far : name]],
    );
    assert.equal(
      stage.warnings.some((w) => w.includes(far)),
      repair,
    );
  });
}

test("the cap includes the potential far picture before planning", async (t) => {
  const w = await syntheticWorld();
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities.fern = {
      approved: true,
      version: "1",
      turnaround: "refs/fern-turnaround.png",
      references: ["refs/fern-sheet.png"],
      signatureFeatures: ["stripe"],
      proportions: "small",
      palette: ["#ff0000"],
    };
    b.anchors.positive.find((a) => a.path === "refs/fern-sheet.png")!.view = "right";
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  const script = fileURLToPath(new URL("../fixtures/painted-script.ts", import.meta.url));
  approve(script);
  const args = [
    "puppet",
    "--subject",
    "fern",
    "--provider-script",
    script,
    "--profile",
    profile,
    "--bible",
    bible,
    "--runs",
    w.runsDir,
    "--json",
  ];
  const readings = t.mock.method(ScriptedProvider.prototype, "analyzeImages");
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  const { plan } = JSON.parse(dry.stdout);
  assert.equal(plan.farPicturesPerFigure, 1);
  const extra = plan.perAdditionalRepair.reduce(
    (sum: number, c: { estimatedCostUsd: number }) => sum + c.estimatedCostUsd,
    0,
  );
  assert.ok(extra > 0);
  assert.equal((await cli([...args, "--cap", String(plan.estimateUsd - extra)])).code, 3);
  assert.equal(readings.mock.callCount(), 0);
});
