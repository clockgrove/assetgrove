import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { flipHorizontal } from "../../src/image/resample.ts";
import { silhouette } from "../../src/puppet/review.ts";
import { plan } from "../fixtures/painted-script.ts";
import { setup } from "../fixtures/painted-setup.ts";

test("correction and saved run locate a low belly and raised leg in either facing", async (t) => {
  const names = ["body", "rear", "front"];
  const boxes = [
    [20, 10, 60, 60],
    [25, 60, 10, 50],
    [65, 60, 10, 50],
  ] as const;
  const side = createRaster(160, 125);
  const planned = plan(names.map((name) => ({ name, pictures: { [name]: name } })));
  const images = Object.fromEntries(names.map((name) => [name, name + ".png"]));
  const pictures = boxes.map(([left, top, width, height], i) => {
    const padding = i === 2 ? 2 : 0;
    const part = createRaster(width + 2 * padding, height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const color = [200, 100, 50, 255] as const;
        setPixel(side, left + x, top + y, color);
        setPixel(part, x + padding, y, color);
      }
    planned.parts[i]!.pictures[0]!.box = {
      left: left / side.width,
      top: top / side.height,
      right: (left + width) / side.width,
      bottom: (top + height) / side.height,
    };
    return encodePng(part);
  });
  let left = false;
  let edges: unknown;
  const decide = ScriptedProvider.prototype.decide;
  t.mock.method(
    ScriptedProvider.prototype,
    "decide",
    async function (this: ScriptedProvider, request: Parameters<typeof decide>[0]) {
      const result = await decide.call(this, request);
      if (result.answer.type === "choice") result.answer.choice = left ? "left" : "right";
      return result;
    },
  );
  const vision = t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async ({ prompt }: { prompt: string }) => {
      const data = JSON.parse(prompt.split("<data>")[1]!.split("</data>")[0]!);
      if (data.rig) edges = data.partEdges;
      const moment = {
        angles: names.map((name) => ({ name, value: 0 })),
        height: 100,
        contact: null,
        rise: null,
      };
      const reply = data.rig
        ? { faults: [], change: {} }
        : data.fixedParts
          ? {
              warnings: [],
              cycles: [{ name: "idle", value: { travels: false, moments: [moment] } }],
            }
          : planned;
      return { requestId: "read", text: JSON.stringify(reply) };
    },
  );
  const zero = { top: 0, bottom: 0, left: 0, right: 0 };
  for (const facing of ["right", "left", "textured"]) {
    left = facing === "left";
    const approved = structuredClone(side);
    if (facing === "textured") {
      for (let y = 0; y < side.height; y++)
        for (let x = 0; x < side.width; x++)
          if (!side.data[4 * (y * side.width + x) + 3])
            setPixel(approved, x, y, (x + y) % 2 ? [0, 0, 0, 255] : [255, 255, 255, 255]);
      assert.ok(!silhouette(approved));
    }
    const { w, run, command } = await setup(undefined, "idle", true);
    await writeFile(
      join(w.bibleDir, "refs/fern-sheet.png"),
      encodePng(left ? flipHorizontal(approved) : approved),
    );
    for (const [i, name] of names.entries())
      await writeFile(join(w.dir, images[name]!), pictures[i]!);
    const file = join(w.dir, "rig.json");
    for (const low of [true, false]) {
      const width = low ? 66 : 60;
      const parts = names.map((name, i) => ({
        name,
        pictures: [name],
        parent: i ? "body" : null,
        far: false,
        rest: 0,
        size: i ? 1 : width / 60,
        pin: [0.5, 0],
        attach: [0.5 + (i === 2 ? 20 : -20) / width, (low && i === 2 ? 41 : 50) / width],
      }));
      parts.push({ ...parts[1]!, name: "spare" });
      parts.unshift({ ...parts[1]!, name: "far_rear", far: true });
      await writeFile(file, JSON.stringify({ height: 100, images, parts, cycles: {} }));
      edges = undefined;
      vision.mock.resetCalls();
      const { runDir } = await run(...command, "--rig", file);
      assert.equal(vision.mock.callCount(), 3);
      assert.deepEqual(edges, {
        body: low ? { top: 0, bottom: 0.06, left: -0.03, right: 0.03 } : zero,
        rear: zero,
        front: low ? { ...zero, top: -0.09, bottom: -0.09 } : zero,
      });
      assert.deepEqual(
        JSON.parse(await readFile(join(runDir, "puppet.json"), "utf8")).partEdges,
        edges,
      );
    }
  }
});
