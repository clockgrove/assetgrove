/**
 * Every kind of confirmation reads in a form as one plain decision. The requests come
 * from the real commands (stage, pick, pick --batch, approve, settings change and an unapproved
 * validator), each asked of an injected port that records it and answers yes.
 */
import { isolatedCli } from "../fixtures/isolated-cli.ts";
import "../fixtures/env.ts";
import { approve, settingsPath, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spendShown } from "../../src/runs/execute.ts";
import { commands } from "../../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import { confirmForm } from "../../src/confirm/mcp.ts";
import { requestFileText } from "../../src/confirm/github.ts";
import { savePending } from "../../src/confirm/pending.ts";
import {
  FORM_MAX_CHARS,
  FORM_MAX_LINES,
  describeRequest,
  formLines,
} from "../../src/confirm/prompt.ts";
import type { ConfirmKind, ConfirmPort, ConfirmRequest } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { pickRequest } from "../../src/commands/pick.ts";
import { commandIdentity, commandRequest } from "../../src/approvals.ts";
import { termsLines } from "../../src/origin.ts";
import { editedChange, plainBinding, settingsRequest, shortIds } from "../../src/settings-write.ts";
import { gitTarget } from "../fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

isolatedCli();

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
  await writeFile(spec, JSON.stringify({ ...shelterSpec, frames: { count: 2 } }));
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

test("every kind of confirmation form opens with one plain question within the form's budget", async () => {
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
    const { lines } = formLines(request);
    assert.equal(form.message, lines.join("\n"));
    assert.ok(lines[0]?.endsWith("?"), form.message);
    assert.equal(lines[0], describeRequest(request).split("\n")[0]);
    assert.ok(lines.length <= FORM_MAX_LINES, form.message);
    assert.ok(form.message.length <= FORM_MAX_CHARS, form.message);
    assert.match(request.id, /^[0-9a-f]{64}$/, "the record still binds the whole digest");
  }
  assert.deepEqual([...kinds].sort(), ["approve", "batch", "command", "pick", "settings", "spend"]);
});

test("records and settings tokens are unchanged by what a form shows", async () => {
  const base = { kind: "command" as const, id: "f".repeat(64), summary: "run a validator" };
  const odd: ConfirmRequest = {
    ...base,
    question: "Run build_abcdef1234567890.js for urn:example:abc?",
    points: ["Reads urn:example:abc and build_abcdef1234567890.js"],
    details: {},
  };
  assert.deepEqual(formLines(odd).lines, [odd.question, `- ${odd.points![0]}`]);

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
});

test("labels and supplier terms show whole; a Windows certificate shows its file name", async () => {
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
  const { lines: shown, unshown } = formLines(all);
  assert.ok(!unshown.some((l) => l.includes("supplier terms")), unshown.join("\n"));
  assert.equal(shown.filter((l) => l.includes("supplier terms of Fernworks")).length, 1);
  assert.ok(
    shown.some((l) => l.startsWith("- Candidates c1, c2, c3, c4: supplier terms of Fernworks")),
  );

  // Two picks with different labels give different forms, the labels shown in each.
  const labelled = async (pose: string) => {
    const file = join(target, "..", `labels-${pose}.json`);
    await writeFile(file, JSON.stringify({ pose, facing: "left" }));
    return formLines(await pickRequest({ run, target, candidate: "c2", labels: file })).lines;
  };
  const [idle, walk] = [await labelled("idle"), await labelled("walk")];
  assert.ok(idle.includes("- Labels: pose idle, facing left"), idle.join("\n"));
  assert.ok(walk.includes("- Labels: pose walk, facing left"), walk.join("\n"));

  // A drive path or a UNC path is a file: its name shows, never a URL's empty host.
  for (const value of ["C:\\certs\\company.pem", "\\\\files\\certs\\company.pem"])
    assert.equal(
      plainBinding({ name: "NODE_EXTRA_CA_CERTS", value }),
      "NODE_EXTRA_CA_CERTS = company.pem",
    );
});

test("a crowded form keeps its question first and lists exactly the lines it leaves out", () => {
  const base = { kind: "command" as const, id: "f".repeat(64), summary: "s", details: {} };
  const question = `Pick ${"the repainted model ".repeat(5)}?`;
  const crowd = (n: number, long = 0): ConfirmRequest => ({
    ...base,
    question,
    facts: Array.from({ length: n }, (_, i) => `Fact ${i}${"x".repeat(long)}`),
  });
  const within = (lines: string[]) => {
    assert.ok(lines.length <= FORM_MAX_LINES, lines.join("\n"));
    assert.ok(lines.join("\n").length <= FORM_MAX_CHARS, lines.join("\n"));
  };
  for (const n of [5, 6, 9]) {
    const { lines, unshown } = formLines(crowd(n));
    assert.equal(lines[0], question);
    assert.deepEqual(unshown, n === 5 ? [] : crowd(n).facts!.slice(4));
    assert.equal(lines.length === FORM_MAX_LINES, n > 4);
    within(lines);
  }
  // One fact exactly at the character limit shows; one character more is left out whole.
  const room = FORM_MAX_CHARS - `Q?\n- ${"Fact 0"}`.length;
  const at = { ...base, question: "Q?", facts: [`Fact 0${"x".repeat(room)}`] };
  assert.deepEqual(formLines(at).unshown, []);
  const over = { ...at, facts: [`${at.facts[0]}x`] };
  assert.deepEqual(formLines(over).unshown, over.facts);
  within(formLines(over).lines);
});

test("every kind of form shows a value whole: a colon list, a slash pair, a dollar cap", () => {
  const values = ["Labels: pose:idle, facing left", "Family idle/walk", "$5/month cap"];
  const spendBody = { command: "stage", jobs: [], forecastUsd: 1, capUsd: 5 };
  const kinds: ConfirmKind[] = ["spend", "pick", "write", "policy", "command", "settings"];
  for (const kind of kinds) {
    const base = { kind, id: "a".repeat(64), summary: "s", details: {}, facts: values };
    const request: ConfirmRequest =
      kind === "spend"
        ? { ...spendShown(base.id, spendBody), ...base }
        : kind === "settings"
          ? { ...settingsRequest(settingsPath, { caps: { runUsd: 7 } }), ...base }
          : base;
    const { lines, unshown } = formLines(request);
    const message = confirmForm(request).message.split("\n");
    assert.deepEqual(unshown, [], kind);
    for (const value of values) {
      assert.ok(lines.includes(`- ${value}`), `${kind}: ${lines.join("\n")}`);
      assert.ok(message.includes(`- ${value}`), kind);
    }
  }
  // A validator's free-text argument shows whole, alone or as a flag's value, a single word with a
  // slash too; only its typed paths (`./`, absolute, the command) shorten to their names.
  const here = realpathSync(".");
  for (const value of [...values, "idle/walk", "$5/month"]) {
    for (const arg of [value, `--label=${value}`]) {
      const request = commandRequest(
        commandIdentity("validator", ["./scripts/check.js", arg, "./out/sheet.png"], here),
      );
      assert.deepEqual(formLines(request).unshown, []);
      assert.equal(request.points![0], `Runs: check.js ${arg} sheet.png`);
    }
  }
  // A supplier given as a link is named by its host on the form.
  const shown = { source: "https://example.test/art/fern", license: null, terms: null };
  assert.deepEqual(termsLines([{ candidate: "c1", shown }]), [
    "Candidate c1: supplier terms of example.test: none recorded",
  ]);
});
