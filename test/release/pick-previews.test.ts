/**
 * What a person looks at before confirming a pick: a turnaround run's result lists each
 * passing candidate's comparison picture, the candidate's views above the photos it was made
 * from; a pick's form, and a batch pick's one form, name those of what it picks by the caption and
 * file name the run's result gave them.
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
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest } from "@modelcontextprotocol/client";
import { pickRequest } from "../../src/commands/pick.ts";
import { pickBatchRequest } from "../../src/commands/pick-batch.ts";
import {
  describeRequest,
  FORM_MAX_CHARS,
  FORM_MAX_LINES,
  formLines,
  notFinalLine,
} from "../../src/confirm/prompt.ts";
import { COMPARE_CELL_PX, comparisonLayout, fit } from "../../src/contact.ts";
import type { ContactCellBox } from "../../src/contact.ts";
import { encodeMp4 } from "../../src/image/mp4.ts";
import { decodeImage, encodePng, getPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { LOOP_PREVIEW_CHECK, loopFiles, loops } from "../../src/model3d/render.ts";
import type { PickPreview } from "../../src/previews.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { mp4Frames } from "../fixtures/mp4.ts";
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

/** A provider script whose candidate 2 is drawn like candidate 1, so both pass. */
async function bothPass(): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-script-")));
  const script = join(dir, "both-pass.ts");
  const base = JSON.stringify(pathToFileURL(SCRIPT).href);
  await writeFile(
    script,
    `import base from ${base};\nexport default { ...base, image: (r: { prompt: string }) => base.image({ ...r, prompt: r.prompt.replace("Candidate 2 of", "Candidate 1 of") }) };\n`,
  );
  approve(script);
  return script;
}

