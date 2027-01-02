// suite: must-have:cap-comparisons
import "./fixtures/env.ts";
import { cleared } from "./fixtures/env.ts";
import { approve } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { cli } from "../src/testing/index.ts";
import { Budget, BudgetExceededError } from "../src/budget.ts";
import { CallRefusedError, Caller } from "../src/calls.ts";
import { InputError, ProviderError } from "../src/errors.ts";
import { ScriptedProvider } from "../src/gateway/scripted.ts";
import { defaultRoutes } from "../src/routes.ts";
import { DEFAULT_CAPS } from "../src/settings.ts";
import { SpendLedger, SpendLimitError, markTarget } from "../src/spend.ts";
import { ledgerPath as fixtureLedger, stateDir, writeSettings } from "./fixtures/env.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./fixtures/synthetic.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const passingScript = fileURLToPath(new URL("./fixtures/script.ts", import.meta.url));
const spendModule = pathToFileURL(join(root, "src/spend.ts")).href;

async function ledgerPath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), "assetgrove-spend-test-")), "spend.jsonl");
}

interface Caps {
  workItem?: string;
  dailyUsd?: number;
  workItemUsd?: number;
}

/** The ledger of settings whose stateDir holds `path`, with these caps. */
function ledger(path: string, caps: Caps = {}, now?: () => Date): SpendLedger {
  return SpendLedger.fromSettings(
    {
      stateDir: dirname(path),
      caps: {
        ...DEFAULT_CAPS,
        ...(caps.dailyUsd !== undefined && { dailyUsd: caps.dailyUsd }),
        ...(caps.workItemUsd !== undefined && { workItemUsd: caps.workItemUsd }),
      },
    },
    {
      env: {},
      ...(caps.workItem !== undefined && { workItem: caps.workItem }),
      ...(now && { now }),
    },
  );
}

function limit(l: SpendLedger, name: string) {
  return l.status().limits.find((s) => s.limit === name);
}

test("with default settings, the daily cap applies and no work item means no work-item cap", async () => {
  const l = ledger(await ledgerPath());
  const status = l.status();
  assert.equal(status.workItem, null);
  assert.deepEqual(status.caps, DEFAULT_CAPS);
  assert.deepEqual(status.limits, [
    {
      limit: "daily",
      limitUsd: DEFAULT_CAPS.dailyUsd,
      source: "settings",
      spentUsd: 0,
      remainingUsd: DEFAULT_CAPS.dailyUsd,
    },
  ]);
  const named = ledger(await ledgerPath(), { workItem: "obj-72" });
  assert.deepEqual(limit(named, "work-item"), {
    limit: "work-item",
    workItem: "obj-72",
    limitUsd: DEFAULT_CAPS.workItemUsd,
    source: "settings",
    spentUsd: 0,
    remainingUsd: DEFAULT_CAPS.workItemUsd,
  });
});

test("the work item is --work-item, else ASSETGROVE_WORK_ITEM, and no other variable is read", () => {
  const settings = { stateDir, caps: { ...DEFAULT_CAPS } };
  const item = (env: Record<string, string>, workItem?: string) =>
    SpendLedger.fromSettings(settings, {
      env,
      ...(workItem !== undefined && { workItem }),
    }).status();
  assert.equal(item({ ASSETGROVE_WORK_ITEM: "campaign-a" }).workItem, "campaign-a");
  assert.equal(item({ ASSETGROVE_WORK_ITEM: "campaign-a" }, "obj-1").workItem, "obj-1");
  const ignored = item({
    CI_ISSUE: "72",
    ASSETGROVE_SPEND_LEDGER: "/elsewhere/ledger.jsonl",
    ASSETGROVE_DAILY_LIMIT_USD: "0.01",
    ASSETGROVE_WORK_ITEM_LIMIT_USD: "0.01",
  });
  assert.equal(ignored.workItem, null);
  assert.equal(ignored.ledger, join(stateDir, "spend.jsonl"));
  assert.equal(ignored.limits[0]?.limitUsd, DEFAULT_CAPS.dailyUsd);
});

