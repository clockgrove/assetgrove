import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import {
  DIGITAL_SOURCE_TYPES,
  readDigitalSourceType,
  embedDigitalSourceType,
} from "../../src/metadata.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { TargetProfile } from "../../src/types.ts";
import { runMaterials } from "../../src/material/pipeline.ts";
import type { OutputGrant } from "../../src/types.ts";
import type { MaterialDerivation, MaterialProfile } from "../../src/material/pipeline.ts";

async function setup(
  options: { compression?: boolean; model?: boolean; qaGrant?: OutputGrant } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-material-pipeline-"));
  const albedo = createRaster(8, 4),
    height = createRaster(8, 4),
    zero = createRaster(8, 4);
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 8; x++) {
      setPixel(albedo, x, y, [80, 100, 120, 255]);
      setPixel(height, x, y, [128, 128, 128, 255]);
      setPixel(zero, x, y, [0, 0, 0, 255]);
    }
  await writeFile(
    join(dir, "albedo.png"),
    embedDigitalSourceType(encodePng(albedo), "image/png", DIGITAL_SOURCE_TYPES.human),
  );
  await writeFile(
    join(dir, "height.png"),
    embedDigitalSourceType(encodePng(height), "image/png", DIGITAL_SOURCE_TYPES.human),
  );
  await writeFile(
    join(dir, "zero.png"),
    embedDigitalSourceType(encodePng(zero), "image/png", DIGITAL_SOURCE_TYPES.human),
  );
  // Synthetic Lambert rig proves normal-driven rendering; model judgement remains scripted.
  const renderer = join(dir, "renderer.mjs");
  await writeFile(
    renderer,
    `import {readFile,writeFile} from 'node:fs/promises';
    import {decodeImage,encodePng,getPixel,setPixel} from ${JSON.stringify(new URL("../../src/image/raster.ts", import.meta.url).href)};
    const [manifest,out,scene]=process.argv.slice(2);
    const data=JSON.parse(await readFile(manifest,'utf8'));
    const rig=data.lightRig[scene];if(!rig)throw Error('missing synthetic light rig');
    const load=async channel=>decodeImage(new Uint8Array(await readFile(data.outputs.find(o=>o.channel===channel&&o.scale===1).path)));
    const albedo=await load('albedo');const normal=await load('normal');
    for(let y=0;y<albedo.height;y++)for(let x=0;x<albedo.width;x++){
      const p=getPixel(albedo,x,y),n=getPixel(normal,x,y);
      const dot=Math.max(0,rig.direction.reduce((sum,v,c)=>sum+v*(n[c]/127.5-1),0));
      setPixel(albedo,x,y,[...p.slice(0,3).map(v=>Math.round(v*(rig.ambient+rig.diffuse*dot))),p[3]]);
    }
    await writeFile(out,encodePng(albedo));console.log('rendered '+scene);`,
  );
  const config: MaterialProfile & {
    scales: (1 | 2 | 4)[];
    preview: { command: string[]; version: string };
  } = {
    channels: ["height", "normal", "emissive", "roughness", "wind"],
    scales: [1, 2],
    flickerBound: 0,
    lightRig: {
      "dusk-rain": { direction: [0, 0, 1], ambient: 0.1, diffuse: 0.5 },
      night: { direction: [0, 0, 1], ambient: 0.1, diffuse: 0.1 },
    },
    preview: {
      // A relative resource resolves from the profile's directory, though the preview runs in the report's.
      command: [process.execPath, "renderer.mjs", "{{materials}}", "{{output}}", "{{scene}}"],
      version: "synthetic-1",
    },
  };
  if (options.compression) {
    // Fake-only codec proof: this is a structural KTX2 fixture, never an actual Basis encoder.
    const compressor = join(dir, "compressor.mjs");
    await writeFile(
      compressor,
      `import {readFile,writeFile} from 'node:fs/promises'; const [input,flag]=process.argv.slice(2);const out=flag.replace(/^--output=/,'');const png=await readFile(input);const b=Buffer.alloc(133);Buffer.from([171,75,84,88,32,50,48,187,13,10,26,10]).copy(b);b.writeUInt32LE(1,16);b.writeUInt32LE(png.readUInt32BE(16),20);b.writeUInt32LE(png.readUInt32BE(20),24);b.writeUInt32LE(1,36);b.writeUInt32LE(1,40);b.writeUInt32LE(1,44);b.writeUInt32LE(104,48);b.writeUInt32LE(28,52);b.writeUInt32LE(28,104);b[116]=163;b.writeBigUInt64LE(132n,80);b.writeBigUInt64LE(1n,88);b.writeBigUInt64LE(1n,96);await writeFile(out,b);`,
    );
    config.compression = {
      command: [process.execPath, compressor, "{{input}}", "{{output}}"],
      version: "fake-ktx2-container",
    };
  }
  const profile = {
    format: "assetgrove-target-profile/2",
    name: "synthetic",
    license: "MIT",
    frames: { width: 2, height: 2 },
    style: { materials: config },
    layout: { media: "{{output.path}}", manifest: "asset.json" },
    manifest: {},
    review: { path: "review.status", pending: "pending" },
  } as TargetProfile;
  approveProfile(profile, { profileDir: dir });
  const derivation: MaterialDerivation = {
    maps: {
      height: {
        method: options.model ? "model-assisted-painting" : "mask-extraction",
        version: "painted-v1",
        path: "height.png",
      },
      normal: { method: "height-derived-normal", version: "1" },
      emissive: { method: "mask-extraction", version: "1", path: "zero.png" },
      roughness: { method: "mask-extraction", version: "1", path: "height.png" },
      wind: { method: "mask-extraction", version: "1", path: "zero.png" },
    },
  };
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: encodePng(height) }], costUsd: 0.1 }),
    vision: () => ({
      text: JSON.stringify({
        checks: [
          "flat-albedo",
          "normal-orientation",
          "emissive-placement",
          "dusk-rain",
          "night",
        ].map((check) => ({
          check,
          passed: true,
          reason: "synthetic renderer judgement",
        })),
      }),
      costUsd: 0.1,
    }),
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(1),
    routes: {
      ...defaultRoutes,
      "material-qa": {
        model: "vision",
        estimatedCostUsd: 0.1,
        providerTerms: "synthetic",
        ...(options.qaGrant && { outputGrant: options.qaGrant }),
      },
      "material-height": { model: "depth", estimatedCostUsd: 0.1, providerTerms: "synthetic" },
    },
  });
  return {
    dir,
    config,
    provider,
    call,
    options: {
      albedoPath: join(dir, "albedo.png"),
      spec: { kind: "sprite-strip", assetId: "synthetic", frames: { count: 2 } },
      profile,
      derivation,
      baseDir: dir,
      outDir: join(dir, "out"),
      call,
    },
  };
}

