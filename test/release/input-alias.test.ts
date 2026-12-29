import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { encodeWav } from "../../src/audio/engine.ts";
import { encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const script = fileURLToPath(new URL("../fixtures/animation-script.ts", import.meta.url));
approve(script);
const png = encodePng(syntheticStrip({ count: 8, style: "painterly", motion: "walk" }).strip);
const c = new Float64Array(100);
const wav = encodeWav({ name: "a", channels: [c, c], sampleRate: 44100, bitDepth: "16", meta: {} });
async function fixture(kind = "flip") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "original-")));
  const art = join(root, "art");
  await mkdir(art);
  const file = join(art, kind === "mono" ? "a.wav" : "a.png");
  await writeFile(file, kind === "mono" ? wav : png);
  const profile = join(root, "profile.json");
  await writeFile(
    profile,
    JSON.stringify({
      ...syntheticProfile(),
      style: { alpha: { mode: "soft" }, color: { rule: "full" } },
      frames: { width: 64, height: 64, durationMs: 100 },
    }),
  );
  const recipe = join(root, "recipe.json");
  await writeFile(
    recipe,
    JSON.stringify({ format: "assetgrove-recipe/1", steps: [{ op: "flip" }] }),
  );
  const args =
    kind === "recipe"
      ? [kind, recipe, file]
      : kind === "fix-frame"
        ? [
            kind,
            "--strip",
            file,
            "--family",
            "walk-right",
            "--profile",
            profile,
            "--frame",
            "3",
            "--from",
            "2",
            "--provider-script",
            script,
          ]
        : ["op", kind, file];
  return { root, art, file, args };
}
async function refused(args: string[], out: string, file: string) {
  const before = await readFile(file);
  const r = await cli([...args, "--out", out]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.deepEqual(await readFile(file), before);
}
for (const kind of ["flip", "mono", "recipe", "fix-frame"]) {
  test(`${kind} refuses a linked source folder`, async () => {
    const { root, file, args } = await fixture(kind);
    const alias = join(root, "link");
    await symlink(root, alias, "junction");
    await refused(args, join(alias, "art"), file);
  });
  test(`${kind} checks provenance before writing media`, async () => {
    const { root, file, args } = await fixture(kind);
    const out = join(root, "out");
    await mkdir(out);
    const name = kind === "fix-frame" ? "a.png.provenance.json" : "provenance.json";
    await link(file, join(out, name));
    await refused(args, out, file);
    assert.deepEqual(await readdir(out), [name]);
  });
}
for (const alias of [link, symlink]) {
  test(`flip refuses a file ${alias.name} to its input`, async () => {
    const { root, file, args } = await fixture();
    const out = join(root, "other.png");
    await alias(file, out);
    await refused(args, out, file);
  });
}
test("flip refuses alternate case on a case-insensitive volume", async (t) => {
  const { root, file, args } = await fixture();
  const out = join(root, "ART");
  if (!existsSync(out)) return t.skip("case-sensitive volume");
  await refused(args, out, file);
});
test("a later output aliasing the first input stops the whole batch", async () => {
  const { root, file, args } = await fixture();
  const second = join(root, "b.png"),
    out = join(root, "out");
  await mkdir(out);
  await writeFile(second, png);
  await link(file, join(out, "b.png"));
  await refused([...args, second], out, file);
  assert.deepEqual(await readdir(out), ["b.png"]);
});
test("lineup refuses a hard link to an input", async () => {
  const { root, file } = await fixture();
  await link(file, join(root, "lineup.png"));
  await refused(["lineup", file], root, file);
});
