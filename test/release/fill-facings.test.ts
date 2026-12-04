import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { flipRaster, handednessVerdict } from "../../src/animation/handedness.ts";
import { createRaster, decodePng, encodePng, opaqueBox, setPixel } from "../../src/image/raster.ts";
import type { StabilityEntry } from "../../src/qa/stability.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { Route } from "../../src/routes.ts";
import { libraryConfig } from "../../src/library/write.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

/**
 * A library holding fern's walk in the given facings (each strip 4 frames of 32px, its provenance
 * beside it unless `provenance` is false), a profile that sets four facings and the command's arguments.
 */
async function world(facings = ["east"], provenance = true) {
  const w = await syntheticWorld();
  const profile = { ...w.profile, animation: { facings: { set: "four" } } };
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
      template: "none",
      frames: { count: 6 },
    }),
  );
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const args = [
    ...["fill-facings", "--target", w.targetDir, "--spec", files.spec, "--bible", files.bible],
    ...["--profile", files.profile, "--runs", w.runsDir, "--imports", join(w.dir, "imports")],
  ];
  return { w, args };
}

const sheet = (count: number) =>
  Buffer.from(
    syntheticSheet({ families: [{ name: "walk", count, facing: 1, walk: false }] }).png,
  ).toString("base64");
const png = sheet(6);

/**
 * A provider script whose image calls answer with `sheets` in turn (base64 PNGs) and log each
 * prompt and reference count to `log`; its grouping names the six frames.
 */
async function script(dir: string, sheets: string[], log: string) {
  const path = join(dir, "script.mjs");
  await writeFile(
    path,
    `import { appendFileSync } from "node:fs";
     const sheets = ${JSON.stringify(sheets)}; let n = 0;
     export default {
       image: (r) => {
         appendFileSync(${JSON.stringify(log)}, JSON.stringify({ prompt: r.prompt, references: r.references.length }) + "\\n");
         return { images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from(sheets[n++ % sheets.length], "base64")) }] };
       },
       vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }) };`,
  );
  approve(path);
  return path;
}

test("fill-facings --dry-run mirrors the west of the east that exists, generates north and south and spends nothing", async () => {
  const bare = await world(["east"], false);
  const refused = await cli([...bare.args, "--dry-run", "--json"]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stdout + refused.stderr, /fern-walk-east.*declares no digital source type/);
  const { w, args } = await world();
  const r = await cli([...args, "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.deepEqual(
    d.steps.map((s: { facing: string; how: string; from?: { assetId: string } }) => [
      s.facing,
      s.how,
      s.from?.assetId,
    ]),
    [
      ["north", "generate", undefined],
      ["south", "generate", undefined],
      ["west", "mirror", "fern-walk-east"],
    ],
  );
  assert.equal(d.plan.sheets, 2);
  assert.equal(
    d.plan.perCall.filter((c: { operation: string }) => c.operation === "sheet").length,
    2,
  );
  assert.equal((await readdir(w.dir)).includes("imports"), false);
});

test("fill-facings generates each missing direction and imports the west as a mirror of the library's east", async () => {
  const { w, args } = await world();
  const path = join(w.dir, "script.mjs");
  await writeFile(
    path,
    `export default { image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from("${png}", "base64")) }] }),
       vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }) };`,
  );
  approve(path);
  const r = await cli([...args, "--provider-script", path, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const made = d.imports as { facing: string; how: string; importDir: string }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how]),
    [
      ["west", "mirror"],
      ["north", "generate"],
      ["south", "generate"],
    ],
  );
  const west = JSON.parse(
    await readFile(join(made[0]?.importDir as string, "grouping.json"), "utf8"),
  );
  assert.deepEqual(
    west.families.map((f: { facing: string; name: string; template: string }) => [
      f.facing,
      f.name,
      f.template,
    ]),
    [["west", "walk-west", "none"]],
  );
});

