import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { parseCard } from "../../src/library/card.ts";
import { libraryConfig, scanLibrary } from "../../src/library/write.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve, HEADLESS_OPERATOR } from "../fixtures/env.ts";
import { OVERLAP_TIMEOUT, overlap } from "../fixtures/overlap.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { BUILTIN_TEMPLATES } from "../../src/animation/templates.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

/**
 * A library holding fern's walk in the given facings (each strip 4 frames of 32px, its provenance
 * beside it unless `provenance` is false), a profile that sets four facings and the command's arguments.
 */
async function world(facings = ["east"], provenance = true, oneShot = false) {
  const w = await syntheticWorld();
  const profile = {
    ...w.profile,
    animation: {
      facings: { set: "four" },
      ...(oneShot && {
        templates: [
          { ...BUILTIN_TEMPLATES.find((t) => t.name === "idle")!, name: "settle", loop: false },
        ],
      }),
    },
  };
  const root = libraryConfig(profile, w.targetDir).root;
  await mkdir(root, { recursive: true });
  const strip = createRaster(128, 32);
  for (let f = 0; f < 4; f++)
    for (let y = 8; y < 28; y++)
      for (let x = 6; x < 14 + f * 2; x++) setPixel(strip, f * 32 + x, y, [200, 40, 40, 255]);
  for (const facing of facings) {
    const id = `fern-walk-${facing}`;
    await writeFile(join(root, `${id}.png`), encodePng(strip));
    if (provenance)
      await writeFile(
        join(root, `${id}.png.provenance.json`),
        JSON.stringify({
          digitalSourceType: DIGITAL_SOURCE_TYPES.human,
          parameters: { frame: { width: 32, height: 32 }, frameCount: 4 },
        }),
      );
    await writeFile(
      join(root, `${id}.md`),
      `---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: Fern walk ${facing}\nkind: sprite-strip\nsubject: fern\nanimationFamily: walk-${facing}\naction: walk\nfacing: ${facing}\nresource: ${id}.png\n---\n`,
    );
  }
  const files = {
    spec: join(w.dir, "spec.json"),
    bible: await syntheticBibleMd(w),
    profile: join(w.dir, "profile.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: "fern",
      action: "walk",
      template: oneShot ? "settle" : "none",
      frames: { count: 6 },
    }),
  );
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const inputs = ["--spec", files.spec, "--bible", files.bible, "--profile", files.profile];
  const imports = ["--imports", join(w.dir, "imports")];
  const target = ["fill-facings", "--target", w.targetDir];
  const args = [...target, ...inputs, "--runs", w.runsDir, ...imports];
  return { w, args, sheetArgs: ["generate-sheet", ...inputs, ...imports], files };
}

const sheet = (count: number) =>
  Buffer.from(
    syntheticSheet({ families: [{ name: "walk", count, facing: 1, walk: false }] }).png,
  ).toString("base64");

const png = sheet(6);

const HELD = `import { readFileSync } from "node:fs";
const data = JSON.parse(readFileSync(import.meta.filename + ".json", "utf8"));
const { hold } = await import(data.overlap);
const bytes = Uint8Array.from(Buffer.from(data.png, "base64"));
export default { image: hold(() => ({ images: [{ mediaType: "image/png", bytes }], ...("costUsd" in data && { costUsd: data.costUsd }) })),
  vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }) };`;

/** A script whose sheets are held until `overlap.expect`'s count are in flight, each at `costUsd`;
 * its text is the fixed HELD, which reads its data from `<module>.json` beside it. */
async function heldScript(dir: string, costUsd?: number) {
  const path = join(dir, "script.mjs");
  const overlap = pathToFileURL(join(import.meta.dirname, "../fixtures/overlap.ts")).href;
  await writeFile(`${path}.json`, JSON.stringify({ overlap, png, costUsd }));
  await writeFile(path, HELD);
  approve(path);
  return path;
}

test("fill-facings directions share one Budget", OVERLAP_TIMEOUT, async () => {
  const { w, args } = await world();
  const cap = JSON.parse((await cli([...args, "--dry-run", "--json"])).stdout).plan.estimateUsd;
  // Both sheets settle at 0.6 of a cap that fits the forecast: one Budget leaves no grouping room.
  const path = await heldScript(w.dir, (cap + 0.01) * 0.6);
  overlap.expect(2);
  const r = await cli([...args, "--provider-script", path, "--cap", `${cap + 0.01}`, "--json"]);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const failed = JSON.parse(r.stdout).imports.map((i: { failed?: string }) => !!i.failed);
  assert.deepEqual(failed, [false, true, true], r.stdout);
  // Each sheet's overrun is in the run's output, with its model and settled amount.
  const settled = `$${((cap + 0.01) * 0.6).toFixed(4)}`;
  const lines = r.stderr.split("\n").filter((l) => l.startsWith("overrun:"));
  assert.equal(
    lines.filter((l) => l.includes("gemini-nano-banana-3") && l.includes(settled)).length,
    2,
  );
});

const CAMERA = { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 };

/**
 * An empty four-facing library and fern as a rigged box (2.1 x 3 x 1 units unless `extents` says)
 * with a block on its front (+z), rendered into 32x40 frames at `camera`; the spec names the model.
 */