test("materials-refusal preserves the repainted roughness map and every previous output", async () => {
  const { options, provider } = await setup();
  const first = await runMaterials(options);
  assert.equal(first.passed, true);
  const calls = provider.calls.length;
  const file = join(options.outDir, "roughness@2x.png");
  const painted = decodeImage(await readFile(file));
  setPixel(painted, 0, 0, [100, 100, 100, 255]);
  const bytes = encodePng(painted);
  await writeFile(file, bytes);
  options.derivation.maps.roughness!.path = "out/../out/roughness@2x.png";
  const snapshot = async () =>
    Promise.all(
      (await readdir(options.outDir))
        .sort()
        .map(async (name) => [name, await readFile(join(options.outDir, name))]),
    );
  const before = await snapshot();
  await assert.rejects(runMaterials(options), { name: "InputError" });
  assert.deepEqual(new Uint8Array(await readFile(file)), new Uint8Array(bytes));
  assert.deepEqual(await snapshot(), before);
  assert.equal(provider.calls.length, calls);
});

test("materials-refusal checks linked outputs and sidecars before derivation", async () => {
  const { options, provider, dir } = await setup({ model: true, compression: true });
  const out = options.outDir;
  await mkdir(out);
  const alias = join(dir, "alias");
  await symlink(await realpath(out), alias, "junction");
  const mask = join(dir, "zero.png");
  options.derivation.lightSources = [{ name: "lamp", mask: "zero.png" }];
  options.derivation.maps.emissive!.path = "height.png";
  options.derivation.maps.wind!.path = "height.png";
  for (const name of [
    "materials.json",
    "albedo@1x.png",
    "height@2x.png.provenance.json",
    "wind@2x.ktx2",
    "normal@1x.ktx2.provenance.json",
    "night.png",
    "dusk-rain.png.provenance.json",
    "preview.html",
    "preview.html.provenance.json",
  ]) {
    const file = join(out, name);
    const source = name === "materials.json" ? options.albedoPath : mask;
    const bytes = await readFile(source);
    await link(source, file);
    await assert.rejects(
      runMaterials({
        ...options,
        spec: { ...options.spec, fields: { lightSources: ["lamp"] } },
        outDir: alias,
      }),
      { name: "InputError" },
    );
    assert.deepEqual(await readdir(out), [name]);
    assert.deepEqual(await readFile(file), bytes);
    assert.equal(provider.calls.length, 0);
    await unlink(file);
  }
});

