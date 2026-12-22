/**
 * Confirmation through the harness, over MCP (design section 7), with the official client over
 * stdio: a client that declares form elicitation gets inputRequired forms for stage's spend, pick's
 * candidate and an unapproved validator; accept writes the configDir record (method `elicitation`,
 * the client's name and protocol version), decline exits 8 `confirmation_declined`, a request that
 * changed while the form was open exits 2 `plan_changed`, and a client without form elicitation
 * gets exit 8 `confirmation_required`. A 2025-era client is sent `elicitation/create`: answering it
 * completes a stage, and never answering ends the call as exit 8 once the form wait passes.
 */
import "../fixtures/env.ts";
import {
  approvalsDir,
  approve,
  confirmationsDir,
  settingsPath,
  stateDir,
  useAttended,
} from "../fixtures/env.ts";
import { terminalCli } from "../../src/confirm/command.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test, afterEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { FORM_MAX_LINES, shownId } from "../../src/confirm/prompt.ts";
import { REFUSED_VARIABLES } from "../../src/env.ts";
import { FORM_WAIT_MS } from "../../src/mcp.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";
import { loadSettings } from "../../src/settings.ts";
import { gitTarget } from "../fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Answer = (form: ElicitRequest["params"]) => Promise<ElicitResult> | ElicitResult;

const root = fileURLToPath(new URL("../..", import.meta.url));
const freeScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
const MODERN = "2026-07-28";
const CLIENT = "assetgrove-confirm-test";

const temporary: string[] = [];
const clients: Client[] = [];
// Each server holds about half a gigabyte, so a test's own end with it.
afterEach(() => Promise.all(clients.splice(0).map((c) => c.close())));
after(async () => {
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), prefix)));
  temporary.push(dir);
  return dir;
}

/** A paid scripted provider (the fixture script with `paid: true`), approved. */
async function paidScript(): Promise<string> {
  const dir = await tempDir("assetgrove-mcp-confirm-");
  const script = join(dir, "paid.mjs");
  await writeFile(
    script,
    `import base from ${JSON.stringify(pathToFileURL(freeScript).href)};\nexport default { ...base, paid: true };\n`,
  );
  approve(script);
  return script;
}
approve(freeScript);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  for (const name of REFUSED_VARIABLES) {
    delete env[name];
    delete env[name.toLowerCase()];
  }
  return env;
}

/**
 * Starts `assetgrove mcp --provider-script <script>` and connects the official client. With
 * `answer` the client declares form elicitation and answers each form with it; `era` picks the
 * 2026-07-28 revision (inputRequired) or the 2025 one (the server sends `elicitation/create`).
 */
async function connect(
  script: string,
  answer?: Answer,
  era: "modern" | "legacy" = "modern",
): Promise<{ client: Client; forms: ElicitRequest["params"][] }> {
  const forms: ElicitRequest["params"][] = [];
  const client = new Client(
    { name: CLIENT, version: "0.0.0" },
    {
      ...(answer && { capabilities: { elicitation: { form: {} } } }),
      ...(era === "modern" && { versionNegotiation: { mode: { pin: MODERN } } }),
    },
  );
  if (answer) {
    client.setRequestHandler("elicitation/create", async (request) => {
      forms.push(request.params);
      return answer(request.params);
    });
  }
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["src/cli.ts", "mcp", "--provider-script", script],
      cwd: root,
      env: childEnv(),
      stderr: "pipe",
    }),
  );
  clients.push(client);
  return { client, forms };
}

/** Each world's stage request is its own (a round of its own), so no earlier record covers it. */
let rounds = 0;

