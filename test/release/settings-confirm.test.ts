/**
 * settings change (design section 7): one confirmation by a person writes caps, every provider's
 * limit and hold acknowledgements into the settings file and nothing else. Over MCP with the official client
 * the form shows the proposed values and an accept writes them (method elicitation); headless
 * settings exit 8 and write nothing; without elicitation the request is saved as pending and
 * `confirm <id>` at a terminal writes it (method terminal).
 */
import "../fixtures/env.ts";
import {
  settingsPath,
  stateDir,
  useAttended,
  useHeadless,
  writeSettings,
  approve,
  approveProfile,
} from "../fixtures/env.ts";
import { terminalCli } from "../../src/confirm/command.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { commands } from "../../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { digestOf } from "../../src/confirm/index.ts";
import { REFUSED_VARIABLES } from "../../src/env.ts";
import { loadSettings } from "../../src/settings.ts";
import { applySettingsChange } from "../../src/settings-write.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Form = ElicitRequest["params"];
type Answer = (form: Form) => Promise<ElicitResult> | ElicitResult;

const root = fileURLToPath(new URL("../..", import.meta.url));
const freeScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
const CLIENT = "assetgrove-settings-test";
const GATEWAY = "vercel-ai-gateway";
const TRIPO = "tripo";

const temporary: string[] = [];
const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

const read = (): string => readFileSync(settingsPath, "utf8");
const readDoc = (): Doc => JSON.parse(read()) as Doc;

async function paidScript(): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-settings-confirm-")));
  temporary.push(dir);
  const script = join(dir, "paid.mjs");
  await writeFile(
    script,
    `import base from ${JSON.stringify(pathToFileURL(freeScript).href)};\nexport default { ...base, paid: true };\n`,
  );
  approve(script);
  return script;
}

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
 * The official client over stdio; with `answer` it declares form elicitation and answers with it.
 * With `manual` it declares forms and hands each back to the caller, who sends the answer itself.
 */
async function connect(
  answer?: Answer,
  manual = false,
): Promise<{ client: Client; forms: Form[] }> {
  const forms: Form[] = [];
  const client = new Client(
    { name: CLIENT, version: "0.0.0" },
    {
      ...((answer || manual) && { capabilities: { elicitation: { form: {} } } }),
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      ...(manual && { inputRequired: { autoFulfill: false } }),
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
      args: ["src/cli.ts", "mcp", "--provider-script", freeScript],
      cwd: root,
      env: childEnv(),
      stderr: "pipe",
    }),
  );
  clients.push(client);
  return { client, forms };
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Doc> {
  const result = await client.callTool({ name, arguments: args });
  return result.structuredContent as Doc;
}

const properties = (form: Form): Record<string, Doc> =>
  (form as unknown as { requestedSchema: { properties: Record<string, Doc> } }).requestedSchema
    .properties;

/** Accepts a form unchanged: every field submitted at its default. */
const acceptUnchanged: Answer = (form) => ({
  action: "accept",
  content: Object.fromEntries(Object.entries(properties(form)).map(([k, v]) => [k, v["default"]])),
});

interface Result {
  code: number | null;
  stdout: string;
}

/** The CLI in a child process with no TTY. */
function cli(args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["src/cli.ts", ...args],
      { cwd: root, env: childEnv(), maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) =>
        resolve({ code: error ? ((error.code as unknown as number | null) ?? null) : 0, stdout }),
    );
    child.stdin?.end();
  });
}

function port(answer: boolean): ConfirmPort {
  return { method: "tty", confirm: async () => answer };
}

async function inProcess(argv: string[], prompt?: ConfirmPort) {
  const [name, ...rest] = argv;
  const command =
    commands.find((c) => c.name === `${name} ${rest[0]}`) ?? commands.find((c) => c.name === name);
  assert.ok(command, name);
  const { args } = parseCommandLine(command, rest.slice(command.name.split(" ").length - 1));
  return runCommand(command, args, {
    settings: loadSettings(),
    log: () => {},
    ...(prompt && { prompt }),
  });
}

