import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { drawing } from "../fixtures/painted-script.ts";
import { setup } from "../fixtures/painted-setup.ts";

test("supplied and edited attachments warn until moved onto paint", async () => {
  const { w, run, command } = await setup(undefined, "idle");
  const file = join(w.dir, "rig.json");
  const names = ["body", "tail"];
  for (const name of names) await writeFile(join(w.dir, name + ".png"), drawing());
  await writeFile(
    file,
    JSON.stringify({
      height: 32,
      images: { body: "body.png", tail: "tail.png" },
      parts: names.map((name, i) => ({
        name,
        pictures: [name],
        parent: i ? "body" : null,
        pin: [0.1, 0.2],
        attach: [0, 0],
        rest: 0,
        far: false,
      })),
      cycles: { idle: { travels: false, moments: [{ angles: { body: 0, tail: 0 }, height: 32 }] } },
    }),
  );
  const supplied = await run(...command, "--rig", file);
  assert.equal(supplied.spentUsd, 0);
  assert.ok(supplied.warnings.some((line: string) => line.includes("tail")));
  const edit = (...point: number[]) =>
    run(
      "puppet-edit",
      "--run",
      supplied.runDir,
      "--path",
      "parts.1.attach",
      "--value",
      JSON.stringify(point),
    );
  const moved = await edit(0.5, 0.5);
  assert.deepEqual(moved.rig.parts[1].attach, [0.5, 0.5]);
  assert.equal(moved.warnings.filter((line: string) => line.includes("tail")).length, 1);
  assert.deepEqual((await edit(0.1, 0.2)).warnings, []);
});