test("the ledger is <stateDir>/spend.jsonl from the fixture settings; a profile limit below the settings cap lowers it and one above changes nothing", async () => {
  const caps = { runUsd: 4, dailyUsd: 6, workItemUsd: 3 };
  writeSettings({ caps });
  const status = await cliJson(["spend", "status", "--work-item", "w", "--json"]);
  assert.equal(status.ledger, fixtureLedger);
  assert.equal(status.ledger, join(stateDir, "spend.jsonl"));
  assert.deepEqual(status.caps, caps);

  const path = await ledgerPath();
  const base = ledger(path, { workItem: "w", dailyUsd: 6, workItemUsd: 3 });
  const lowered = base.forProfile({ spend: { dailyLimitUsd: 2, workItemLimitUsd: 1 } });
  assert.deepEqual(
    lowered.status().limits.map((s) => [s.limit, s.limitUsd, s.source]),
    [
      ["daily", 2, "profile"],
      ["work-item", 1, "profile"],
    ],
  );
  const above = base.forProfile({ spend: { dailyLimitUsd: 50, workItemLimitUsd: 40 } });
  assert.deepEqual(
    above.status().limits.map((s) => [s.limit, s.limitUsd, s.source]),
    [
      ["daily", 6, "settings"],
      ["work-item", 3, "settings"],
    ],
  );
  assert.throws(
    () => base.forProfile({ spend: { workItemLimitUsd: "5" as unknown as number } }),
    InputError,
  );
});

test("reservations count at their estimate until settled, then at their cost; a refused one is cancelled", async () => {
  const path = await ledgerPath();
  const l = ledger(path, { workItem: "w", workItemUsd: 1 });
  const a = l.reserve(0.6, "the still call", "scripted:still:m");
  assert.equal(limit(l, "work-item")?.spentUsd, 0.6);
  assert.throws(
    () => l.reserve(0.5, "the edit call", "scripted:edit:m"),
    (error: unknown) =>
      error instanceof SpendLimitError &&
      error instanceof BudgetExceededError &&
      error.limit === "work-item" &&
      error.limitUsd === 1 &&
      error.spentUsd === 0.6 &&
      error.requestedUsd === 0.5,
  );
  l.settle(a, 0.2);
  assert.equal(limit(l, "work-item")?.spentUsd, 0.2);
  assert.equal(limit(l, "daily")?.spentUsd, 0.2);
  l.check(0.8, "the run");
  assert.throws(() => l.check(0.81, "the run"), SpendLimitError);
  // Another work item has its own limit but shares the daily one.
  const other = ledger(path, { workItem: "v", dailyUsd: 0.5 });
  assert.equal(limit(other, "work-item")?.spentUsd, 0);
  assert.throws(() => other.check(0.31, "the run"), /\$0\.50 daily limit/);
  // A run that spends nothing is never refused, even past a limit.
  ledger(path, { dailyUsd: 0.1 }).check(0, "a run with no paid calls");

  const lines = (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert.deepEqual(
    lines.map((e) => [e.op, e.route ?? null, e.amountUsd ?? e.costUsd]),
    [
      ["reserve", "scripted:still:m", 0.6],
      ["reserve", "scripted:edit:m", 0.5],
      ["settle", null, 0], // the refused reservation, cancelled
      ["settle", null, 0.2],
    ],
  );
  assert.ok(lines.every((e) => typeof e.at === "string" && typeof e.id === "string"));
});

test("a profile's spend.projectLimitUsd caps its target's ledger total, counts no other target and raises no cap", async () => {
  const path = await ledgerPath();
  const base = ledger(path, { dailyUsd: 3 });
  const a = base.forProfile(markTarget({ spend: { projectLimitUsd: 1 } }, "/p/a/profile.json"));
  const b = base.forProfile(markTarget({}, "/p/b/profile.json"));
  a.reserve(0.6, "the still call", "scripted:still:m");
  b.reserve(1.5, "the still call", "scripted:still:m");
  a.reserve(0.4, "the edit call", "scripted:edit:m"); // exactly at the limit
  const project = { target: "/p/a/profile.json", projectLimitUsd: 1, spentUsd: 1 };
  assert.deepEqual(a.status().project, { ...project, remainingUsd: 0, forecastUsd: 0 });
  assert.equal(b.status().project, null);
  assert.throws(
    () => a.reserve(0.01, "the edit call", "scripted:edit:m"),
    (error: unknown) =>
      error instanceof SpendLimitError &&
      error.limit === "project" &&
      error.message.includes("spend.projectLimitUsd") &&
      isDeepStrictEqual(error.project, { ...project, remainingUsd: 0, forecastUsd: 0.01 }),
  );
  const targets = (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x))
    .filter((e) => e.op === "reserve")
    .map((e) => e.target);
  assert.deepEqual(targets, [project.target, "/p/b/profile.json", project.target, project.target]);

  // A higher project limit raises no settings cap: the daily cap still refuses, naming the lowest
  // limit, with the project's numbers beside it; so does the run's own cap.
  const high = base.forProfile(markTarget({ spend: { projectLimitUsd: 50 } }, "/p/c/profile.json"));
  assert.equal(limit(high, "daily")?.limitUsd, 3);
  assert.throws(
    () => high.check(1, "the run"),
    (error: unknown) =>
      error instanceof SpendLimitError &&
      error.limit === "daily" &&
      error.project?.remainingUsd === 50 &&
      error.project.forecastUsd === 1,
  );
  assert.throws(
    () => new Budget(0.2, high).reserve(0.3, "the call", "scripted:still:m"),
    (error: unknown) =>
      error instanceof BudgetExceededError &&
      !(error instanceof SpendLimitError) &&
      error.project?.projectLimitUsd === 50,
  );
  // A limit with no profile file to name its target is refused, never left unapplied.
  assert.throws(() => base.forProfile({ spend: { projectLimitUsd: 1 } }), InputError);
});