async function renderWorld(
  options: {
    extents?: [number, number, number];
    generateFacings?: string[];
    camera?: Record<string, unknown> | null;
    clip?: string;
    declared?: boolean;
  } = {},
) {
  const { w, args } = await world([]);
  const specPath = args[args.indexOf("--spec") + 1] as string;
  const profilePath = args[args.indexOf("--profile") + 1] as string;
  const model = syntheticCharacter({
    extents: options.extents ?? [2.1, 3, 1],
    marker: { centre: [0.3, 2, 0.65], extents: [0.4, 0.4, 0.3] },
    clips: [{ name: options.clip ?? "walk", durationS: 0.4, loopClosed: true }],
  });
  // The model is the families' editable source, so it lives in the library.
  const modelPath = join(libraryConfig(w.profile, w.targetDir).root, "fern.glb");
  await mkdir(dirname(modelPath), { recursive: true });
  await writeFile(modelPath, model);
  const spec = {
    kind: "sprite-strip",
    assetId: "fern",
    action: "walk",
    template: "none",
    model: relative(dirname(specPath), modelPath),
    frames: { count: 4 },
    ...(options.generateFacings && { generateFacings: options.generateFacings }),
  };
  await writeFile(specPath, JSON.stringify(spec));
  // The synthetic validator's binary-alpha and palette rules are a 2D sheet's; a render is antialiased.
  const { validator: _, ...base } = JSON.parse(await readFile(profilePath, "utf8"));
  const camera = options.camera === undefined ? CAMERA : options.camera;
  const profile = {
    ...base,
    frames: { ...base.frames, width: 32, height: 40 },
    ...(camera && { camera }),
  };
  await writeFile(profilePath, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const imports = args[args.indexOf("--imports") + 1] as string;
  const full = [
    ...args,
    ...(options.declared === false ? [] : ["--digital-source-type", "digitalCreation"]),
    "--json",
  ];
  return { w, args: full, spec, profile, model, modelPath, imports };
}

/** Confirms an import's proposed grouping and writes it into the target, returning each family's files. */
async function writeImport(importDir: string, target: string) {
  const path = join(importDir, "grouping.json");
  const grouping = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...grouping, status: "confirmed" }));
  const written = await cli([
    ...["write-families", "--import", importDir, "--target", target, "--json"],
  ]);
  assert.equal(written.code, 0, written.stdout + written.stderr);
  return JSON.parse(written.stdout).families as Array<{
    name: string;
    animation: { template?: string; templateSource: string };
    result: { mediaPath: string; manifestPath: string; provenancePath?: string };
  }>;
}

const modelDeclaration = {
  value: DIGITAL_SOURCE_TYPES.human,
  declaredBy: `process:headless:${HEADLESS_OPERATOR}`,
};

async function modelFamilies(mode: "declared" | "embedded" | "mirror" = "declared") {
  const { w, args, modelPath, model } = await renderWorld({
    declared: mode !== "embedded",
    ...(mode !== "mirror" && { generateFacings: ["east", "west"] }),
  });
  if (mode === "embedded")
    await writeFile(
      modelPath,
      embedDigitalSourceType(model, "model/gltf-binary", DIGITAL_SOURCE_TYPES.human),
    );
  const filled = await cli(args);
  assert.equal(filled.code, 0, filled.stdout + filled.stderr);
  const imports: { how: string; importDir: string }[] = JSON.parse(filled.stdout).imports;
  const families = [];
  for (const { how, importDir } of imports) {
    if (how !== "render") continue;
    const record = JSON.parse(await readFile(join(importDir, "import.json"), "utf8"));
    for (const { result, name } of await writeImport(importDir, w.targetDir)) {
      const provenance = result.provenancePath
        ? JSON.parse(await readFile(result.provenancePath, "utf8"))
        : JSON.parse(await readFile(result.manifestPath, "utf8")).provenance.generated;
      families.push({ name, record, provenance, media: result.mediaPath });
    }
  }
  assert.equal(families.length, 4);
  return { families, root: libraryConfig(w.profile, w.targetDir).root };
}

test("rendered directions retain the declaration in imports, provenance, cards and credits", async () => {
  const { root, families } = await modelFamilies();
  const { cards } = scanLibrary(root);
  assert.equal(cards.length, 4);
  for (const { dir, id } of cards) {
    const path = join(dir, `${id}.md`);
    assert.deepEqual(parseCard(await readFile(path, "utf8"), path).data["origin"], {
      kind: "human-made",
      digitalSourceType: modelDeclaration.value,
      evidence: `Declared ${modelDeclaration.value} by ${modelDeclaration.declaredBy}`,
    });
  }
  for (const { record, provenance } of families) {
    assert.deepEqual(record.sourceDeclaration, modelDeclaration);
    assert.deepEqual(provenance.sourceDeclaration, modelDeclaration);
  }
  const report = JSON.parse(await readFile(join(root, "credits.report.json"), "utf8"));
  assert.equal(report.assets.length, 4);
  for (const asset of report.assets) assert.equal(asset.origin, "human-made");
});

test("embedded-model metadata marks the strip without a declaration", async () => {
  for (const { record, provenance, media } of (await modelFamilies("embedded")).families) {
    assert.equal(
      readDigitalSourceType(await readFile(media), "image/png"),
      DIGITAL_SOURCE_TYPES.human,
    );
    for (const data of [record, provenance]) {
      assert.equal(data.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
      assert.equal(data.sourceDeclaration, undefined);
    }
  }
});

test("mirrored-model directions carry no declaration from the rendered family", async () => {
  const { families } = await modelFamilies("mirror");
  const west = families.find((f) => f.name === "walk-west");
  assert.ok(west?.provenance.parameters.mirrorOf);
  assert.equal(west.provenance.sourceDeclaration, undefined);
  assert.equal(west.provenance.origin, undefined);
});