/** A synthetic world and the stage arguments of one candidate in it. */
async function stageWorld() {
  const world = await syntheticWorld();
  temporary.push(world.dir);
  gitTarget(world.targetDir);
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  return {
    world,
    spec,
    args: { spec, bible, profile, runs: world.runsDir, candidates: 1, round: ++rounds },
  };
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Doc> {
  const result = await client.callTool({ name, arguments: args });
  return result.structuredContent as Doc;
}

const fields = (form: ElicitRequest["params"]) =>
  Object.keys((form as { requestedSchema: { properties: object } }).requestedSchema.properties);

/** Accepts every form: approves spend, write and command forms and picks `candidate`. */
const acceptAll =
  (candidate = "c1"): Answer =>
  (form): ElicitResult =>
    fields(form).includes("candidate")
      ? { action: "accept", content: { candidate, note: "chosen in the form" } }
      : { action: "accept", content: { approve: true } };

const record = async (digest: string) =>
  JSON.parse(await readFile(join(confirmationsDir, `${digest}.json`), "utf8")) as Doc;

/** A run staged without a spend confirmation (the free script forecasts nothing). */
async function stagedRun() {
  const staging = await stageWorld();
  const { client } = await connect(freeScript);
  const staged = await call(client, "stage", staging.args);
  assert.equal(staged["exitCode"], 0, JSON.stringify(staged["error"]));
  return { ...staging, runDir: staged["runDir"] as string };
}

test("stage over MCP: an accepted spend form writes the record (method elicitation, client, protocol version) and run.json carries it", async () => {
  useAttended();
  const { args } = await stageWorld();
  const { client, forms } = await connect(await paidScript(), acceptAll());
  const doc = await call(client, "stage", args);
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.equal(forms.length, 1);
  assert.deepEqual(fields(forms[0]!), ["approve"]);
  // The form shows no digest; the record is bound to all of it.
  assert.ok(!forms[0]!.message.includes(shownId(doc["digest"]).slice(0, -1)), forms[0]!.message);
  assert.equal(doc["form"], "accepted");
  const saved = await record(doc["digest"]);
  assert.equal(saved["method"], "elicitation");
  assert.equal(saved["kind"], "spend");
  assert.equal(saved["client"], CLIENT);
  assert.equal(saved["protocolVersion"], MODERN);
  assert.equal(saved["toolMarkedRequiresUser"], true);
  const run = JSON.parse(await readFile(join(doc["runDir"], "run.json"), "utf8")) as Doc;
  assert.equal(run["confirmation"].method, "elicitation");
  assert.equal(run["confirmation"].client, CLIENT);
});

test("stage over MCP: declining the spend form exits 8 confirmation_declined and writes no record", async () => {
  useAttended();
  const { args } = await stageWorld();
  const { client, forms } = await connect(await paidScript(), () => ({ action: "decline" }));
  const doc = await call(client, "stage", args);
  assert.equal(forms.length, 1);
  assert.equal(doc["exitCode"], 8);
  assert.equal(doc["error"].code, "confirmation_declined");
  assert.equal(existsSync(join(confirmationsDir, `${doc["error"].confirmation.id}.json`)), false);
});

test("stage over MCP: a cancelled spend form leaves the request pending, and its confirmCommand completes it", async () => {
  useAttended();
  const { args } = await stageWorld();
  const { client } = await connect(await paidScript(), () => ({ action: "cancel" }));
  const doc = await call(client, "stage", args);
  assert.equal(doc["exitCode"], 8);
  assert.equal(doc["error"].code, "confirmation_declined");
  const { id, confirmCommand: command } = doc["error"].confirmation;
  assert.equal(command, `${terminalCli} confirm ${id}`);
  assert.ok(existsSync(join(stateDir, "pending", `${id}.json`)), "the request is pending");
  const confirmed = await runCommand(
    confirmCommand,
    { id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true },
    },
  );
  assert.equal(confirmed.exitCode, 0, confirmed.error?.message);
  assert.equal((await record(id))["method"], "terminal");
});

test("stage over MCP: a client without form elicitation gets exit 8 confirmation_required", async () => {
  useAttended();
  const { args } = await stageWorld();
  const { client } = await connect(await paidScript());
  const doc = await call(client, "stage", args);
  assert.equal(doc["exitCode"], 8);
  assert.equal(doc["error"].code, "confirmation_required");
  assert.equal(doc["error"].confirmation.kind, "spend");
});