let rounds = 0;

/** A paid stage through the CLI with the given script. */
async function paidStage(script: string): Promise<Result> {
  const world = await syntheticWorld();
  temporary.push(world.dir);
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  return cli([
    "stage",
    ...["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir],
    ...["--candidates", "1", "--round", String(++rounds), "--json", "--provider-script", script],
  ]);
}

const errorCode = (r: Result): string | undefined => (JSON.parse(r.stdout) as Doc)["error"]?.code;

test("one accepted form writes the cap, two providers' new limits and their confirmedBy entries, and no other byte changes", async () => {
  useAttended();
  const before = read();
  const { client, forms } = await connect(acceptUnchanged);
  // Given out of order: the form lists the limits by provider id, tripo then the gateway.
  const doc = await call(client, "settings_change", {
    runUsd: 7,
    limits: [
      { provider: GATEWAY, kind: "prepaid", usd: 20, period: "monthly" },
      { provider: TRIPO, kind: "key-budget", usd: 5 },
    ],
  });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.equal(forms.length, 1);
  const shown = properties(forms[0]!);
  assert.equal(shown["runUsd"]!["default"], 7);
  assert.equal(shown["limit1Kind"]!["default"], "key-budget");
  assert.equal(shown["limit1Usd"]!["default"], 5);
  assert.equal(shown["limit2Kind"]!["default"], "prepaid");
  assert.equal(shown["limit2Usd"]!["default"], 20);
  assert.equal(shown["limit2Period"]!["default"], "monthly");
  assert.equal(shown["limit2AcceptUnlimited"]!["type"], "boolean");
  // Each limit's fields name their provider, and the form's text names each with kind and amount.
  for (const [n, provider, kind, amount] of [
    [1, TRIPO, "key-budget", "$5"],
    [2, GATEWAY, "prepaid", "$20"],
  ] as const) {
    assert.ok(shown[`limit${n}Kind`]!["title"].includes(provider));
    assert.ok(shown[`limit${n}Usd`]!["title"].includes(provider));
    const line = (forms[0] as { message: string }).message
      .split("\n")
      .find((l) => l.includes(`${provider} limit`));
    assert.ok(line?.includes(kind) && line.includes(amount), line);
  }

  const after = readDoc();
  assert.equal(after["caps"].runUsd, 7);
  assert.deepEqual(after["providers"][GATEWAY], {
    limit: { kind: "prepaid", usd: 20, period: "monthly" },
  });
  assert.deepEqual(after["providers"][TRIPO], { limit: { kind: "key-budget", usd: 5 } });
  const confirmed = after["confirmedBy"] as Doc;
  const paths = ["caps.runUsd", `providers.${TRIPO}.limit`, `providers.${GATEWAY}.limit`];
  assert.deepEqual(doc["written"], paths);
  assert.deepEqual(Object.keys(confirmed).sort(), [...paths].sort());
  for (const entry of Object.values(confirmed)) {
    assert.equal(entry.method, "elicitation");
    assert.equal(entry.client, CLIENT);
  }

  delete after["caps"].runUsd;
  if (Object.keys(after["caps"]).length === 0) delete after["caps"];
  delete after["providers"][GATEWAY];
  delete after["providers"][TRIPO];
  delete after["confirmedBy"];
  assert.equal(`${JSON.stringify(after, null, 2)}\n`, before);
});

test("a value the person edits in the form goes to the provider its field names, and a field the form never had is not taken", async () => {
  useAttended();
  const { client } = await connect((form) => ({
    action: "accept",
    content: {
      ...Object.fromEntries(Object.entries(properties(form)).map(([k, v]) => [k, v["default"]])),
      limit1Usd: 9,
      limit2Period: "weekly",
      limit3Kind: "prepaid",
      limit3Usd: 1000,
      dailyUsd: 1000,
    },
  }));
  const doc = await call(client, "settings_change", {
    limits: [
      { provider: GATEWAY, kind: "prepaid", usd: 20 },
      { provider: TRIPO, kind: "key-budget", usd: 5 },
    ],
  });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  const after = readDoc();
  assert.deepEqual(after["providers"][TRIPO], { limit: { kind: "key-budget", usd: 9 } });
  assert.deepEqual(after["providers"][GATEWAY], { limit: { kind: "prepaid", usd: 20 } });
  assert.deepEqual(Object.keys(after["providers"]).sort(), ["scripted", TRIPO, GATEWAY].sort());
  assert.equal(after["caps"], undefined);
  assert.deepEqual(Object.keys(after["confirmedBy"]).sort(), [
    `providers.${TRIPO}.limit`,
    `providers.${GATEWAY}.limit`,
  ]);
});

/** Each `confirmedBy` time in `text` replaced by a fixed one, so a written file compares as text. */
const fixedTimes = (text: string): string => text.replace(/"at": ?"[^"]+"/g, '"at": "T"');

test("a change to a hand-laid file inserts its fields and leaves every other byte as it was", async () => {
  const hand = [
    "{",
    `  "format": "assetgrove-settings/2",`,
    `  "stateDir": ${JSON.stringify(stateDir)},`,
    `  "caps":   { "dailyUsd": 10 },`,
    `  "providers": {`,
    `    "scripted": { "limit": { "kind": "prepaid", "usd": 100 } }`,
    `  },`,
    `  "extensions": ["a", "b"],`,
    `  "reconcile": { "marginUsd": 0.05 }`,
    "}",
    "",
  ].join("\n");
  await writeFile(settingsPath, hand);
  await applySettingsChange(
    loadSettings(),
    {
      caps: { runUsd: 7 },
      limits: [{ provider: GATEWAY, limit: { kind: "prepaid", usd: 20, period: "monthly" } }],
    },
    { method: "terminal" },
  );
  const expected = [
    "{",
    `  "format": "assetgrove-settings/2",`,
    `  "stateDir": ${JSON.stringify(stateDir)},`,
    `  "caps":   { "dailyUsd": 10, "runUsd": 7 },`,
    `  "providers": {`,
    `    "scripted": { "limit": { "kind": "prepaid", "usd": 100 } },`,
    `    "${GATEWAY}": {`,
    `      "limit": {`,
    `        "kind": "prepaid",`,
    `        "usd": 20,`,
    `        "period": "monthly"`,
    `      }`,
    `    }`,
    `  },`,
    `  "extensions": ["a", "b"],`,
    `  "reconcile": { "marginUsd": 0.05 },`,
    `  "confirmedBy": {`,
    `    "caps.runUsd": {`,
    `      "method": "terminal",`,
    `      "at": "T"`,
    `    },`,
    `    "providers.${GATEWAY}.limit": {`,
    `      "method": "terminal",`,
    `      "at": "T"`,
    `    }`,
    `  }`,
    "}",
    "",
  ].join("\n");
  assert.equal(fixedTimes(read()), expected);
});

test("a second change with the settings loaded before the first keeps what the first wrote", async () => {
  useAttended();
  const holds = ["e1e1e1e1e1e1e1e1", "e2e2e2e2e2e2e2e2"];
  await mkdir(stateDir, { recursive: true });
  for (const id of holds) {
    const hold = { id, at: new Date().toISOString(), provider: "scripted", runId: "r" };
    await appendFile(
      join(stateDir, "holds.jsonl"),
      `${JSON.stringify({ ...hold, ledgerUsd: 1, providerUsd: 2, gapUsd: 1 })}\n`,
    );
  }
  const loadedOnce = loadSettings();
  const limit = { provider: GATEWAY, limit: { kind: "prepaid" as const, usd: 20 } };
  await applySettingsChange(
    loadedOnce,
    { acknowledgeHolds: [holds[0]!], limits: [limit] },
    { method: "terminal" },
  );
  // A person adds the key variable by hand between the two changes.
  const doc = readDoc();
  doc["providers"][GATEWAY].keyEnv = "VERCEL_AI_GATEWAY_API_KEY";
  await writeFile(settingsPath, `${JSON.stringify(doc, null, 2)}\n`);
  await applySettingsChange(
    loadedOnce,
    {
      acknowledgeHolds: [holds[1]!],
      limits: [{ ...limit, limit: { kind: "prepaid", usd: 30 } }],
    },
    { method: "terminal" },
  );
  const after = readDoc();
  await rm(join(stateDir, "holds.jsonl"), { force: true });
  assert.deepEqual(after["spend"].acknowledgedHolds, holds);
  assert.deepEqual(after["providers"][GATEWAY], {
    limit: { kind: "prepaid", usd: 30 },
    keyEnv: "VERCEL_AI_GATEWAY_API_KEY",
  });
});

test("the settings_change input schema names no adapter, route, pack-settings or environment property but allowEnvironment, and requires user interaction", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === "settings_change");
  assert.ok(tool);
  const names = Object.keys((tool.inputSchema as { properties: object }).properties);
  assert.ok(names.includes("runUsd"));
  const forbidden = [
    "headless",
    "adapter",
    "baseURL",
    "keyEnv",
    "roles",
    "routes",
    "extensions",
    "extensionSettings",
    "environment",
    "commands",
  ];
  // extensions only proposes packages for a person to confirm, and allowEnvironment only the
  // refused variables a cloud session's proxy sets; pack settings stay hand edits.
  assert.ok(names.includes("allowEnvironment"));
  for (const name of names.filter((n) => n !== "extensions" && n !== "allowEnvironment")) {
    assert.ok(!forbidden.includes(name), name);
    for (const word of forbidden) assert.ok(!name.toLowerCase().includes(word.toLowerCase()), name);
  }
  assert.equal(tool._meta?.["anthropic/requiresUserInteraction"], true);
});

