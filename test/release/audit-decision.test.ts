/**
 * The set audit's style check on a decision model (issue #871): a route naming one is asked the
 * Score question and its probabilities are kept; a vision model keeps its own call; a call that
 * would send more images than the model takes is refused before any call.
 */
import "../fixtures/env.ts";
import { approve, writeSettings, SCRIPTED_LIMIT } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { STYLE_LEVELS, checkStyleImages } from "../../src/commands/audit.ts";
import type { DecisionModel } from "../../src/decision-models.ts";
import { encodePng } from "../../src/image/raster.ts";
import type { Route } from "../../src/routes.ts";
import { GAME, fixtureLibrary } from "../fixtures/library.ts";
import { drawSubject } from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const lib = fixtureLibrary({ bulk: 6 });
const work = await mkdtemp(join(tmpdir(), "assetgrove-audit-decision-"));
after(async () => {
  await rm(lib.dir, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

const SET = `asset://${GAME}/by-tag/bulk/`;
const MODEL = "google/gemini-decision-1";
const PROBABILITIES = { "0": 0.05, "1": 0.05, "2": 0.1, "3": 0.6, "4": 0.2 };

const art = join(lib.dir, ".assetgrove", "art-direction");
writeFileSync(join(art, "anchor.png"), encodePng(drawSubject(16, 1)));
const bible = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
bible.referenceLicense = "NOASSERTION";
bible.world = "Synthetic";
bible.anchors = { positive: [{ path: "anchor.png", role: "prop" }], negative: [] };
writeFileSync(
  join(art, "BIBLE.md"),
  serializeBible(bible, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"),
);

const events = join(work, "events.jsonl");
const script = join(work, "provider.mjs");
writeFileSync(
  script,
  `import { appendFileSync } from "node:fs";
const log = (kind, request) => appendFileSync(${JSON.stringify(events)}, JSON.stringify({ kind, operation: request.operation, question: request.question, images: request.images.length }) + "\\n");
export default {
  image() { throw new Error("no image generation"); },
  vision(request) {
    log("vision", request);
    return { text: "\`\`\`json\\n" + JSON.stringify({ styleScore: 0.5, reason: "synthetic" }) + "\\n\`\`\`", costUsd: 0.001 };
  },
  decide(request) {
    log("decide", request);
    return { answer: { type: "score", score: 3, probabilities: ${JSON.stringify(PROBABILITIES)} }, costUsd: 0.0001 };
  },
};
`,
);
approve(script);

const calls = () =>
  existsSync(events)
    ? readFileSync(events, "utf8")
        .split("\n")
        .filter(Boolean)
        // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON line
        .map((l) => JSON.parse(l) as Record<string, any>)
    : [];

function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  return new Promise((done) => {
    const child = execFile(
      process.execPath,
      [join(root, "src/cli.ts"), ...args],
      { cwd: lib.dir, env, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) =>
        done({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

async function audit(runs: string) {
  const r = await cli([
    ...["audit", SET, "--checks", "style", "--runs", runs, "--provider-script", script, "--json"],
  ]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
  const d: Record<string, any> = JSON.parse(r.stdout);
  const file = JSON.parse(readFileSync(join(d.runDir, "audit.json"), "utf8"));
  return {
    runDir: d.runDir as string,
    members: file.members as { style: Record<string, unknown> }[],
  };
}

test("a decision route asks the Score question once per member, and keeps the probabilities", async () => {
  writeSettings({
    providers: { scripted: { limit: { ...SCRIPTED_LIMIT } } },
    routes: { vision: { provider: "scripted", model: MODEL, estimatedCostUsd: 0.001 } },
  });
  const { runDir, members } = await audit(join(work, "runs-decision"));
  const made = calls();
  assert.equal(made.filter((c) => c.kind === "vision").length, 0);
  assert.equal(made.length, 6);
  for (const c of made) {
    assert.equal(c.kind, "decide");
    assert.equal(c.operation, "vision");
    assert.equal(c.question.type, "score");
    assert.deepEqual(c.question.levels, [...STYLE_LEVELS]);
    assert.equal(c.images, 6, "the member, one anchor and four peers");
  }
  assert.equal(members.length, 6);
  for (const m of members) {
    assert.equal(m.style["score"], 0.75);
    assert.equal(m.style["judge"], "decision-model");
    assert.deepEqual(m.style["probabilities"], PROBABILITIES);
    assert.equal(m.style["model"], MODEL);
  }
  const dir = join(runDir, "calls");
  const records = readdirSync(dir)
    .filter((n) => /^[0-9a-f]{64}\.json$/.test(n))
    .map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")))
    .filter((r) => r.operation === "vision");
  assert.equal(records.length, 6);
  for (const r of records) assert.deepEqual(r.result.answer.probabilities, PROBABILITIES);
});

test("on the default route the style score is a vision call with no probabilities", async () => {
  const before = calls().length;
  const { members } = await audit(join(work, "runs-vision"));
  const made = calls().slice(before);
  assert.equal(made.filter((c) => c.kind === "vision").length, 6);
  assert.equal(made.filter((c) => c.kind === "decide").length, 0);
  for (const m of members) {
    assert.equal(m.style["judge"], "vision-model");
    assert.equal(m.style["probabilities"], undefined);
  }
});

test("a style call that sends more images than the decision model takes is refused at the limit", () => {
  const route = (model: string): Route => ({ model, estimatedCostUsd: 0 });
  const table = (maxImages?: number): Record<string, DecisionModel> => ({
    "x/decider": maxImages === undefined ? {} : { maxImages },
  });
  assert.throws(
    () => checkStyleImages(route("x/decider"), 1, 6, table(5)),
    (e: Error & { code?: string }) =>
      e.code === "route_unavailable" && e.message.includes("x/decider") && e.message.includes("5"),
  );
  checkStyleImages(route("x/decider"), 1, 6, table(6));
  checkStyleImages(route("x/decider"), 1, 6, table());
  checkStyleImages(route("x/other"), 1, 6, table(1));
});