test("stage over MCP: a spec changed while the form is open exits 2 plan_changed", async () => {
  useAttended();
  const { args, spec } = await stageWorld();
  const { client } = await connect(await paidScript(), async () => {
    await appendFile(spec, "\n");
    return { action: "accept", content: { approve: true } };
  });
  const doc = await call(client, "stage", args);
  assert.equal(doc["exitCode"], 2);
  assert.equal(doc["error"].code, "plan_changed");
});

test("stage over MCP: a 2025-era client answering elicitation/create completes a stage", async () => {
  useAttended();
  const { args } = await stageWorld();
  const { client, forms } = await connect(await paidScript(), acceptAll(), "legacy");
  const doc = await call(client, "stage", args);
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.equal(forms.length, 1);
  const saved = await record(doc["digest"]);
  assert.equal(saved["method"], "elicitation");
  assert.equal(saved["client"], CLIENT);
  assert.notEqual(saved["protocolVersion"], MODERN);
});

test("pick over MCP: the pick form chooses the candidate, the unapproved validator elicits a command form, and accept writes both", async () => {
  const { world, runDir } = await stagedRun();
  useAttended();
  const { client, forms } = await connect(freeScript, acceptAll("c1"));
  const doc = await call(client, "pick", { run: runDir, target: world.targetDir });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.deepEqual(forms.map(fields), [["candidate", "note", "final"], ["approve"]]);
  const pickForm = forms[0] as { requestedSchema: { properties: Record<string, unknown> } };
  const pickSchema = pickForm.requestedSchema.properties["candidate"] as {
    oneOf: Array<{ const: string }>;
    enumNames?: string[];
  };
  assert.deepEqual(
    pickSchema.oneOf.map((o) => o.const),
    ["c1", "none"],
  );
  assert.equal(pickSchema.enumNames, undefined);
  for (const form of forms) {
    assert.ok(form.message.split("\n")[0]!.endsWith("?"), form.message);
    assert.ok(!form.message.includes(doc["confirmation"].digest), form.message);
  }
  assert.equal(doc["confirmation"].method, "elicitation");
  assert.equal(doc["confirmation"].choice, "c1");
  assert.equal("note" in doc["confirmation"], false);
  const saved = await record(doc["confirmation"].digest);
  assert.equal(saved["client"], CLIENT);
  assert.equal(saved["protocolVersion"], MODERN);
  // The approval records the elicitation.
  const approvals = await Promise.all(
    (await readdir(approvalsDir)).map(
      async (f) => JSON.parse(await readFile(join(approvalsDir, f), "utf8")) as Doc,
    ),
  );
  const [approval, ...more] = approvals.filter((a) => a["method"] === "elicitation");
  assert.equal(more.length, 0);
  assert.equal(approval!["kind"], "validator");
  assert.equal(approval!["method"], "elicitation");
  assert.equal(doc["validator"].accepted, true);
});

test("pick over MCP: choosing none declines with exit 8 confirmation_declined", async () => {
  const { world, runDir } = await stagedRun();
  useAttended();
  const { client } = await connect(freeScript, () => ({
    action: "accept",
    content: { candidate: "none" },
  }));
  const doc = await call(client, "pick", { run: runDir, target: world.targetDir });
  assert.equal(doc["exitCode"], 8);
  assert.equal(doc["error"].code, "confirmation_declined");
  assert.equal(doc["error"].confirmation.kind, "pick");
});

test("pick over MCP: a client without form elicitation gets exit 8 confirmation_required", async () => {
  const { world, runDir } = await stagedRun();
  useAttended();
  const { client } = await connect(freeScript);
  const doc = await call(client, "pick", { run: runDir, target: world.targetDir });
  assert.equal(doc["exitCode"], 8);
  assert.equal(doc["error"].code, "confirmation_required");
  assert.equal(doc["error"].confirmation.kind, "pick");
});

