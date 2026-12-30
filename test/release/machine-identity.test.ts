import { inProject } from "../fixtures/request-change.ts";
/**
 * No record names the machine's account: `stage-source` and `pick` write the declarer as the
 * settings name it, and `library check` flags a record written before that holds the user name.
 */
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BLOCK } from "../../src/gitlfs.ts";
import { portableText } from "../../src/machine-identity.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { cli, sampleProfile, tempProject } from "../../src/testing/index.ts";
import { TEST_OPERATOR } from "../../src/testing/project.ts";
import { gitTarget } from "../fixtures/git.ts";
import { drawSubject, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(SCRIPT);

const USER = "zq-machine-user-768";
const HOME = "/zq-machine-home-768";
const HOST = "zq-machine-host-768";

async function* files(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

test("stage-source and pick write no OS user name, home path or host name; library check flags a provenance that holds it", async (t) => {
  const real = os.userInfo();
  mock.method(os, "userInfo", () => ({ ...real, username: USER, homedir: HOME }));
  mock.method(os, "hostname", () => HOST);
  syncBuiltinESMExports();
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
  });
  const project = tempProject();
  try {
    project.writeSettings({ providers: {} });
    await writeFile(join(project.dir, ".gitattributes"), BLOCK);
    const profile = join(project.dir, "profile.json");
    await writeFile(profile, JSON.stringify(sampleProfile({ validator: undefined })));
    const raster = createRaster(8, 8);
    for (let y = 2; y < 8; y++)
      for (let x = 2; x < 6; x++) setPixel(raster, x, y, [200, 40, 40, 255]);
    await writeFile(join(project.dir, "crate.png"), encodePng(raster));
    await writeFile(
      join(project.dir, "crate.json"),
      JSON.stringify({ kind: "still", assetId: "crate" }),
    );
    const staged = await cli([
      ...[
        "stage-source",
        "--source",
        join(project.dir, "crate.png"),
        "--spec",
        join(project.dir, "crate.json"),
      ],
      ...[
        "--profile",
        profile,
        "--runs",
        join(project.dir, "runs"),
        "--digital-source-type",
        "digitalCreation",
      ],
      "--json",
    ]);
    assert.equal(staged.code, 0, staged.stdout + staged.stderr);
    const runDir = JSON.parse(staged.stdout)["runDir"] as string;
    const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
    assert.equal(
      run.candidates[0].provenance.sourceDeclaration.declaredBy,
      `process:headless:${TEST_OPERATOR}`,
    );
    const picked = await cli([
      ...["pick", "--run", runDir, "--candidate", "c1", "--target", project.dir, "--json"],
    ]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);

    let provenance: string | undefined;
    let card: string | undefined;
    for await (const path of files(project.dir)) {
      const bytes = await readFile(path);
      for (const held of [USER, HOME, HOST])
        assert.equal(bytes.includes(held), false, `${path} holds ${held}`);
      if (path.endsWith(".provenance.json") && !path.startsWith(join(project.dir, "runs")))
        provenance ??= path;
      if (path.endsWith("crate.md")) card = path;
    }

    const flagged = async () => {
      const r = await cli([
        "library",
        "check",
        "--target",
        project.dir,
        "--profile",
        profile,
        "--json",
      ]);
      const problems = (JSON.parse(r.stdout)["error"]?.["problems"] ?? []) as {
        code: string;
        file?: string;
      }[];
      return problems.filter((p) => p.code === "machine_identity").map((p) => p.file);
    };
    const check = async () => (await flagged()).length;
    assert.equal(await check(), 0);
    assert.ok(provenance, "pick wrote a provenance into the target");
    const record = JSON.parse(await readFile(provenance, "utf8"));
    const kept = record.sourceDeclaration.declaredBy;
    record.sourceDeclaration.declaredBy = USER;
    await writeFile(provenance, JSON.stringify(record));
    assert.equal(await check(), 1);
    record.sourceDeclaration.declaredBy = `${HOME}/declarer`;
    await writeFile(provenance, JSON.stringify(record));
    assert.equal(await check(), 1);
    record.sourceDeclaration.declaredBy = kept;
    await writeFile(provenance, JSON.stringify(record));
    // A card from an earlier version holds the name in its evidence, `Declared <type> by <name>`.
    assert.ok(card, "pick wrote a card into the target");
    const text = await readFile(card, "utf8");
    assert.ok(text.includes(` by ${kept}`), text);
    await writeFile(card, text.replace(` by ${kept}`, ` by ${USER}`));
    assert.deepEqual(await flagged(), ["crate.md"]);
  } finally {
    project.close();
  }
});

