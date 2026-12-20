/**
 * An import's provenance never records a path that leaves the target: a sheet from outside
 * it is named by its file name and sha256, and `library check` flags a record that climbs out.
 */
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { leavingPaths, targetPaths } from "../../src/machine-identity.ts";
import { sha256 } from "../../src/request.ts";
import type { Grouping } from "../../src/sheet/types.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const env = { ...process.env, VERCEL_AI_GATEWAY_API_KEY: "" };

async function run(args: string[]): Promise<string> {
  const result = await cli(args, { env });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return result.stdout;
}

/** Imports a sheet kept beside the target, not in it, and writes its walk-right family there. */
async function importFromOutside() {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-802-")));
  const target = join(root, "target");
  await mkdir(target);
  approveProfile(syntheticProfile(), { targetDir: target });
  const sheet = syntheticSheet().png;
  await writeFile(join(root, "sheet.png"), sheet);
  const base = syntheticProfile();
  const style = { alpha: { mode: "soft" }, color: { rule: "full" } };
  const manifest = { ...(base.manifest as Record<string, unknown>), style: "{{profile.style?}}" };
  const profile = join(root, "profile.json");
  // The provenance as its own file in the library, so the card names it and `library check` reads it.
  const layout = {
    ...(base.layout as Record<string, unknown>),
    provenance: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.provenance.json",
  };
  await writeFile(profile, JSON.stringify({ ...base, style, manifest, layout }));
  const imported = await run([
    ...["import", "--sheet", join(root, "sheet.png"), "--profile", profile],
    ...["--asset", "fern", "--tool", "hand drawn", "--no-propose"],
    ...["--digital-source-type", "digitalCreation", "--imports", join(root, "imports"), "--json"],
  ]);
  const { importDir } = JSON.parse(imported) as { importDir: string };
  const proposal = JSON.parse(await readFile(join(importDir, "grouping.json"), "utf8")) as Grouping;
  const confirmed: Grouping = {
    ...proposal,
    status: "confirmed",
    families: [{ name: "walk-right", frames: [5, 6, 7, 8, 9, 10], reason: "legs swing" }],
  };
  await writeFile(join(root, "confirmed.json"), JSON.stringify(confirmed));
  await run([
    ...["write-families", "--import", importDir, "--target", target],
    ...["--grouping", join(root, "confirmed.json")],
  ]);
  return { root, target, profile, sheet };
}

test("importing a sheet from outside the target records its name and sha256, no path that leaves it", async () => {
  const { root, target, sheet } = await importFromOutside();
  const sheets: unknown[] = [];
  for (const entry of await readdir(target, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const path = join(entry.parentPath, entry.name);
    const text = await readFile(path, "utf8");
    assert.equal(text.includes(root), false, `${path} names the machine's folder`);
    const record = JSON.parse(text) as Record<string, unknown>;
    assert.deepEqual(leavingPaths(record, dirname(path), target), [], path);
    const held = JSON.stringify(record).match(/"sheet":\{[^}]*\}/g) ?? [];
    sheets.push(...held.map((s) => JSON.parse(`{${s}}`).sheet));
  }
  assert.ok(sheets.length > 0, "write-families recorded the sheet");
  for (const recorded of sheets)
    assert.deepEqual(recorded, {
      name: "sheet.png",
      sha256: sha256(sheet),
      mediaType: "image/png",
      tool: "hand drawn",
    });
});

test("library check reports a committed provenance whose source path leaves the target", async () => {
  const { target, profile } = await importFromOutside();
  const codes = async () => {
    const r = await cli(["library", "check", "--target", target, "--profile", profile, "--json"]);
    const problems = (JSON.parse(r.stdout)["problems"] ??
      JSON.parse(r.stdout)["error"]?.["problems"] ??
      []) as { code: string; file: string }[];
    return problems.map((p) => p.code);
  };
  assert.deepEqual(await codes(), []);
  // A record written before the target-path rule: the sheet named by a path that climbs out of the target.
  const path = join(target, "assets/source/fern/walk-right.provenance.json");
  const record = JSON.parse(await readFile(path, "utf8"));
  const { name, ...sheet } = record.sheet;
  record.sheet = { ...sheet, path: `../../../../${name}` };
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  assert.deepEqual(await codes(), ["path_leaves_target"]);
});

test("a hand-off names a bible reference from the record's folder, and a source path of unknown base by name", () => {
  const target = join(tmpdir(), "assetgrove-802-target");
  const dir = join(target, "assets");
  const written = targetPaths(
    {
      // A bible reference inside the target, resolved against the bible's folder.
      referenceLicenses: [
        { path: join(target, "art/refs/hero.png"), role: "turnaround", license: "CC0-1.0" },
        // Records from before the target-path rule: relative to the bible's folder, or the working directory.
        { path: "../../../shared/hero.png", role: "anchor", license: "CC0-1.0" },
      ],
      sheet: { path: "../sheets/sheet.png", sha256: "ab", mediaType: "image/png", tool: "pen" },
    },
    dir,
    target,
  );
  assert.deepEqual(written, {
    referenceLicenses: [
      { path: "../art/refs/hero.png", role: "turnaround", license: "CC0-1.0" },
      { name: "hero.png", role: "anchor", license: "CC0-1.0" },
    ],
    sheet: { name: "sheet.png", sha256: "ab", mediaType: "image/png", tool: "pen" },
  });
  assert.deepEqual(leavingPaths(written, dir, target), []);
});
