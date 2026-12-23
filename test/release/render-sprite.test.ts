import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BLOCK } from "../../src/gitlfs.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";
import { createRaster, decodeImage } from "../../src/image/raster.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import type { Reason } from "../../src/types.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";
import type { CliResult } from "../../src/testing/index.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";

const DECLARED = "digitalCreation";
const CAMERA = { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 };

async function setup(options: {
  camera?: Record<string, unknown>;
  style?: Record<string, unknown>;
  spec?: Record<string, unknown>;
  model?: Uint8Array;
}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "assetgrove-render-sprite-")));
  const paths = {
    dir,
    model: join(dir, "box.glb"),
    spec: join(dir, "spec.json"),
    profile: join(dir, "profile.json"),
  };
  await writeFile(
    paths.model,
    options.model ?? syntheticCharacter({ extents: [2.1, 3, 1], textureSize: 8 }),
  );
  await writeFile(paths.spec, JSON.stringify({ kind: "still", assetId: "box", ...options.spec }));
  await writeFile(
    paths.profile,
    JSON.stringify({
      ...sampleProfile({ frames: { width: 32, height: 40, maxEdge: 256, durationMs: 100 } }),
      camera: options.camera ?? CAMERA,
      ...(options.style && { style: options.style }),
    }),
  );
  return paths;
}

function renderArgs(s: Awaited<ReturnType<typeof setup>>, runs = join(s.dir, "runs")) {
  return [
    ...["render-sprite", "--model", s.model, "--spec", s.spec, "--profile", s.profile],
    ...["--runs", runs, "--digital-source-type", DECLARED, "--json"],
  ];
}

async function staged(result: CliResult) {
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const runDir = result.json?.["runDir"] as string;
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  const png = decodeImage(new Uint8Array(await readFile(join(runDir, "c1.png"))));
  return { runDir, candidate: run.candidates[0], png };
}

test("render-sprite refuses an invalid camera", async () => {
  const project = tempProject();
  try {
    const bad = await setup({ camera: { ...CAMERA, elevationDeg: 120 } });
    assert.equal((await project.cli(renderArgs(bad))).code, 2);
  } finally {
    project.close();
  }
});

test("render-sprite refuses an anchor that is not a pixel", async () => {
  const project = tempProject();
  try {
    const bad = await setup({ spec: { anchor: { x: 15.5, y: 34.25 } } });
    const result = await project.cli(renderArgs(bad));
    assert.equal(result.code, 2);
    assert.match(result.stdout + result.stderr, /anchor must be a pixel/);
  } finally {
    project.close();
  }
});

test("the profile's light reaches the render", async () => {
  const project = tempProject();
  try {
    const lit = (light: Record<string, unknown>) =>
      setup({ camera: { ...CAMERA, yawDeg: 30, elevationDeg: 30, light } });
    const a = await lit({ direction: [1, 1, 1], ambient: 0.2 });
    const b = await lit({ direction: [-1, 1, 0], ambient: 0.6 });
    const first = await staged(await project.cli(renderArgs(a)));
    const second = await staged(await project.cli(renderArgs(b)));
    assert.deepEqual(first.candidate.provenance.parameters.camera.light.ambient, 0.2);
    assert.notDeepEqual(first.png.data, second.png.data);
  } finally {
    project.close();
  }
});

test("a still renders the box at its scale with the ground point at its base, the same each time", async () => {
  const project = tempProject();
  try {
    const s = await setup({});
    const first = await staged(await project.cli(renderArgs(s, join(s.dir, "a"))));
    const second = await staged(await project.cli(renderArgs(s, join(s.dir, "b"))));
    assert.notEqual(first.runDir, second.runDir);
    assert.equal(first.candidate.sha256, second.candidate.sha256);
    assert.deepEqual(first.png.data, second.png.data);

    // A 2.1 x 3 box at 10 pixels per unit: 21 x 30 pixels, the ground point at its horizontal centre.
    const { png, candidate } = first;
    assert.deepEqual([png.width, png.height], [32, 40]);
    const { bounds, groundPoint } = candidate.fields;
    assert.deepEqual([bounds.width, bounds.height], [21, 30]);
    assert.deepEqual(groundPoint, { x: bounds.x + 10, y: bounds.y + 29 });
    assert.deepEqual(candidate.fields.anchor, groundPoint);
    assert.equal(candidate.provenance.parameters.camera.light.ambient, 0.35);
  } finally {
    project.close();
  }
});

