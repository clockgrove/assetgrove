import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { formMessage, requestLines } from "../../src/confirm/prompt.ts";
import { drawText } from "../../src/image/digits.ts";
import { fill } from "../../src/contact.ts";
import { createRaster, encodePng, decodePng, getPixel } from "../../src/image/raster.ts";
import { approved, version, sceneArgs } from "../fixtures/scene.ts";
import { pickedRecord } from "../../src/library/picked.ts";
import { cli } from "../../src/testing/cli.ts";
import { fixtureLibrary, sha256 } from "../fixtures/library.ts";
import { gitTarget } from "../fixtures/git.ts";
import { useSigning } from "../fixtures/signing.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { loadSettings } from "../../src/settings.ts";

async function confirmScene(id: string, faults: { name: string; detail: string }[]) {
  const person = await runCommand(
    confirmCommand,
    { id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: {
        method: "tty",
        confirm: async (request) => {
          const form = formMessage(request);
          assert.ok(form.includes("c1"));
          for (const fault of faults) assert.ok(form.includes(fault.name));
          const lines = requestLines(request).join("\n");
          for (const fault of faults) assert.ok(lines.includes(fault.detail));
          return true;
        },
      },
    },
  );
  assert.equal(person.exitCode, 0, person.error?.message);
}

async function scene(t: TestContext) {
  const { dir, root, runsDir } = fixtureLibrary();
  gitTarget(dir);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(root, "big.png"),
    script = join(dir, "faults.mjs"),
    things = join(dir, "things.json");
  const list = {
    view: "side",
    light: "one",
    things: [{ name: "post", x: 10, y: 10, width: 20, height: 42, grounded: true }],
  };
  await writeFile(things, JSON.stringify(list));
  const plate = createRaster(128, 96);
  plate.data.fill(255);
  const frame = structuredClone(plate),
    cut = structuredClone(plate),
    mask = structuredClone(plate);
  fill(cut, 0, 0, 128, 96, [255, 0, 255, 255]);
  fill(mask, 0, 0, 128, 96, [120, 120, 120, 255]);
  for (const image of [cut, frame]) fill(image, 12, 12, 16, 36, [10, 20, 30, 255]);
  const bytes = encodePng(frame);
  await writeFile(source, bytes);
  await writeFile(join(root, "big.review.json"), approved(version(bytes), sha256(bytes)));
  await writeFile(join(dir, "plate"), encodePng(plate));
  await writeFile(join(dir, "cut"), encodePng(cut));
  await writeFile(join(dir, "mask"), encodePng(mask));
  await writeFile(
    script,
    `import {readFileSync,appendFileSync} from "node:fs";
 export default {vision:()=>({text:""}),image:({prompt},i)=>{appendFileSync(new URL("edits",import.meta.url),String(i));return {images:[{mediaType:"image/png",bytes:readFileSync(new URL(prompt.includes("mirror mask")?"mask":["plate","cut","front"][i],import.meta.url))}]}}}`,
  );
  approve(script);
  await useSigning({
    routes: {
      edit: {
        model: "test-scene",
        provider: "scripted",
        size: "128x96",
        estimatedCostUsd: 0.1,
        outputGrant: { license: "MIT", plan: "test", commercial: true, relabel: true },
      },
    },
  });
  const run = (...flags: string[]) =>
    cli([...sceneArgs(dir, source, script, runsDir), "--things", things, ...flags]);
  return { dir, root, things, list, cut, plate, run };
}

test("invalid lists, hidden and empty lifts refuse the scene", async (t) => {
  const { dir, things, list, cut, run } = await scene(t);
  await writeFile(things, JSON.stringify({ ...list, things: [] }));
  assert.equal(JSON.parse((await run("--json")).stdout).error.code, "invalid_input");
  const front = structuredClone(cut);
  fill(front, 2, 2, 40, 60, [10, 20, 30, 255]);
  await writeFile(join(dir, "front"), encodePng(front));
  const cover = { name: "front", x: 2, y: 2, width: 40, height: 60, grounded: true };
  await writeFile(things, JSON.stringify({ ...list, things: [...list.things, cover] }));
  const hidden = JSON.parse((await run("--json")).stdout);
  assert.equal(hidden.error.code, "qa_found_nothing");
  assert.ok(!hidden.batch);
  await writeFile(things, JSON.stringify(list));
  fill(cut, 0, 0, 128, 96, [255, 0, 255, 255]);
  await writeFile(join(dir, "cut"), encodePng(cut));
  const result = JSON.parse((await run("--json")).stdout);
  assert.equal(result.error.code, "qa_found_nothing");
  assert.ok(!result.batch);
});