test("the daily limit counts the last 24 hours; the work-item limit counts all time", async () => {
  const path = await ledgerPath();
  const t0 = Date.parse("2026-11-10T08:00:00Z");
  const caps = { workItem: "w", workItemUsd: 20 };
  const then = ledger(path, caps, () => new Date(t0));
  then.settle(then.reserve(4, "a call", "r"), 4);
  const later = ledger(path, caps, () => new Date(t0 + 25 * 60 * 60 * 1000));
  assert.equal(limit(later, "daily")?.spentUsd, 0);
  assert.equal(limit(later, "work-item")?.spentUsd, 4);
});

test("a reservation a killed call left unsettled is never reused: the retry reserves again, dated now, against today's limits", async () => {
  const path = await ledgerPath();
  const t0 = Date.parse("2026-11-10T08:00:00Z");
  const meta = { provider: "scripted", runId: "r-0123456789abcdef", callKey: "a".repeat(64) };
  const then = ledger(path, { dailyUsd: 1 }, () => new Date(t0));
  // The first attempt reserved and was killed before it settled: possibly billed, so it keeps
  // its estimate, and a retry in the same process or another runs directory pays for its own.
  const first = then.reserve(0.6, "the still call", "scripted:still:m", meta);
  assert.equal(limit(then, "daily")?.spentUsd, 0.6);
  assert.throws(
    () => then.reserve(0.6, "the still call", "scripted:still:m", meta),
    SpendLimitError,
  );
  const elsewhere = ledger(path, { dailyUsd: 2 }, () => new Date(t0));
  const second = elsewhere.reserve(0.6, "the still call", "scripted:still:m", meta);
  assert.notEqual(second, first, "an identical request in another runs directory reserves its own");
  assert.equal(limit(elsewhere, "daily")?.spentUsd, 1.2);

  // A day later the old reservations are outside the window; the retry's is in it, at today's date,
  // and is refused when today's limit has no room for it.
  const now = t0 + 25 * 60 * 60 * 1000;
  const today = ledger(path, { dailyUsd: 1 }, () => new Date(now));
  const retry = today.reserve(0.6, "the still call", "scripted:still:m", meta);
  assert.ok(retry !== first && retry !== second);
  assert.equal(limit(today, "daily")?.spentUsd, 0.6);
  assert.throws(
    () => today.reserve(0.6, "the still call", "scripted:still:m", meta),
    SpendLimitError,
  );
  today.settle(retry, 0.5);
  assert.equal(limit(today, "daily")?.spentUsd, 0.5);
  const entries = (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  const retried = entries.find((e) => e.op === "reserve" && e.id === retry);
  assert.equal(retried.at, new Date(now).toISOString());
  // The killed attempts stay at their estimates: every reservation is counted.
  assert.equal(entries.filter((e) => e.op === "reserve" && e.callKey === meta.callKey).length, 5);
});

for (const daily of [false, true]) {
  test(`concurrent runs never reserve past the ${daily ? "daily" : "work-item"} limit: exactly as many as fit succeed`, async () => {
    const path = await ledgerPath();
    const caps = {
      ...DEFAULT_CAPS,
      ...(daily ? { dailyUsd: 3 } : { workItemUsd: 3 }),
    };
    const settings = { stateDir: dirname(path), caps };
    const code = `import { SpendLedger } from ${JSON.stringify(spendModule)};
const l = SpendLedger.fromSettings(${JSON.stringify(settings)}, { ${daily ? "" : 'workItem: "w"'} });
try { l.reserve(1, "a call", "r"); console.log("ok"); }
catch (e) { if (e.name !== "SpendLimitError") throw e; console.log("refused"); }`;
    const results = await Promise.all(
      Array.from(
        { length: 8 },
        () =>
          new Promise<string>((resolve, reject) =>
            execFile(
              process.execPath,
              ["--input-type=module", "-e", code],
              { env: process.env },
              (error, stdout, stderr) =>
                error ? reject(new Error(stderr)) : resolve(stdout.trim()),
            ),
          ),
      ),
    );
    assert.equal(results.filter((r) => r === "ok").length, 3);
    assert.equal(results.filter((r) => r === "refused").length, 5);
    const l = ledger(path, daily ? {} : { workItem: "w" });
    assert.equal(limit(l, daily ? "daily" : "work-item")?.spentUsd, 3);
  });
}

test("long-lived ledgers on one file interleave reservations without booking past the daily cap", async () => {
  const path = await ledgerPath();
  let now = Date.parse("2026-01-01T00:00:00Z");
  const clock = () => new Date(now);
  const a = ledger(path, { dailyUsd: 3, workItem: "w" }, clock);
  const b = ledger(path, { dailyUsd: 3, workItem: "w" }, clock);
  const first = a.reserve(1, "call", "r");
  b.reserve(1, "call", "r");
  a.settle(first, 0.5);
  b.reserve(1, "call", "r");
  a.reserve(0.5, "call", "r");
  assert.throws(() => b.reserve(1, "call", "r"), SpendLimitError);
  assert.throws(() => a.reserve(0.6, "call", "r"), SpendLimitError);
  assert.equal(limit(b, "daily")?.spentUsd, 3);
  // After 24 hours the reservations leave the daily sum, not the work item's.
  now += 24 * 60 * 60 * 1000 + 1;
  assert.equal(limit(a, "daily")?.spentUsd, 0);
  assert.equal(limit(a, "work-item")?.spentUsd, 3);
  now -= 60 * 60 * 1000; // The clock moving back brings them back.
  assert.equal(limit(b, "daily")?.spentUsd, 3);
});

test("a settle above its estimate, appended after a reservation but read in its batch, still counts against it", async () => {
  const path = await ledgerPath();
  const a = ledger(path, { dailyUsd: 3 });
  const first = a.reserve(1, "call", "r");
  let calls = 0;
  // b's second clock read falls between its append and its read: a settles above its estimate there.
  const b = ledger(path, { dailyUsd: 3 }, () => {
    if (++calls === 2) a.settle(first, 3);
    return new Date();
  });
  assert.throws(() => b.reserve(1, "call", "r"), SpendLimitError);
  assert.equal(limit(a, "daily")?.spentUsd, 3);
});

test("a reservation reads only the lines appended since the last read, and a replaced file resets", async () => {
  const path = await ledgerPath();
  const l = ledger(path, { dailyUsd: 10 });
  l.reserve(1, "call", "r");
  const text = await readFile(path, "utf8");
  // Same-length garbage over the line already read: only a re-read would notice.
  await writeFile(path, `${"x".repeat(text.length - 1)}\n`);
  l.reserve(2, "call", "r");
  assert.equal(limit(l, "daily")?.spentUsd, 3);
  await writeFile(path, "");
  assert.equal(limit(l, "daily")?.spentUsd, 0);
  l.reserve(4, "call", "r");
  assert.equal(limit(l, "daily")?.spentUsd, 4);
});

function countingProvider(counts: { image: number }, paid: boolean) {
  return new ScriptedProvider(
    {
      ...(paid && { paid: true }),
      image: () => {
        counts.image++;
        return { images: [{ mediaType: "image/png", bytes: new Uint8Array([1]) }], costUsd: 0.1 };
      },
      vision: () => {
        throw new Error("down");
      },
    },
    { providerId: "paid-test", limit: { kind: "prepaid", usd: 100 } },
  );
}

test("a photo leaves only on an operation declared to carry photos: any other call is refused before it reserves", () =>
  cleared(async () => {
    const l = ledger(await ledgerPath());
    const counts = { image: 0 };
    const call = new Caller({
      provider: countingProvider(counts, true),
      providerName: "paid-test",
      budget: new Budget(5, l),
      routes: defaultRoutes,
    });
    // A bible may name a reference's role `photo`: only a file given as --photo is one.
    const named = {
      role: "photo",
      path: "photo 1",
      mediaType: "image/png",
      bytes: new Uint8Array([1]),
      sha256: "0",
    };
    const photo = { ...named, photo: true as const };
    await assert.rejects(call.image("still", "a fox", [photo]), CallRefusedError);
    assert.deepEqual([counts.image, limit(l, "daily")?.spentUsd], [0, 0]);
    await call.image("still", "a fox", [named]);
    assert.equal(counts.image, 1);
  }));

test("every paid Caller call reserves in the budget's ledger with its route and settles at its cost", () =>
  cleared(async () => {
    const path = await ledgerPath();
    const l = ledger(path, { dailyUsd: 0.2 });
    const counts = { image: 0 };
    const call = new Caller({
      provider: countingProvider(counts, true),
      providerName: "paid-test",
      budget: new Budget(5, l),
      routes: defaultRoutes,
    });
    await call.image("still", "a fox", []);
    assert.equal(limit(l, "daily")?.spentUsd, 0.1);
    // A failed call is charged its estimate, as the run's budget charges it.
    await assert.rejects(call.vision("vision", "check", []), ProviderError);
    assert.equal(limit(l, "daily")?.spentUsd, 0.1 + defaultRoutes["vision"]!.estimatedCostUsd);
    // The still route's $0.13 estimate no longer fits the $0.20 daily limit: refused, not called.
    await assert.rejects(call.image("still", "a fox", []), SpendLimitError);
    assert.equal(counts.image, 1);
    const routes = (await readFile(path, "utf8"))
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x))
      .filter((e) => e.op === "reserve")
      .map((e) => e.route);
    assert.deepEqual(routes, [
      `paid-test:still:${defaultRoutes["still"]!.model}`,
      `paid-test:vision:${defaultRoutes["vision"]!.model}`,
      `paid-test:still:${defaultRoutes["still"]!.model}`,
    ]);
    // The answered call's settlement records the provider's request ID; the failed call has none,
    // and the refused one is cancelled at 0.
    assert.deepEqual(
      l.entries().map((e) => [e.provider, e.costUsd, e.requestId ?? null]),
      [
        ["paid-test", 0.1, "scripted-image-0"],
        ["paid-test", defaultRoutes["vision"]!.estimatedCostUsd, null],
        ["paid-test", 0, null],
      ],
    );
  }));

