/**
 * `stage`'s core image kinds apply the target profile's style through the raster engine's
 * `apply-style` operation (#545): the staged candidate is styled, QA judges the styled image, the
 * contact sheet shows it, the provenance records the step, and a pick copies the bytes unchanged.
 * A profile with no style keeps the plain post-process path and records nothing of the sort.
 */
import "../fixtures/env.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { applyStyle } from "../../src/image/apply-style.ts";
import {
  createRaster,
  decodeImage,
  encodePng,
  parseHex,
  setPixel,
} from "../../src/image/raster.ts";
import { writeContact } from "../../src/contact.ts";
import {
  postprocessFrames,
  STAGE_BACKGROUND_TOLERANCE,
  styleFrames,
} from "../../src/postprocess.ts";
import { loadBibleInputs } from "../../src/request.ts";
import { resolveStyle } from "../../src/style.ts";
import type { AssetSpec, Reason, StyleProfile } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { drawSubject, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(script);

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}
function cli(args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env["VERCEL_AI_GATEWAY_API_KEY"];
    const child = execFile(
      process.execPath,
      ["src/cli.ts", ...args],
      { cwd: root, env },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}
// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: Result): Record<string, any> => JSON.parse(r.stdout);

const spec: AssetSpec = { kind: "still", assetId: "lantern", subject: "fern" };

async function stage(style: StyleProfile | undefined) {
  const world = await syntheticWorld();
  const targetDir = realpathSync(gitTarget(world.targetDir));
  Object.assign(world.profile, {
    layout: {
      media: "props/lights/{{spec.assetId}}.{{output.extension}}",
      manifest: "manifests/{{spec.assetId}}.json",
    },
    manifest: {
      assetId: "{{spec.assetId}}",
      review: { status: "pending" },
      contentHash: "{{output.sha256}}",
    },
  });
  delete world.profile.validator;
  if (style) world.profile.style = style;
  const specPath = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profilePath = join(world.dir, "profile.json");
  await writeFile(specPath, JSON.stringify(spec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profilePath, JSON.stringify(world.profile));
  const staged = await cli([
    "stage",
    ...["--spec", specPath, "--bible", bible, "--profile", profilePath],
    ...["--runs", world.runsDir, "--candidates", "1"],
    ...["--provider-script", script, "--json"],
  ]);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const runDir = doc(staged)["runDir"] as string;
  // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
  const run: Record<string, any> = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  assert.equal(run["candidates"].length, 1);
  const candidate = run["candidates"][0];
  assert.equal(candidate.id, "c1");
  const bytes = new Uint8Array(await readFile(join(runDir, candidate.file)));
  return { world, targetDir, runDir, run, candidate, bytes };
}

const rgbOf = (hex: string) => parseHex(hex).join(",");

const profiles: Array<{ name: string; style: StyleProfile }> = [
  { name: "soft alpha, full colour", style: { alpha: { mode: "soft" }, color: { rule: "full" } } },
  {
    name: "binary alpha, palette colour",
    style: { alpha: { mode: "binary" }, color: { rule: "palette" } },
  },
];

for (const { name, style: profileStyle } of profiles) {
  test(`a styled stage (${name}) applies the style, QA judges it, and a pick keeps its pixels`, async () => {
    const s = await stage(profileStyle);
    const palette = s.world.bible.palette;
    const style = resolveStyle(profileStyle, palette);

    const provenance = s.candidate.provenance;
    assert.deepEqual(provenance.parameters.style, style);
    assert.equal(provenance.steps[0].op, "apply-style");
    assert.equal(provenance.steps.at(-1).op, "embed-digital-source-type");

    // The bytes are styled: the style operation leaves them as they are, and the rules hold.
    // (The step's output hashes are of the resampled subject before it is placed on the frame, so
    // they are not compared with the candidate's pixels.)
    const raster = decodeImage(s.bytes);
    assert.deepEqual(applyStyle(raster, style).data, raster.data);
    const inPalette = new Set(palette.map(rgbOf));
    let partial = 0;
    let opaqueOutside = 0;
    let opaqueInside = 0;
    for (let i = 0; i < raster.data.length; i += 4) {
      const a = raster.data[i + 3]!;
      if (a > 0 && a < 255) partial++;
      if (a !== 255) continue;
      const colour = `${raster.data[i]},${raster.data[i + 1]},${raster.data[i + 2]}`;
      if (inPalette.has(colour)) opaqueInside++;
      else opaqueOutside++;
    }
    const reasons: Reason[] = s.candidate.reasons;
    const transparency = reasons.find((r) => r.check === "transparency");
    const paletteReason = reasons.find((r) => r.check === "palette");
    assert.equal(transparency?.passed, true, JSON.stringify(reasons));
    if (style.alpha.mode === "soft") {
      assert.ok(partial > 0, "soft alpha keeps partially transparent pixels");
      assert.ok(opaqueOutside > 0, "full colour keeps opaque colours outside the palette");
      assert.match(transparency!.reason ?? "", /alpha mode soft/);
      assert.equal(paletteReason, undefined);
    } else {
      assert.equal(partial, 0, "binary alpha leaves only alpha 0 and 255");
      assert.equal(opaqueOutside, 0, "every opaque pixel is a palette colour");
      assert.ok(opaqueInside > 0);
      assert.match(transparency!.reason ?? "", /all .* pixels have alpha 0 or 255/);
      assert.equal(paletteReason?.passed, true, JSON.stringify(reasons));
    }

    // The contact sheet scales and lays out its cells, so rather than find the candidate's pixels
    // in it, render the sheet again from the candidate's bytes and compare the files exactly.
    const references = (await loadBibleInputs(spec, s.world.bible, s.world.bibleDir)).subject.map(
      (r) => r.bytes,
    );
    const again = await mkdtemp(join(tmpdir(), "stage-style-contact-"));
    await writeFile(join(again, s.candidate.file), s.bytes);
    const contactFile = await writeContact(again, spec, s.run["candidates"], references, undefined);
    assert.equal(contactFile, s.run["contactSheet"]);
    assert.deepEqual(
      new Uint8Array(await readFile(join(again, contactFile!))),
      new Uint8Array(await readFile(join(s.runDir, s.run["contactSheet"]))),
    );

    const picked = await cli([
      ...["pick", "--run", s.runDir, "--candidate", "c1", "--target", s.targetDir, "--json"],
    ]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    const written = await readFile(join(s.targetDir, "props", "lights", "lantern.png"));
    // The pick signs the file (a content-credentials chunk), so its bytes differ; its pixels do not.
    const pickedRaster = decodeImage(new Uint8Array(written));
    assert.equal(pickedRaster.width, raster.width);
    assert.equal(pickedRaster.height, raster.height);
    assert.deepEqual(pickedRaster.data, raster.data);
  });
}

test("a profile with no style keeps the plain post-process path and records no style step", async () => {
  const s = await stage(undefined);
  const { frames } = s.world.profile;
  assert.ok(frames);
  const frame = { width: frames.width, height: frames.height };
  const expected = postprocessFrames([decodeImage(encodePng(drawSubject(96, 0)))], {
    frame,
    frameCount: 1,
    anchor: { x: Math.floor(frame.width / 2), y: frame.height - 1 },
    palette: s.world.bible.palette,
  }).strip;
  const actual = decodeImage(s.bytes);
  assert.equal(actual.width, expected.width);
  assert.equal(actual.height, expected.height);
  assert.deepEqual(actual.data, expected.data);

  const provenance = s.candidate.provenance;
  assert.equal(provenance.parameters?.style, undefined);
  assert.deepEqual(
    provenance.steps.map((step: { op: string }) => step.op),
    ["embed-digital-source-type"],
  );
});

test("a styled stage mattes an opaque image with one stray semi-transparent pixel as opaque (#364)", () => {
  // A red block on a light grey background, one alpha-100 pixel near the corner.
  const make = (stray: boolean) => {
    const img = createRaster(64, 64);
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < 64; x++) {
        const inBlock = x >= 20 && x < 44 && y >= 16 && y < 56;
        setPixel(img, x, y, inBlock ? [200, 30, 30, 255] : [220, 220, 220, 255]);
      }
    if (stray) setPixel(img, 5, 5, [220, 220, 220, 100]);
    return img;
  };
  const palette = ["#c81e1e", "#000000", "#ffffff"];
  const style = resolveStyle({ alpha: { mode: "binary" }, color: { rule: "palette" } }, palette);
  const options = {
    frame: { width: 32, height: 32 },
    anchor: { x: 16, y: 31 },
    style,
    backgroundTolerance: STAGE_BACKGROUND_TOLERANCE,
  };
  const clean = styleFrames([make(false)], options);
  const strayed = styleFrames([make(true)], options);
  assert.ok(clean && strayed);
  assert.deepEqual(strayed.strip.data, clean.strip.data);
  // No background colour survives around the subject.
  for (let i = 0; i < strayed.strip.data.length; i += 4) {
    if ((strayed.strip.data[i + 3] ?? 0) === 0) continue;
    assert.deepEqual([...strayed.strip.data.subarray(i, i + 3)], [0xc8, 0x1e, 0x1e]);
  }
});
