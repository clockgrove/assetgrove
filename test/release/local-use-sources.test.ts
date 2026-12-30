import "../fixtures/command-directory.ts";
import { inProject } from "../fixtures/request-change.ts";
/** The commands that send an image refuse exactly the local ones they would send. */
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import type { ArtBible } from "../../src/bible.ts";
import { BIBLE_PATH } from "../../src/init.ts";
import { markProjectBible } from "../../src/local-marks.ts";
import { localImageNamed, localMarkOf, noteRead } from "../../src/local-use.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { rendersOf } from "../../src/compare.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { partReference } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { sentFrame } from "../../src/sheet/video.ts";
import { markLocal } from "../fixtures/local-mark.ts";
import { fixtureLibrary } from "../fixtures/library.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { cli as run } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/index.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { toneWav } from "../fixtures/wav.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/identity-script.ts", import.meta.url));
approve(SCRIPT);

const sha = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

async function importFlags(root: string, sheet: string): Promise<string[]> {
  await writeFile(join(root, "sheet.png"), syntheticSheet().png);
  await writeFile(join(root, "profile.json"), JSON.stringify(syntheticProfile()));
  return [
    ...["import", "--sheet", sheet, "--profile", join(root, "profile.json")],
    ...["--asset", "fern", "--tool", "hand drawn", "--imports", join(root, "imports")],
    ...["--provider-script", SCRIPT, "--json"],
  ];
}

async function lockBible(root: string, local: string): Promise<string> {
  const ref = createRaster(24, 24);
  setPixel(ref, 3, 3, [180, 90, 40, 255]);
  await mkdir(join(root, "art"), { recursive: true });
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Synthetic";
  data.identities = {};
  for (const name of ["fern", "bram"]) {
    await writeFile(join(root, `art/${name}-turnaround.png`), encodePng(ref));
    data.identities[name] = {
      version: `${name}-3`,
      approved: true,
      ...(name === local && { use: "local" as const }),
      turnaround: `${name}-turnaround.png`,
      signatureFeatures: ["striped tail"],
      proportions: "round body",
      palette: ["#b45a28"],
    };
  }
  const bible = join(root, "art/BIBLE.md");
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  return bible;
}

function cli(args: string[], root?: string) {
  return root ? inProject(root, () => run(args)) : run(args);
}

test("import refuses a --sheet marked local when a call would send it, before any run is opened", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const flags = await importFlags(root, `${join(root, "sheet.png")}#use=local`);
  const out = await cli([...flags, "--dry-run"]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const doc = JSON.parse(out.stdout);
  assert.equal(doc.error.code, "invalid_input");
  const [image] = doc.error.localImages;
  assert.equal(image.path, join(root, "sheet.png"));
  assert.equal(image.sha256, await sha(join(root, "sheet.png")));
  assert.deepEqual(image.from, { suffix: "#use=local", option: "--sheet" });
  assert.equal(image.command, "import");
  assert.match(image.route, /:vision:/);
});

test("identity-check refuses a lock marked local, naming the lock", async () => {
  const bible = await lockBible(await mkdtemp(join(tmpdir(), "local-sources-")), "bram");
  const flags = ["identity-check", "--bible", bible, "--provider-script", SCRIPT, "--json"];
  const out = await cli([...flags, "--dry-run"]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const [image] = JSON.parse(out.stdout).error.localImages;
  assert.equal(image.path, "bram-turnaround.png");
  assert.deepEqual(image.from, { bible, entry: "identities.bram" });
  assert.equal(image.command, "identity-check");
  assert.match(image.route, /identity-check/);
});

test("import sends only its own subject's lock, so another subject's local lock is not refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const bible = await lockBible(root, "bram");
  const flags = await importFlags(root, join(root, "sheet.png"));
  const out = await cli([...flags, "--lock-bible", bible, "--dry-run"]);
  assert.equal(out.code, 0, out.stdout + out.stderr);
});

async function projectBible(root: string, edit: (data: ArtBible) => void): Promise<string> {
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Synthetic";
  edit(data);
  const bible = join(root, BIBLE_PATH);
  await mkdir(dirname(bible), { recursive: true });
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  return bible;
}