test("a binary, crisp, palette style leaves only opaque palette pixels", async () => {
  const project = tempProject();
  try {
    const palette = ["#c03030", "#30c030", "#202020"];
    const s = await setup({
      style: { alpha: { mode: "binary" }, edges: "crisp", color: { rule: "palette", palette } },
      camera: { ...CAMERA, yawDeg: 30, elevationDeg: 30 },
    });
    const { png } = await staged(await project.cli(renderArgs(s)));
    const allowed = new Set(palette.map((hex) => Number.parseInt(hex.slice(1), 16)));
    let visible = 0;
    for (let i = 0; i < png.data.length; i += 4) {
      const alpha = png.data[i + 3] as number;
      assert.ok(alpha === 0 || alpha === 255, `alpha ${alpha}`);
      if (alpha === 0) continue;
      visible++;
      const rgb = (png.data[i]! << 16) | (png.data[i + 1]! << 8) | png.data[i + 2]!;
      assert.ok(allowed.has(rgb), `colour ${rgb.toString(16)}`);
    }
    assert.ok(visible > 100);
  } finally {
    project.close();
  }
});

test("a strip spec renders the clip as frames, with the model in provenance", async () => {
  const project = tempProject();
  try {
    const model = syntheticCharacter({
      extents: [2.1, 3, 1],
      clips: [{ name: "walk", durationS: 0.4, loopClosed: true }],
    });
    const s = await setup({
      model,
      spec: { kind: "sprite-strip", animationFamily: "walk", frames: { count: 4 } },
    });
    const { candidate, png } = await staged(await project.cli(renderArgs(s)));
    assert.equal(png.width, 128);
    assert.deepEqual(candidate.fields.frames, { count: 4, width: 32, height: 40, durationMs: 100 });
    assert.deepEqual(candidate.provenance.editableSource, {
      path: s.model,
      sha256: createHash("sha256").update(model).digest("hex"),
      format: "glb",
      tag: "walk",
      frames: [0, 1, 2, 3],
      durationsMs: [100, 100, 100, 100],
    });
    assert.deepEqual(candidate.provenance.models, []);

    await writeFile(
      s.spec,
      JSON.stringify({ kind: "sprite-strip", assetId: "box", animationFamily: "run" }),
    );
    assert.equal((await project.cli(renderArgs(s))).code, 2);
  } finally {
    project.close();
  }
});

