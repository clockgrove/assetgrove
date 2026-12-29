import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { UsageContext } from "@clockgrove/assetgrove/extension";
import { extensionContext, sampleProfile, tempProject } from "@clockgrove/assetgrove/testing";
import { audioPreset } from "../src/audio.ts";

test("cached scenes follow the selected Ogg and retain direct WAV uses", async (t) => {
  const project = tempProject();
  t.after(() => project.close());
  const preset = audioPreset(extensionContext("godot"));
  const files = ["rain.wav", "rain.ogg", "other.ogg", "rain.wav.import", "level.tscn"];
  const pathOf = (path: string) => join(project.dir, path);
  for (const path of files) await writeFile(pathOf(path), "");
  await writeFile(pathOf("rain.wav.import"), '[remap]\nuid="uid://b1wav"\n');
  await writeFile(
    pathOf("level.tscn"),
    '[node name="Rain"]\na = "res://rain.wav"\nb = "res://rain.ogg"\nc = "res://other.ogg"\nd = "uid://b1wav"\n',
  );
  const store = new Map<string, unknown>();
  const ctx: UsageContext = {
    assetId: "rain",
    media: "rain.wav",
    revision: "r1",
    profile: sampleProfile(),
    cache: {
      get: async (key) => store.get(key),
      set: async (key, value) => {
        store.set(key, value);
      },
    },
    list: async () =>
      Promise.all(files.map(async (path) => ({ path, ...(await stat(pathOf(path))) }))),
  };
  for (const [ogg, line] of [
    ["", 3],
    ["other.ogg", 4],
  ] as const) {
    const options = preset.optionsSchema.parse({ format: "ogg", ogg });
    const report = await preset.usage!(ctx, options, (path) => readFile(pathOf(path)));
    assert.deepEqual(report.asset, { path: `res://${ogg || "rain.ogg"}` });
    assert.deepEqual(
      report.references.map((r) => r.line),
      [2, line, 5],
    );
    assert.ok(report.references.every((r) => r.status === "resolved"));
  }
});