test("a command not given the project's bible still refuses an image that bible marks local", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const flags = await importFlags(root, join(root, "sheet.png"));
  const bible = await projectBible(root, (data) => {
    data.anchors.positive = [{ path: "../../sheet.png", role: "sheet", use: "local" }];
  });
  // A region or mask suffix on the value does not hide the file's mark.
  for (const suffix of ["", "#xywh=percent:0,0,100,100"]) {
    const sheet = flags.indexOf("--sheet") + 1;
    flags[sheet] = `${join(root, "sheet.png")}${suffix}`;
    const out = await cli([...flags, "--dry-run"], root);
    assert.equal(out.code, 2, out.stdout + out.stderr);
    const [image] = JSON.parse(out.stdout).error.localImages;
    assert.equal(image.path, "../../sheet.png");
    assert.deepEqual(image.from, { bible: realpathSync(bible), entry: "anchors.positive[0]" });
    assert.equal(image.command, "import");
  }
});

test("card describe refuses an asset whose media a style reference marks local", async () => {
  const lib = fixtureLibrary();
  const script = fileURLToPath(new URL("../fixtures/describe-script.ts", import.meta.url));
  approve(script);
  const bible = await projectBible(lib.dir, (data) => {
    data.styleReferences = [{ asset: "rock", rights: "own", use: "local" }];
  });
  const out = await cli([
    ...["card", "describe", join(lib.root, "rock.md"), "--target", lib.dir],
    ...["--provider-script", script, "--json", "--dry-run"],
  ]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const [image] = JSON.parse(out.stdout).error.localImages;
  assert.deepEqual(image.from, { bible, entry: "styleReferences[0]" });
  assert.equal(image.command, "card describe");
  assert.match(image.route, /:vision:/);
});

test("a project's BIBLE.md that is a link marks the images beside the link and beside its target", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "local-sources-")));
  const shared = dirname(await lockBible(root, "fern"));
  const own = dirname(join(root, BIBLE_PATH));
  await mkdir(own, { recursive: true });
  await symlink(join(shared, "BIBLE.md"), join(root, BIBLE_PATH));
  // Two pictures, so that neither is found by the other's bytes.
  await writeFile(join(own, "fern-turnaround.png"), syntheticSheet().png);
  await markProjectBible(root);
  assert.ok(localMarkOf(join(own, "fern-turnaround.png")), "beside the link");
  assert.ok(localMarkOf(join(shared, "fern-turnaround.png")), "beside the target");
  assert.equal(localMarkOf(join(own, "bram-turnaround.png")), undefined);
});

test("card describe refuses a render marked local beside a model", async () => {
  const lib = fixtureLibrary();
  const script = fileURLToPath(new URL("../fixtures/describe-script.ts", import.meta.url));
  approve(script);
  // A boat with no description yet, whose renders lie beside it.
  writeFileSync(
    join(lib.root, "boat.md"),
    readFileSync(join(lib.root, "rock.md"), "utf8").replaceAll("rock.png", "boat.glb"),
  );
  // A reference beside the renders is none, nor is a render of a model with a longer name.
  for (const [folder, name] of [
    ["boat-refs", "print.png"],
    ["boat-house-views", "view-1.png"],
  ] as const) {
    mkdirSync(join(lib.root, folder));
    writeFileSync(join(lib.root, folder, name), syntheticSheet().png);
  }
  writeFileSync(join(lib.root, "boat-house.glb"), "glb");
  const renders = rendersOf(join(lib.root, "boat.glb"));
  assert.deepEqual(
    renders.map((f) => f.slice(lib.root.length + 1).replaceAll("\\", "/")),
    ["boat-views/view-1.png", "boat-views/view-2.png", "boat-views/view-3.png"],
  );
  const [view] = renders;
  await markLocal(lib.dir, view!);
  const out = await cli([
    ...["card", "describe", join(lib.root, "boat.md"), "--target", lib.dir],
    ...["--provider-script", script, "--json", "--dry-run"],
  ]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  assert.equal(JSON.parse(out.stdout).error.localImages.length, 1);
});

test("the Caller refuses a frame, crop or thumbnail of a local picture, marked or named by its file", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "local-sources-")));
  const file = join(root, "strip.png");
  const bytes = syntheticSheet().png;
  await writeFile(file, bytes);
  await markLocal(root, file);
  await markProjectBible(root);
  const local = noteRead(file, file, bytes);
  const crop = encodePng(createRaster(32, 32));
  const marked = partReference({ role: "frame 1", path: "frame-1.png", bytes: crop }, { local });
  const call = new Caller({
    provider: new ScriptedProvider({
      image: () => ({ images: [] }),
      vision: () => ({ text: "" }),
      decide: () => ({ answer: { type: "boolean", probability: 0.1 } }),
    }),
    budget: new Budget(1),
    routes: defaultRoutes,
  });
  for (const reference of [marked, { ...marked, path: file, local: undefined as never }])
    await assert.rejects(
      call.decide("flicker", "same?", [reference], {
        type: "boolean",
        instructions: "Same?",
        whenTrue: "yes",
        whenFalse: "no",
      }),
      /strip\.png .* marked use: local/,
    );
  // A video's frame is encoded again, and keeps the mark.
  assert.equal(sentFrame({ ...marked, bytes }, "first frame", 10_000_000).local, local);
});