test("a rendered sprite is pickable and the pick records the model as its source", async () => {
  const project = tempProject();
  try {
    project.writeSettings();
    await writeFile(join(project.dir, ".gitattributes"), BLOCK);
    const s = await setup({});
    const inProject = join(project.dir, "assets", "source", "box.glb");
    await mkdir(dirname(inProject), { recursive: true });
    await writeFile(inProject, await readFile(s.model));
    const { runDir, candidate } = await staged(
      await project.cli(renderArgs({ ...s, model: inProject })),
    );
    const picked = await project.cli([
      ...["pick", "--run", runDir, "--candidate", "c1", "--target", project.dir, "--json"],
    ]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    const provenance = JSON.parse(
      await readFile(join(project.dir, "assets", "box.png.provenance.json"), "utf8"),
    );
    assert.equal(provenance.editableSource.format, "glb");
    assert.equal(provenance.editableSource.path, "source/box.glb");
    assert.equal(provenance.editableSource.sha256, candidate.provenance.editableSource.sha256);
  } finally {
    project.close();
  }
});

async function refused(model: Uint8Array, names: string[], suffix = ".glb") {
  const project = tempProject();
  try {
    const s = await setup({ model });
    s.model = join(s.dir, `model${suffix}`);
    await writeFile(s.model, model);
    const result = await project.cli(renderArgs(s));
    assert.equal(result.code, 2);
    for (const name of names) assert.ok((result.stdout + result.stderr).includes(name), name);
  } finally {
    project.close();
  }
}

test("1328-image refuses an unsupported texture by image name", async () => {
  const glb = parseGlb(syntheticCharacter());
  const image = glb.json.images![0]!;
  Object.assign(image, { name: "leaf", mimeType: "image/webp" });
  const view = glb.json.bufferViews![image.bufferView!]!;
  const bytes = encodeWebpLossless(createRaster(2, 2));
  glb.bin.set(bytes, view.byteOffset);
  view.byteLength = bytes.length;
  await refused(writeGlb(glb), ["leaf", "image/webp"]);
  for (const extension of ["EXT_texture_webp", "KHR_texture_basisu"]) {
    glb.json.textures = [{ extensions: { [extension]: { source: 0 } } }];
    glb.json.extensionsRequired = [extension];
    image.mimeType = extension === "EXT_texture_webp" ? "image/webp" : "image/ktx2";
    await refused(writeGlb(glb), ["leaf", extension]);
  }
});

test("1328-avif refuses an alternate image even with a PNG fallback", async () => {
  const glb = parseGlb(syntheticCharacter());
  glb.json.images!.push({ name: "leaf", uri: "leaf.avif", mimeType: "image/avif" });
  glb.json.extensionsUsed = ["EXT_texture_avif"];
  glb.json.textures = [{ source: 0, extensions: { EXT_texture_avif: { source: 1 } } }];
  await refused(writeGlb(glb), ["leaf", "EXT_texture_avif"]);
});

test("1328-required refuses each required extension the sprite renderer cannot read", async () => {
  for (const extension of [
    "EXT_mesh_gpu_instancing",
    "KHR_draco_mesh_compression",
    "EXT_meshopt_compression",
  ]) {
    const glb = parseGlb(syntheticCharacter());
    glb.json.extensionsRequired = [extension];
    await refused(writeGlb(glb), [extension]);
  }
});

test("1328-format names the input format and export target", async () => {
  for (const format of [".gltf", "FBX", "OBJ"]) {
    await refused(
      new Uint8Array([1]),
      [format, ".glb"],
      format === ".gltf" ? ".GLTF" : "." + format.toLowerCase(),
    );
  }
});

test("1328-unsupported marks each missing effect on the staged clip", async () => {
  const project = tempProject();
  try {
    const glb = parseGlb(
      syntheticCharacter({
        extents: [2.1, 3, 1],
        clips: [{ name: "walk", durationS: 0.4, loopClosed: true }],
      }),
    );
    const material = glb.json.materials![0]!;
    material.alphaMode = "BLEND";
    Object.assign(material.pbrMetallicRoughness!.baseColorTexture!, {
      extensions: { KHR_texture_transform: { offset: [0.5, 0] } },
    });
    glb.json.animations![0]!.channels[0]!.target.path = "weights";
    const s = await setup({
      model: writeGlb(glb),
      spec: { kind: "sprite-strip", animationFamily: "walk", frames: { count: 4 } },
    });
    const { candidate } = await staged(await project.cli(renderArgs(s)));
    const failed = (candidate.reasons as Reason[]).filter((r) => !r.passed);
    assert.equal(failed.length, 3);
    for (const name of ["BLEND", "KHR_texture_transform", "morph weights"]) {
      assert.ok(failed.some((r) => r.reason.includes(name)));
    }
  } finally {
    project.close();
  }
});

test("render-sprite refuses unchecked painted words", async (t) => {
  const project = tempProject();
  t.after(() => project.close());
  const s = await setup({ spec: { paintedWords: ["OPEN"] } });
  const r = await project.cli(renderArgs(s));
  assert.equal((r.json?.["error"] as { code: string } | undefined)?.code, "invalid_input");
});
