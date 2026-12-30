/**
 * One spend confirmation for a named list of runs: `spend batch` plans each listed
 * run, asks once, and writes each run's own spend record, which the run's own call (the CLI's or
 * the tool's) finds under the digest it computes itself.
 */
import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import {
  approve,
  approveProfile,
  confirmationsDir,
  stateDir,
  writeSettings,
} from "../fixtures/env.ts";
import { terminalCli } from "../../src/confirm/command.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitResult } from "@modelcontextprotocol/client";
import { loadBible } from "../../src/bible.ts";
import { commands } from "../../src/commands/registry.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { parseCommandLine, runCommand, toolInputSchema } from "../../src/commands/runner.ts";
import { spendStanding } from "../../src/commands/spend.ts";
import { InputError } from "../../src/errors.ts";
import { batchRuns, spendBatchRequest, spendBatchCommand } from "../../src/commands/spend-batch.ts";
import { digestOf } from "../../src/confirm/records.ts";
import type { ConfirmPort, ConfirmRequest } from "../../src/confirm/prompt.ts";
import { FORM_MAX_LINES, describeRequest, dollars, shownId } from "../../src/confirm/prompt.ts";
import { encodePng } from "../../src/image/raster.ts";
import { loadSettings } from "../../src/settings.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { gitTarget } from "../fixtures/git.ts";
import {
  drawSubject,
  shelterSpec,
  syntheticBibleMd,
  syntheticProfile,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Run = { command: string; args: Doc };

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const STILL = fixture("script.ts");
const PHOTOS = fixture("photo-view-script.ts");
const MODEL3D = fixture("model3d-script.ts");
approve(STILL, PHOTOS, MODEL3D);

const photoBytes = [3, -3, 5].map((shift) => encodePng(drawSubject(80, shift)));
const temporary: string[] = [];
after(() => Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true }))));

/** Attended settings (a person is asked), with `more` over them. */
const attended = (more: Doc = {}) => writeSettings({ headless: undefined, ...more });

/** A TTY port that answers `answer` and records every request it is asked. */
const port = (answer: boolean, asked: ConfirmRequest[] = []): ConfirmPort => ({
  method: "tty",
  confirm: async (r) => (asked.push(r), answer),
});

/** A command line run in this process, as the CLI parses it, with an injected TTY port. */
async function cli(argv: string[], prompt?: ConfirmPort) {
  const two = commands.find((c) => c.name === `${argv[0]} ${argv[1]}`);
  const command = two ?? commands.find((c) => c.name === argv[0]);
  assert.ok(command, argv[0]);
  const { args } = parseCommandLine(command, argv.slice(two ? 2 : 1));
  const ctx = { settings: loadSettings(), log: () => {}, ...(prompt && { prompt }) };
  return runCommand(command, args, ctx);
}

