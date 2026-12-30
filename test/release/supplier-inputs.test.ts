import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encodePng } from "../../src/image/raster.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import { flat } from "../fixtures/request-change.ts";
import { command, origin, other, restricted } from "../fixtures/supplier-input.ts";

const card = (resource: string) =>
  `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: lamp\nresource: ${resource}\n---\n`;
const params = JSON.stringify({ factor: 2 });
const bytes = encodePng(flat(4, 4));
async function files() {
  const dir = await mkdtemp(join(tmpdir(), "supplier-"));
  const side = join(dir, "lamp.normal.png"),
    out = join(dir, "out.png"),
    recipe = join(dir, "double.json");
  await writeFile(side, bytes);
  await writeFile(join(dir, "lamp.md"), card("lamp.png"));
  await writeFile(join(dir, "lamp.png"), encodePng(flat(8, 8)));
  await writeFile(join(dir, "lamp.png.provenance.json"), JSON.stringify({ origin }));
  await writeFile(
    recipe,
    JSON.stringify({
      format: "assetgrove-recipe/1",
      steps: [{ op: "scale", params: JSON.parse(params) }],
    }),
  );
  return { dir, side, out, recipe };
}

for (const kind of ["op", "recipe", "rendition"])
  test(`${kind} inherits a side file's supplier at hand-off`, async () => {
    const { dir, side, out, recipe } = await files();
    const args =
      kind === "op"
        ? ["op", "scale", side, "--params", params]
        : kind === "recipe"
          ? ["recipe", recipe, side]
          : [
              "rendition",
              "--recipes",
              dir,
              "--recipe",
              "double",
              "--source",
              side,
              "--source-sha256",
              sha256Hex(bytes),
              "--digital-source-type",
              "trainedAlgorithmicMedia",
            ];
    const result = await command([...args, "--out", out]);
    const record = await restricted(result.provenancePath);
    assert.equal(record.sources[0].provenance[0].sha256, sha256Hex(JSON.stringify({ origin })));
  });

test("a dotted resource with its own card keeps its own terms", async () => {
  const { dir, side, out } = await files();
  await writeFile(join(dir, "independent.md"), card("lamp.normal.png"));
  await writeFile(side + ".provenance.json", JSON.stringify({ origin: other }));
  const result = await command(["op", "scale", side, "--params", params, "--out", out]);
  assert.deepEqual(result.origin, other);
});

test("mask extraction carries the parameter picture's terms and refuses conflicting terms", async () => {
  const { dir, side, out } = await files();
  const base = join(dir, "base.png");
  await writeFile(base, bytes);
  const args = [
    "op",
    "material-roughness",
    base,
    "--out",
    out,
    "--params",
    JSON.stringify({
      method: "mask-extraction",
      path: side,
      grid: { width: 4, height: 4, count: 1 },
      version: "1",
    }),
  ];
  const result = await command(args);
  await restricted(result.provenancePath);
  await writeFile(base + ".provenance.json", JSON.stringify({ origin: other }));
  assert.equal((await command(args, 2)).error.code, "invalid_input");
});