test("a strip cut from a sheet marked local is refused wherever its frames would go, and still measured", async () => {
  for (const by of ["suffix", "bible"]) {
    const root = realpathSync(await mkdtemp(join(tmpdir(), "local-sources-")));
    const sheet = join(root, "sheet.png");
    const flags = await importFlags(root, by === "suffix" ? `${sheet}#use=local` : sheet);
    // A clean sheet: importing it makes no call.
    const clean = createRaster(640, 64);
    clean.data.fill(255);
    for (let f = 0; f < 10; f++)
      for (let y = 12; y < 52; y++)
        for (let x = 20; x < 40; x++) setPixel(clean, f * 64 + x, y, [180, 40, 40, 255]);
    await writeFile(sheet, encodePng(clean));
    if (by === "bible") await markLocal(root, sheet);
    // A target whose manifest leaves the record out keeps it beside the strip.
    const profileData = {
      ...syntheticProfile(),
      manifest: { path: "{{output.path}}", review: { status: "pending" } },
      validator: { command: [process.execPath, "-e", "0", "{{manifest}}"] },
    };
    await writeFile(join(root, "profile.json"), JSON.stringify(profileData));
    approveProfile(profileData, { targetDir: root });
    const at = root;
    const imported = await cli(
      [...flags, "--no-propose", "--digital-source-type", "digitalCreation"],
      at,
    );
    assert.equal(imported.code, 0, imported.stdout + imported.stderr);
    const { importDir } = JSON.parse(imported.stdout);
    const grouping = join(root, "grouping.json");
    await writeFile(
      grouping,
      JSON.stringify({
        status: "confirmed",
        families: [{ name: "walk", frames: [5, 6, 7, 8, 9, 10], reason: "walks" }],
        unassigned: [1, 2, 3, 4],
      }),
    );
    const wrote = await cli(
      ["write-families", "--import", importDir, "--target", root, "--grouping", grouping, "--json"],
      at,
    );
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    const profile = ["--profile", join(root, "profile.json")];
    const strips = [
      join(importDir, "preview", "walk.png"),
      ...(await readdir(root, { recursive: true }))
        .filter((f) => f.endsWith(".png.provenance.json"))
        .map((f) => join(root, f.slice(0, -".provenance.json".length))),
    ];
    assert.equal(strips.length, 2, "the preview and the strip in the library");
    const requests = [
      ["animation-qa", "--import", importDir],
      ...strips.flatMap((strip) => [
        ["animation-qa", "--strip", strip, "--family", "walk", ...profile],
        ["fix-frame", "--strip", strip, "--family", "walk", ...profile, "--frame", "3"].concat([
          "--from",
          "2",
        ]),
      ]),
    ];
    for (const request of requests) {
      const out = await cli([...request, "--out", join(root, "out"), "--dry-run", "--json"], at);
      assert.equal(out.code, 2, `${by} ${request.join(" ")}\n${out.stdout}${out.stderr}`);
      assert.ok(JSON.parse(out.stdout).error.localImages.length > 0);
    }
    const measured = await cli(
      [...requests[0]!, "--out", join(root, "out"), "--no-vision", "--json"],
      at,
    );
    assert.notEqual(measured.code, 2, measured.stdout + measured.stderr);
  }
});