test("fill-facings mirrors a direction it generates in the same request, and sends the existing directions and the style references", async () => {
  const { w, args } = await world(["north", "south"]);
  // A style reference in the bible goes on each generated facing's sheet call.
  await writeFile(join(w.bibleDir, "style.png"), encodePng(createRaster(16, 16)));
  await syntheticBibleMd(w, (b) => {
    b.anchors.positive.push({ path: "style.png", role: "style" });
    b.styleReferences = [{ anchor: "style.png", rights: "own" }];
  });
  const log = join(w.dir, "image-calls.jsonl");
  const r = await cli([...args, "--provider-script", await script(w.dir, [png], log), "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const made = JSON.parse(r.stdout).imports as { facing: string; how: string; importDir: string }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how]),
    [
      ["east", "generate"],
      ["west", "mirror"],
    ],
  );
  assert.equal(made[1]?.importDir, made[0]?.importDir);
  const grouping = JSON.parse(
    await readFile(join(made[0]?.importDir as string, "grouping.json"), "utf8"),
  );
  assert.deepEqual(grouping.families.at(-1), {
    name: "walk-west",
    mirrorOf: "walk",
    action: "walk",
    facing: "west",
    reason: "The horizontal mirror of the generated walk facing east, each frame flipped in place.",
    template: "none",
  });
  const [call] = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.match(call.prompt, /existing direction north, existing direction south/);
  assert.match(call.prompt, /facing east/);
  assert.match(call.prompt, /Reference image \d+ is the game's approved art/);
});

test("fill-facings lists a direction whose sheet does not slice as failed with its spend, runs the others and exits 5", async () => {
  const { w, args } = await world();
  const log = join(w.dir, "image-calls.jsonl");
  const path = await script(w.dir, [png, sheet(4)], log);
  const r = await cli([...args, "--provider-script", path, "--json"]);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const made = d.imports as { facing: string; how: string; failed?: string; spentUsd?: number }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how, i.failed !== undefined]),
    [
      ["west", "mirror", false],
      ["north", "generate", false],
      ["south", "generate", true],
    ],
  );
  assert.match(made[2]?.failed as string, /slicing found 4 figures/);
  assert.equal(typeof made[2]?.spentUsd, "number");
});

/** `world(facings)` whose lock gives fern a sword on its right, and a script whose `decide` is `decide`. */
async function sidedWorld(facings: string[], decide: string) {
  const { w, args } = await world(facings);
  await syntheticBibleMd(w, (b) => {
    b.identities = {
      fern: {
        version: "1",
        approved: true,
        turnaround: "refs/fern-turnaround.png",
        signatureFeatures: ["long ears"],
        proportions: "small body",
        palette: ["#292433"],
        sidedFeatures: [{ feature: "sword", side: "right" }],
      },
    };
  });
  const path = join(w.dir, "script.mjs");
  await writeFile(
    path,
    `import { appendFileSync } from "node:fs";
     export default { image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from("${png}", "base64")) }] }),
       vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }),
       decide: ${decide} };`,
  );
  approve(path);
  return { w, args: [...args, ...["--identity-mode", "off", "--provider-script", path, "--json"]] };
}

test("fill-facings judges each direction's handedness against the lock and names a swapped feature", async () => {
  const { args } = await sidedWorld(
    ["east"],
    `(r) => ({ answer: { type: "choice", choice: r.prompt.includes("facing west") ? "left" : "right" } })`,
  );
  const r = await cli(args);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const judged = Object.fromEntries(
    d.imports.map(
      (i: { facing: string; handedness: { passed: boolean; shadow?: true; reason: string }[] }) => [
        i.facing,
        i.handedness[0],
      ],
    ),
  );
  assert.equal(judged.west.passed, false);
  assert.equal(judged.west.shadow, true);
  assert.match(judged.west.reason, /sword/);
  assert.equal(judged.north.passed && judged.south.passed, true);
  assert.deepEqual(d.filtering, [{ check: "handedness", state: "advisory", cause: "no-entry" }]);
});

