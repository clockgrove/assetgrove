import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encodePng } from "../../src/image/raster.ts";
import { flat } from "../fixtures/request-change.ts";
import { command, origin, other, restricted } from "../fixtures/supplier-input.ts";

test("materials carries map terms through outputs and checks albedo and light masks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "materials-"));
  const file = (name: string) => join(dir, name);
  const save = (name: string, data: unknown) => writeFile(file(name), JSON.stringify(data));
  const albedo = file("base.png"),
    provider = file("provider.mjs"),
    renderer = file("render.mjs");
  for (const name of ["base", "height", "light"])
    await writeFile(file(name + ".png"), encodePng(flat(8, 8, [100, 100, 100])));
  await save("height.png.provenance.json", { origin });
  await save("spec.json", {
    kind: "still",
    assetId: "lamp",
    frames: { count: 1, width: 4, height: 4 },
    fields: { lightSources: ["lamp"] },
  });
  await save("derive.json", {
    maps: { height: { method: "mask-extraction", version: "1", path: "height.png" } },
    lightSources: [{ name: "lamp", mask: "light.png" }],
  });
  await writeFile(
    renderer,
    `import {copyFileSync} from 'node:fs';copyFileSync(process.argv[2],process.argv[3]);`,
  );
  await writeFile(
    provider,
    `export default {vision(){return {text:JSON.stringify({checks:['flat-albedo','normal-orientation','emissive-placement','dusk-rain','night'].map(check=>({check,passed:true,reason:'fixture'}))})}}};`,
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
  const args = [
    "materials",
    "--albedo",
    albedo,
    "--spec",
    file("spec.json"),
    "--profile",
    file("profile.json"),
    "--derivation",
    file("derive.json"),
    "--out",
    file("out"),
    "--provider-script",
    provider,
  ];
  const result = await command(args);
  await restricted(result.reportPath);
  await restricted(file("out/height@1x.png.provenance.json"));
  for (const name of ["light", "base"]) {
    const path = name + ".png.provenance.json";
    await save(path, { origin: other });
    assert.equal((await command(args, 2)).error.code, "invalid_input");
    await save(path, { origin });
  }
});
