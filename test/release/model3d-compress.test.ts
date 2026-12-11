/**
 * Compressed 3D hand-off (#732): meshopt geometry and KTX2 textures, each asked for on its own in
 * `model3d.handoff`; core's checks measure a compressed `.glb` as the uncompressed one; the output
 * passes the Khronos validator and the same input gives the same bytes.
 */
import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { InputError } from "../../src/errors.ts";
import { encodePng } from "../../src/image/raster.ts";
import { compressGlb } from "../../src/model3d/compress.ts";
import { coreModelChecks } from "../../src/model3d/core-checks.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { handoffSettings, shapeModelHandoff } from "../../src/model3d/handoff.ts";
import { validatorCheck } from "../../src/model3d/qa.ts";
import { cli } from "../../src/testing/cli.ts";
import type { AssetSpec, TargetProfile } from "../../src/types.ts";
import { checkerPng, lodModel } from "../fixtures/lod.ts";
import { PALETTE, drawSubject, writeStyleBible } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/model3d-script.ts", import.meta.url));
const VALIDATOR = fileURLToPath(new URL("../fixtures/validator-3d.ts", import.meta.url));
approve(SCRIPT);

const MESHOPT = "EXT_meshopt_compression";
const BASISU = "KHR_texture_basisu";

const profileWith = (handoff?: Record<string, unknown>) =>
  ({
    format: "assetgrove-target-profile/1",
    name: "synthetic-grove-3d",
    license: "MIT",
    values: { creator: "Synthetic Grove" },
    frames: { width: 32, height: 32 },
    model3d: {
      format: "glb",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      forward: "+z",
      units: "m",
      turntable: { sizePx: 64 },
      ...(handoff && { handoff }),
    },
  }) as unknown as TargetProfile;

const spec = { kind: "prop-3d", assetId: "orb", heightM: 1 } as unknown as AssetSpec;
const required = (bytes: Uint8Array) => parseGlb(bytes).json["extensionsRequired"];

test("core's checks measure a meshopt and KTX2 .glb as the same model uncompressed", async () => {
  const plain = lodModel({ rigged: true });
  const { bytes } = await compressGlb("orb.glb", plain, {
    meshopt: true,
    ktx2: { mode: "uastc", mipmaps: true },
  });
  assert.deepEqual(required(bytes), [MESHOPT, BASISU]);
  const profile = profileWith();
  const before = await coreModelChecks({ bytes: plain, profile, spec });
  const after = await coreModelChecks({ bytes, profile, spec });
  assert.deepEqual(
    after.map((r) => r.check),
    [
      "glb-container",
      ...["triangles", "textureMaxPx", "materials", "bones", "lods"].map((k) => `budget-${k}`),
      "bounds",
    ],
  );
  assert.deepEqual(after, before);
});

test("meshopt and KTX2 are each asked for on their own, and the same input gives the same bytes", async () => {
  const input = { bytes: lodModel({ rigged: true }), fields: { bounds: {} }, sidecars: [] };
  for (const [handoff, extensions, mimeType] of [
    [{ meshopt: true }, [MESHOPT], "image/png"],
    [{ ktx2: true }, [BASISU], "image/ktx2"],
  ] as const) {
    const profile = profileWith(handoff);
    const first = await shapeModelHandoff(profile, input);
    const second = await shapeModelHandoff(profile, input);
    assert.deepEqual(first.bytes, second.bytes);
    assert.deepEqual(required(first.bytes), extensions);
    assert.equal(parseGlb(first.bytes).json.images?.[0]?.mimeType, mimeType);
    assert.equal((await validatorCheck(first.bytes)).passed, true);
  }
  const ktx2 = await shapeModelHandoff(profileWith({ ktx2: true }), input);
  assert.deepEqual(ktx2.fields["compression"], {
    meshopt: false,
    ktx2: {
      mode: "uastc",
      mipmaps: true,
      encoder: "ktx2-encoder 0.6.0",
      textures: [{ image: 0, colorSpace: "srgb", rmse: 0.031, maxRmse: 4 }],
    },
  });
  const plain = await shapeModelHandoff(profileWith(), input);
  assert.equal(plain.bytes, input.bytes);
  assert.equal(plain.fields["compression"], undefined);
});

test("the rewrite keeps a side image beside the .glb by uri and each node's MSFT_lod", async () => {
  const glb = parseGlb(lodModel({ external: { uri: "orb.groom.png" } }));
  const nodes = glb.json.nodes ?? [];
  nodes.push({ name: "orb-lod1", mesh: nodes[0]?.mesh });
  nodes[0] = { ...nodes[0], extensions: { MSFT_lod: { ids: [nodes.length - 1] } } };
  glb.json.extensionsUsed = ["MSFT_lod"];
  const side = checkerPng(8);
  const out = await shapeModelHandoff(profileWith({ meshopt: true, ktx2: true }), {
    bytes: writeGlb(glb),
    fields: {},
    sidecars: [{ name: "orb.groom.png", bytes: side, mediaType: "image/png", field: "groom" }],
  });
  const json = parseGlb(out.bytes).json;
  assert.deepEqual(json.images?.[1], { mimeType: "image/png", uri: "orb.groom.png" });
  assert.deepEqual(json.nodes?.[0]?.extensions?.["MSFT_lod"], { ids: [nodes.length - 1] });
  assert.ok(json.extensionsUsed?.includes("MSFT_lod"));
  assert.equal(out.sidecars[0]?.bytes, side);
});