/** A tool's arguments as the command line that makes the same call. */
const flags = (args: Doc) =>
  Object.entries(args).flatMap(([name, value]) => {
    const flag = `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    if (value === true) return [flag];
    return (Array.isArray(value) ? value : [value]).flatMap((v) => [flag, String(v)]);
  });

/**
 * A world with photos of two subjects, a still spec and a paid turnaround script: a subject's
 * turnaround, fern's photo check and the still's stage are independent paid requests.
 */
async function world({ picking = false } = {}) {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  temporary.push(dir);
  if (picking) gitTarget(dir);
  const bible = realpathSync(await syntheticBibleMd(w));
  const profile = join(dir, "profile.json");
  const spec = join(dir, "shelter.json");
  const script = join(dir, "paid.mjs");
  const runs = join(dir, "runs");
  await writeFile(profile, JSON.stringify(w.profile));
  await writeFile(spec, JSON.stringify(shelterSpec));
  const base = JSON.stringify(pathToFileURL(fixture("turnaround-script.ts")).href);
  await writeFile(script, `import base from ${base};\nexport default { ...base, paid: true };`);
  approve(script);
  const photos: string[] = [];
  for (const bytes of photoBytes) {
    photos.push(join(dir, `photo-${photos.length}.png`));
    await writeFile(photos.at(-1) as string, bytes);
  }
  const fernPhotos = photos.slice(0, 2);
  const sheet = (subject: string, photo = fernPhotos, more: Doc = {}): Run => ({
    command: "turnaround",
    args: { subject, photo, bible, profile, runs, candidates: 1, ...more },
  });
  return {
    dir,
    bible,
    script,
    runs,
    fernPhotos,
    fern: sheet("fern"),
    moss: sheet("moss", photos.slice(2)),
    check: sheet("fern", fernPhotos, { checkPhotos: true }),
    stage: { command: "stage", args: { spec, bible, profile, runs, candidates: 1 } } as Run,
    sheet,
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** Proposes `list` on the CLI, run in `from`: a JSON file of `{command, args}`. */
async function propose(w: World, list: unknown, prompt?: ConfirmPort, from = process.cwd()) {
  await writeFile(join(w.dir, "list.json"), JSON.stringify(list));
  const argv = ["spend", "batch", join(w.dir, "list.json"), "--provider-script", w.script];
  const back = process.cwd();
  process.chdir(from);
  return cli(argv, prompt).finally(() => process.chdir(back));
}

/** Runs one listed run on the CLI, with `more` arguments over its own. */
function start(w: World, run: Run, more: Doc = {}, prompt?: ConfirmPort) {
  const script = run.command === "stage" ? STILL : run.args["checkPhotos"] ? PHOTOS : w.script;
  const argv = [run.command, ...flags({ ...run.args, ...more }), "--provider-script", script];
  return cli(argv, prompt);
}

const json = async (...path: string[]): Promise<Doc> =>
  JSON.parse(await readFile(join(...path), "utf8"));
const record = (digest: string) => json(confirmationsDir, `${digest}.json`);
const records = async () => (existsSync(confirmationsDir) ? readdir(confirmationsDir) : []);
const usd = (n: number) => `$${n.toFixed(4)}`;
/** What the spend ledger says was spent today. */
const spent = () => spendStanding({ settings: loadSettings() }).today.spentUsd;

/** The outcome of a call that has to succeed. */
async function ran(call: ReturnType<typeof cli>) {
  const out = await call;
  assert.equal(out.exitCode, 0, out.error?.message);
  return out;
}

test("one answer covers three listed runs: each then runs on the CLI without asking, once", async () => {
  attended();
  const w = await world();
  const asked: ConfirmRequest[] = [];
  const list = [w.check, w.fern, w.stage];
  // Proposed from the project's directory, where its paths read short.
  const proposed = await ran(propose(w, list, port(true, asked), w.dir));
  const { batch, totalUsd, runs } = proposed.fields as Doc;
  // What the person read: one line per run, its amounts and what it is first; the total alone;
  // what every run shares said once; paths as they read from the directory, which is named.
  const run = (i: number, what: string) =>
    `- run ${i + 1}: up to ${usd(runs[i].forecastUsd)} (cap $${runs[i].capUsd.toFixed(2)}) for ${what}`;
  assert.deepEqual(describeRequest(asked[0] as ConfirmRequest).split("\n"), [
    `Spend about ${dollars(totalUsd)} on 3 runs?`,
    `- 3 runs would spend up to ${usd(totalUsd)} in total, each as listed`,
    run(0, "turnaround fern --check-photos; candidates 1; photo photo-0.png, photo-1.png"),
    run(1, "turnaround fern; candidates 1; photo photo-0.png, photo-1.png"),
    run(2, "stage fern; candidates 1; spec shelter.json"),
    `- total: up to ${usd(totalUsd)}`,
    `- every run: bible ${join("bible", "BIBLE.md")}; profile profile.json`,
    `- paths: relative to ${w.dir}`,
    `- digest: ${shownId(batch)}`,
  ]);
  // The id covers each run's command, arguments, digest, forecast and cap, the order and the sum.
  const keys = ["command", "args", "digest", "forecastUsd", "capUsd"];
  const listed = runs.map((r: Doc) => Object.fromEntries(keys.map((k) => [k, r[k]])));
  const sum = runs.reduce((n: number, r: Doc) => n + r["forecastUsd"], 0);
  assert.equal(batch, digestOf({ command: "spend batch", runs: listed, forecastUsd: sum }));
  assert.equal(batch, asked[0]?.id);
  assert.equal(totalUsd, sum);
  // The result gives each call to make: the entry as listed.
  const calls = runs.map(({ command, args }: Doc) => ({ command, args }));
  assert.deepEqual(calls, list);

  for (const [i, run] of list.entries()) {
    // Nobody to ask: the run's own digest finds the record the batch wrote.
    const out = await ran(start(w, run));
    assert.equal(out.fields["digest"], runs[i].digest);
    assert.equal(out.fields["runDir"], runs[i].runDir);
    const { confirmation } = await json(runs[i].runDir, "run.json");
    assert.deepEqual(confirmation.batch, { id: batch, run: i + 1, of: 3, totalUsd });
    assert.equal(confirmation.method, "tty");
    assert.equal(confirmation.forecastUsd, runs[i].forecastUsd);
    assert.equal(typeof (await record(runs[i].digest))["run"].consumedAt, "string");
  }
  assert.equal(asked.length, 1);
  assert.equal(typeof (await record(batch))["issuedAt"], "string");

  // A listed run pays once: again in its directory it is returned, elsewhere it asks.
  const paid = spent();
  assert.equal((await start(w, w.fern)).fields["reused"], true);
  const elsewhere = await start(w, w.fern, { runs: join(w.dir, "runs-b") });
  assert.equal(elsewhere.error?.code, "confirmation_required");
  assert.equal(elsewhere.error?.confirmation?.id, runs[1].digest);
  // Replayed with its runs' directories gone: the issued record answers nothing, and no run is
  // covered again until a person answers again.
  await rm(w.runs, { recursive: true, force: true });
  // Nor as a call interrupted before it marked the record issued would have left it.
  const unmarked = { ...(await record(batch)), issuedAt: undefined, runs: undefined };
  await writeFile(join(confirmationsDir, `${batch}.json`), JSON.stringify(unmarked));
  const replayed = await propose(w, list);
  assert.equal(replayed.error?.code, "confirmation_required");
  assert.equal(replayed.error?.confirmation?.id, batch);
  assert.equal((await start(w, w.fern)).error?.code, "confirmation_required");
  assert.equal(spent(), paid);
});

test("at a terminal: confirm <id> plans the list again, and an edited pending list or a changed input writes nothing; afterwards a request that differs asks on its own", async () => {
  attended();
  const w = await world();
  const two = w.sheet("fern", w.fernPhotos, { candidates: 2 });
  const list = [two, w.moss];
  const unasked = await propose(w, list);
  assert.equal(unasked.exitCode, 8);
  const id = unasked.error?.confirmation?.id as string;
  assert.equal(unasked.error?.confirmation?.confirmCommand, `${terminalCli} confirm ${id}`);
  // A declined list writes nothing either.
  assert.equal((await propose(w, list, port(false))).error?.code, "confirmation_declined");
  // Changed while the prompt is open: refused as a changed plan, and that answer is used up.
  const photo = await readFile(w.fernPhotos[0] as string);
  const swap = () => writeFile(w.fernPhotos[0] as string, encodePng(drawSubject(80, 9)));
  const changed = await propose(w, list, { method: "tty", confirm: () => swap().then(() => true) });
  assert.equal(changed.error?.code, "plan_changed");
  await writeFile(w.fernPhotos[0] as string, photo);
  assert.equal((await propose(w, list)).exitCode, 8);
  const before = await records();

  const pendingPath = (name: string) => join(stateDir, "pending", `${name}.json`);
  const saved = await json(pendingPath(id));
  const confirm = (name: string, answer = true) => cli(["confirm", name], port(answer));
  const edits: Record<string, (body: Doc) => void> = {
    "a lowered forecast": (body) => void (body["runs"][0].forecastUsd = 0.01),
    "a lowered total": (body) => void (body["forecastUsd"] = 0.01),
    "another subject under a listed digest": (body) => void (body["runs"][1].args.subject = "ivy"),
    "a run removed": (body) => void body["runs"].pop(),
  };
  for (const [what, edit] of Object.entries(edits)) {
    const body = structuredClone(saved["body"]);
    edit(body);
    // Under the id the person was given, then under the id the edited body hashes to.
    for (const name of [id, digestOf(body)]) {
      await writeFile(pendingPath(name), JSON.stringify({ ...saved, id: name, body }));
      const out = await confirm(name);
      assert.equal(out.exitCode, 2, `${what}: ${out.error?.message}`);
      assert.equal(out.error?.code, "invalid_input", what);
    }
  }
  await writeFile(pendingPath(id), JSON.stringify(saved));
  // An input changed since the list was proposed: the list no longer makes its id.
  await swap();
  assert.equal((await confirm(id)).exitCode, 2);
  await writeFile(w.fernPhotos[0] as string, photo);
  assert.equal((await confirm(id, false)).error?.code, "confirmation_declined");
  assert.deepEqual(await records(), before);

  // The terminal shows the lines the proposal reported, made again from the saved list; the
  // command then runs with nobody to ask and issues each run's record.
  assert.deepEqual((await ran(confirm(id))).fields["request"], unasked.fields["request"]);
  const listed = ((await ran(propose(w, list))).fields["runs"] as Doc[]).map((r) => r["digest"]);
  const paid = spent();
  const alone = async (what: string, run: Run, more: Doc = {}) => {
    const out = await start(w, run, more);
    assert.equal(out.error?.code, "confirmation_required", what);
    assert.equal(listed.includes(out.error?.confirmation?.id), false, what);
  };
  await alone("another subject", w.sheet("ivy"));
  await alone("a forecast above the listed one", two, { candidates: 3 });
  await alone("a forecast below the listed one", two, { candidates: 1 });
  await alone("another cap", two, { cap: 1 });
  await alone("another round", two, { round: 2 });
  // The developer settings changed after the answer: a re-priced route, then a lower run cap.
  const { model } = defaultRoutes["turnaround"]!;
  const turnaround = { provider: "scripted", model, estimatedCostUsd: 0.9 };
  attended({ routes: { turnaround } });
  await alone("a re-priced route", w.moss);
  attended({ caps: { runUsd: 2 } });
  await alone("a lower run cap in the settings", w.moss);
  attended();
  assert.equal(spent(), paid);
  // The unchanged run is still covered, by the answer given at the terminal.
  const moss = await ran(start(w, w.moss));
  assert.equal(moss.fields["digest"], listed[1]);
  const { confirmation } = await json(moss.fields["runDir"] as string, "run.json");
  assert.equal(confirmation.method, "terminal");
  assert.equal(confirmation.batch.id, id);
  // A pick rewrites the bible: a listed run not started by then is no longer covered.
  await writeFile(w.bible, `${await readFile(w.bible, "utf8")}\n`);
  await alone("a rewritten bible", two);
});

test("a list is refused whole, with nothing asked or written, unless every entry is one exact, new, showable run within its cap", async () => {
  attended();
  const w = await world();
  // Fern is confirmed on its own and not started; moss started and failed part-way.
  const fernId = (await start(w, w.fern)).error?.confirmation?.id as string;
  assert.equal((await cli(["confirm", fernId], port(true))).exitCode, 0);
  const half = ["turnaround", ...flags(w.moss.args), "--provider-script", PHOTOS];
  const broken = await cli(half, port(true));
  assert.notEqual(broken.exitCode, 0);
  const mossId = broken.fields["digest"] as string;
  const kept = [await record(fernId), await record(mossId)];
  const before = await records();
  const asked: ConfirmRequest[] = [];
  const ivy = w.sheet("ivy");
  const refused = async (list: unknown, code: string, run?: number, reason?: string) => {
    const out = await propose(w, list, port(true, asked));
    const entry = out.fields["entry"] as Doc | undefined;
    assert.deepEqual([out.error?.code, entry?.["run"], entry?.["reason"]], [code, run, reason]);
  };
  await refused([], "invalid_input");
  for (const malformed of [
    { command: "turnaround", maxUsd: 5 },
    [{ command: "turnaround" }],
    [{ ...ivy, maxUsd: 5 }],
    [{ ...ivy, count: 3 }],
  ]) {
    assert.throws(() => batchRuns(malformed), InputError);
  }
  const ctx = { settings: loadSettings(), log: () => {}, prompt: port(true, asked) };
  const invalidSecond = (entry: Run) =>
    assert.rejects(spendBatchRequest([ivy, entry], ctx, w.script), {
      code: "invalid_input",
      index: 1,
    });
  await invalidSecond({ command: "*", args: {} });
  await invalidSecond(w.sheet("ivy", w.fernPhotos, { maxUsd: 5 }));
  await refused([ivy, w.sheet("ivy", w.fernPhotos, { cap: 0.01 })], "cap_refused", 2);
  await invalidSecond({ command: "pick", args: {} });
  // A run whose input another run has yet to write has no request to list.
  const later = { command: "stage", args: { ...w.stage.args, spec: join(w.dir, "later.json") } };
  await invalidSecond(later);
  await refused([ivy, w.check, ivy], "invalid_input", 3, "duplicate");
  await refused([w.sheet("ivy\u001b[2K")], "invalid_input", 1, "unshowable");
  await refused([w.sheet("ivy  run 3: up to $0.01")], "invalid_input", 1, "unshowable");
  await refused([w.check, w.fern], "invalid_input", 2, "confirmed");
  await refused([w.moss, w.check], "invalid_input", 1, "started");
  assert.deepEqual([await record(fernId), await record(mossId)], kept);
  // Both run as they would have without any list; a finished one then refuses a list too.
  assert.equal((await start(w, w.fern)).exitCode, 0);
  assert.equal((await start(w, w.moss)).exitCode, 0);
  await refused([w.check, w.fern], "invalid_input", 2, "finished");
  assert.equal(asked.length, 0);
  assert.deepEqual(await records(), before);
  // Text that could pass for another argument is shown quoted.
  await propose(w, [w.sheet("ivy; cap 0.01")], port(false, asked));
  assert.match(asked[0]?.details["run 1"] as string, / for turnaround "ivy; cap 0\.01"; /);
  // The tool's schema takes a run's command and args, and nothing else.
  const items = toolInputSchema(spendBatchCommand).properties["runs"]?.items as Doc;
  assert.deepEqual(Object.keys(items["properties"]), ["command", "args"]);
  assert.equal(items["additionalProperties"], false);
});

test("every cap applies to each run when it runs: the list reserves nothing, and headless settings or a spend delegation record nothing ahead", async () => {
  const w = await world();
  const list = [w.fern, w.moss, w.check];
  const asked: ConfirmRequest[] = [];
  const before = await records();
  const delegation = { by: "dev:example", scopes: ["spend"] };
  const standing = { headless: {}, delegated: { headless: undefined, delegation } };
  for (const [by, settings] of Object.entries(standing)) {
    writeSettings(settings);
    assert.equal((await ran(propose(w, list, port(true, asked)))).fields["standing"], by);
  }
  assert.equal(asked.length, 0);
  assert.deepEqual(await records(), before);

  const earlier = spent();
  // Each run alone fits what the daily limit has left; the three together do not.
  attended({ caps: { dailyUsd: earlier + 0.2 } });
  const proposed = await ran(propose(w, list, port(true, asked)));
  assert.ok((proposed.fields["totalUsd"] as number) > 0.2);
  assert.equal(typeof asked[0]?.details["limit"], "string");
  assert.equal(spent(), earlier);
  await ran(start(w, w.fern));
  // Run 2 does not fit what is left: refused, nothing spent; run 3 fits and runs.
  const first = spent();
  attended({ caps: { dailyUsd: first + 0.1 } });
  const moss = await start(w, w.moss);
  assert.equal(moss.error?.code, "cap_refused");
  assert.equal(spent(), first);
  await ran(start(w, w.check));
  assert.ok(spent() <= first + 0.1);
  // Once the limit allows, run 2 resumes in its directory without asking again.
  attended();
  assert.equal((await ran(start(w, w.moss))).fields["runDir"], moss.fields["runDir"]);
});

test("over MCP: one form for the list, then the tool and the CLI each run a listed run under the listed digest, without asking", async (t) => {
  attended();
  const w = await world();
  const yes = (): ElicitResult => ({ action: "accept", content: { approve: true } });
  let answer: () => Promise<ElicitResult> | ElicitResult = yes;
  const forms: Doc[] = [];
  const client = new Client(
    { name: "spend-batch-test", version: "0.0.0" },
    {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    },
  );
  client.setRequestHandler("elicitation/create", async (request) => {
    forms.push(request.params);
    return answer();
  });
  await connectMcp(client, { providerScript: w.script });
  t.after(() => client.close());
  const call = async (name: string, args: Doc) =>
    (await client.callTool({ name, arguments: args })).structuredContent as Doc;
  const before = await records();
  // Declined, and changed while the form is open: nothing is written.
  answer = () => ({ action: "decline" });
  const declined = await call("spend_batch", { runs: [w.fern, w.moss] });
  assert.equal(declined["error"].code, "confirmation_declined");
  const photo = await readFile(w.fernPhotos[1] as string);
  answer = async () => {
    await writeFile(w.fernPhotos[1] as string, encodePng(drawSubject(80, 9)));
    return yes();
  };
  const changed = await call("spend_batch", { runs: [w.fern, w.moss] });
  assert.equal(changed["error"].code, "plan_changed");
  assert.deepEqual(await records(), before);
  await writeFile(w.fernPhotos[1] as string, photo);

  answer = yes;
  const proposed = await call("spend_batch", { runs: [w.fern, w.moss] });
  assert.equal(proposed["ok"], true, JSON.stringify(proposed["error"]));
  // The generic spend form: the lines and one yes or no for the whole list.
  assert.equal(forms.length, 3);
  assert.deepEqual(Object.keys(forms[2]?.["requestedSchema"].properties), ["approve"]);
  const shown = forms[2]?.["message"].split("\n");
  // The form is the question and a few plain points: no path, digest or URI.
  assert.ok(shown.length <= FORM_MAX_LINES, forms[2]?.["message"]);
  // The form writes its amounts as every form does, with the one formatter `dollars`.
  assert.equal(shown[0], `Spend about ${dollars(proposed["totalUsd"] as number)} on 2 runs?`);
  assert.ok(shown.slice(1).every((line: string) => line.startsWith("- ")));
  // Each run's digest and every path it was given are left out of the form, by field.
  const message = forms[2]?.["message"] as string;
  for (const run of proposed["runs"] as Doc[]) assert.ok(!message.includes(run["digest"]));
  for (const path of [w.dir, w.bible, w.runs, ...w.fernPhotos]) assert.ok(!message.includes(path));

  // Proposed through the tool: run 1 through the tool, run 2 on the CLI, the same digests.
  const [fern, moss] = proposed["runs"] as [Doc, Doc];
  const viaTool = await call(fern["tool"], fern["args"]);
  assert.equal(viaTool["ok"], true, JSON.stringify(viaTool["error"]));
  assert.equal(viaTool["digest"], fern["digest"]);
  const viaCli = await ran(start(w, { command: moss["command"], args: moss["args"] }));
  assert.equal(viaCli.fields["digest"], moss["digest"]);
  // Proposed on the CLI: the tool runs it under the same digest.
  const ivy = w.sheet("ivy");
  const onCli = (await ran(propose(w, [ivy], port(true)))).fields["runs"] as Doc[];
  const crossed = await call("turnaround", ivy.args);
  assert.equal(crossed["ok"], true, JSON.stringify(crossed["error"]));
  assert.equal(crossed["digest"], onCli[0]?.["digest"]);
  assert.equal(forms.length, 3, "no run asked again");
  for (const [i, run] of [viaTool, viaCli.fields].entries()) {
    const { confirmation } = await json(run["runDir"] as string, "run.json");
    assert.equal(confirmation.method, "elicitation");
    assert.equal(confirmation.batch.run, i + 1);
  }
});

test("the first run's order: two subjects' sheets on one bible, one spend answer and one pick answer write both locks; then both in 3D, one spend answer and one pick answer into one library", async () => {
  attended();
  const w = await world({ picking: true });
  const asked: ConfirmRequest[] = [];
  const proposed = await ran(propose(w, [w.fern, w.moss], port(true, asked)));
  const runDirs: string[] = [];
  for (const run of [w.fern, w.moss])
    runDirs.push((await ran(start(w, run))).fields["runDir"] as string);
  // Both runs started before any pick; the second pick applies to the bible the first rewrote.
  await writeFile(
    join(w.dir, "picks.json"),
    JSON.stringify(runDirs.map((run) => ({ run, candidate: "c1" }))),
  );
  const picked = await ran(cli(["pick", "--batch", join(w.dir, "picks.json")], port(true, asked)));
  assert.equal(asked.length, 2);
  assert.deepEqual(
    (picked.fields["entries"] as Doc[]).map((e) => e["outcome"]),
    ["picked", "picked"],
  );
  const bible = (await loadBible(w.bible)).data;
  for (const [i, subject] of ["fern", "moss"].entries()) {
    const runId = basename((proposed.fields["runs"] as Doc[])[i]!["runDir"]);
    assert.equal(bible.identities[subject]?.version, `${runId}/c1`);
    assert.equal(bible.identities[subject]?.approved, true);
    const anchors = bible.anchors.positive.filter((a) => a.subject === subject);
    assert.ok(anchors.some((a) => a.path === `turnarounds/${subject}/three-quarter.png`));
    const view = await json(w.dir, "bible", "turnarounds", subject, "front.provenance.json");
    assert.deepEqual(
      [view["confirmation"].digest, view["confirmation"].choice],
      [asked[1]?.id, "c1"],
    );
  }

  // Then each subject in 3D, from its new lock, both picked into one library with one answer.
  const profile = {
    ...syntheticProfile(),
    name: "synthetic-grove-3d",
    model3d: {
      format: "glb",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      forward: "+z",
      units: "m",
      turntable: { sizePx: 64 },
    },
    layout: {
      media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "characters/{{spec.assetId}}/manifest.json",
    },
    manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
    validator: undefined,
  };
  // The game's own profile, which the library commands read.
  const profilePath = join(w.dir, ".assetgrove", "profile.json");
  await mkdir(join(w.dir, ".assetgrove"), { recursive: true });
  await writeFile(profilePath, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.dir });
  const stages: Run[] = [];
  for (const subject of ["fern", "moss"]) {
    const spec = join(w.dir, `${subject}-3d.json`);
    const asset = { kind: "character-3d", assetId: `${subject}-3d`, subject, gait: "biped" };
    await writeFile(spec, JSON.stringify({ ...asset, clips: ["idle"], heightM: 0.5 }));
    const args = { spec, bible: w.bible, profile: profilePath, runs: w.runs, candidates: 1 };
    stages.push({ command: "stage", args });
  }
  const models: Doc[] = [];
  process.env["SCRIPT_REFERENCE_VIEWS"] = JSON.stringify({
    "character sheet": "front",
    turnaround: "left",
  });
  try {
    await writeFile(join(w.dir, "stages.json"), JSON.stringify(stages));
    const list = ["spend", "batch", join(w.dir, "stages.json"), "--provider-script", MODEL3D];
    await ran(cli(list, port(true, asked)));
    for (const { command, args } of stages)
      models.push((await ran(cli([command, ...flags(args), "--provider-script", MODEL3D]))).fields);
  } finally {
    delete process.env["SCRIPT_REFERENCE_VIEWS"];
  }
  assert.equal(asked.length, 3);
  await writeFile(
    join(w.dir, "models.json"),
    JSON.stringify(models.map((m) => ({ run: m["runDir"], candidate: "c1", target: w.dir }))),
  );
  const placed = await ran(cli(["pick", "--batch", join(w.dir, "models.json")], port(true, asked)));
  assert.equal(asked.length, 4);
  assert.deepEqual(
    (placed.fields["entries"] as Doc[]).map((e) => e["outcome"]),
    ["picked", "picked"],
  );
  const listing = await cli(["ls", "asset://synthetic-grove-3d/", "--target", w.dir]);
  assert.equal(listing.exitCode, 0, listing.error?.message);
  for (const subject of ["fern", "moss"]) {
    const manifest = await json(w.dir, "characters", `${subject}-3d`, "manifest.json");
    assert.equal(manifest["assetId"], `${subject}-3d`);
    assert.ok(JSON.stringify(listing.fields).includes(`${subject}-3d`), subject);
  }
  const check = await cli(["library", "check", "--target", w.dir]);
  assert.equal(check.exitCode, 0, JSON.stringify(check.fields));
});