test("free Caller calls never reach the ledger, whatever the provider is named; the run's cap still applies", async () => {
  const path = await ledgerPath();
  const l = ledger(path, { dailyUsd: 0 });
  const counts = { image: 0 };
  const budget = new Budget(0.45, l);
  const call = new Caller({
    provider: countingProvider(counts, false),
    providerName: "vercel-ai-gateway",
    budget,
    routes: defaultRoutes,
  });
  await call.image("still", "a fox", []);
  await call.image("still", "a fox", []);
  assert.equal(counts.image, 2);
  assert.equal(existsSync(path), false);
  // $0.20 spent and $0.20 held: the still call's $0.10 forecast no longer fits the $0.45 cap.
  budget.reserve(0.2);
  await assert.rejects(call.image("still", "a fox", []), BudgetExceededError);
  assert.equal(counts.image, 2);
});

/** Settings with their own new stateDir, so the test starts from an empty ledger; returns its path. */
async function freshLedger(settings: Record<string, unknown> = {}): Promise<string> {
  const path = await ledgerPath();
  writeSettings({ stateDir: dirname(path), ...settings });
  return path;
}

/** Runs the CLI with the fixture's settings and returns its JSON document. */
async function cliJson(args: string[]): Promise<Record<string, unknown>> {
  const r = await cli(args);
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout) as Record<string, unknown>;
}

