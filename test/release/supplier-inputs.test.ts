import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, unlink, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encodePng } from "../../src/image/raster.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import { flat, project, syntheticProvenance } from "../fixtures/request-change.ts";
import { LicenseError, requireOriginTerms } from "../../src/license.ts";
import { materialSources, materialOrder } from "../../src/material/pipeline.ts";
import { InputError } from "../../src/errors.ts";
import { cli } from "../../src/testing/cli.ts";

const permissions = { commercial: "yes", redistribution: "yes", reference: "yes" };
const origin = {
  kind: "third-party",
  source: "https://example.test/supplier",
  evidence: "Synthetic agreement",
  terms: { ...permissions, modification: "no", wording: "No modifications" },
};
const other = { ...origin, terms: { ...permissions, modification: "yes", wording: "Allowed" } };

const flags = (args: Record<string, string>) =>
  Object.entries(args).flatMap(([k, v]) => ["--" + k, v]);
async function command(args: string[], code = 0) {
  const result = await cli([...args, "--json"]);
  assert.equal(result.code, code, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

async function restricted(path: string) {
  const record = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(record.origin, origin);
  assert.throws(
    () => requireOriginTerms(record),
    (e) => {
      const term = e instanceof LicenseError ? e.terms?.[0] : undefined;
      return term?.permission === "modification" && term.outcome === "forbidden";
    },
  );
  return record;
}
const card = (resource: string) =>
  `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: lamp\nresource: ${resource}\n---\n`;
const params = { factor: 2 };
const scale = (path: string) => ["op", "scale", path, "--params", JSON.stringify(params)];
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
  const steps = [{ op: "scale", params }];
  await writeFile(recipe, JSON.stringify({ format: "assetgrove-recipe/1", steps }));
  return { dir, side, out, recipe };
}

for (const kind of ["op", "recipe", "rendition"] as const)
  test(`${kind} inherits a side file's supplier at hand-off`, async () => {
    const { dir, side, out, recipe } = await files();
    const commands = {
      op: scale(side),
      recipe: ["recipe", recipe, side],
      rendition: [
        "rendition",
        ...flags({
          recipes: dir,
          recipe: "double",
          source: side,
          "source-sha256": sha256Hex(bytes),
          "digital-source-type": "trainedAlgorithmicMedia",
        }),
      ],
    };
    const result = await command([...commands[kind], "--out", out]);
    const record = await restricted(result.provenancePath);
    assert.equal(record.sources[0].provenance[0].sha256, sha256Hex(JSON.stringify({ origin })));
  });

test("op inherits reviewed side file terms with a missing or broken card", async () => {
  const { dir, card, result } = await project();
  const side = join(dir, "assets", "lamp.normal.png");
  await writeFile(side, bytes);
  await writeFile(result.provenancePath!, JSON.stringify({ ...syntheticProvenance, origin }));
  await unlink(card);
  for (const state of ["missing", "broken"]) {
    if (state === "broken") await writeFile(card, "---\ntitle: [");
    const made = await command([...scale(side), "--out", join(dir, state + ".png")]);
    await restricted(made.provenancePath);
  }
});

test("a dotted resource with its own card keeps its own terms", async () => {
  const { dir, side, out } = await files();
  await writeFile(join(dir, "independent.md"), card("lamp.normal.png"));
  await writeFile(side + ".provenance.json", JSON.stringify({ origin: other }));
  const result = await command([...scale(side), "--out", out]);
  assert.deepEqual(result.origin, other);
});

test("mask extraction carries the parameter picture's terms and refuses conflicting terms", async () => {
  const { dir, side, out } = await files();
  const base = join(dir, "base.png");
  await writeFile(base, bytes);
  const grid = { width: 4, height: 4, count: 1 };
  const mask = JSON.stringify({ method: "mask-extraction", path: side, grid, version: "1" });
  const args = ["op", "material-roughness", base, "--out", out, "--params", mask];
  const result = await command(args);
  await restricted(result.provenancePath);
  await writeFile(base + ".provenance.json", JSON.stringify({ origin: other }));
  assert.equal((await command(args, 2)).error.code, "invalid_input");
});

test("materials protects unused maps while reading terms only from active maps, albedo and light masks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "materials-"));
  const file = (name: string) => join(dir, name);
  const save = (name: string, data: unknown) => writeFile(file(name), JSON.stringify(data));
  const albedo = file("base.png"),
    provider = file("provider.mjs"),
    renderer = file("render.mjs");
  for (const name of ["base", "height", "light", "unused"])
    await writeFile(file(name + ".png"), encodePng(flat(8, 8, [100, 100, 100])));
  await save("height.png.provenance.json", { origin });
  const fields = { lightSources: ["lamp"] };
  const frames = { count: 1, width: 4, height: 4 };
  await save("spec.json", { kind: "still", assetId: "lamp", frames, fields });
  const height = { method: "mask-extraction" as const, version: "1", path: "height.png" };
  await save("unused.png.provenance.json", { origin: other });
  const roughness = { ...height, path: "unused.png" };
  const lightSources = [{ name: "lamp", mask: "light.png" }];
  const derivation = { maps: { height, roughness }, lightSources };
  const derive = () => save("derive.json", derivation);
  await derive();
  await writeFile(
    renderer,
    `import {copyFileSync} from 'node:fs';copyFileSync(process.argv[2],process.argv[3]);`,
  );
  await writeFile(
    provider,
    `export default {image(){throw Error()},vision(){return {text:JSON.stringify({checks:['flat-albedo','normal-orientation','emissive-placement','dusk-rain','night'].map(check=>({check,passed:true,reason:'fixture'}))})}}};`,
  );
  approve(provider);
  const preview = { version: "1", command: [process.execPath, renderer, albedo, "{{output}}"] };
  const profile = {
    format: "assetgrove-target-profile/2",
    name: "lamp",
    license: "MIT",
    frames: { width: 4, height: 4 },
    style: { materials: { channels: ["height"], preview } },
  };
  await save("profile.json", profile);
  approveProfile(profile, { profileDir: dir });
  const inputs = {
    albedo,
    spec: file("spec.json"),
    profile: file("profile.json"),
    derivation: file("derive.json"),
    out: file("out"),
    "provider-script": provider,
  };
  const args = ["materials", ...flags(inputs)];
  await restricted((await command(args)).reportPath);
  await restricted(file("out/height@1x.png.provenance.json"));
  for (const name of ["light", "base"]) {
    const path = name + ".png.provenance.json";
    await save(path, { origin: other });
    assert.throws(
      () => materialSources(albedo, derivation, dir, materialOrder(["height"], derivation)),
      InputError,
    );
    await save(path, { origin });
  }
  roughness.path = "out/height@1x.png";
  await derive();
  await writeFile(file(roughness.path), bytes);
  assert.equal((await command(args, 2)).error.code, "invalid_input");
  assert.deepEqual(await readFile(file(roughness.path)), Buffer.from(bytes));
});
