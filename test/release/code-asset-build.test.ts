import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import { bufferViewBytes, parseGlb } from "../../src/model3d/glb.ts";
import { validatorCheck } from "../../src/model3d/qa.ts";
import {
  parsePixelGrid,
  parseShapeList,
  pixelGridPng,
  shapeListGlb,
} from "../../scripts/code-asset-build.ts";

const ask = { width: 4, height: 2, frames: 4 };
const frame = ["ab.a", "ba.b"];
const grid = (over: object = {}) =>
  JSON.stringify({
    palette: { a: "#102030", b: "#ffffff" },
    frames: [frame, frame, frame, frame],
    ...over,
  });

test("a valid pixel grid, fenced, builds a strip PNG of frames side by side", () => {
  const parsed = parsePixelGrid(`\`\`\`json\n${grid()}\n\`\`\``, ask);
  assert.ok(parsed.ok);
  const png = decodePng(pixelGridPng(parsed.grid));
  assert.deepEqual([png.width, png.height], [16, 2]);
  assert.equal(png.data[3], 255);
  assert.equal(png.data[2 * 4 + 3], 0);
});

test("pixel grid faults are named", () => {
  const faults = (text: string) => {
    const parsed = parsePixelGrid(text, ask);
    assert.equal(parsed.ok, false);
    return parsed.ok ? [] : parsed.faults;
  };
  assert.ok(faults(grid({ frames: [["abab", "ba"]] })).includes("frame 0 row 1 is 2 wide, not 4"));
  assert.ok(
    faults(grid({ frames: [["abab", "baqb"]] })).includes(
      'colour "q" in frame 0 row 1 is not in the palette',
    ),
  );
  assert.ok(faults(grid({ palette: { x: "red" } })).includes('palette entry "x" is not #rrggbb'));
  assert.ok(faults(grid({ frames: [["abab"]] })).includes("frame 0 has 1 rows, not 2"));
  assert.ok(faults(grid({ frames: [frame] })).includes("1 frames, not 4"));
  assert.ok(faults("nope")[0]?.startsWith("not JSON"));
});

test("shape list faults are named and capped", () => {
  const part = { shape: "box", size: [1, 1, 1], color: "#ff0000", position: [0, 0, 0] };
  const faults = (parts: unknown[]) => {
    const parsed = parseShapeList(JSON.stringify({ parts }));
    assert.equal(parsed.ok, false);
    return parsed.ok ? [] : parsed.faults;
  };
  assert.ok(
    faults([part, part, part, part, { ...part, shape: "cone" }]).includes(
      'part 4: unknown shape "cone"',
    ),
  );
  assert.ok(
    faults([
      { shape: "sphere", radius: -1, segments: 8, color: "#fff", position: [0, 0, 0] },
    ]).includes("part 0: radius must be a positive number"),
  );
  assert.ok(faults(Array(61).fill(part)).includes("61 parts, at most 60"));
  assert.equal(faults(Array(30).fill({})).length, 11);
});

test("one of each shape builds a .glb that parses and validates", async () => {
  const base = { color: "#3366cc", position: [0, 1, 0], rotation: [10, 20, 30] };
  const parts = [
    { shape: "box", size: [1, 1, 1] },
    { shape: "cylinder", radiusTop: 0, radiusBottom: 0.5, height: 1, segments: 12 },
    { shape: "sphere", radius: 0.5, segments: 12 },
    { shape: "torus", radius: 0.5, tube: 0.1, segments: 12 },
    {
      shape: "lathe",
      profile: [
        [0.2, 0],
        [0.4, 0.5],
        [0, 1],
      ],
      segments: 12,
    },
    {
      shape: "extrude",
      outline: [
        [0, 0],
        [1, 0],
        [1, 1],
        [0.5, 0.4],
        [0, 1],
      ],
      depth: 0.2,
      color: "#cc3333",
    },
  ].map((p) => ({ ...base, ...p }));
  const parsed = parseShapeList(JSON.stringify({ parts }));
  assert.ok(parsed.ok);
  const bytes = shapeListGlb(parsed.parts);
  const glb = parseGlb(bytes);
  assert.equal(glb.json.materials?.length, 1, "several colours share one palette material");
  assert.equal(glb.json.images?.length, 1);
  assert.equal(decodePng(bufferViewBytes(glb, glb.json.images![0]!.bufferView!)).width, 2);
  assert.equal((await validatorCheck(bytes)).passed, true);
});