const monthlyBudget = { kind: "key-budget", usd: 20, period: "monthly" };
const unlimitedKey = { provider: "openrouter", kind: "unlimited" };
const unlimitedArgs = ["--limit", "provider=openrouter,kind=unlimited"];

test("skipped unlimited reports the monthly key budget still in force", async () => {
  writeSettings({ providers: { openrouter: { limit: monthlyBudget } } });
  useAttended();
  const before = read();
  const { client } = await connect(acceptUnchanged);
  const doc = await call(client, "settings_change", { limits: [unlimitedKey] });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.equal(read(), before);
  assert.deepEqual(doc["written"], []);
  const [skip] = doc["notWritten"];
  assert.equal(skip.field, "providers.openrouter.limit");
  assert.deepEqual(loadSettings().providers["openrouter"]?.limit, monthlyBudget);
  for (const detail of [`$${monthlyBudget.usd}`, monthlyBudget.kind, monthlyBudget.period])
    assert.ok(skip.reason.includes(detail), skip.reason);
});

test("skipped unlimited human output includes the JSON reason on both confirmation paths", async () => {
  writeSettings({ providers: { openrouter: { limit: monthlyBudget } } });
  useAttended();
  const direct = await inProcess(["settings", "change", ...unlimitedArgs], {
    ...port(true),
    method: "elicitation",
    edit: async () => ({ limit1AcceptUnlimited: false }),
  });
  const pending = await proposed(unlimitedArgs);
  const confirmed = await inProcess(["confirm", pending["id"]], port(true));
  for (const result of [direct, confirmed]) {
    assert.equal(result.exitCode, 0, JSON.stringify(result.error));
    const [skip] = result.fields["notWritten"] as Doc[];
    assert.ok(result.human.includes(skip!["reason"]), result.human);
    assert.ok(result.human.includes("$20"), result.human);
  }
});