/**
 * A synthetic world and a passing provider script that counts every call it answers. `paid`
 * makes the scripted adapter bill it as paid, standing in for a real provider; the fixture
 * settings declare its limit.
 */
/** One shelter run: its forecast (six edits at their estimates and a QA call), what it spends, and a limit that holds one run but not two. */
const RUN_USD = 6 * defaultRoutes["edit"]!.estimatedCostUsd + defaultRoutes.vision.estimatedCostUsd;
const SPENT_USD = 0.588474 + defaultRoutes.vision.estimatedCostUsd;
const WORK_ITEM_USD = 1.2;

async function stageWorld(paid: boolean) {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  // Keep the six billed frame prompts on the character path.
  await writeStyleBible(bible, world.bible, (b) => {
    b.subjects!["fern"]!.kind = "character";
  });
  await writeFile(profile, JSON.stringify(world.profile));
  const calls = join(world.dir, "calls.txt");
  const script = join(world.dir, "counting-script.mjs");
  await writeFile(
    script,
    `import { appendFileSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
const count = (kind) => appendFileSync(${JSON.stringify(calls)}, kind + "\\n");
export default {
  ${paid ? "paid: true," : ""}
  image: (r, i) => (count("image"), base.image(r, i)),
  vision: (r, i) => (count("vision"), base.vision(r, i)),
  decide: base.decide,
};`,
  );
  approve(script);
  // One shelter candidate: six edits on the default edit route and one QA call.
  const args = [
    "stage",
    ...["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir],
    ...["--candidates", "1", "--work-item", "obj-72", "--provider-script", script, "--json"],
  ];
  const callCount = async () => (await readFile(calls, "utf8")).trim().split("\n").length;
  return { world, args, callCount };
}

test("two paid runs whose combined forecast crosses the work-item limit: the second is refused before any call", async () => {
  const { world, args, callCount } = await stageWorld(true);
  const path = await freshLedger({ caps: { workItemUsd: WORK_ITEM_USD } });
  const first = await cli(args);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(await callCount(), 7);
  const ledgerAfterFirst = await readFile(path, "utf8");
  assert.match(ledgerAfterFirst, /"route":"scripted:edit:/);

  // The dry run shows what is left under each limit, and that the run would not fit.
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 3);
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.withinLimits, false);
  assert.equal(plan.plan.withinCap, true);
  assert.equal(plan.spend.counted, true);
  const [daily, item] = plan.spend.limits;
  assert.equal(daily.limit, "daily");
  assert.equal(daily.source, "settings");
  assert.ok(Math.abs(daily.remainingUsd - (DEFAULT_CAPS.dailyUsd - SPENT_USD)) < 1e-9);
  assert.equal(item.limit, "work-item");
  assert.equal(item.workItem, "obj-72");
  assert.equal(item.source, "settings");
  assert.ok(Math.abs(item.spentUsd - SPENT_USD) < 1e-9);
  assert.ok(Math.abs(item.remainingUsd - (WORK_ITEM_USD - SPENT_USD)) < 1e-9);

  // Repeating the same request returns its finished run: no call, no ledger entry.
  const repeat = await cli(args);
  assert.equal(repeat.code, 0, repeat.stderr);
  assert.equal(JSON.parse(repeat.stdout).reused, true);
  assert.equal(await callCount(), 7);
  assert.equal(await readFile(path, "utf8"), ledgerAfterFirst);

  // A new round is a new run, and it does not fit.
  const second = await cli([...args, "--round", "2"]);
  assert.equal(second.code, 3);
  const refused = JSON.parse(second.stdout);
  assert.equal(refused.error.code, "cap_refused");
  assert.equal(refused.error.limit.name, "work-item");
  assert.equal(refused.error.limit.workItem, "obj-72");
  assert.equal(refused.error.limit.limitUsd, WORK_ITEM_USD);
  assert.ok(Math.abs(refused.error.limit.spentUsd - SPENT_USD) < 1e-9);
  // The whole forecast, the prompt policy's model check and the candidate's cutout decision
  // ($0.001 each) included.
  assert.ok(Math.abs(refused.error.limit.requestedUsd - (RUN_USD + 0.002)) < 1e-9);
  // Refused before any call: the script answered nothing more, the ledger is unchanged and the
  // second run's directory journaled no call.
  assert.equal(await callCount(), 7);
  assert.equal(await readFile(path, "utf8"), ledgerAfterFirst);
  const runDirs = await readdir(world.runsDir);
  assert.equal(runDirs.length, 2);
  for (const dir of runDirs)
    if (dir !== JSON.parse(repeat.stdout).runId)
      assert.equal((await readdir(join(world.runsDir, dir))).includes("calls"), false);

  // Another work item still has room under the daily limit.
  const other = await cli(args.map((a) => (a === "obj-72" ? "obj-73" : a)));
  assert.equal(other.code, 0, other.stderr);
});

