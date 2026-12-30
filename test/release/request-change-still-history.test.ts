import { useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { libraryAdoptCommand } from "../../src/commands/library.ts";
import { pickCommand } from "../../src/commands/pick.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { encodePng, setPixel } from "../../src/image/raster.ts";
import { locateAsset } from "../../src/library/actions.ts";
import { parseCard } from "../../src/library/card.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";
import type { Provenance } from "../../src/types.ts";
import { context, flat, project, script } from "../fixtures/request-change.ts";

test("two still changes keep the adopted edit once and agree with the card and credits", async () => {
  const { dir: target, card: address, runs } = await project();
  useAttended();
  const ctx = context({ method: "tty", confirm: async () => true });
  const { mediaPath } = locateAsset(address);
  const original = join(target, "original.png");
  await copyFile(mediaPath, original);
  const edited = flat(40, 40);
  setPixel(edited, 30, 30, [170, 90, 100, 255]);
  await writeFile(mediaPath, encodePng(edited));
  const adopt = await runCommand(libraryAdoptCommand, { address, target, original }, ctx);
  assert.equal(adopt.exitCode, 0, adopt.error?.message);
  const record = async (): Promise<Provenance> =>
    JSON.parse(await readFile(mediaPath + ".provenance.json", "utf8"));
  const edit = (await record()).steps?.find((s) => s.op === "human-edit");
  assert.ok(edit);
  for (const red of [150, 250]) {
    const reply = Buffer.from(encodePng(flat(40, 40, [red, 10, 10]))).toString("base64");
    const { path } = await script(target, { reply });
    const change = await runCommand(
      requestChangeCommand,
      {
        address,
        runs,
        candidates: 1,
        region: [`0,0,16,16 : paint red ${red}`],
        providerScript: path,
      },
      ctx,
    );
    assert.equal(change.exitCode, 0, change.error?.message);
    const pick = await runCommand(
      pickCommand,
      { target, run: change.fields["runDir"] as string, candidate: "c1" },
      ctx,
    );
    assert.equal(pick.exitCode, 0, pick.error?.message);
  }
  const picked = await record();
  assert.deepEqual(
    picked.steps?.filter((s) => s.op === "human-edit"),
    [edit],
  );
  const digitalSourceType = DIGITAL_SOURCE_TYPES.composite;
  assert.equal(picked.digitalSourceType, digitalSourceType);
  assert.equal(readDigitalSourceType(await readFile(mediaPath), "image/png"), digitalSourceType);
  assert.deepEqual(parseCard(await readFile(address, "utf8"), address).data["origin"], {
    kind: "ai-generated",
    digitalSourceType,
  });
  const report = JSON.parse(await readFile(join(target, "assets/credits.report.json"), "utf8"));
  assert.equal(report.assets[0].sourceType, "compositeWithTrainedAlgorithmicMedia");
});