test("a file is local when its record names a local image, and no other file is", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "local-sources-")));
  const put = async (path: string, content: unknown = "png") => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(
      join(root, path),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  };
  const local = { use: "local" };
  await put("in/import.json", { sheet: { path: "/none/sheet.png", ...local } });
  await put("filled/import.json", { sheet: {}, render: { editableSource: local } });
  await put("scene/provenance.json", {
    parts: [{ file: "bed.wav", ...local }],
    outputs: [{ path: "scene.wav" }],
  });
  await put("run/run.json", {
    candidates: [
      {
        file: "c1.png",
        artifacts: ["c1-views/front.png"],
        sidecars: [{ file: "c1-lod/files/a.lod1.glb" }],
        provenance: { sourceFile: local },
      },
      { file: "c2.png", artifacts: ["c2-views/front.png"], provenance: {} },
    ],
  });
  await put("failed/run.json", {
    candidates: [],
    rejections: [{ artifacts: ["c1-lod/front.png"], provenance: { sourceFile: local } }],
  });
  // A picked asset's side files have its record, except one with a card of its own.
  const card = (file: string) =>
    `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: t\nresource: ${file}\nkind: prop-3d\nsources:\n  - { id: provenance, resource: ${file}.provenance.json }\n---\n`;
  const made = { route: "r", models: [], bibleVersion: "none", license: "MIT", finishedAt: "x" };
  await put("lib/prop.md", card("prop.glb"));
  await put("lib/prop.glb.provenance.json", { ...made, sourceFile: local });
  await put("lib/prop.lod1.glb");
  await put("lib/prop.own.md", card("prop.own.glb"));
  await put("lib/prop.own.glb");
  await put("lib/prop.own.glb.provenance.json", { ...made });
  await put("op/provenance.json", {
    sources: [{ path: "in.png", ...local }],
    outputs: [{ path: "op/a.png" }],
  });
  await put("one.png.provenance.json", { sources: [{ path: "in.png", ...local }] });
  await put("part#1.png");
  await put("part#1.png.provenance.json", { sourceFile: local });
  for (const [i, broken] of ["null", "{", "[]", '"x"', '{"sheet":null,"sources":7}'].entries())
    await put(`broken-${i}.png.provenance.json`, broken);
  const marked = (path: string) => localImageNamed(join(root, path)) !== undefined;
  for (const path of [
    ...["in/preview/walk.png", "in/frames/f001.png", "in/contact.png", "run/c1.png", "op/a.png"],
    ...["filled/contact.png", "filled/frames/f001.png", "scene/scene.wav"],
    ...["run/c1-views/front.png", "run/contact.png"],
    ...["run/c1-lod/files/a.lod1.glb", "failed/c1-lod/front.png", "lib/prop.lod1.glb"],
    ...["one.png", "one.png#frame-2", "part#1.png", "part#1.png#frame-2"],
  ])
    assert.ok(marked(path), path);
  for (const path of [
    ...["in/notes/own.png", "in/own.png", "run/c2.png", "op/b.png", "two.png"],
    ...["run/c2-views/front.png", "scene/own.wav", "lib/prop.own.glb"],
    ...["broken-0.png", "broken-1.png", "broken-2.png", "broken-3.png", "broken-4.png"],
  ])
    assert.ok(!marked(path), path);
});

test("a transform of a local image is refused by the command that would send it", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "local-sources-")));
  const flags = await importFlags(root, join(root, "out.png"));
  await markLocal(root, join(root, "sheet.png"));
  const made = await cli(
    [
      ...["op", "crop", join(root, "sheet.png"), "--out", join(root, "out.png")],
      ...["--params", JSON.stringify({ x: 0, y: 0, width: 64, height: 64 }), "--json"],
    ],
    root,
  );
  assert.equal(made.code, 0, made.stdout + made.stderr);
  const out = await cli([...flags, "--dry-run"], root);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  assert.equal(JSON.parse(out.stdout).error.localImages.length, 1);
});