test("a paid run past the profile's spend.projectLimitUsd exits 3, and spend status shows the project's total", async () => {
  const { world, args, callCount } = await stageWorld(true);
  const profile = join(world.dir, "profile.json");
  await writeFile(
    profile,
    JSON.stringify({ ...world.profile, spend: { projectLimitUsd: WORK_ITEM_USD } }),
  );
  const target = realpathSync(profile);
  const path = await freshLedger();
  const first = await cli(args);
  assert.equal(first.code, 0, first.stderr);
  const reserves = (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x))
    .filter((e) => e.op === "reserve");
  assert.ok(reserves.length > 0 && reserves.every((e) => e.target === target));

  const status = await cliJson(["spend", "status", "--profile", profile, "--json"]);
  const project = status.project as Record<string, number>;
  assert.equal(status.target, target);
  assert.equal(project.projectLimitUsd, WORK_ITEM_USD);
  assert.ok(Math.abs(project.spentUsd! - SPENT_USD) < 1e-9);
  assert.ok(Math.abs(project.remainingUsd! - (WORK_ITEM_USD - SPENT_USD)) < 1e-9);
  assert.equal(project.forecastUsd, 0);
  assert.equal((await cliJson(["spend", "status", "--json"])).project, null);

  const calls = await callCount();
  const second = await cli([...args, "--round", "2"]);
  assert.equal(second.code, 3);
  const { error } = JSON.parse(second.stdout);
  assert.equal(error.code, "cap_refused");
  assert.match(error.message, /spend\.projectLimitUsd/);
  assert.equal(error.limit.name, "project");
  assert.equal(error.project.target, target);
  assert.equal(error.project.projectLimitUsd, WORK_ITEM_USD);
  assert.ok(Math.abs(error.project.spentUsd - SPENT_USD) < 1e-9);
  assert.ok(Math.abs(error.project.remainingUsd - (WORK_ITEM_USD - SPENT_USD)) < 1e-9);
  assert.ok(Math.abs(error.project.forecastUsd - (RUN_USD + 0.002)) < 1e-9);
  assert.equal(await callCount(), calls);
});