test("skipped unlimited preserves the settings file with or without a prior limit", async () => {
  for (const provider of [{}, { limit: monthlyBudget }]) {
    writeSettings({ providers: { openrouter: provider } });
    useAttended();
    const before = read();
    const pending = await proposed(unlimitedArgs);
    const confirmed = await inProcess(["confirm", pending["id"]], port(true));
    assert.equal(confirmed.exitCode, 0, JSON.stringify(confirmed.error));
    assert.equal(read(), before);
  }
});

test("unlimited without acceptUnlimited is not written and a paid call still exits 3 provider_limit_undeclared", async () => {
  writeSettings({ providers: { scripted: {} } });
  useAttended();
  const before = read();
  const { client, forms } = await connect(acceptUnchanged);
  const doc = await call(client, "settings_change", {
    limits: [{ provider: "scripted", kind: "unlimited", acceptUnlimited: false }],
  });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.equal(forms.length, 1);
  assert.equal(properties(forms[0]!)["limit1AcceptUnlimited"]!["default"], false);
  assert.equal(doc["notWritten"].length, 1);
  const [skip] = doc["notWritten"];
  assert.equal(skip.field, "providers.scripted.limit");
  assert.ok(typeof skip.reason === "string" && skip.reason.trim().length > 0);
  assert.equal(read(), before);
  assert.equal("limit" in readDoc()["providers"].scripted, false);

  useHeadless();
  const run = await paidStage(await paidScript());
  assert.equal(run.code, 3, run.stdout);
  assert.equal(errorCode(run), "provider_limit_undeclared");
});

