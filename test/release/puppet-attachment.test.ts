import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { drawing, plan } from "../fixtures/painted-script.ts";

test("a rejected tail correction keeps the joint on paint across picture swaps", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "tail-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const specs: { name: string; pictures: Record<string, string> }[] = [
    { name: "body", pictures: { body: "standing", turn: "turned" } },
    { name: "tail", pictures: { tail: "tail" } },
  ];
  const parts = join(dir, "parts.json");
  await writeFile(parts, JSON.stringify(specs));
  for (const id of ["body", "turn", "tail"]) await writeFile(join(dir, id + ".png"), drawing());
  const side = decodePng(drawing());
  // Paint starts at column 2, or 4 in the first frame when turned.
  const on = [4 / side.width, 10 / side.height];
  const off = [3 / side.width, on[1]];
  const retries: string[] = [];
  const result = await makePuppet(
    await project({ parts, pictures: dir, cycles: "idle" }),
    side,
    dir,
    async (prompt, _images, schema, kind) => {
      if (kind === "short") return schema.parse(plan(specs));
      if (kind === "correction") {
        retries.push(JSON.parse(prompt.split("<data>")[1]!.split("</data>")[0]!).retry);
        return schema.parse({ faults: [], change: { parts: { tail: { attach: off } } } });
      }
      return schema.parse({
        warnings: [],
        height: 32,
        parts: specs.map(({ name }, i) => ({
          name,
          parent: i ? "body" : null,
          pin: on,
          attach: on,
          offsets: i ? null : [{ name: "turn", value: [2, 0] }],
          size: null,
          rest: 0,
          far: false,
          bends: false,
          soft: false,
        })),
        cycles: [
          {
            name: "idle",
            value: {
              travels: false,
              moments: [{ angles: [], height: 32, contact: null, rise: null }],
            },
          },
        ],
      });
    },
    async () => assert.fail(),
    false,
    undefined,
    undefined,
    () => {},
  );
  assert.deepEqual(result.rig.parts.find((p) => p.name === "tail")!.attach, on);
  assert.equal(retries.length, 2);
  for (const message of [retries[1]!, result.warnings.at(-1)!]) {
    assert.deepEqual(JSON.parse(message.slice(message.indexOf("{"))), {
      part: "tail",
      parent: "body",
      picture: "turn",
      finishedWidth: side.width,
      finishedHeight: side.height,
      rightPx: 1,
      targetAttach: [4.5 / side.width, 10.5 / side.height],
    });
  }
});