test("vary spends under the target its source run.json keeps", async () => {
  const { world, args } = await stageWorld(true);
  const still = {
    kind: "still",
    assetId: "fern",
    animationFamily: "idle",
    fields: { description: "an icon" },
  };
  await writeFile(args[args.indexOf("--spec") + 1]!, JSON.stringify(still));
  const target = realpathSync(join(world.dir, "profile.json"));
  const path = await freshLedger();
  const staged = await cli(args);
  assert.equal(staged.code, 0, staged.stderr);
  const stagedReserves = (await readFile(path, "utf8")).match(/"op":"reserve"/g)?.length ?? 0;
  const script = args[args.indexOf("--provider-script") + 1]!;
  const vary = ["vary", "--run", JSON.parse(staged.stdout).runDir, "--candidate", "c1"];
  const varied = await cli([...vary, "--count", "1", "--provider-script", script, "--json"]);
  assert.equal(varied.code, 0, varied.stdout + varied.stderr);
  const reserves = (await readFile(path, "utf8")).match(/"op":"reserve"[^\n]*/g) ?? [];
  assert.ok(reserves.length > stagedReserves);
  assert.ok(reserves.every((e) => e.includes(`"target":${JSON.stringify(target)}`)));
});

test("vary is refused by the project limit its target's file sets after the run was staged", async () => {
  const { world, args } = await stageWorld(true);
  const still = {
    kind: "still",
    assetId: "fern",
    animationFamily: "idle",
    fields: { description: "an icon" },
  };
  await writeFile(args[args.indexOf("--spec") + 1]!, JSON.stringify(still));
  const file = join(world.dir, "profile.json");
  const target = realpathSync(file);
  await freshLedger();
  const staged = await cli(args);
  assert.equal(staged.code, 0, staged.stderr);
  const profile = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...profile, spend: { projectLimitUsd: 0.01 } }));
  const script = args[args.indexOf("--provider-script") + 1]!;
  const vary = ["vary", "--run", JSON.parse(staged.stdout).runDir, "--candidate", "c1"];
  const varied = await cli([...vary, "--count", "1", "--provider-script", script, "--json"]);
  assert.equal(varied.code, 3, varied.stdout + varied.stderr);
  const error = JSON.parse(varied.stdout).error;
  assert.match(error.message, /spend\.projectLimitUsd/);
  assert.equal(error.project.target, target);
  assert.equal(error.project.projectLimitUsd, 0.01);
});