test("headless settings exit 8 and write nothing; attended without elicitation saves a pending request that confirm writes", async () => {
  const headlessBytes = read();
  const refused = await cli(["settings", "change", "--run-usd", "7", "--json"]);
  assert.equal(refused.code, 8, refused.stdout);
  assert.equal(errorCode(refused), "confirmation_required");
  assert.equal(read(), headlessBytes);
  assert.equal(
    existsSync(join(stateDir, "pending")) ? (await readdir(join(stateDir, "pending"))).length : 0,
    0,
  );

  useAttended();
  const attendedBytes = read();
  const asked = await cli(["settings", "change", "--run-usd", "7", "--json"]);
  assert.equal(asked.code, 8, asked.stdout);
  const confirmation = (JSON.parse(asked.stdout) as Doc)["error"].confirmation;
  assert.equal(confirmation.kind, "settings");
  assert.equal(read(), attendedBytes);
  assert.ok(existsSync(join(stateDir, "pending", `${confirmation.id}.json`)));

  const outcome = await inProcess(["confirm", confirmation.id], port(true));
  assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.error));
  const after = readDoc();
  assert.equal(after["caps"].runUsd, 7);
  assert.equal(after["confirmedBy"]["caps.runUsd"].method, "terminal");
});

test("settings_change writes audio.ffmpeg once accepted, and a relative path exits 2 before anything is asked", async () => {
  useAttended();
  const { client, forms } = await connect(acceptUnchanged);
  const bad = await call(client, "settings_change", { ffmpeg: "bin/ffmpeg" });
  assert.equal(bad["exitCode"], 2);
  assert.equal(forms.length, 0);
  const doc = await call(client, "settings_change", { ffmpeg: process.execPath });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.equal(properties(forms[0]!)["ffmpeg"]!["default"], process.execPath);
  assert.equal(readDoc()["audio"].ffmpeg, process.execPath);
  assert.equal(readDoc()["confirmedBy"]["audio.ffmpeg"].method, "elicitation");
});