const licence = `Fernworks licence, ${Array.from({ length: 50 }, (_, i) => `clause ${i} applies`).join(", ")}`;

/** Gives every candidate of the run supplier terms too long for a form. */
async function crowdTerms(runDir: string): Promise<void> {
  const runFile = join(runDir, "run.json");
  const run = JSON.parse(await readFile(runFile, "utf8")) as {
    candidates: Array<{ provenance: Record<string, unknown> }>;
  };
  for (const c of run.candidates)
    c.provenance["origin"] = {
      kind: "third-party",
      source: "Fernworks",
      license: licence,
      terms: { commercial: "yes", modification: "yes", redistribution: "no", reference: "yes" },
    };
  await writeFile(runFile, JSON.stringify(run));
}

/** The result lists the crowded supplier terms line among the lines its form left out. */
function listsTerms(doc: Doc): void {
  const unshown = (doc["formUnshown"] ?? []) as string[];
  assert.ok(
    unshown.some(
      (l) => l.startsWith("Candidate c1: supplier terms of Fernworks") && l.includes(licence),
    ),
    JSON.stringify(doc),
  );
}

test("pick over MCP: supplier terms too long for the form are still asked, and the result lists the lines left out", async () => {
  const { world, runDir } = await stagedRun();
  useAttended();
  await crowdTerms(runDir);
  const { client, forms } = await connect(freeScript, acceptAll("c1"));
  const doc = await call(client, "pick", { run: runDir, target: world.targetDir });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.deepEqual(forms.map(fields), [["candidate", "note", "final"], ["approve"]]);
  assert.ok(forms[0]!.message.split("\n")[0]!.endsWith("?"), forms[0]!.message);
  assert.equal(doc["form"], "accepted");
  listsTerms(doc);
});

test("pick over MCP: a run changed while the form is open exits 2 plan_changed, and the result still lists the lines its form left out", async () => {
  const { world, runDir } = await stagedRun();
  useAttended();
  await crowdTerms(runDir);
  const runFile = join(runDir, "run.json");
  const { client } = await connect(freeScript, async () => {
    const run = JSON.parse(await readFile(runFile, "utf8")) as Doc;
    run["candidates"][0].sha256 = "0".repeat(64);
    await writeFile(runFile, JSON.stringify(run));
    return { action: "accept", content: { candidate: "c1" } };
  });
  const doc = await call(client, "pick", { run: runDir, target: world.targetDir });
  assert.equal(doc["exitCode"], 2, JSON.stringify(doc["error"]));
  assert.equal(doc["error"].code, "plan_changed");
  listsTerms(doc);
});

test("pick over MCP: settings made invalid while the form is open fail the next turn, and the result still lists the lines its form left out", async () => {
  const { world, runDir } = await stagedRun();
  useAttended();
  await crowdTerms(runDir);
  const { client } = await connect(freeScript, async () => {
    await writeFile(settingsPath, "{ not json");
    return { action: "accept", content: { candidate: "c1" } };
  });
  const doc = await call(client, "pick", { run: runDir, target: world.targetDir });
  assert.equal(doc["ok"], false);
  assert.notEqual(doc["exitCode"], 0);
  listsTerms(doc);
});