test("op writes its provenance with paths from the record's directory, not absolute ones", async () => {
  const project = tempProject();
  try {
    const raster = createRaster(4, 4);
    setPixel(raster, 1, 1, [200, 40, 40, 255]);
    await writeFile(join(project.dir, "in.png"), encodePng(raster));
    const out = join(project.dir, "out");
    const run = await cli(["op", "trim", join(project.dir, "in.png"), "--out", out, "--json"]);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const text = await readFile(join(out, "provenance.json"), "utf8");
    assert.equal(text.includes(project.dir), false, text);
    const record = JSON.parse(text);
    assert.equal(record.sources[0].path, "../in.png");
    assert.equal(record.outputs[0].path, "in.png");
  } finally {
    project.close();
  }
});

test("portableText writes the rest of a swapped path with forward slashes, as on Windows", () => {
  const base = "/work/target/report";
  const dirs = ["/work/target/tools"];
  assert.equal(
    portableText("node /work/target/tools\\fail.mjs a.png", base, dirs),
    "node ../tools/fail.mjs a.png",
  );
  assert.equal(
    portableText("node /work/target/tools/sub/x.mjs", base, dirs),
    "node ../tools/sub/x.mjs",
  );
  assert.equal(
    portableText("node /work/target/toolsmith/x.mjs", base, dirs),
    "node /work/target/toolsmith/x.mjs",
  );
});

/** Stages a strip whose spec names an absolute key pose under a fake home, picks it, checks no file under the target holds the home path, runs `library check`; returns the file at `record`'s JSON and its path relative to the key pose. */
async function handOffUnderFakeHome(
  t: { after: (fn: () => void) => void },
  manifestExtra: Record<string, unknown>,
  record: string,
) {
  const world = await syntheticWorld();
  const real = os.userInfo();
  mock.method(os, "userInfo", () => ({ ...real, homedir: world.dir }));
  syncBuiltinESMExports();
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
  });
  const target = gitTarget(world.targetDir);
  const profile = join(world.dir, "profile.json");
  Object.assign(world.profile, {
    frames: { width: 32, height: 32, durationMs: 100 },
    layout: {
      media: "assets/{{spec.assetId}}.{{output.extension}}",
      manifest: "manifests/sprites/{{spec.assetId}}.json",
    },
    manifest: {
      assetId: "{{spec.assetId}}",
      review: { status: "pending" },
      contentHash: "{{output.sha256}}",
      ...manifestExtra,
    },
    review: { path: "review.status", pending: "pending" },
    library: { root: "assets", game: "test-grove" },
  });
  delete world.profile.validator;
  await writeFile(profile, JSON.stringify(world.profile));
  const bible = join(world.bibleDir, "BIBLE.md");
  await writeStyleBible(bible, world.bible);
  // Inside the target, so the record names it by a path; one outside is named by its file
  // name.
  const keyPose = join(target, "refs", "key-pose.png");
  await mkdir(dirname(keyPose), { recursive: true });
  await writeFile(keyPose, encodePng(drawSubject(96, 0)));
  const spec = join(world.dir, "walker.spec.json");
  await writeFile(
    spec,
    JSON.stringify({
      ...{ kind: "sprite-strip", assetId: "walker", subject: "fern", animationFamily: "walk" },
      ...{ frames: { count: 4 }, keyPose },
    }),
  );
  delete process.env["VERCEL_AI_GATEWAY_API_KEY"];
  const run = async (args: string[], code = 0) => {
    const r = await inProject(target, () => cli([...args, "--json"]));
    assert.equal(r.code, code, args.join(" ") + r.stdout + r.stderr);
    return r;
  };
  const staged = await run([
    ...["stage", "--spec", spec, "--bible", bible, "--profile", profile],
    ...["--runs", world.runsDir, "--candidates", "1", "--provider-script", SCRIPT],
  ]);
  const runDir = JSON.parse(staged.stdout)["runDir"] as string;
  await run(["pick", "--run", runDir, "--candidate", "c1", "--target", target]);

  let found: string | undefined;
  for await (const path of files(target)) {
    if (path.split(sep).includes(".git")) continue;
    assert.equal((await readFile(path)).includes(world.dir), false, `${path} holds the home path`);
    if (path.endsWith(record)) found = path;
  }
  assert.ok(found, `the hand-off wrote ${record}`);
  await run(["library", "check", "--target", target, "--profile", profile]);
  const json = JSON.parse(await readFile(found, "utf8"));
  return { json, keyPose: relative(dirname(found), keyPose).split(sep).join("/") };
}

test("a hand-off writes its provenance's paths relative to the record, never the home path", async (t) => {
  const { json, keyPose } = await handOffUnderFakeHome(t, {}, "walker.png.provenance.json");
  assert.equal(json.parameters.keyPose.path, keyPose);
});

test("a manifest that embeds a hand-off's provenance names its paths relative to the manifest", async (t) => {
  const { json, keyPose } = await handOffUnderFakeHome(
    t,
    { provenance: "{{provenance}}" },
    join("manifests", "sprites", "walker.json"),
  );
  assert.equal(json.provenance.parameters.keyPose.path, keyPose);
});
