/**
 * What a person looks at before confirming a pick (#1079): a turnaround run's result and its pick
 * form list each passing candidate's comparison picture, the candidate's views above the photos
 * it was made from; a batch pick's one form lists every entry's; and the form's message says how
 * many were sent and what each is.
 */
import "../fixtures/env.ts";
import { approve, approveProfile, useAttended } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest } from "@modelcontextprotocol/client";
import { pickRequest } from "../../src/commands/pick.ts";
import { pickBatchRequest } from "../../src/commands/pick-batch.ts";
import { COMPARE_CELL_PX, comparisonLayout, fit } from "../../src/contact.ts";
import type { ContactCellBox } from "../../src/contact.ts";
import { decodeImage, encodePng, getPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import type { PickPreview } from "../../src/previews.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { drawSubject, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/turnaround-script.ts", import.meta.url));
approve(SCRIPT);

async function world() {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const bible = await syntheticBibleMd(w);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  const photoDir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-photos-")));
  const photos = [drawSubject(80, 3), drawSubject(80, -3)];
  const paths = photos.map((_, i) => join(photoDir, `photo-${i + 1}.png`));
  for (const [i, path] of paths.entries()) await writeFile(path, encodePng(photos[i] as Raster));
  return { bible, profile, photos, paths, runs: join(dir, "runs") };
}

/** A scripted turnaround of `subject`: candidate c1 passes, c2 has an empty back cell. */
async function turnaround(w: Awaited<ReturnType<typeof world>>, subject: string) {
  const r = await cli([
    "turnaround",
    "--subject",
    subject,
    ...w.paths.flatMap((p) => ["--photo", p]),
    "--bible",
    w.bible,
    "--profile",
    w.profile,
    "--runs",
    w.runs,
    "--candidates",
    "2",
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout) as { runDir: string; previews?: PickPreview[] };
}

/** True when `image`, fitted and centred in `box`, is what `picture` holds there where it is opaque. */
function shows(picture: Raster, box: ContactCellBox, image: Raster): boolean {
  const scaled = fit(image, COMPARE_CELL_PX, true);
  const ox = box.x + Math.floor((box.width - scaled.width) / 2);
  const oy = box.y + Math.floor((box.height - scaled.height) / 2);
  let compared = 0;
  for (let y = 0; y < scaled.height; y++)
    for (let x = 0; x < scaled.width; x++) {
      const px = getPixel(scaled, x, y);
      if (px[3] !== 255) continue;
      compared++;
      if (
        getPixel(picture, ox + x, oy + y)
          .slice(0, 3)
          .join() !== px.slice(0, 3).join()
      )
        return false;
    }
  return compared > 0;
}

/** Calls `tool` over MCP as a client with forms that declines each; returns the forms' messages. */
async function formMessages(tool: string, args: Record<string, unknown>): Promise<string[]> {
  const forms: ElicitRequest["params"][] = [];
  const client = new Client(
    { name: "pick-previews-test", version: "0.0.0" },
    { capabilities: { elicitation: { form: {} } } },
  );
  client.setRequestHandler("elicitation/create", async (request) => {
    forms.push(request.params);
    return { action: "decline" };
  });
  await connectMcp(client);
  try {
    const result = await client.callTool({ name: tool, arguments: args });
    const doc = result.structuredContent as { error?: { code: string } };
    assert.equal(doc.error?.code, "confirmation_declined", JSON.stringify(doc));
  } finally {
    await client.close();
  }
  return forms.map((f) => f.message);
}

/** The message names how many previews were sent, then each one's caption and file, in order. */
function namesPreviews(message: string, previews: PickPreview[]): void {
  const lines = message.split("\n");
  const first = lines.findIndex((l) => l.includes(previews[0]!.caption));
  assert.ok(first > 0, message);
  assert.ok(lines[first - 1]!.includes(String(previews.length)), message);
  for (const [i, p] of previews.entries()) {
    assert.ok(lines[first + i]!.includes(p.caption), message);
    assert.ok(lines[first + i]!.includes(basename(p.path)), message);
  }
}

test("a turnaround pick's previews are each passing candidate's views above the photos it was made from, named in the form", async () => {
  const w = await world();
  const run = await turnaround(w, "fern");
  // The run's result lists what the agent sends before calling pick; c2 failed, so only c1's.
  const previews = run.previews ?? [];
  assert.deepEqual(
    previews.map((p) => [p.candidate, p.shows, p.mediaType, basename(p.path)]),
    [["c1", "comparison", "image/png", "compare-c1.png"]],
  );
  const preview = previews[0]!;
  assert.ok(existsSync(preview.path));
  const picture = decodeImage(new Uint8Array(await readFile(preview.path)));
  const layout = comparisonLayout(1, 4, w.photos.length);
  assert.deepEqual([picture.width, picture.height], [layout.width, layout.height]);
  const views = await Promise.all(
    ["front", "three-quarter", "side", "back"].map(async (v) =>
      decodeImage(new Uint8Array(await readFile(join(run.runDir, "c1", `${v}.png`)))),
    ),
  );
  const cells = (kind: string) => layout.cells.filter((c) => c.kind === kind);
  for (const [i, view] of views.entries()) assert.ok(shows(picture, cells("image")[i]!, view));
  // Each photo in its own cell, in the order given.
  for (const [i, photo] of w.photos.entries())
    assert.ok(shows(picture, cells("reference")[i]!, photo), `photo ${i + 1}`);
  assert.ok(!shows(picture, cells("reference")[0]!, w.photos[1]!));

  // The pick's form lists the same, and its message says how many were sent and what each is.
  const request = await pickRequest({ run: run.runDir });
  assert.deepEqual(request.details["previews"], previews);
  useAttended();
  const [message] = await formMessages("pick", { run: run.runDir });
  namesPreviews(message!, previews);
});

test("a batch pick's one form lists one picture per run, by entry", async () => {
  const w = await world();
  const fern = await turnaround(w, "fern");
  const moss = await turnaround(w, "moss");
  const entries = [
    { run: fern.runDir, candidate: "c1" },
    { run: moss.runDir, candidate: "c1" },
  ];
  const { request } = await pickBatchRequest(entries);
  const previews = request.details["previews"] as Array<PickPreview & { entry: number }>;
  assert.deepEqual(
    previews.map((p) => [p.entry, p.candidate, p.shows, p.path]),
    [
      [1, "c1", "comparison", join(fern.runDir, "compare-c1.png")],
      [2, "c1", "comparison", join(moss.runDir, "compare-c1.png")],
    ],
  );
  for (const p of previews) assert.ok(existsSync(p.path), p.path);
  useAttended();
  const [message] = await formMessages("pick_batch", { entries });
  namesPreviews(message!, previews);
});
