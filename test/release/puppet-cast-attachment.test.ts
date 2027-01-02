import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import { image } from "../../src/puppet/paint.ts";
import type { Rig } from "../../src/puppet/runtime.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { checked, drawing, plan } from "../fixtures/painted-script.ts";

test("a cast repairs inherited misses and keeps that fit after a bad second fit", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "cast-tail-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const side = decodePng(drawing());
  const rig: Rig = {
    height: 32,
    images: { body: "body.png", tail: "tail.png" },
    parts: ["body", "tail"].map((name, i) => ({
      name,
      parent: i ? "body" : null,
      pictures: [name],
      pin: [0.5, 0.5],
      attach: [0.9, 0.95],
      rest: 0,
      far: false,
    })),
    cycles: {},
  };
  const specs = rig.parts.map(({ name }) => ({ name, pictures: { [name]: name } }));
  const fits: number[][] = [];
  const { rig: delivered, warnings } = await makePuppet(
    await project({}),
    side,
    dir,
    async (prompt, images, schema, kind) => {
      if (images[1]?.role === "cast") return schema.parse({ ...plan(specs), add: [], remove: [] });
      if (images[0]?.role === "cutouts") return schema.parse(JSON.parse(checked(2).text));
      if (kind === "short")
        return schema.parse({
          labels: [
            { name: "body", value: [1, 3] },
            { name: "tail", value: [2] },
          ],
          faults: [],
          warnings: [],
        });
      const data = JSON.parse(prompt.split("<data>")[1]!.split("</data>")[0]!);
      fits.push(data.rig.parts[1].attach);
      if (fits.length === 1) {
        assert.ok(data.faults.some((line: string) => line.includes("tail")));
        return schema.parse({ parts: { tail: { attach: [0.5, 0.5] } }, faults: ["check pose"] });
      }
      return schema.parse({ parts: { tail: { attach: [0.9, 0.95] } } });
    },
    async () => drawing(),
    true,
    { rig, sheet: image(side, "cast") },
    undefined,
    () => {},
  );
  assert.equal(fits.length, 2);
  assert.deepEqual(delivered.parts[1]!.attach, fits[1]);
  assert.ok(warnings.at(-1)!.includes("tail"));
});