test("a form accepted for one settings_change call writes nothing for a call with other arguments", async () => {
  useAttended();
  const bytes = read();
  const { client } = await connect(undefined, true);
  const limit = (usd: number) => ({ limits: [{ provider: GATEWAY, kind: "prepaid", usd }] });
  const asked = (await client.callTool(
    { name: "settings_change", arguments: limit(20) },
    { allowInputRequired: true },
  )) as Doc;
  assert.equal(asked["resultType"], "input_required");
  // The person's accept of the $20 form, sent with a call that asks for $2000.
  const replay = {
    name: "settings_change",
    arguments: limit(2000),
    inputResponses: { confirm: { action: "accept", content: {} } },
    requestState: asked["requestState"],
  };
  const result = (await client.callTool(replay, { allowInputRequired: true })) as Doc;
  assert.equal(result["structuredContent"].error.code, "plan_changed");
  assert.equal(read(), bytes);
});

const TWO_LIMITS = [
  ...["--run-usd", "5", "--daily-usd", "20"],
  ...["--limit", `provider=${GATEWAY},kind=key-budget,usd=20,period=monthly`],
  ...["--limit", `provider=${TRIPO},kind=prepaid,usd=10`],
];
const TWO_LIMIT_PATHS = [
  "caps.runUsd",
  "caps.dailyUsd",
  `providers.${TRIPO}.limit`,
  `providers.${GATEWAY}.limit`,
];
const pendingFile = (id: string): string => join(stateDir, "pending", `${id}.json`);

/** `settings change` with no one to ask: the confirmation its exit 8 names. */
async function proposed(argv: string[]): Promise<Doc> {
  const asked = await inProcess(["settings", "change", ...argv]);
  assert.equal(asked.exitCode, 8, JSON.stringify(asked.error));
  assert.equal(asked.error?.code, "confirmation_required");
  return asked.error!.confirmation as Doc;
}

test("one settings change carries the caps and two providers' limits, and one confirm writes them all with a confirmedBy entry each", async () => {
  useAttended();
  const confirmation = await proposed(TWO_LIMITS);
  assert.equal(confirmation["confirmCommand"], `${terminalCli} confirm ${confirmation["id"]}`);
  assert.deepEqual(confirmation["fields"], TWO_LIMIT_PATHS);
  assert.deepEqual(confirmation["change"].caps, { runUsd: 5, dailyUsd: 20 });
  assert.deepEqual(
    confirmation["change"].limits.map((l: Doc) => [l["provider"], l["limit"].usd]),
    [
      [TRIPO, 10],
      [GATEWAY, 20],
    ],
  );
  // The same limits in another order are the same request.
  const reordered = [...TWO_LIMITS.slice(0, 4), ...TWO_LIMITS.slice(6), ...TWO_LIMITS.slice(4, 6)];
  assert.equal((await proposed(reordered))["id"], confirmation["id"]);

  // What the person reads is made from the body the id hashes, never from the saved lines.
  const saved = JSON.parse(readFileSync(pendingFile(confirmation["id"]), "utf8")) as Doc;
  saved["details"][`providers.${TRIPO}.limit`] = "nothing to see";
  await writeFile(pendingFile(confirmation["id"]), JSON.stringify(saved));
  const shown: Doc[] = [];
  const person: ConfirmPort = {
    method: "tty",
    confirm: async (request) => shown.push(request.details) > 0,
  };
  const outcome = await inProcess(["confirm", confirmation["id"]], person);
  assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.error));
  assert.deepEqual(shown, [confirmation["request"]]);
  for (const [provider, kind, amount] of [
    [GATEWAY, "key-budget", "$20"],
    [TRIPO, "prepaid", "$10"],
  ] as const) {
    // The line is named by the provider's field path; its words give the kind and amount.
    const line = String(shown[0]![`providers.${provider}.limit`]);
    assert.ok(
      [kind, amount].every((word) => line.includes(word)),
      line,
    );
  }
  assert.deepEqual(outcome.fields["written"], TWO_LIMIT_PATHS);
  const after = readDoc();
  assert.deepEqual(after["caps"], { runUsd: 5, dailyUsd: 20 });
  assert.deepEqual(after["providers"][GATEWAY], {
    limit: { kind: "key-budget", usd: 20, period: "monthly" },
  });
  assert.deepEqual(after["providers"][TRIPO], { limit: { kind: "prepaid", usd: 10 } });
  assert.deepEqual(Object.keys(after["confirmedBy"]).sort(), [...TWO_LIMIT_PATHS].sort());
  for (const entry of Object.values(after["confirmedBy"] as Doc))
    assert.equal(entry.method, "terminal");

  // The confirmation is spent: the same id confirms nothing a second time.
  const bytes = read();
  const replayed = await inProcess(["confirm", confirmation["id"]], person);
  assert.equal(replayed.exitCode, 2);
  assert.equal(shown.length, 1);
  assert.equal(read(), bytes);
});

