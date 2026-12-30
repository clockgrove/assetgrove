import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { BLOCK } from "../../src/gitlfs.ts";
import { createRaster, setPixel } from "../../src/image/raster.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";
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

async function setup(project: TempProject) {
  // No provider is configured, so any model call would fail; nothing reads a key.
  project.writeSettings({ providers: {} });
  await writeFile(join(project.dir, ".gitattributes"), BLOCK);
  const profilePath = join(project.dir, "profile.json");
  await writeFile(
    profilePath,
    JSON.stringify(
      sampleProfile({
        validator: undefined,
        handoff: ATLAS as TargetProfile["handoff"],
      }),
    ),
  );
  const stage = async (id: keyof typeof FILES, extra: string[] = []) => {
    const file = join(project.dir, FILES[id].file);
    await writeFile(file, FILES[id].bytes());
    const specPath = join(project.dir, `${id}.json`);
    await writeFile(specPath, JSON.stringify({ kind: "still", assetId: id }));
    return project.cli([
      ...["stage-source", "--source", file, "--spec", specPath, "--profile", profilePath],
      ...["--runs", join(project.dir, "runs"), "--json", ...extra],
    ]);
  };
  return { profilePath, stage };
}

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

test("a batch whose restricted entry shares atlas-pack pages with a later entry exits 2 before anything is written", async () => {
  const project = tempProject();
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
    const ids = ["barrel", "lamp"] as const;
    const { batch } = await stillBatch(project, stage, ids, { barrel: ["--origin", origin] });
    const refused = await project.cli(["pick", "--batch", batch, "--json"]);
    assert.equal(refused.code, 2, refused.stdout + refused.stderr);
    assert.deepEqual(await readdir(join(project.dir, "assets")).catch(() => []), []);
    assert.equal(existsSync(join(project.dir, "atlas")), false);
  } finally {
    project.close();
  }
});