test("another round repeats all scene edits", async (t) => {
  const { dir, run } = await scene(t);
  await run("--json");
  await run("--round", "2", "--json");
  assert.equal(await readFile(join(dir, "edits"), "utf8"), "012012");
});

test("scene faults stage for review and require a human batch pick", async (t) => {
  const { dir, root, plate, run } = await scene(t);
  fill(plate, 70, 40, 30, 30, [30, 40, 50, 255]);
  await writeFile(join(dir, "plate"), encodePng(plate));
  const out = await run("--json");
  assert.equal(out.code, 0, out.stdout);
  const staged = JSON.parse(out.stdout);
  const names: string[] = staged.faults.map((f: { name: string }) => f.name);
  assert.deepEqual(names, ["background", "rebuilt", "mirror"]);
  const sheet = decodePng(await readFile(staged.review));
  assert.equal(sheet.height, 2 * 472 + 24 * names.length);
  for (const [i, name] of names.entries()) {
    const width = 8 * name.length;
    const label = createRaster(width, 10);
    label.data.fill(255);
    drawText(label, name, 0, 0, 2, [160, 30, 20, 255]);
    const top = 2 * 472 + 24 * i + 6;
    for (let y = 0; y < 10; y++)
      for (let x = 0; x < width; x++)
        assert.deepEqual(getPixel(sheet, x + 8, y + top), getPixel(label, x, y));
  }
  const text = await run("--round", "2");
  assert.equal(text.code, 0, text.stdout);
  for (const name of names) assert.ok(text.stdout.includes("--accept-fault " + name));
  const pick = ["pick", "--batch", staged.batch, "--json"];
  const refused = JSON.parse((await cli(pick)).stdout);
  assert.equal(refused.error.code, "invalid_input");
  for (const name of names) assert.ok(refused.error.message.includes(name));
  assert.equal(
    (await cli(["pick", "--run", staged.runDir, "--candidate", "c1", "--target", dir])).code,
    2,
  );
  assert.equal((await cli([...pick, "--accept-fault", "mirror"])).code, 2);
  const accept = [...pick, ...names.flatMap((name: string) => ["--accept-fault", name])];
  assert.equal((await cli([...accept, "--accept-fault", "unknown"])).code, 2);
  const file = join(staged.runDir, "run.json");
  const record = JSON.parse(await readFile(file, "utf8"));
  record.candidates[0].sceneFaults = Array(6).fill(staged.faults).flat();
  await writeFile(file, JSON.stringify(record));
  const pending = JSON.parse((await cli(accept)).stdout).error;
  assert.equal(pending.code, "confirmation_required");
  assert.ok(!existsSync(join(root, staged.manifest)));
  await confirmScene(pending.confirmation.id, staged.faults);
  const result = await cli(accept);
  assert.equal(result.code, 0, result.stdout);
  const picked = JSON.parse(await readFile(join(root, staged.manifest), "utf8"));
  assert.deepEqual(picked, staged.scene);
  assert.ok(existsSync(join(root, picked.pieces[0].file)));
  assert.deepEqual(
    pickedRecord(join(root, picked.background)).record?.acceptedFaults,
    record.candidates[0].sceneFaults,
  );
});

test("duplicate scene choices distinguish taking a copy from leaving the library alone", async (t) => {
  const { dir, root, run } = await scene(t);
  const staged = JSON.parse((await run("--json")).stdout);
  const { sha256 } = JSON.parse(await readFile(join(staged.runDir, "run.json"), "utf8"))
    .candidates[0];
  await writeFile(
    join(root, "copy.md"),
    `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: Copy\nresource: copy.png\nversion: 1\nlock: { sha256: ${sha256} }\n---\n`,
  );
  const pick = (...args: string[]) =>
    cli(["pick", "--run", staged.runDir, "--target", dir, "--candidate", "c1", "--json", ...args]);
  assert.equal(JSON.parse((await pick()).stdout).outcome, "decision-required");
  assert.equal((await pick("--duplicate", "exit")).code, 0);
  const reuse = await pick("--duplicate", "existing-version", "--existing-version", "copy@1");
  assert.equal(reuse.code, 8);
  assert.equal((await pick("--duplicate", "keep-separate")).code, 2);
  const keep = () => pick("--duplicate", "keep-separate", "--accept-fault", "mirror");
  const pending = await keep();
  assert.equal(pending.code, 8);
  await confirmScene(JSON.parse(pending.stdout).error.confirmation.id, staged.faults);
  const result = await keep();
  assert.equal(result.code, 0, result.stdout);
  const { record } = pickedRecord(join(root, staged.scene.background));
  assert.deepEqual(record?.acceptedFaults, staged.faults);
});
