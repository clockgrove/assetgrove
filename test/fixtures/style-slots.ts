import { approve, approveProfile, writeSettings } from "./env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CallRecord } from "../../src/types.ts";
import type { StyleReferencePlan } from "../../src/style-references.ts";
import jpeg from "jpeg-js";
import { encodePng } from "../../src/image/raster.ts";
import { encodePngChunk } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { drawSubject, syntheticBibleMd, syntheticWorld } from "./synthetic.ts";

export const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
export async function run(...args: string[]) {
  const r = await cli([...args, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout);
}
function tagged(png: Uint8Array) {
  const chunk = encodePngChunk({ type: "tEXt", data: Buffer.from("Software\0Painter") });
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
}
export async function styles(
  w: Awaited<ReturnType<typeof syntheticWorld>>,
  format = "png",
  copy = false,
) {
  const subject = "refs/fern-sheet.png";
  const art = drawSubject(48);
  const exifBuffer = Buffer.from(
    "45786966000049492a0008000000010012010300010000000100000000000000",
    "hex",
  );
  const jpg = format === "jpeg";
  const clean = jpg ? jpeg.encode(art, 95).data : encodePng(art);
  const photo = { ...art, exifBuffer };
  const png = format === "clean" ? clean : tagged(clean);
  const file = jpg ? jpeg.encode(photo, 95).data : png;
  const path = jpg ? "refs/fern-sheet.jpg" : subject;
  await writeFile(join(w.bibleDir, path), file);
  const first = copy ? "copy." + format : path;
  if (copy) await writeFile(join(w.bibleDir, first), clean);
  const others = ["a.png", "b.png", "c.png", "d.png"];
  const hashes = [];
  for (const [i, name] of others.entries()) {
    const bytes = encodePng(drawSubject(64, i));
    hashes.push(sha256(bytes));
    await writeFile(join(w.bibleDir, name), format === "clean" ? bytes : tagged(bytes));
  }
  const bible = await syntheticBibleMd(w, (b) => {
    b.anchors.positive.find((a) => a.path === subject)!.path = path;
    for (const name of copy ? [first, ...others] : others)
      b.anchors.positive.push({ path: name, role: "style" });
    b.styleReferences = [first, ...others].map((anchor) => ({ anchor, rights: "own" as const }));
  });
  return { bible, hashes, path };
}
export function checkStyles(
  plan: StyleReferencePlan,
  calls: CallRecord[],
  operation: string,
  expected: string[],
) {
  const hashes = (refs: { sha256: string }[]) => refs.map((r) => r.sha256);
  const sent = calls.find((c) => c.operation === operation)!.styleReferences!;
  assert.deepEqual(hashes(sent), expected);
  assert.deepEqual(hashes(plan.references), expected);
  assert.equal(plan.calls.find((c) => c.operation === operation)!.sends, sent.length);
}
export async function setup(format: string, slots: number, copy = false) {
  const w = await syntheticWorld();
  const { bible, hashes, path } = await styles(w, format, copy);
  const spec = { kind: "still", assetId: "fern", animationFamily: "idle" };
  const input = join(w.dir, "spec.json"),
    profile = join(w.dir, "profile.json");
  await writeFile(input, JSON.stringify(spec));
  await writeFile(profile, JSON.stringify(w.profile));
  const script = fileURLToPath(new URL("./script.ts", import.meta.url));
  approve(script);
  approveProfile(w.profile, { targetDir: w.targetDir });
  const model = "openai/gpt-image-2.6-sunburst";
  const route = { provider: "scripted", model, styleReferences: slots };
  writeSettings({ routes: { still: route, edit: route } });
  const base = ["--spec", input, "--profile", profile, "--bible", bible];
  const provider = ["--provider-script", script];
  const stage = async () => {
    const args = ["stage", ...base, ...provider, "--runs", w.runsDir, "--candidates", "1"];
    const dry = await run(...args, "--dry-run");
    const { candidates } = await run(...args);
    checkStyles(
      dry.styleReferences,
      candidates[0].provenance.calls,
      "still",
      hashes.slice(0, slots),
    );
  };
  return { w, spec, input, bible, base, provider, stage, hashes, path };
}
