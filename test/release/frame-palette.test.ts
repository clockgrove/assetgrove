import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { approve } from "../fixtures/env.ts";
import { splitStrip } from "../../src/animation/strip.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { decodeImage, encodePng, getPixel, type Raster } from "../../src/image/raster.ts";
import { BIBLE_PATH } from "../../src/init.ts";
import { SpendLedger } from "../../src/spend.ts";
import { cli } from "../../src/testing/cli.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { context, inProject, project, script, walkStrip } from "../fixtures/request-change.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const palette = ["#5a5a8c", "#ff0000"];
const size = { width: 32, height: 32 };
const answer = [250, 10, 10];
type Source = "inline" | "explicit" | "project" | "missing" | "full";

function paletteProfile(source: Source) {
  const profile = libraryProfile();
  profile.frames = size;
  profile.style = {
    color:
      source === "full"
        ? { rule: "full" }
        : { rule: "palette", ...(source === "inline" && { palette }) },
  };
  return profile;
}

async function setup(source: Source, mask = true) {
  const profile = paletteProfile(source);
  // Only frame 2 starts on the palette, so recolouring the entire strip would be visible.
  const strip = walkStrip();
  const p = await project(
    { kind: "sprite-strip", assetId: "walker", animationFamily: "walk" },
    strip,
    { profile },
  );
  const reply = splitStrip(walkStrip(answer), size)[0]!;
  const provider = await script(p.dir, {
    mask,
    reply: Buffer.from(encodePng(reply)).toString("base64"),
  });
  if (source === "explicit" || source === "project")
    await paletteBible(p.dir, source === "explicit" ? "BIBLE.md" : BIBLE_PATH);
  return { ...p, strip, profile, provider };
}

async function review(source: Source, mask = true) {
  const p = await setup(source, mask);
  return inProject(p.dir, async () => {
    const ledger = SpendLedger.fromSettings(context().settings);
    const start = ledger.entries().length;
    const result = await runCommand(
      requestChangeCommand,
      {
        address: p.card,
        region: ["12,16,5,6 frame 2 : raise the paw"],
        candidates: 1,
        runs: p.runs,
        providerScript: p.provider.path,
        ...(source === "explicit" && { bible: join(p.dir, "BIBLE.md") }),
      },
      context(),
    );
    if (source === "missing") {
      assert.equal(result.exitCode, 2);
      assert.equal(result.error?.code, "invalid_input");
      assert.equal(ledger.entries().length, start);
      assert.deepEqual(await p.provider.calls(), []);
      return;
    }
    assert.equal(result.exitCode, 0, result.error?.message);
    const calls = await p.provider.calls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.mask !== null, mask);
    return splitStrip(
      decodeImage(await readFile(join(result.fields["runDir"] as string, "c1.png"))),
      size,
    );
  });
}

function checkRed(frame: Raster) {
  assert.deepEqual(getPixel(frame, 14, 18), [255, 0, 0, 255]);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const pixel = getPixel(frame, x, y);
      if (pixel[3]) assert.ok(["90,90,140", "255,0,0"].includes(pixel.slice(0, 3).join(",")));
    }
}

test("inline palette on a masked review", async () => checkRed((await review("inline"))![1]!));
test("unmasked review applies the same palette", async () =>
  checkRed((await review("inline", false))![1]!));
for (const source of ["explicit", "project"] as const)
  test(`bible palette from ${source} path`, async () => checkRed((await review(source))![1]!));
test("bible missing refuses before spending", async () => {
  await review("missing");
});
test("untouched frames keep exact pixels", async () => {
  const before = splitStrip(walkStrip(), size);
  for (const mask of [true, false]) {
    const after = (await review("inline", mask))!;
    for (const i of [0, 2, 3]) assert.deepEqual(after[i]!.data, before[i]!.data);
  }
});
test("full colour keeps the answer without a bible", async () => {
  assert.deepEqual(getPixel((await review("full"))![1]!, 14, 18), [...answer, 255]);
});

async function paletteBible(dir: string, file: string) {
  const path = join(dir, file);
  await mkdir(dirname(path), { recursive: true });
  await writeStyleBible(path, { ...(await syntheticWorld()).bible, palette, references: [] });
}

async function qaStrip(source: Source) {
  const dir = await mkdtemp(join(tmpdir(), "frame-palette-"));
  await paletteBible(dir, BIBLE_PATH);
  const path = fileURLToPath(new URL("../fixtures/animation-script.ts", import.meta.url));
  approve(path);
  const profile = paletteProfile(source);
  profile.frames = { width: 64, height: 64 };
  const { strip } = syntheticStrip({ count: 8, style: "flat", motion: "walk" });
  return { dir, profile, strip, provider: { path } };
}

async function animation(command: "fix-frame" | "animation-qa", source: Source) {
  const p = command === "fix-frame" ? await setup(source, false) : await qaStrip(source);
  const input = join(p.dir, "walk.png");
  const profile = join(p.dir, "profile.json");
  await writeFile(input, encodePng(p.strip));
  await writeFile(profile, JSON.stringify(p.profile));
  const r = await inProject(p.dir, () =>
    cli([
      command,
      ...["--strip", input, "--family", "walk"],
      ...["--profile", profile, "--out", join(p.dir, "out")],
      ...["--provider-script", p.provider.path],
      "--json",
      ...(command === "fix-frame" ? ["--frame", "2", "--from", "1"] : []),
    ]),
  );
  assert.equal(r.code, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}
test("direct fix-frame maps the same answer to red", async () => {
  const result = await animation("fix-frame", "inline");
  checkRed(splitStrip(decodeImage(await readFile(result.stripPath)), size)[1]!);
});
test("checks run without resolving the bible palette", async () => {
  const result = await animation("animation-qa", "project");
  assert.equal(result.families[0].family, "walk");
});