test("free scripted runs over the caps are not refused and write nothing to the ledger", async () => {
  const { world, args, callCount } = await stageWorld(false);
  const path = await freshLedger({ caps: { dailyUsd: 0.1, workItemUsd: 0.1 } });
  // Each run's forecast alone is over both limits.
  for (let run = 1; run <= 2; run++) {
    // Each round is its own request, so its own run directory.
    const r = await cli([...args, "--round", String(run)]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(await callCount(), 7 * run);
  }
  assert.equal((await readdir(world.runsDir)).length, 2);
  assert.equal(existsSync(path), false);

  // The dry run still prints the limits, marked not counted, and is never refused by them.
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.spend.counted, false);
  assert.deepEqual(
    plan.spend.limits.map((l: { limit: string; limitUsd: number }) => [l.limit, l.limitUsd]),
    [
      ["daily", 0.1],
      ["work-item", 0.1],
    ],
  );
  const human = await cli([...args.filter((a) => a !== "--json"), "--dry-run"]);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /free provider: not counted/);

  // The run's own cap still refuses a scripted run.
  const capped = await cli([...args, "--cap", "0.1"]);
  assert.equal(capped.code, 3);
  assert.equal(JSON.parse(capped.stdout).error.limit, undefined);
  assert.equal(existsSync(path), false);
});

test("--cap above caps.runUsd exits 3 cap_refused with no ledger entry", async () => {
  const { world, args, callCount } = await stageWorld(true);
  const path = await freshLedger({ caps: { runUsd: 1 } });
  const r = await cli([...args, "--cap", "2"]);
  assert.equal(r.code, 3, r.stderr);
  const document = JSON.parse(r.stdout);
  assert.equal(document.error.code, "cap_refused");
  assert.match(document.error.message, /caps\.runUsd/);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(join(world.dir, "calls.txt")), false);
  void callCount;
  // At or under the settings' cap, the run goes ahead.
  const fits = await cli([...args, "--cap", "1"]);
  assert.equal(fits.code, 0, fits.stderr);
  assert.ok(existsSync(path));
});