test("pick_batch over MCP: one form lists both entries, accepting it writes both picks, and each record names the batch's confirmation", async () => {
  const first = await stagedRun();
  const second = await stagedRun();
  useAttended();
  const { client, forms } = await connect(
    freeScript,
    (form): ElicitResult =>
      fields(form).includes("entry2")
        ? { action: "accept", content: { approve: true, entry2: "c1" } }
        : { action: "accept", content: { approve: true } },
  );
  const doc = await call(client, "pick_batch", {
    entries: [
      { run: first.runDir, candidate: "c1", target: first.world.targetDir },
      { run: second.runDir, target: second.world.targetDir },
    ],
  });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.deepEqual(fields(forms[0]!), ["approve", "entry2", "final"]);
  assert.ok(forms[0]!.message.split("\n")[0]!.endsWith("?"), forms[0]!.message);
  assert.ok(forms[0]!.message.split("\n").length <= FORM_MAX_LINES);
  assert.ok(!forms[0]!.message.includes(doc["confirmation"].digest), forms[0]!.message);
  // The rest are the two targets' validator approvals.
  assert.equal(forms.filter((f) => fields(f).includes("entry2")).length, 1);
  const { digest, choices, method } = doc["confirmation"];
  assert.equal(method, "elicitation");
  assert.deepEqual(choices, ["c1", "c1"]);
  assert.deepEqual(
    doc["entries"].map((e: Doc) => [e["entry"], e["outcome"]]),
    [
      [1, "picked"],
      [2, "picked"],
    ],
  );
  for (const [i, entry] of (doc["entries"] as Doc[]).entries()) {
    const review = (entry["library"].files as string[]).find((f) => f.endsWith(".review.json"))!;
    const target = [first, second][i]!.world.targetDir;
    assert.match(await readFile(join(target, review), "utf8"), new RegExp(digest));
  }
});

test("pick_batch over MCP: a candidate changed while the form is open makes the confirmation stale (plan_changed) and writes nothing", async () => {
  const first = await stagedRun();
  const second = await stagedRun();
  useAttended();
  const { client } = await connect(freeScript, async () => {
    const run = JSON.parse(await readFile(join(second.runDir, "run.json"), "utf8")) as Doc;
    await appendFile(join(second.runDir, run["candidates"][0].file), "changed");
    return { action: "accept", content: { approve: true } };
  });
  const doc = await call(client, "pick_batch", {
    entries: [
      { run: first.runDir, candidate: "c1", target: first.world.targetDir },
      { run: second.runDir, candidate: "c1", target: second.world.targetDir },
    ],
  });
  assert.equal(doc["exitCode"], 2, JSON.stringify(doc["error"]));
  assert.equal(doc["error"].code, "plan_changed");
  assert.equal(existsSync(join(first.world.targetDir, "assets")), false, "nothing was written");
});

test("pick_batch over MCP: two entries that write one file name the entry and write nothing", async () => {
  const first = await stagedRun();
  const second = await stagedRun();
  useAttended();
  const { client, forms } = await connect(freeScript, acceptAll());
  const doc = await call(client, "pick_batch", {
    entries: [
      { run: first.runDir, candidate: "c1", target: first.world.targetDir },
      { run: second.runDir, candidate: "c1", target: first.world.targetDir },
    ],
  });
  assert.deepEqual(forms, []);
  assert.equal(doc["exitCode"], 2, JSON.stringify(doc["error"]));
  assert.equal(doc["entry"].entry, 2);
  assert.match(doc["error"].message, /^entry 2 \(.*\): it writes .*, which entry 1 .*alone/);
  assert.equal(existsSync(join(first.world.targetDir, "assets")), false, "nothing was written");
});