test("a pending change edited after it was proposed is refused unasked, and writes nothing", async () => {
  useAttended();
  const { id } = await proposed(TWO_LIMITS);
  const original = readFileSync(pendingFile(id), "utf8");
  const bytes = read();
  const extra = { provider: "anthropic", limit: { kind: "prepaid", usd: 1 } };
  const edits: Record<string, (change: Doc) => void> = {
    "another amount": (change) => void (change["limits"][0].limit.usd = 9999),
    "another kind": (change) => void (change["limits"][0].limit.kind = "unlimited"),
    "another period": (change) => void (change["limits"][1].limit.period = "yearly"),
    "another provider": (change) => void (change["limits"][0].provider = "anthropic"),
    "another cap": (change) => void (change["caps"].dailyUsd = 9999),
    "a limit added": (change) => void change["limits"].push(extra),
    "a limit removed": (change) => void change["limits"].pop(),
    "a cap removed": (change) => void delete change["caps"].runUsd,
    "the limits reordered": (change) => void change["limits"].reverse(),
  };
  let asked = 0;
  const person: ConfirmPort = { method: "tty", confirm: async () => ++asked > 0 };
  const refused = async (pending: Doc, what: string) => {
    await writeFile(pendingFile(id), JSON.stringify(pending));
    const outcome = await inProcess(["confirm", id], person);
    assert.equal(outcome.exitCode, 2, what);
    assert.equal(outcome.error?.code, "invalid_input", what);
  };
  for (const [what, edit] of Object.entries(edits)) {
    const pending = JSON.parse(original) as Doc;
    edit(pending["body"].change);
    await refused(pending, what);
  }
  // An edited body whose id was made again is another request: the id asked for does not open it.
  const other = JSON.parse(original) as Doc;
  edits["another amount"]!(other["body"].change);
  await refused({ ...other, id: digestOf(other["body"]) }, "the id made again");
  assert.equal(asked, 0);
  assert.equal(read(), bytes);
});

test("a confirmed change whose result the settings would refuse writes none of its fields", async () => {
  useAttended();
  // openai-compatible is a core adapter id, so the change is asked; its entry needs a baseURL.
  const { id } = await proposed([
    ...["--run-usd", "5", "--limit", `provider=${TRIPO},kind=prepaid,usd=10`],
    ...["--limit", "provider=openai-compatible,kind=prepaid,usd=10"],
  ]);
  const bytes = read();
  let asked = 0;
  const outcome = await inProcess(["confirm", id], {
    method: "tty",
    confirm: async () => ++asked > 0,
  });
  assert.equal(asked, 1);
  assert.equal(outcome.exitCode, 2, JSON.stringify(outcome.fields));
  assert.equal(read(), bytes);
});

test("a pending change that can no longer be written is refused before the person is asked", async () => {
  writeSettings({ providers: { scripted: {}, studio: { adapter: "scripted" } } });
  useAttended();
  const { id } = await proposed(["--limit", "provider=studio,kind=prepaid,usd=10"]);
  // The provider's entry is gone by the time the person confirms.
  writeSettings({ providers: { scripted: {} } });
  useAttended();
  let asked = 0;
  const outcome = await inProcess(["confirm", id], {
    method: "tty",
    confirm: async () => ++asked > 0,
  });
  assert.equal(outcome.exitCode, 2);
  assert.equal(asked, 0);
});

