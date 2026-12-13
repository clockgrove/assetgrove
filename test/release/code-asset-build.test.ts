import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng, encodePng } from "../../src/image/raster.ts";
import { bufferViewBytes, parseGlb } from "../../src/model3d/glb.ts";
import { validatorCheck } from "../../src/model3d/qa.ts";
import {
  parsePixelGrid,
  parseShapeList,
  pixelGridPng,
  shapeListGlb,
} from "../../scripts/code-asset-build.ts";
import { type BenchCandidate, deliveredMetadata } from "../../scripts/code-asset-bench.ts";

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

const where = (faults: Array<{ code: string; at?: string }>) =>
  faults.map((f) => `${f.code} ${f.at}`);

test("pixel grid faults name their kind and place", () => {
  const faults = (text: string) => {
    const parsed = parsePixelGrid(text, ask);
    assert.equal(parsed.ok, false);
    return parsed.ok ? [] : where(parsed.faults);
  };
  assert.deepEqual(faults(grid({ frames: [["abab", "ba"]] })), [
    "frame-count frames",
    "row-width frames[0][1]",
  ]);
  assert.ok(faults(grid({ frames: [["abab", "baqb"]] })).includes("unknown-colour frames[0][1]"));
  assert.ok(faults(grid({ palette: { x: "red" } })).includes("palette-colour palette.x"));
  assert.ok(faults(grid({ frames: [["abab"]] })).includes("row-count frames[0]"));
  assert.deepEqual(faults("nope"), ["not-json undefined"]);
});

test("shape list faults name their kind and part, and are capped", () => {
  const part = { shape: "box", size: [1, 1, 1], color: "#ff0000", position: [0, 0, 0] };
  const faults = (parts: unknown[]) => {
    const parsed = parseShapeList(JSON.stringify({ parts }));
    assert.equal(parsed.ok, false);
    return parsed.ok ? [] : where(parsed.faults);
  };
  assert.deepEqual(faults([part, part, part, part, { ...part, shape: "cone" }]), [
    "unknown-shape parts[4].shape",
  ]);
  const sphere = { shape: "sphere", radius: -1, segments: 8, color: "#fff", position: [0, 0, 0] };
  assert.deepEqual(faults([sphere]), ["part-field parts[0].color", "part-field parts[0].radius"]);
  assert.deepEqual(faults(Array(61).fill(part)), ["too-many-parts parts"]);
  const many = faults(Array(30).fill({}));
  assert.equal(many.length, 11);
  assert.equal(many.at(-1), "more undefined");
});

test("both parsers read a CRLF answer, fenced or not", () => {
  const crlf = (text: string) => `\`\`\`json\r\n${text.replace(/\n/g, "\r\n")}\r\n\`\`\``;
  const pixels = parsePixelGrid(crlf(JSON.stringify(JSON.parse(grid()), null, 2)), ask);
  assert.ok(pixels.ok);
  assert.deepEqual(pixels.grid.frames[0], frame);
  const parts = [{ shape: "box", size: [1, 1, 1], color: "#ff0000", position: [0, 0, 0] }];
  const shapes = parseShapeList(crlf(JSON.stringify({ parts }, null, 2)));
  assert.ok(shapes.ok);
  assert.deepEqual(shapes.parts, parts);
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

test("the judge reads every arm's delivered 48x48 file, not nb3's 1024x1024 provider return", () => {
  const bytes = encodePng({ width: 48, height: 48, data: new Uint8Array(48 * 48 * 4).fill(200) });
  const meta = (size: string) =>
    deliveredMetadata(
      {
        subject: "mushroom",
        call: { output: { returned: { size } } },
        checks: { "output-settings": { passed: true, detail: "" } },
      } as unknown as BenchCandidate,
      bytes,
    );
  const nb3 = meta("1024x1024");
  const code = meta("48x48");
  const fitted = "; the provider returned 1024x1024 before the path fitted it to the file";
  assert.ok(
    code.startsWith("asked 48x48, png, transparent; delivered file 48x48, png, transparent"),
  );
  assert.ok(nb3.includes(fitted) && !code.includes("provider returned"));
  assert.equal(nb3.replace(fitted, ""), code);
});