/** A scripted turnaround of `subject`: candidate c1 passes, c2 has an empty back cell. */
async function turnaround(w: Awaited<ReturnType<typeof world>>, subject: string, script = SCRIPT) {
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
    script,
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

/**
 * The message's one previews line is exactly the count of what it picks, then each preview by the
 * caption and file name in run order; no other line names a preview.
 */
function namesPreviews(message: string, previews: PickPreview[]): void {
  const n = previews.length;
  const named = previews.map((p) => `${p.caption} (${basename(p.path)})`).join(", ");
  const expected = `- ${n} preview${n === 1 ? "" : "s"} in the run (ask for any you weren't shown): ${named}`;
  const lines = message.split("\n").filter((l) => previews.some((p) => l.includes(p.caption)));
  assert.deepEqual(lines, [expected]);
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
  assert.ok(
    !existsSync(join(run.runDir, "compare-c2.png")),
    "no picture of a candidate that failed",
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

  // The pick's form lists the same, and the terminal gives the full path.
  const request = await pickRequest({ run: run.runDir });
  assert.deepEqual(request.details["previews"], previews);
  assert.ok(describeRequest(request).includes(`${preview.caption} (${preview.path})`));
  const points = ["x".repeat(FORM_MAX_CHARS)];
  const crowded = formLines({ ...request, points });
  const plain = formLines({ ...request, details: {}, points: [...points, "extra"] });
  assert.ok(crowded.lines.length <= FORM_MAX_LINES);
  assert.ok(crowded.lines.join("\n").length <= FORM_MAX_CHARS);
  assert.equal(crowded.unshown.length, plain.unshown.length);
  assert.notEqual(crowded.lines.at(-1), plain.lines.at(-1));
  assert.ok(crowded.unshown.at(-1)?.includes(basename(preview.path)));
  useAttended();
  const [message] = await formMessages("pick", { run: run.runDir });
  namesPreviews(message!, previews);
});

test("a long turnaround subject leaves room for the preview reminder", async () => {
  const subject = "a".repeat(350);
  const run = await turnaround(await world(), subject);
  const request = await pickRequest({ run: run.runDir });
  const { lines, unshown } = formLines(request);
  assert.ok(lines.length <= FORM_MAX_LINES);
  assert.ok(lines.join("\n").length <= FORM_MAX_CHARS);
  assert.ok(unshown.includes(`Subject: ${subject}`));
  assert.ok(unshown.at(-1)?.includes(basename(run.previews![0]!.path)));
});

test("a batch pick of named candidates names, of every preview sent, those it picks, as the runs captioned them", async () => {
  const w = await world();
  const script = await bothPass();
  const fern = await turnaround(w, "fern", script);
  const moss = await turnaround(w, "moss", script);
  // Every passing candidate's picture is in its run's result, captioned with subject and candidate.
  for (const [subject, run] of [
    ["fern", fern],
    ["moss", moss],
  ] as const)
    assert.deepEqual(
      (run.previews ?? []).map((p) => [
        p.candidate,
        basename(p.path),
        p.caption.split(" on top")[0],
      ]),
      [
        ["c1", "compare-c1.png", `${subject} c1`],
        ["c2", "compare-c2.png", `${subject} c2`],
      ],
    );
  const entries = [
    { run: fern.runDir, candidate: "c2" },
    { run: moss.runDir, candidate: "c1" },
  ];
  const { request } = await pickBatchRequest(entries);
  const previews = request.details["previews"] as Array<PickPreview & { entry: number }>;
  // The same objects the agent sent, caption included, with the entry each belongs to.
  assert.deepEqual(previews, [
    { ...fern.previews![1]!, entry: 1 },
    { ...moss.previews![0]!, entry: 2 },
  ]);
  useAttended();
  const [message] = await formMessages("pick_batch", { entries });
  namesPreviews(message!, previews);
  assert.deepEqual(
    request.entries?.map((e) => e.final),
    ["turnaround", "turnaround"],
  );
});

test("a batch of turnaround picks shows each entry's style-bible rewrite; the rejection counts fold first", async () => {
  const w = await world();
  const fern = await turnaround(w, "fern");
  const moss = await turnaround(w, "moss");
  const { request } = await pickBatchRequest([
    { run: fern.runDir, candidate: "c1" },
    { run: moss.runDir, candidate: "c1" },
  ]);
  const { lines, unshown } = formLines(request);
  // What folds is a rejection count or the previews sentence, each listed under formUnshown.
  assert.deepEqual(
    unshown.filter((l) => l.includes("rewrites the style bible") || l.endsWith("identity lock")),
    [],
  );
  const rewrites = lines.filter((l) => l.includes("rewrites the style bible"));
  assert.equal(rewrites.length, 2, lines.join("\n"));
  assert.ok(rewrites[0]!.startsWith("- Entry 1: ") && rewrites[0]!.includes("fern"));
  assert.ok(rewrites[1]!.startsWith("- Entry 2: ") && rewrites[1]!.includes("moss"));
});

test("a turnaround batch with no final field says once, in the form or its formUnshown, that its entries set an identity lock", async () => {
  const w = await world();
  const fern = await turnaround(w, "fern");
  const moss = await turnaround(w, "moss");
  const reason = notFinalLine("turnaround")!;
  for (const [entries, at] of [
    [[{ run: fern.runDir, candidate: "c1" }], "Entry 1"],
    [
      [
        { run: fern.runDir, candidate: "c1" },
        { run: moss.runDir, candidate: "c1" },
      ],
      "Entries 1, 2",
    ],
  ] as const) {
    const { request } = await pickBatchRequest(entries);
    assert.equal(request.final, undefined);
    const fact = `${at}: f${reason.slice(1)}`;
    assert.equal(request.facts?.filter((f) => f.endsWith(reason.slice(1))).length, 1);
    assert.ok(request.facts?.includes(fact), JSON.stringify(request.facts));
    const { lines, unshown } = formLines(request);
    assert.equal([...lines.map((l) => l.slice(2)), ...unshown].filter((l) => l === fact).length, 1);
  }
});

test("a loop preview is an index-first H.264 MP4; with no encoder installed it is skipped with a reason that says how to install it", async () => {
  const frames = [drawSubject(63, 0), drawSubject(63, 3)];
  // The encoder's Emscripten build would add process-wide crash handlers: none are left behind.
  const handlers = ["uncaughtException", "unhandledRejection"].map((e) => process.listenerCount(e));
  assert.equal(mp4Frames(await encodeMp4(frames, 10)), 2);
  assert.deepEqual(
    ["uncaughtException", "unhandledRejection"].map((e) => process.listenerCount(e)),
    handlers,
  );
  const absent = () => import("assetgrove-no-such-package" as string);
  const skipped = await loops(async () => [
    { name: "walk-preview.mp4", bytes: await encodeMp4(frames, 10, absent) },
  ]);
  assert.deepEqual(skipped.files, []);
  assert.equal(skipped.skipped?.check, LOOP_PREVIEW_CHECK);
  assert.equal(skipped.skipped?.passed, true);
  assert.ok(skipped.skipped?.reason.includes("npm install -D h264-mp4-encoder@1.0.12"));
});

test("with no encoder installed a loop still gets its frames sheet", async () => {
  const absent = () => import("assetgrove-no-such-package" as string);
  const made = await loopFiles(
    [{ name: "walk", frames: [drawSubject(63, 0), drawSubject(63, 3)] }],
    absent,
  );
  assert.deepEqual(
    made.files.map((f) => f.name),
    ["walk-frames.png"],
  );
  assert.equal(made.skipped?.check, LOOP_PREVIEW_CHECK);
  const sheet = decodeImage(made.files[0]!.bytes);
  assert.ok(sheet.width >= 256 && sheet.height >= 256);
});

test("the same frames encoded a minute apart make the same MP4", async (t) => {
  const frames = [drawSubject(63, 0), drawSubject(63, 3)];
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  const first = await encodeMp4(frames, 10);
  t.mock.timers.tick(60_000);
  assert.deepEqual(await encodeMp4(frames, 10), first);
});