test("settings change refuses two limits for one provider, a malformed --limit and text or an amount that could mislead the confirmation, before anything is asked", async () => {
  // A provider id a person wrote with an escape sequence in it.
  const escaped = "st\u001b[2Kudio";
  writeSettings({ providers: { scripted: {}, [escaped]: { adapter: "scripted" } } });
  useAttended();
  const bytes = read();
  const pending = async () =>
    existsSync(join(stateDir, "pending")) ? (await readdir(join(stateDir, "pending"))).sort() : [];
  const before = await pending();
  const one = `provider=${TRIPO},kind=prepaid,usd=10`;
  for (const limits of [
    [one, `provider=${TRIPO},kind=prepaid,usd=20`],
    [TRIPO],
    [`${one},usd=20`],
    [`${one},amount=20`],
    [`provider=${TRIPO},kind=prepaid,usd=ten`],
    [`provider=${TRIPO},usd=10`],
    [`${one},period=monthly\u001b[1A\u001b[2K`],
    [`${one},period=monthly kind unlimited`],
    [`${one},period=${"m".repeat(41)}`],
    [`provider=${TRIPO},kind=prepaid,usd=1e21`],
    [`provider=${escaped},kind=prepaid,usd=10`],
  ]) {
    const refused = await inProcess([
      "settings",
      "change",
      ...limits.flatMap((l) => ["--limit", l]),
    ]);
    assert.equal(refused.exitCode, 2, limits.join(" "));
    assert.equal(refused.error?.code, "invalid_input", limits.join(" "));
  }
  assert.deepEqual(await pending(), before);
  assert.equal(read(), bytes);
  // The longest period and the largest amount short of an exponent are asked like any other.
  const asked = await proposed([
    "--limit",
    `provider=${TRIPO},kind=prepaid,usd=1e20,period=${"m".repeat(40)}`,
  ]);
  assert.ok(String(asked["request"][`providers.${TRIPO}.limit`]).includes("$100,000,000,000,"));
});

test("acknowledging a hold through the tool clears spend_hold", async () => {
  const script = await paidScript();
  const hold = {
    id: "0123456789abcdef",
    at: new Date().toISOString(),
    provider: "scripted",
    runId: "earlier-run",
    ledgerUsd: 1,
    providerUsd: 2,
    gapUsd: 1,
  };
  await mkdir(stateDir, { recursive: true });
  await appendFile(join(stateDir, "holds.jsonl"), `${JSON.stringify(hold)}\n`);
  const held = await paidStage(script);
  assert.equal(held.code, 3, held.stdout);
  assert.equal(errorCode(held), "spend_hold");

  useAttended();
  const { client } = await connect(acceptUnchanged);
  const doc = await call(client, "settings_change", { acknowledgeHolds: [hold.id] });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  assert.deepEqual(readDoc()["spend"].acknowledgedHolds, [hold.id]);

  useHeadless();
  const freed = await paidStage(script);
  assert.equal(freed.code, 0, freed.stdout);
});

test("a second change acknowledging blob ids keeps the first's and writes keyGuard.acknowledgedBlobs", async () => {
  useAttended();
  const ids = ["a1".repeat(20), "b2".repeat(20)];
  const settings = loadSettings();
  await applySettingsChange(settings, { acknowledgeBlobs: [ids[0]!] }, { method: "terminal" });
  await applySettingsChange(
    settings,
    { acknowledgeBlobs: [ids[0]!.toUpperCase(), ids[1]!] },
    { method: "terminal" },
  );
  const after = readDoc();
  assert.deepEqual(after["keyGuard"].acknowledgedBlobs, ids);
  assert.equal(after["confirmedBy"]["keyGuard.acknowledgedBlobs"].method, "terminal");
  await assert.rejects(
    applySettingsChange(settings, { acknowledgeBlobs: ["abc"] }, { method: "terminal" }),
    /40 or 64 hex/,
  );
});