test("fill-facings judges a mirror of a generated direction on the flipped frame and keeps a direction whose check failed", async () => {
  const { w, args } = await sidedWorld(
    [],
    `(r) => { const m = r.prompt.match(/facing (\\w+)/); appendFileSync(new URL("decide.jsonl", import.meta.url), JSON.stringify({ facing: m[1], png: Buffer.from(r.images[1].bytes).toString("base64") }) + "\\n");
       if (m[1] === "north") throw new Error("decider down"); return { answer: { type: "choice", choice: "right" } }; }`,
  );
  const log = join(w.dir, "decide.jsonl");
  const r = await cli(args);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const north = d.imports.find((i: { facing: string }) => i.facing === "north");
  assert.equal(typeof north.importDir, "string");
  assert.match(north.handedness.notJudged, /decider down/);
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const frame = (f: string) =>
    decodePng(Buffer.from(calls.find((c) => c.facing === f).png, "base64"));
  const east = frame("east");
  assert.deepEqual(frame("west"), flipRaster(east));
  assert.notDeepEqual(flipRaster(east), east);
});

test("a handedness reason fails its direction, naming the feature, once a stability entry qualifies", () => {
  const swapped = [
    {
      check: "handedness",
      source: "decision" as const,
      passed: false,
      reason: "the sword is on the character's left",
    },
  ];
  const entry: StabilityEntry = {
    checkId: "handedness",
    version: "1",
    model: (defaultRoutes.handedness as Route).model,
    ...{ cases: 30, passCases: 15, failCases: 15, falsePasses: 0, falseFails: 0, repeats: 3 },
    ...{
      agreement: 0.95,
      measuredAt: "2026-12-04T00:00:00.000Z",
      measuredBy: "a synthetic fixture",
    },
    labelledSetSha256: "0".repeat(64),
  };
  assert.match(handednessVerdict(swapped, defaultRoutes).advisory[0] as string, /sword/);
  const filtered = handednessVerdict(swapped, defaultRoutes, [entry]);
  assert.match(filtered.failure as string, /^handedness: the sword/);
  assert.deepEqual(filtered.filtering, [{ check: "handedness", state: "filtering" }]);
});

test("fill-facings renders each generated direction from the rigged model at the camera turned to it, at no cost", async () => {
  const { w, args } = await world([]);
  const specPath = args[args.indexOf("--spec") + 1] as string;
  const profilePath = args[args.indexOf("--profile") + 1] as string;
  await writeFile(
    join(w.dir, "fern.glb"),
    syntheticCharacter({
      extents: [2.1, 3, 1],
      clips: [{ name: "walk", durationS: 0.4, loopClosed: true }],
    }),
  );
  await writeFile(
    specPath,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: "fern",
      action: "walk",
      template: "none",
      model: "fern.glb",
      frames: { count: 4 },
      generateFacings: ["east", "west"],
    }),
  );
  const profile = JSON.parse(await readFile(profilePath, "utf8"));
  await writeFile(
    profilePath,
    JSON.stringify({
      ...profile,
      frames: { ...profile.frames, width: 32, height: 40 },
      camera: { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 },
    }),
  );
  approveProfile(
    {
      ...profile,
      frames: { ...profile.frames, width: 32, height: 40 },
      camera: { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 },
    },
    { targetDir: w.targetDir },
  );
  const r = await cli([...args, "--digital-source-type", "digitalCreation", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.spentUsd, 0);
  const made = d.imports as { facing: string; how: string; importDir: string }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how]),
    [
      ["north", "render"],
      ["east", "render"],
      ["south", "render"],
      ["west", "render"],
    ],
  );
  const widths: number[] = [];
  for (const i of made) {
    const record = JSON.parse(await readFile(join(i.importDir, "import.json"), "utf8"));
    const file = join(i.importDir, record.frames[0].file);
    widths.push(opaqueBox(decodePng(new Uint8Array(await readFile(file))))?.width ?? 0);
  }
  assert.deepEqual(widths, [21, 11, 21, 11]);
});