test("a strip rendered from a local model and a sound made from a local sound stay local", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "local-sources-")));
  const flags = await importFlags(root, join(root, "rendered.png"));
  const model = join(root, "box.glb");
  await writeFile(model, syntheticCharacter({ extents: [2.1, 3, 1], textureSize: 8 }));
  await writeFile(join(root, "tone.wav"), toneWav({ channels: 1, length: 44100 }));
  for (const name of ["box.glb", "tone.wav"])
    await writeFile(
      join(root, `${name}.provenance.json`),
      JSON.stringify({ sourceFile: { use: "local" } }),
    );
  await writeFile(join(root, "spec.json"), JSON.stringify({ kind: "still", assetId: "box" }));
  await writeFile(
    join(root, "camera.json"),
    JSON.stringify({
      ...sampleProfile({ frames: { width: 32, height: 40, maxEdge: 256, durationMs: 100 } }),
      camera: { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 },
    }),
  );
  const rendered = await cli(
    [
      ...["render-sprite", "--model", model, "--spec", join(root, "spec.json")],
      ...["--profile", join(root, "camera.json"), "--runs", join(root, "runs")],
      ...["--digital-source-type", "digitalCreation", "--json"],
    ],
    root,
  );
  assert.equal(rendered.code, 0, rendered.stdout + rendered.stderr);
  const still = join(JSON.parse(rendered.stdout).runDir, "c1.png");
  assert.ok(localMarkOf(still));
  flags[flags.indexOf(join(root, "rendered.png"))] = still;
  const sent = await cli([...flags, "--dry-run"], root);
  assert.equal(sent.code, 2, sent.stdout + sent.stderr);
  assert.equal(JSON.parse(sent.stdout).error.localImages.length, 1);

  const louder = join(root, "louder.wav");
  const made = await cli(
    [
      "op",
      "gain",
      join(root, "tone.wav"),
      "--out",
      louder,
      "--params",
      '{"target":-20,"truePeakCeiling":-1,"encoderHeadroom":0,"measure":"momentary"}',
      "--json",
    ],
    root,
  );
  assert.equal(made.code, 0, made.stdout + made.stderr);
  assert.ok(localMarkOf(louder));
});

test("a sheet, preview or mix made from a local file stays local, and one made again from others does not", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "local-sources-")));
  const at = (name: string) => join(root, name);
  const put = (name: string, value: unknown) => writeFile(at(name), JSON.stringify(value));
  const picture = createRaster(24, 24);
  for (let i = 0; i < 24 * 24 * 4; i++) picture.data[i] = 255;
  for (let y = 8; y < 16; y++)
    for (let x = 8; x < 16; x++) setPixel(picture, x, y, [90, 40, 9, 255]);
  for (const name of ["mine.png", "own.png"]) await writeFile(at(name), encodePng(picture));
  await writeFile(at("bed.wav"), toneWav({ channels: 2, length: 44100 }));
  for (const name of ["mine.png", "bed.wav"])
    await put(`${name}.provenance.json`, { sourceFile: { use: "local" } });
  const ok = async (...args: string[]) => {
    const out = await cli([...args, "--json"], root);
    assert.equal(out.code, 0, out.stdout + out.stderr);
  };
  for (const [input, local] of [
    ["mine.png", true],
    ["own.png", false],
  ] as const) {
    await ok("lineup", "--input", at(input), "--out", at("lineup"));
    await ok("compare", at(input), at("own.png"), "--out", at("compare"));
    await ok(
      ...["look", "segment", "--image", at(input), "--out", at("mask.png")],
      ...["--preview", at("preview.png")],
    );
    for (const made of ["lineup/lineup.png", "compare/compare.png", "preview.png"])
      assert.equal(localMarkOf(at(made)) !== undefined, local, `${made} of ${input}`);
  }

  const loudness = { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 };
  await put("profile.json", { ...sampleProfile(), audio: { loudness } });
  await put("scene.json", {
    parts: [{ id: "bed", file: "bed.wav", role: "bed", name: "Wind", start: 0 }],
  });
  await ok(
    ...["scene", "--file", at("scene.json"), "--profile", at("profile.json")],
    ...["--out", at("mix")],
  );
  assert.ok(localMarkOf(at("mix/scene.wav")));
});
