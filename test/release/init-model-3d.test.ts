/**
 * The model-3d profile preset and a starter bible for real subjects: a project
 * fresh from init forecasts, stages and picks a 3D character and a prop with no edit to its
 * profile, and its bible keeps each real subject's own forms.
 */
import "../fixtures/command-directory.ts";
import "../fixtures/env.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LoopRepeat } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { parse } from "yaml";
import { installBrowserServices, offlineManager } from "../../scripts/three-load.ts";
import { BIBLE_PRESETS } from "../../src/bible.ts";
import { encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { git } from "../fixtures/git.ts";
import { drawSubject } from "../fixtures/synthetic.ts";
import { planBibleEdit } from "../../src/bible-edit.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/model3d-script.ts", import.meta.url));
approve(SCRIPT);
// The module docs/threejs.md shows, at its path, as test/release/threejs-guide.test.ts loads it.
const guide = await import(
  new URL("../../docs/examples/sample-set/threejs/character.js", import.meta.url).href
);
installBrowserServices();

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-init-3d-")));
  temporary.push(dir);
  return dir;
}

const BOUNDS = { widthM: 0.1, heightM: 0.2, depthM: 0.08 };
const SPECS = [
  { kind: "character-3d", assetId: "robot", subject: "robot", gait: "biped", clips: ["idle"] },
  { kind: "prop-3d", assetId: "bowl", subject: "bowl", heightM: 0.1 },
];
const FICTIONAL = Object.values(BIBLE_PRESETS).map((preset) => preset.axes.realism);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;

async function json(args: string[]): Promise<Doc> {
  const result = await cli([...args, "--json"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout) as Doc;
}

const frontMatter = async (path: string): Promise<Doc> =>
  parse((await readFile(path, "utf8")).split("---\n")[1]!);

test("a project from init's model-3d preset forecasts, stages and picks a 3D character and a prop unedited", async () => {
  const dir = tempDir();
  git(dir, ["init", "-q"]);
  const look = join(dir, "look.json");
  await writeFile(
    look,
    JSON.stringify({
      subjects: {
        robot: { description: "a small tin wind-up robot", bounds: BOUNDS },
        bowl: { description: "a blue ceramic bowl", kind: "prop" },
      },
    }),
  );
  const init = await json([
    ...["init", "--directory", dir, "--profile-preset", "model-3d"],
    ...["--real-subjects", "--look", look],
  ]);
  const files = init["files"] as Array<{ role: string; path: string }>;
  const file = (role: string) => files.find((f) => f.role === role)!.path;
  const bible = file("bible");
  const base = ["--bible", bible, "--profile", file("profile")];

  // The bible and its presets carry the real subjects' realism, and the result says why.
  const front = await frontMatter(bible);
  assert.ok(!FICTIONAL.includes(front["axes"].realism), front["axes"].realism);
  assert.deepEqual(init["realism"], {
    field: "axes.realism",
    value: front["axes"].realism,
    from: "realSubjects",
  });
  assert.ok(!init["fromPreset"].includes("axes.realism"));
  assert.deepEqual(front["subjects"].robot.bounds, BOUNDS);
  for (const preset of files.filter((f) => f.role === "style-preset"))
    assert.equal((await frontMatter(preset.path))["axes"].realism, front["axes"].realism);

  const root = dirname(file("gitattributes"));
  for (const [i, spec] of SPECS.entries()) {
    const image = join(dirname(bible), `${spec.subject}.png`);
    await writeFile(image, encodePng(drawSubject(64, i * 4)));
    const anchor = await planBibleEdit(bible, {
      action: "anchor-add",
      image,
      role: "positive",
      subject: spec.subject,
      view: "front",
      cwd: dir,
    });
    await writeFile(bible, anchor.text);
    const specPath = join(dir, `${spec.assetId}.json`);
    await writeFile(specPath, JSON.stringify(spec));

    // The first price check passes on the profile as init wrote it.
    const dry = await json(["stage", "--spec", specPath, ...base, "--dry-run"]);
    assert.equal(dry["plan"].kind, spec.kind);
    assert.ok(dry["plan"].estimateUsd > 0);

    // And so does the hand-off: the manifest renders for each kind, inside the library root.
    const staged = await json([
      ...["stage", "--spec", specPath, ...base, "--runs", join(dir, "runs")],
      ...["--provider-script", SCRIPT, "--candidates", "1"],
    ]);
    const run = join(dir, "runs", staged["runId"]);
    const picked = await json(["pick", "--run", run, "--candidate", "c1", "--target", dir]);
    assert.ok(!relative(root, picked["manifestPath"]).startsWith(".."), picked["manifestPath"]);
    const manifest = JSON.parse(await readFile(picked["manifestPath"], "utf8"));
    assert.equal(manifest.kind, spec.kind);
    assert.ok(manifest.triangles > 0);

    // The manifest has the names docs/threejs.md reads, so the guide's calls run on it as written.
    assert.equal(join(dir, manifest.source.path), picked["mediaPath"]);
    assert.deepEqual(Object.keys(manifest.bounds), ["min", "max"]);
    if (spec.clips === undefined) {
      assert.equal(manifest.clips, undefined);
      continue;
    }
    assert.deepEqual(manifest.clips.map(Object.keys), [["name", "durationMs", "loop"]]);
    const model = pathToFileURL(join(dir, manifest.source.path)).href;
    const loaded = await guide.loadCharacter(new GLTFLoader(offlineManager()), model);
    assert.equal(guide.playClip(loaded, spec.clips[0], manifest.clips).loop, LoopRepeat);
  }
});

test("bible preview shows the real subjects' realism, and a look's own realism wins", async () => {
  const dir = tempDir();
  const look = join(dir, "look.json");
  const preview = () =>
    json([
      ...["bible", "preview", "--look", look, "--style-preset", "cozy-storybook"],
      "--real-subjects",
    ]);
  await writeFile(look, JSON.stringify({ axes: { rendering: "stylised-3d" } }));
  const real = (await preview())["realism"];
  assert.equal(real.from, "realSubjects");
  assert.ok(!FICTIONAL.includes(real.value), real.value);
  await writeFile(look, JSON.stringify({ axes: { realism: "true to life" } }));
  assert.deepEqual((await preview())["realism"], {
    field: "axes.realism",
    value: "true to life",
    from: "look",
  });
});

test("init's help for --look names the subject size fields", async () => {
  const help = await cli(["init", "--help"]);
  assert.equal(help.code, 0, help.stderr);
  const look = help.stdout.split("\n").find((line) => line.trimStart().startsWith("--look"))!;
  for (const key of Object.keys(BOUNDS)) assert.ok(look.includes(`subjects.<id>.bounds.${key}`));
});
