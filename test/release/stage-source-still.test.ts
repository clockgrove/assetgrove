/**
 * A still the developer already has: a PNG, a JPEG and a WebP staged with `stage-source`
 * with no provider and no key, picked one at a time or with one `pick --batch` confirmation, handed
 * off through the `manifest` and `atlas-pack` presets, passed by `atlas check` and credited with
 * their declared source type and origin.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { BLOCK } from "../../src/gitlfs.ts";
import { createRaster, decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";
import type { PickPreview } from "../../src/previews.ts";
import { sha256 } from "../../src/request.ts";
import { sampleProfile } from "../../src/testing/index.ts";
import { sourceProject } from "../fixtures/source-project.ts";
import type { TempProject } from "../../src/testing/index.ts";
import type { TargetProfile } from "../../src/types.ts";

/** An 8x8 still: a square of one colour on a transparent ground (opaque for a JPEG). */
function still(colour: [number, number, number], opaque = false) {
  const r = createRaster(8, 8);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      const inside = x >= 2 && x < 6 && y >= 2 && y < 8;
      if (inside) setPixel(r, x, y, [...colour, 255]);
      else if (opaque) setPixel(r, x, y, [255, 255, 255, 255]);
    }
  return r;
}

const FILES = {
  crate: { file: "crate.png", bytes: () => encodePng(still([200, 40, 40])) },
  barrel: {
    file: "barrel.jpg",
    bytes: () => {
      const r = still([40, 200, 40], true);
      return new Uint8Array(jpeg.encode({ ...r, data: Buffer.from(r.data) }, 100).data);
    },
  },
  lamp: { file: "lamp.webp", bytes: () => encodeWebpLossless(still([40, 40, 200])) },
} as const;

const ATLAS = [
  { preset: "manifest" },
  { preset: "atlas-pack", options: { maxSize: 64, formats: ["png"] } },
];

async function setup(project: TempProject, handoff: unknown[] = ATLAS) {
  // No provider is configured, so any model call would fail; nothing reads a key.
  project.writeSettings({ providers: {} });
  await writeFile(join(project.dir, ".gitattributes"), BLOCK);
  const profilePath = join(project.dir, "profile.json");
  await writeFile(
    profilePath,
    JSON.stringify(
      sampleProfile({
        validator: undefined,
        handoff: handoff as TargetProfile["handoff"],
      }),
    ),
  );
  const stage = async (id: keyof typeof FILES, extra: string[] = [], bytes?: Uint8Array) => {
    const file = join(project.dir, FILES[id].file);
    await writeFile(file, bytes ?? FILES[id].bytes());
    const specPath = join(project.dir, `${id}.json`);
    await writeFile(specPath, JSON.stringify({ kind: "still", assetId: id }));
    return project.cli([
      ...["stage-source", "--source", file, "--spec", specPath, "--profile", profilePath],
      ...["--runs", join(project.dir, "runs"), "--json", ...extra],
    ]);
  };
  return { profilePath, stage };
}

