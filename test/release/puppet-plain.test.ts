import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import { frame } from "../../src/puppet/cut.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { image, paintPrompt } from "../../src/puppet/paint.ts";
import { labelPrompt, reading } from "../../src/puppet/prompts.ts";
import { drawing, checked, plan } from "../fixtures/painted-script.ts";

test("sheet numbering leaves plain puppet calls aligned and buys no extra paint", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "plain-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = decodePng(drawing());
  const side = frame(source, true);
  const value = "Forearm bent at about 45°, near hand holding a letter";
  const lines = "1. arm / arm: " + value;
  const warning =
    "All numbered shapes are mirrored compared with the approved figure, which faces left, none joined";
  const joined = "Shapes 10 and 11 are joined";
  const reachedJoints = new Error("reached placement");
  for (const retry of [false, true]) {
    const paints: string[] = [];
    let labels = 0;
    await assert.rejects(
      makePuppet(
        await project({}),
        side,
        dir,
        async (prompt, images, schema, kind) => {
          if (images[0]?.role === "cutouts") return schema.parse(JSON.parse(checked(1).text));
          assert.deepEqual(images[0], image(side, "approved"));
          if (kind === "joints") throw reachedJoints;
          if (images[1]?.role === "original")
            return schema.parse({
              ...plan([{ name: "arm", pictures: { arm: value } }]),
              warnings: ["A coat with a number of buttons"],
            });
          assert.equal(
            prompt,
            reading("Match numbered shapes to requested pictures.", labelPrompt, [
              { id: "arm", part: "arm", value },
            ]),
          );
          labels++;
          return schema.parse({
            labels: [{ name: "arm", value: [1, 2, 3] }],
            faults: retry && labels === 1 ? [joined] : [],
            warnings: [warning],
          });
        },
        async (prompt) => {
          paints.push(prompt);
          return drawing();
        },
        true,
        undefined,
        source,
        (count) => assert.equal(count, 0),
      ),
      reachedJoints,
    );
    const first = paintPrompt + "\n" + lines;
    assert.deepEqual(paints, retry ? [first, first + "\nCorrect this fault: " + joined] : [first]);
    assert.equal(labels, paints.length);
  }
});
