/**
 * Issue #1186: every kind of confirmation reads in a form as one plain decision. The requests come
 * from the real commands (stage, pick, pick --batch, approve, settings change and an unapproved
 * validator), each asked of an injected port that records it and answers yes.
 */
import "../fixtures/env.ts";
import { approve, settingsPath, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { commands } from "../../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import { confirmForm } from "../../src/confirm/mcp.ts";
import { requestFileText } from "../../src/confirm/github.ts";
import { savePending } from "../../src/confirm/pending.ts";
import {
  FORM_MAX_CHARS,
  FORM_MAX_LINES,
  TERMS_FOLDED,
  describeRequest,
  formLines,
  formMessage,
  plainText,
} from "../../src/confirm/prompt.ts";
import type { ConfirmPort, ConfirmRequest } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { pickRequest } from "../../src/commands/pick.ts";
import { editedChange, plainBinding, settingsRequest, shortIds } from "../../src/settings-write.ts";
import { gitTarget } from "../fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const free = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));

/** A port that answers yes and the first choice, keeping each request it is asked. */
function recordingPort(asked: ConfirmRequest[]): ConfirmPort {
  return {
    method: "tty",
    confirm: async (r) => (asked.push(r), true),
    choose: async (r) => (asked.push(r), r.choices?.[0]),
    chooseBatch: async (r) => (asked.push(r), r.entries?.map((e) => e.choices[0] as string)),
  };
}
async function cli(argv: string[], port: ConfirmPort) {
  const two = commands.find((c) => c.name === argv.slice(0, 2).join(" "));
  const command = two ?? commands.find((c) => c.name === argv[0]);
  assert.ok(command, argv[0]);
  const { args } = parseCommandLine(command, argv.slice(two ? 2 : 1));
  return runCommand(command, args, { settings: loadSettings(), log: () => {}, prompt: port });
}
/** A paid run staged for real into a new synthetic world: its run directory and target. */
async function stage(round: number, port: ConfirmPort, candidates = 1) {
  const world = await syntheticWorld();
  gitTarget(world.targetDir);
  const [spec, bible, profile] = ["spec.json", "BIBLE.md", "profile.json"].map((n) =>
    join(n === "BIBLE.md" ? world.bibleDir : world.dir, n),
  ) as [string, string, string];
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const staged = await cli(
    ["stage", ...["--spec", spec, "--bible", bible, "--profile", profile]]
      .concat(["--runs", world.runsDir, "--candidates", String(candidates)])
      .concat(["--round", String(round), "--provider-script", paidScript()]),
    port,
  );
  assert.equal(staged.exitCode, 0, staged.error?.message);
  return { run: staged.fields["runDir"] as string, target: world.targetDir };
}
/** The paid validator script, written and approved once. */
let paid: string | undefined;
function paidScript(): string {
  if (paid !== undefined) return paid;
  paid = join(realpathSync(process.env["TMPDIR"] ?? "."), `paid-${process.pid}.mjs`);
  writeFileSync(
    paid,
    `import base from ${JSON.stringify(pathToFileURL(free).href)};\nexport default { ...base, paid: true };\n`,
  );
  approve(free, paid);
  return paid;
}

test("every kind of confirmation form opens with one plain question and shows no hash, path or URI", async () => {
  writeSettings({ headless: undefined });
  const asked: ConfirmRequest[] = [];
  const port = recordingPort(asked);
  const cliOf = (argv: string[]) => cli(argv, port);

  const [one, two, three] = [await stage(1, port), await stage(2, port), await stage(3, port)] as [
    Awaited<ReturnType<typeof stage>>,
    Awaited<ReturnType<typeof stage>>,
    Awaited<ReturnType<typeof stage>>,
  ];
  const picked = await cliOf(["pick", "--run", one.run, "--target", one.target]);
  assert.equal(picked.exitCode, 0, picked.error?.message);
  const approved = await cliOf(["approve", join(one.target, "assets/source/fern/fern-shelter.md")]);
  assert.equal(approved.exitCode, 0, approved.error?.message);
  const list = join(one.target, "..", `batch-${process.pid}.json`);
  await writeFile(
    list,
    JSON.stringify([
      { run: two.run, candidate: "c1", target: two.target },
      { run: three.run, target: three.target },
    ]),
  );
  const batch = await cliOf(["pick", "--batch", list]);
  assert.equal(batch.exitCode, 0, batch.error?.message);
  // A settings change is asked only of a form, so its real request is built with the real builder.
  asked.push(
    settingsRequest(settingsPath, {
      caps: { runUsd: 7, dailyUsd: 30 },
      limits: [
        {
          provider: "vercel-ai-gateway",
          limit: { kind: "key-budget", usd: 20, period: "monthly" },
        },
      ],
    }),
  );

  const kinds = new Set<string>();
  for (const request of asked) {
    kinds.add(
      request.body?.["command"] === "approve"
        ? "approve"
        : request.entries
          ? "batch"
          : request.kind,
    );
    const form = confirmForm(request);
    const lines = form.message.split("\n");
    assert.ok(lines[0]?.endsWith("?"), form.message);
    assert.equal(lines[0], describeRequest(request).split("\n")[0]);
    assert.ok(lines.length <= FORM_MAX_LINES, form.message);
    assert.ok(form.message.length <= FORM_MAX_CHARS, form.message);
    const everything = `${form.message}\n${JSON.stringify(form.requestedSchema)}`;
    assert.doesNotMatch(everything, /[0-9a-f]{12,}/i, request.kind);
    assert.doesNotMatch(everything, /[a-z][a-z0-9+.-]*:\/\//i, request.kind);
    assert.doesNotMatch(everything, /[\\/]/, request.kind);
    assert.match(request.id, /^[0-9a-f]{64}$/, "the record still binds the whole digest");
  }
  assert.deepEqual([...kinds].sort(), ["approve", "batch", "command", "pick", "settings", "spend"]);
});

test("review of #1186: hidden hex and bare URIs, the question kept whole, records unchanged", async () => {
  const base = { kind: "command" as const, id: "f".repeat(64), summary: "run a validator" };
  // An embedded hex run and a URI without `//` are removed from what a form shows.
  const odd: ConfirmRequest = {
    ...base,
    question: "Run build_abcdef1234567890.js for urn:example:abc?",
    points: ["Reads urn:example:abc and build_abcdef1234567890.js"],
    details: {},
  };
  const message = confirmForm(odd).message;
  assert.doesNotMatch(message, /[0-9a-f]{12,}/i, message);
  assert.doesNotMatch(message, /urn:/i, message);
  assert.equal(plainText("Choices: c1, none"), "Choices: c1, none");

  // A long question is bounded once; fitting the form cuts the points, never the question.
  const long: ConfirmRequest = {
    ...base,
    question: `Pick ${"the repainted model ".repeat(6)}?`,
    points: Array.from({ length: 4 }, (_, i) => `Point ${i} ${"word ".repeat(30)}`),
    details: {},
  };
  const lines = confirmForm(long).message.split("\n");
  assert.equal(lines[0], describeRequest(long).split("\n")[0]);
  assert.ok(confirmForm(long).message.length <= FORM_MAX_CHARS);

  // The GitHub request file and a pending file read as before the question was added.
  const plain: ConfirmRequest = { ...base, details: { tool: "validator" } };
  assert.equal(requestFileText({ ...odd, details: { tool: "validator" } }), requestFileText(plain));
  const state = join(realpathSync(process.env["TMPDIR"] ?? "."), `pending-${process.pid}`);
  const path = await savePending(state, odd);
  const saved = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  assert.equal(saved["question"], undefined);
  assert.equal(saved["points"], undefined);

  // Two blobs sharing a 7-character prefix show distinct tokens; an ambiguous prefix keeps neither.
  const blobs = ["abcdef0111111111", "abcdef0222222222"];
  assert.deepEqual(shortIds(blobs), ["abcdef01", "abcdef02"]);
  const proposed = { acknowledgeBlobs: blobs };
  assert.deepEqual(editedChange(proposed, { acknowledgeBlobs: "abcdef01" }).acknowledgeBlobs, [
    blobs[0],
  ]);
  assert.equal(editedChange(proposed, { acknowledgeBlobs: "abcdef0" }).acknowledgeBlobs, undefined);

  // A period that is not plain is not shown as a default; left out, the proposed one is kept.
  const limits = [
    {
      provider: "vercel-ai-gateway",
      limit: { kind: "key-budget" as const, usd: 20, period: "abcdef1234567890" },
    },
  ];
  const settings = settingsRequest(settingsPath, { limits });
  const schema = JSON.stringify(confirmForm(settings).requestedSchema);
  assert.doesNotMatch(schema, /[0-9a-f]{12,}/i, schema);
  assert.equal(editedChange({ limits }, {}).limits?.[0]?.limit.period, "abcdef1234567890");
});

test("review of #1190: labels and supplier terms never fold away; a Windows certificate shows its file name", async () => {
  writeSettings({ headless: undefined });
  const asked: ConfirmRequest[] = [];
  const port = recordingPort(asked);
  const { run, target } = await stage(4, port, 4);
  // Four candidates from one third-party supplier: the terms show once, on one line.
  const runFile = join(run, "run.json");
  const record = JSON.parse(await readFile(runFile, "utf8")) as {
    candidates: Array<{ provenance: Record<string, unknown> }>;
  };
  for (const c of record.candidates)
    c.provenance["origin"] = {
      kind: "third-party",
      source: "Fernworks",
      license: "Fernworks licence",
      terms: { commercial: "yes", modification: "yes", redistribution: "no", reference: "yes" },
    };
  await writeFile(runFile, JSON.stringify(record));
  const all = await pickRequest({ run, target });
  const message = confirmForm(all).message;
  assert.ok(message.split("\n").length <= FORM_MAX_LINES, message);
  assert.ok(message.length <= FORM_MAX_CHARS, message);
  assert.equal(message.match(/supplier terms of Fernworks/g)?.length, 1, message);
  assert.match(message, /Candidates c1, c2, c3, c4: supplier terms of Fernworks/, message);
  assert.match(message, /preview/, message);

  // Two picks with different labels give different forms, the labels shown in each.
  const labelled = async (pose: string) => {
    const file = join(target, "..", `labels-${pose}.json`);
    await writeFile(file, JSON.stringify({ pose, facing: "left" }));
    return confirmForm(await pickRequest({ run, target, candidate: "c2", labels: file })).message;
  };
  const [idle, walk] = [await labelled("idle"), await labelled("walk")];
  assert.notEqual(idle, walk);
  assert.match(idle, /Labels: pose idle, facing left/, idle);
  assert.match(walk, /Labels: pose walk, facing left/, walk);

  // Terms that still do not fit say so in one line, and such a form does not fit: it is never
  // asked, the call ending with the whole request in its result (test/release/mcp-confirm.test.ts).
  const crowded: ConfirmRequest = {
    ...all,
    facts: Array.from({ length: 5 }, (_, i) => `Fact ${i}`),
  };
  assert.ok(formMessage(crowded).includes(TERMS_FOLDED), formMessage(crowded));
  assert.equal(formLines(crowded).fits, false);
  assert.equal(formLines(all).fits, true);

  // Facts too long for the form are never cut to look alike: two requests differing only at the
  // end of a long label list, or in the sixth of six picks, do not fit, so neither form is asked.
  const long = (last: string) =>
    formLines({
      ...all,
      facts: [`Labels: ${Array.from({ length: 60 }, (_, i) => `tag${i} on`).join(", ")}, ${last}`],
    });
  const six = (last: string) =>
    formLines({
      ...all,
      terms: [],
      facts: Array.from(
        { length: 6 },
        (_, i) =>
          `Entry ${i + 1}: pick candidate ${i === 5 ? last : "c1"} as a long shelter name; replaces the shelter version ${i + 1}; labels: pose idle, facing left, light warm`,
      ),
    });
  for (const unfit of [long("end a"), long("end b"), six("c1"), six("c2")])
    assert.equal(unfit.fits, false, unfit.lines.join("\n"));

  // A drive path or a UNC path is a file: its name shows, never a URL's empty host.
  for (const value of ["C:\\certs\\company.pem", "\\\\files\\certs\\company.pem"])
    assert.equal(
      plainBinding({ name: "NODE_EXTRA_CA_CERTS", value }),
      "NODE_EXTRA_CA_CERTS = company.pem",
    );
});