test("a PNG, a JPEG and a WebP stage as stills with no key, pick, hand off through manifest and atlas-pack, pass atlas check and are credited with their declared origin", async () => {
  const project = sourceProject();
  try {
    const { profilePath, stage } = await setup(project);
    const origin = join(project.dir, "origin.json");
    await writeFile(
      origin,
      JSON.stringify({ kind: "human-made", evidence: "drawn in a paint tool" }),
    );
    const runs: string[] = [];
    for (const [id, extra] of [
      ["crate", ["--digital-source-type", "algorithmicMedia", "--origin", origin]],
      ["barrel", ["--digital-source-type", "algorithmicMedia", "--origin", origin]],
      ["lamp", ["--digital-source-type", "digitalCreation", "--origin", origin]],
    ] as const) {
      const r = await stage(id, [...extra]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const runDir = r.json?.["runDir"] as string;
      const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
      const [c] = run.candidates;
      const previews = r.json!["previews"] as PickPreview[];
      assert.equal(previews.length, 1);
      const preview = previews[0]!;
      assert.equal(preview.candidate, c.id);
      assert.equal(preview.shows, "image");
      assert.equal(preview.mediaType, "image/png");
      assert.equal(preview.path, join(runDir, "source-preview.png"));
      const picture = decodeImage(await readFile(preview.path));
      assert.equal(preview.width, picture.width);
      assert.equal(preview.height, picture.height);
      assert.ok(picture.width >= 256 && picture.height >= 256);
      assert.equal(run.spentUsd, 0);
      assert.deepEqual(c.provenance.calls, []);
      const source = new Uint8Array(await readFile(join(project.dir, FILES[id].file)));
      assert.equal(c.provenance.sourceFile.sha256, sha256(source));
      // The pixels are staged as drawn (a JPEG's as it decodes).
      const staged = decodeImage(new Uint8Array(await readFile(join(runDir, "c1.png"))));
      const want = id === "lamp" ? still([40, 40, 200]) : decodeImage(source);
      assert.deepEqual([...staged.data], [...want.data]);
      runs.push(runDir);
    }

    for (const run of runs) {
      const picked = await project.cli([
        ...["pick", "--run", run, "--candidate", "c1", "--target", project.dir, "--json"],
      ]);
      assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    }
    const manifest = JSON.parse(
      await readFile(join(project.dir, "assets", "manifests", "crate.json"), "utf8"),
    );
    assert.equal(manifest.assetId, "crate");

    const check = await project.cli([
      ...["atlas", "check", "--target", project.dir, "--profile", profilePath, "--json"],
    ]);
    assert.equal(check.code, 0, check.stdout + check.stderr);
    assert.deepEqual(check.json?.["sprites"], ["barrel", "crate", "lamp"]);

    const credits = JSON.parse(
      await readFile(join(project.dir, "assets", "credits.report.json"), "utf8"),
    );
    const by = Object.fromEntries(
      credits.assets.map((a: Record<string, unknown>) => [a["asset"], a]),
    );
    assert.deepEqual(
      ["crate", "barrel", "lamp"].map((id) => [by[id].origin, by[id].sourceType]),
      [
        ["human-made", "algorithmicMedia"],
        ["human-made", "algorithmicMedia"],
        ["human-made", "digitalCreation"],
      ],
    );
  } finally {
    project.close();
  }
});

test("a still not at the profile's frame size, or with no visible pixel, exits 2", async () => {
  const project = sourceProject();
  try {
    const { stage } = await setup(project);
    const declared = ["--digital-source-type", "digitalCreation"];
    assert.equal((await stage("crate", declared, encodePng(createRaster(8, 9)))).code, 2);
    const blank = await stage("crate", declared, encodePng(createRaster(8, 8)));
    assert.equal(blank.code, 2);
    assert.equal((blank.json?.["error"] as { code?: string } | undefined)?.code, "invalid_input");
  } finally {
    project.close();
  }
});

test("a spec's frames take precedence over the profile's frame size for a still", async () => {
  const project = sourceProject();
  try {
    const { profilePath } = await setup(project);
    const r24 = createRaster(24, 12);
    for (let y = 4; y < 12; y++)
      for (let x = 8; x < 16; x++) setPixel(r24, x, y, [200, 40, 40, 255]);
    const file = join(project.dir, "wide.png");
    await writeFile(file, encodePng(r24));
    const specPath = join(project.dir, "wide.json");
    const frames = { width: 24, height: 12, durationMs: 150 };
    await writeFile(specPath, JSON.stringify({ kind: "still", assetId: "wide", frames }));
    const r = await project.cli([
      ...["stage-source", "--source", file, "--spec", specPath, "--profile", profilePath],
      ...[
        "--runs",
        join(project.dir, "runs"),
        "--json",
        "--digital-source-type",
        "digitalCreation",
      ],
    ]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const run = JSON.parse(await readFile(join(r.json?.["runDir"] as string, "run.json"), "utf8"));
    assert.deepEqual(run.candidates[0].fields.frames, { count: 1, ...frames });
    assert.deepEqual(run.candidates[0].fields.anchor, { x: 12, y: 11 });
  } finally {
    project.close();
  }
});

test("several staged stills pick with one confirmation through pick --batch into an atlas-pack target, which packs every entry's sprite once", async () => {
  const project = sourceProject();
  try {
    const { profilePath, stage } = await setup(project);
    const ids = ["crate", "barrel", "lamp"] as const;
    const entries = [];
    for (const id of ids) {
      const r = await stage(id, ["--digital-source-type", "digitalCreation"]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      entries.push({ run: r.json?.["runDir"], candidate: "c1", target: project.dir });
    }
    const batch = join(project.dir, "batch.json");
    await writeFile(batch, JSON.stringify(entries));
    const picked = await project.cli(["pick", "--batch", batch, "--json"]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    // The last entry writes the shared pages with every sprite; the others write none of them.
    const written = (picked.json!["entries"] as Array<Record<string, unknown>>).map((e) => [
      e["entry"],
      (e["handoff"] as Array<{ preset: string; files: string[] }>).find(
        (h) => h.preset === "atlas-pack",
      )?.files.length,
    ]);
    assert.deepEqual(written, [
      [1, 0],
      [2, 0],
      [3, 2],
    ]);
    const confirmations = await Promise.all(
      ["crate", "lamp"].map(async (id) => {
        const file = join(project.dir, "assets", `${id}.png.provenance.json`);
        return JSON.parse(await readFile(file, "utf8")).confirmation;
      }),
    );
    assert.ok(confirmations[0]);
    assert.deepEqual(confirmations[1], confirmations[0]);
    const check = await project.cli([
      ...["atlas", "check", "--target", project.dir, "--profile", profilePath, "--json"],
    ]);
    assert.equal(check.code, 0, check.stdout + check.stderr);
    assert.deepEqual(check.json?.["sprites"], ["barrel", "crate", "lamp"]);
  } finally {
    project.close();
  }
});

/** Stages `ids` as stills and writes a batch of them into the project's atlas-pack target. */
async function stillBatch(
  project: TempProject,
  stage: Awaited<ReturnType<typeof setup>>["stage"],
  ids: ReadonlyArray<keyof typeof FILES>,
  extra: Partial<Record<keyof typeof FILES, string[]>> = {},
) {
  const entries = [];
  for (const id of ids) {
    const r = await stage(id, ["--digital-source-type", "digitalCreation", ...(extra[id] ?? [])]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    entries.push({ run: r.json?.["runDir"], candidate: "c1", target: project.dir });
  }
  const batch = join(project.dir, `batch-${ids.join("-")}.json`);
  await writeFile(batch, JSON.stringify(entries));
  return { batch, entries };
}

test("an undeclared sole candidate is refused before asking", async () => {
  const project = sourceProject();
  try {
    const { stage } = await setup(project);
    const staged = await stage("crate", ["--digital-source-type", "digitalCreation"]);
    assert.equal(staged.code, 0, staged.stderr);
    // Runs from before stage-source required a declaration still reach pick.
    const path = join(staged.json!["runDir"] as string, "run.json");
    const run = JSON.parse(await readFile(path, "utf8"));
    run.candidates[0].provenance.digitalSourceType = "undeclared";
    delete run.candidates[0].provenance.sourceDeclaration;
    await writeFile(path, JSON.stringify(run));
    project.writeSettings({}, { attended: true });
    const result = await project.run("pick", { run: staged.json!["runDir"], target: project.dir });
    assert.equal(result.error?.code, "invalid_input", result.error?.message);
  } finally {
    project.close();
  }
});

test("a batch that stops after the entry writing the shared atlas pages names the entries whose sprites the pages hold unwritten, and picking them again completes the target", async () => {
  const project = sourceProject();
  try {
    const { profilePath, stage } = await setup(project);
    const { entries } = await stillBatch(project, stage, ["crate", "barrel", "lamp"]);
    const all = join(project.dir, "all.json");
    await writeFile(all, JSON.stringify(entries));
    // The directory appears only while the person answers, after the destination check.
    const blocked = join(project.dir, "assets", "crate.png");
    project.writeSettings({}, { attended: true });
    const stopped = await project.run(
      "pick --batch",
      { file: all },
      {
        confirm: async () => {
          await mkdir(blocked, { recursive: true });
          return true;
        },
      },
    );
    project.writeSettings();
    assert.notEqual(stopped.exitCode, 0, stopped.human);
    assert.deepEqual(stopped.fields["unwrittenInAtlas"], {
      writer: 3,
      entries: [1, 2],
      files: ["atlas/sprites-0.png", "atlas/sprites.json"],
    });
    const message = stopped.error!.message;
    assert.match(message, /Entries 1, 2 were not written, yet entry 3 wrote their sprites/);
    assert.deepEqual(
      (stopped.fields["entries"] as Array<{ entry: number }>).map((e) => e.entry),
      [3],
    );
    // The recovery the refusal names: pick the unwritten entries again.
    await rm(blocked, { recursive: true });
    const rest = join(project.dir, "rest.json");
    await writeFile(rest, JSON.stringify(entries.slice(0, 2)));
    const again = await project.cli(["pick", "--batch", rest, "--json"]);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    const check = await project.cli([
      ...["atlas", "check", "--target", project.dir, "--profile", profilePath, "--json"],
    ]);
    assert.equal(check.code, 0, check.stdout + check.stderr);
    assert.deepEqual(check.json?.["sprites"], ["barrel", "crate", "lamp"]);
  } finally {
    project.close();
  }
});

test("a batch whose restricted entry shares atlas-pack pages with a later entry exits 2 before anything is written", async () => {
  const project = sourceProject();
  try {
    const { stage } = await setup(project);
    const origin = join(project.dir, "restricted-origin.json");
    await writeFile(
      origin,
      JSON.stringify({
        kind: "third-party",
        source: "https://example.test/art/barrel",
        evidence: "A neutral test fixture.",
        terms: {
          commercial: "yes",
          modification: "yes",
          redistribution: "no",
          reference: "no",
          wording: "Use in your game; do not share the files.",
        },
      }),
    );
    // The restricted barrel first, then between two public stills (the crate's pages dropped).
    for (const ids of [
      ["barrel", "lamp"],
      ["crate", "barrel", "lamp"],
    ] as const) {
      const { batch } = await stillBatch(project, stage, ids, { barrel: ["--origin", origin] });
      const refused = await project.cli(["pick", "--batch", batch, "--json"]);
      assert.equal(refused.code, 2, refused.stdout + refused.stderr);
      assert.match(
        (refused.json!["error"] as { message: string }).message,
        /which entry \d \(.*\) also writes; pick one of them alone/,
      );
      assert.deepEqual(await readdir(join(project.dir, "assets")).catch(() => []), []);
      assert.equal(existsSync(join(project.dir, "atlas")), false);
    }
  } finally {
    project.close();
  }
});