test("library adopt over MCP: the pick form is one plain question, and accepting it adopts the hand edit", async () => {
  const staging = await stageWorld();
  const { world } = staging;
  const runs = join(world.targetDir, ".assetgrove", "runs");
  const { client: stager } = await connect(freeScript);
  const staged = await call(stager, "stage", { ...staging.args, runs });
  assert.equal(staged["exitCode"], 0, JSON.stringify(staged["error"]));
  useAttended();
  const { client, forms } = await connect(freeScript, (form): ElicitResult => {
    const schema = (
      form as {
        requestedSchema: { properties: Record<string, { oneOf?: Array<{ const: string }> }> };
      }
    ).requestedSchema.properties;
    return schema["candidate"]
      ? { action: "accept", content: { candidate: schema["candidate"].oneOf![0]!.const } }
      : { action: "accept", content: { approve: true } };
  });
  const picked = await call(client, "pick", {
    run: staged["runDir"] as string,
    candidate: "c1",
    target: world.targetDir,
  });
  assert.equal(picked["exitCode"], 0, JSON.stringify(picked["error"]));

  // A person swaps the colours of two opaque pixels: the palette and the bounds stay.
  const media = join(world.targetDir, "assets/source/fern/shelter.png");
  const original = join(world.dir, "original.png");
  await writeFile(original, await readFile(media));
  const raster = decodeImage(new Uint8Array(await readFile(media)));
  const rgb = (p: number) => [...raster.data.subarray(p, p + 3)].join();
  const opaque = [...Array(raster.width * raster.height).keys()]
    .map((n) => n * 4)
    .filter((p) => raster.data[p + 3] === 255);
  const a = opaque[0]!;
  const b = opaque.find((p) => rgb(p) !== rgb(a))!;
  const colour = raster.data.slice(a, a + 3);
  raster.data.copyWithin(a, b, b + 3);
  raster.data.set(colour, b);
  await writeFile(media, encodePng(raster));

  forms.length = 0;
  const doc = await call(client, "library_adopt", {
    address: join(world.targetDir, "assets/source/fern/fern-shelter.md"),
    original,
    target: world.targetDir,
  });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.equal(forms.length, 1);
  assert.ok(forms[0]!.message.split("\n")[0]!.endsWith("?"), forms[0]!.message);
  assert.ok(!forms[0]!.message.includes(doc["confirmation"].digest), forms[0]!.message);
  assert.equal(doc["confirmation"].method, "elicitation");
  assert.equal(doc["version"], 2);
  const saved = await record(doc["confirmation"].digest);
  assert.equal(saved["client"], CLIENT);
});

test("stage over MCP: a 2025-era client that fails the form request gets that failure as the call's error, with nothing pending or recorded", async () => {
  useAttended();
  const { args } = await stageWorld();
  const pending = join(stateDir, "pending");
  const before = existsSync(pending) ? (await readdir(pending)).length : 0;
  const { client } = await connect(
    await paidScript(),
    () => {
      throw new Error("form refused by the client");
    },
    "legacy",
  );
  const result = await client.callTool({ name: "stage", arguments: args });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /form refused by the client/);
  assert.equal(existsSync(pending) ? (await readdir(pending)).length : 0, before);
});

test("pick over MCP: a 2025-era client that declares form elicitation and never answers gets exit 8 confirmation_required, form unanswered, once the form wait passes, with the request pending and the lines its form left out listed", async () => {
  const { runDir, world } = await stagedRun();
  useAttended();
  await crowdTerms(runDir);
  const client = new Client(
    { name: CLIENT, version: "0.0.0" },
    { capabilities: { elicitation: { form: {} } } },
  );
  let shown!: () => void;
  const formShown = new Promise<void>((done) => {
    shown = done;
  });
  client.setRequestHandler("elicitation/create", () => {
    shown();
    return new Promise<ElicitResult>(() => {});
  });
  await connectMcp(client, { providerScript: freeScript });
  clients.push(client);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let settled = false;
    const called = client
      .callTool(
        { name: "pick", arguments: { run: runDir, target: world.targetDir } },
        { timeout: 2 * FORM_WAIT_MS },
      )
      .finally(() => {
        settled = true;
      });
    await formShown;
    mock.timers.tick(FORM_WAIT_MS - 1);
    for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
    assert.equal(settled, false);
    mock.timers.tick(1);
    const doc = (await called).structuredContent as Doc;
    assert.equal(doc["exitCode"], 8);
    assert.equal(doc["error"].code, "confirmation_required");
    assert.equal(doc["form"], "unanswered");
    listsTerms(doc);
    const { id, kind, confirmCommand: command } = doc["error"].confirmation;
    assert.equal(kind, "pick");
    assert.equal(command, `${terminalCli} confirm ${id}`);
    assert.ok(existsSync(join(stateDir, "pending", `${id}.json`)));
    assert.ok(!existsSync(join(confirmationsDir, `${id}.json`)));
  } finally {
    mock.timers.reset();
  }
});
