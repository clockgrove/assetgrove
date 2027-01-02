import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodePng, encodePng } from "../../src/image/raster.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { checked, drawing, plan } from "../fixtures/painted-script.ts";

test("a supplied rig with no new movement can keep a repaint in its existing check", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rig-repaint-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rig = join(dir, "rig.json");
  await writeFile(
    rig,
    JSON.stringify({
      height: 64,
      images: { bud: "bud.png" },
      cycles: {},
      parts: [
        {
          name: "bud",
          parent: null,
          pin: [0.5, 0.5],
          attach: [0, 0],
          rest: 0,
          far: false,
          pictures: ["bud"],
        },
      ],
    }),
  );
  const input = await project({ rig });
  const side = decodePng(drawing());
  let paints = 0,
    calls = 0;
  const result = await makePuppet(
    input,
    side,
    dir,
    async (prompt, images, schema) => {
      calls++;
      if (!paints) return schema.parse(plan(input.specs));
      if (images[1]?.role === "shapes")
        return schema.parse({
          labels: [{ name: "bud", value: [1, 2, 3] }],
          warnings: [],
          faults: [],
          assessments:
            paints === 1 ? [{ picture: "bud", fault: "duplicate", omit: "", remedy: "paint" }] : [],
        });
      const answer = JSON.parse(checked(1).text);
      if (paints === 2) {
        assert.deepEqual(
          images.slice(2).map((i) => i.role),
          ["assembly", "original"],
        );
        assert.deepEqual(
          JSON.parse(prompt.split("<data>")[1]!.split("</data>")[0]!).repaintFaults,
          { bud: ["duplicate"] },
        );
        answer.paintChoice = "replacement";
      }
      return schema.parse(answer);
    },
    async () => {
      if (++paints === 1) return drawing();
      const next = decodePng(drawing());
      for (let i = 0; i < next.data.length; i += 4) next.data[i] = 0;
      return encodePng(next);
    },
    true,
    undefined,
    undefined,
    () => {},
  );
  assert.equal(paints, 2);
  assert.equal(calls, 5);
  assert.deepEqual(result.reviewNotes, []);
  assert.ok(!input.parts.bud!.data.some((v, i) => i % 4 === 0 && v === 255));
});