test("the rewrite keeps an extension glTF-Transform does not read, on the root and a material", async () => {
  const glb = parseGlb(lodModel());
  const vendor = { VENDOR_thing: { level: 3 } };
  glb.json.extensions = { ...glb.json.extensions, ...vendor };
  glb.json.materials![0] = { ...glb.json.materials![0], extensions: vendor };
  glb.json.extensionsUsed = [...(glb.json.extensionsUsed ?? []), "VENDOR_thing"];
  const { bytes } = await compressGlb("orb.glb", writeGlb(glb), {
    meshopt: true,
    ktx2: {
      mode: "uastc",
      mipmaps: false,
    },
  });
  const json = parseGlb(bytes).json;
  const root = json.extensions as Record<string, unknown> | undefined;
  assert.deepEqual(root?.["VENDOR_thing"], vendor.VENDOR_thing);
  const material = json.materials?.[0]?.extensions as Record<string, unknown> | undefined;
  assert.deepEqual(material?.["VENDOR_thing"], vendor.VENDOR_thing);
  assert.ok(json.extensionsUsed?.includes("VENDOR_thing"));
});

test("with ktx2 on, a material texture that is neither PNG nor JPEG refuses the hand-off", async () => {
  const glb = parseGlb(lodModel());
  glb.json.images![0] = { ...glb.json.images![0], mimeType: "image/webp" };
  await assert.rejects(
    compressGlb("orb.glb", writeGlb(glb), {
      meshopt: false,
      ktx2: { mode: "uastc", mipmaps: false },
    }),
    (e) => e instanceof InputError && /image 0 is image\/webp/.test(e.message),
  );
});

test("a KTX2 texture outside maxRmse refuses the hand-off", async () => {
  const input = { bytes: lodModel(), fields: {}, sidecars: [] };
  await assert.rejects(
    shapeModelHandoff(profileWith({ ktx2: { mode: "etc1s", maxRmse: 0 } }), input),
    InputError,
  );
});

test("a malformed meshopt or ktx2 setting is refused when the profile is read", () => {
  for (const handoff of [{ meshopt: "yes" }, { ktx2: { mode: "astc" } }, { ktx2: { srgb: 1 } }]) {
    assert.throws(() => handoffSettings(profileWith(handoff)), InputError);
  }
});

test("pick hands off a compressed .glb that core's checks measure as the staged one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-compress-"));
  await mkdir(join(dir, "refs"));
  const roles = ["turnaround-front", "turnaround-side", "turnaround-back"];
  for (const [i, role] of roles.entries()) {
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  }
  await writeStyleBible(join(dir, "BIBLE.md"), {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references: roles.map((role, i) => ({
      path: `refs/${role}.png`,
      role,
      subject: "fern",
      view: ["front", "left", "back"][i],
    })),
    perspective: "refs/turnaround-front.png",
    subjects: { fern: { description: "a lean grey fox with a dark mask and a ringed tail" } },
  });
  const characterSpec = {
    kind: "character-3d",
    assetId: "fern",
    subject: "fern",
    gait: "biped",
    clips: ["idle"],
    heightM: 0.5,
  };
  await writeFile(join(dir, "spec.json"), JSON.stringify(characterSpec));
  const profile = {
    ...profileWith({ meshopt: true, ktx2: true }),
    layout: {
      media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "characters/{{spec.assetId}}/manifest.json",
    },
    manifest: {
      assetId: "{{spec.assetId}}",
      source: { path: "{{output.path}}", mediaType: "{{output.mediaType}}" },
      license: "{{profile.license}}",
      review: { status: "pending" },
      model: { clips: "{{output.clips}}", bounds: "{{output.bounds}}" },
      compression: "{{output.compression}}",
      contentHash: "{{output.sha256}}",
    },
    review: { path: "review.status", pending: "pending" },
    validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] },
  } as TargetProfile;
  await writeFile(join(dir, "profile.json"), JSON.stringify(profile));
  const target = join(dir, "target");
  gitTarget(target);
  approveProfile(profile, { targetDir: target });
  const env = { ...process.env };
  for (const name of ["VERCEL_AI_GATEWAY_API_KEY", "TRIPO_API_KEY", "MESHY_API_KEY"])
    delete env[name];
  const staged = await cli(
    [
      ...["stage", "--spec", join(dir, "spec.json"), "--bible", join(dir, "BIBLE.md")],
      ...["--profile", join(dir, "profile.json"), "--runs", join(dir, "runs")],
      ...["--provider-script", SCRIPT, "--candidates", "1", "--json"],
    ],
    { env },
  );
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const run = JSON.parse(staged.stdout);
  const runDir = join(dir, "runs", run.runId);
  const picked = await cli(
    ["pick", "--run", runDir, "--candidate", "c1", "--target", target, "--json"],
    { env },
  );
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);

  const written = new Uint8Array(await readFile(join(target, "characters/fern/fern.glb")));
  assert.deepEqual(required(written), [MESHOPT, BASISU]);
  assert.equal((await validatorCheck(written)).passed, true);
  const manifest = JSON.parse(
    await readFile(join(target, "characters/fern/manifest.json"), "utf8"),
  );
  assert.equal(manifest.compression.meshopt, true);
  assert.equal(manifest.compression.ktx2.textures.length, 1);
  const original = new Uint8Array(await readFile(join(runDir, run.candidates[0].file)));
  const s = characterSpec as unknown as AssetSpec;
  const measured = (bytes: Uint8Array) =>
    coreModelChecks({ bytes, profile, spec: s, clips: false }).then((reasons) =>
      reasons.filter((r) => r.check.startsWith("budget-") || r.check === "bounds"),
    );
  const after = await measured(written);
  assert.equal(after.length, 6);
  assert.deepEqual(after, await measured(original));
});