test("model-assisted maps reserve spend and record actual model calls", async () => {
  const f = await setup({ model: true });
  const result = await runMaterials(f.options);
  assert.equal(result.passed, true);
  const report = JSON.parse(await readFile(result.reportPath, "utf8"));
  assert.equal(report.calls[0].model, "depth");
  assert.equal(report.calls[0].operation, "material-height");
  assert.equal(report.calls.length, 2);
  for (const name of ["height@1x", "normal@2x", "dusk-rain", "night"]) {
    const path = join(f.dir, "out", `${name}.png`);
    assert.equal(
      readDigitalSourceType(await readFile(path), "image/png"),
      DIGITAL_SOURCE_TYPES.composite,
    );
    const provenance = JSON.parse(await readFile(`${path}.provenance.json`, "utf8"));
    assert.equal(provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
  }
});

test("a failed mid-list compression command leaves what a serial run left, without stale sidecars", async () => {
  const f = await setup({ compression: true });
  approveProfile(f.options.profile, { profileDir: f.dir });
  const out = join(f.dir, "out");
  const renditionFiles = async () =>
    (await readdir(out)).filter((name) => /@\dx\./.test(name)).sort();
  // A full earlier run leaves every rendition, its .ktx2 and their sidecars in the same directory.
  assert.equal((await runMaterials(f.options)).passed, true);
  assert.equal((await renditionFiles()).length, 48);
  // The rerun's compressor fails on the fifth rendition (normal@1x) and runs the fake one otherwise.
  const failing = join(f.dir, "failing-compressor.mjs");
  await writeFile(
    failing,
    "const [fail]=process.argv.splice(2,1);if(process.argv[2].endsWith(fail)){console.error('cannot compress '+fail);process.exit(3)}await import('./compressor.mjs');",
  );
  f.config.compression!.command = [
    process.execPath,
    failing,
    "normal@1x.png",
    ...f.config.compression!.command.slice(2),
  ];
  approveProfile(f.options.profile, { profileDir: f.dir });
  await assert.rejects(runMaterials(f.options));
  const made = ["albedo@1x", "albedo@2x", "height@1x", "height@2x"];
  assert.deepEqual(
    await renditionFiles(),
    [...made.flatMap((name) => [`${name}.ktx2`, `${name}.png`]), "normal@1x.png"]
      .flatMap((name) => [name, `${name}.provenance.json`])
      .sort(),
  );
  const report = JSON.parse(await readFile(join(out, "materials.json"), "utf8"));
  assert.deepEqual(
    report.outputs.map((o: { path: string }) => basename(o.path)),
    [...made.flatMap((name) => [`${name}.png`, `${name}.ktx2`]), "normal@1x.png"],
  );
  // The report's steps are those a serial run had when it ran the failed command.
  const failed = JSON.parse(await readFile(join(out, "normal@1x.png.provenance.json"), "utf8"));
  assert.deepEqual(report.steps, failed.steps);
  // Its reasons after the maps' own: the range checks of the renditions made, then the failure.
  const reasons: string[] = report.qa.reasons.map((r: { check: string; reason: string }) =>
    r.check === "material-delivery" ? r.check : r.reason.split(":")[0],
  );
  assert.deepEqual(reasons.slice(reasons.indexOf("height@1x")), [
    "height@1x",
    "height@2x",
    "normal@1x",
    "material-delivery",
  ]);
});

test("material sidecars declare the licence the routes' output grants allow", async () => {
  const plain = await setup();
  const ok = await runMaterials(plain.options);
  const mit = JSON.parse(await readFile(`${ok.outputs[0]!.path}.provenance.json`, "utf8"));
  assert.equal(mit.license, "MIT");
  const f = await setup({
    qaGrant: {
      license: "CC-BY-4.0",
      plan: "free",
      commercial: true,
      relabel: false,
      attribution: "Made with Synthetic",
    },
  });
  const result = await runMaterials(f.options);
  const sidecar = JSON.parse(await readFile(`${result.outputs[0]!.path}.provenance.json`, "utf8"));
  assert.equal(sidecar.license, "CC-BY-4.0");
  assert.equal(sidecar.outputGrant.relabel, false);
  assert.equal(sidecar.outputGrant.attribution, "Made with Synthetic");
  const report = JSON.parse(await readFile(result.reportPath, "utf8"));
  assert.equal(report.license, "CC-BY-4.0");
  assert.equal(report.outputGrant.plan, "free");
});
