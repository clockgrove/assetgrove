import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  gateSkills,
  KINDS,
  readEntries,
  requiredJobs,
  runGate,
  SAMPLE_ITEMS,
  type GateEntry,
  type Runner,
} from "../scripts/gate.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const COMMIT = "0".repeat(40);

const dataIds = (
  JSON.parse(readFileSync(join(root, "scripts/gate-entries.json"), "utf8")) as {
    entries: { id: string }[];
  }
).entries.map((entry) => entry.id);

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

/** Answers every command as passing and every API read with a successful run; nothing runs. */
const passing: Runner = (argv) => {
  const path = argv[0] === "gh" ? (argv[2] ?? "") : "";
  if (path.includes("/jobs")) {
    const names = readEntries().flatMap((entry) => requiredJobs(root, entry));
    return {
      status: 0,
      stdout: JSON.stringify({ jobs: names.map((name) => ({ name, conclusion: "success" })) }),
      stderr: "",
    };
  }
  if (path.includes("/runs")) {
    const named = readEntries().find((e) => e.runName && path.includes(`/${e.workflow}/`));
    const run = {
      ...{ id: 1, status: "completed", conclusion: "success", html_url: "https://e.test/1" },
      display_title: named?.runName ?? "a run",
    };
    return { status: 0, stdout: JSON.stringify({ workflow_runs: [run] }), stderr: "" };
  }
  return { status: 0, stdout: "", stderr: "" };
};

test("the gate holds exactly the 1.0 entries, each with its kind", () => {
  const report = runGate({ run: passing, commit: COMMIT, evidence: "" });
  const byKind = (kind: string) =>
    report.entries.filter((entry) => entry.kind === kind).map((entry) => entry.id);
  assert.deepEqual(
    report.entries.map((entry) => entry.id),
    dataIds,
  );
  assert.deepEqual(byKind("automated"), [
    "check",
    "test",
    "skill-install",
    "core-without-search",
    "package",
    "ci-main",
  ]);
  assert.deepEqual(byKind("dispatch"), [
    "release-suite",
    "quick-start",
    "real-checks",
    "search-bars",
    "release-verify",
  ]);
  assert.deepEqual(byKind("evidence"), ["sample-set", "measures", "confirmations"]);
  assert.deepEqual(byKind("manual-owner"), ["publish"]);
  for (const entry of report.entries) assert.ok(KINDS.includes(entry.kind), entry.id);
  assert.ok(!/0\.2\.0|invitations|host-confirmations/.test(JSON.stringify(readEntries())));
  for (const entry of readEntries().filter((e) => e.kind !== "automated"))
    assert.ok(entry.evidence && entry.evidence.length > 20, `${entry.id} names its evidence`);
  assert.equal(report.commit, COMMIT);
});

test("each dispatch entry reads GitHub with one gh call, the workflow's latest run on the commit", () => {
  const calls: string[][] = [];
  const counting: Runner = (argv, cwd) => {
    if (argv[0] === "gh") calls.push(argv);
    return passing(argv, cwd);
  };
  for (const entry of readEntries().filter((e) => e.kind === "dispatch")) {
    calls.length = 0;
    const report = runGate({ entries: [entry], run: counting, commit: COMMIT });
    assert.equal(report.entries[0]!.status, "pass", entry.id);
    assert.equal(calls.length, 1, `${entry.id} makes one gh call`);
    assert.match(
      calls[0]![2]!,
      new RegExp(`/workflows/${entry.workflow}/runs\\?head_sha=${COMMIT}`),
    );
  }
});

const sampleResults = () =>
  Object.fromEntries(
    SAMPLE_ITEMS.map((item) => [item, { godot: "loaded", threejs: "loaded" }]),
  ) as Record<string, Record<string, string>>;

test("one test runs the gate on a fixture evidence file: one entry met, one missed and one owed", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-gate-evidence-")));
  temporary.push(dir);
  const path = join(dir, "evidence.json");
  const commits = ["a".repeat(40)];
  writeFileSync(
    path,
    JSON.stringify({
      format: "assetgrove-gate-evidence/1",
      entries: {
        "sample-set": { commits, runs: ["run-1"], samples: sampleResults() },
        measures: {
          commits,
          runs: ["run-2"],
          measures: [
            { bar: "qa.minPrecision", value: 0.72 },
            { bar: "setConsistency.maxStdDev", value: 0.14 },
          ],
        },
      },
    }),
  );
  const entries = readEntries().filter((e) => e.kind === "evidence");
  const report = runGate({ entries, run: passing, commit: COMMIT, evidence: path });
  assert.deepEqual(
    report.entries.map((e) => [e.id, e.status]),
    [
      ["sample-set", "pass"],
      ["measures", "fail"],
      ["confirmations", "owed"],
    ],
  );
  assert.match(report.entries[1]!.detail, /setConsistency\.maxStdDev 0\.14 misses its bar 0\.1/);
  assert.equal(report.ok, false);

  writeFileSync(
    path,
    JSON.stringify({
      format: "assetgrove-gate-evidence/1",
      entries: { measures: { commits, game: "x" } },
    }),
  );
  const invalid = runGate({ entries, run: passing, commit: COMMIT, evidence: path });
  assert.ok(invalid.entries.every((e) => e.status === "fail" && /invalid/.test(e.detail)));
  const none = runGate({ entries, run: passing, commit: COMMIT, evidence: join(dir, "none.json") });
  assert.ok(none.entries.every((e) => e.status === "owed"));
});

test("the manual-owner entry is owed and does not fail the gate", () => {
  const entries = readEntries().filter((e) => e.kind === "manual-owner" || e.kind === "dispatch");
  const report = runGate({ run: passing, commit: COMMIT, entries });
  assert.equal(report.entries.find((e) => e.id === "publish")!.status, "owed");
  assert.equal(report.ok, true);
});

const entry = (id: string, command: string[]): GateEntry => ({
  id,
  kind: "automated",
  title: id,
  command,
});

test("an automated entry whose command fails makes ok false", () => {
  const entries = [
    entry("passes", ["node", "-e", "process.exit(0)"]),
    entry("fails", ["node", "-e", "process.exit(3)"]),
  ];
  const report = runGate({ entries, commit: COMMIT });
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.entries.map((e) => [e.id, e.status]),
    [
      ["passes", "pass"],
      ["fails", "fail"],
    ],
  );
  assert.match(report.entries[1]!.detail, /exited 3/);
});

test("search-bars fails when the latest search-bench.yml run is not a bench-step run", () => {
  const entry = readEntries().find((e) => e.id === "search-bars")!;
  const run = { id: 3, status: "completed", conclusion: "success", html_url: "u" };
  const answering =
    (title: string): Runner =>
    () => ({
      status: 0,
      stdout: JSON.stringify({ workflow_runs: [{ ...run, display_title: title }] }),
      stderr: "",
    });
  const status = (title: string) =>
    runGate({ entries: [entry], run: answering(title), commit: COMMIT }).entries[0]!;
  assert.equal(status("Search bench: bench").status, "pass");
  assert.equal(status("Search bench: card-texts").status, "fail");
  assert.match(status("Search bench: card-texts").detail, /not "Search bench: bench"/);
});

test("a dispatch entry with no run on the commit, or one still running, makes ok false", () => {
  const dispatch: GateEntry = { id: "d", kind: "dispatch", title: "d", workflow: "w.yml" };
  const answering =
    (body: object): Runner =>
    () => ({ status: 0, stdout: JSON.stringify(body), stderr: "" });
  const missing = runGate({
    entries: [dispatch],
    run: answering({ workflow_runs: [] }),
    commit: COMMIT,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.entries[0]!.status, "missing");
  const running = answering({
    workflow_runs: [{ id: 2, status: "in_progress", conclusion: null, html_url: "u" }],
  });
  assert.equal(
    runGate({ entries: [dispatch], run: running, commit: COMMIT }).entries[0]!.status,
    "pending",
  );
  const unreadable: Runner = () => ({ status: 1, stdout: "", stderr: "no token" });
  const report = runGate({ entries: [dispatch], run: unreadable, commit: COMMIT });
  assert.equal(report.entries[0]!.status, "fail");
});

test("the CI entry reads the merge-queue run on the commit and fails when a Linux leg is not green", () => {
  const ci = readEntries().find((e) => e.check === "ci-main")!;
  assert.ok(requiredJobs(root, ci).includes("pack (assetgrove-search, ubuntu-26.04)"));
  assert.ok(!requiredJobs(root, ci).some((job) => /macos|windows/.test(job)));
  const paths: string[] = [];
  const shardRed: Runner = (argv) => {
    const out = passing(argv, root);
    paths.push(argv[2] ?? "");
    if (!(argv[2] ?? "").includes("/jobs")) return out;
    const { jobs } = JSON.parse(out.stdout) as { jobs: { name: string; conclusion: string }[] };
    for (const job of jobs) if (job.name.endsWith("2/4)")) job.conclusion = "failure";
    return { ...out, stdout: JSON.stringify({ jobs }) };
  };
  const report = runGate({ entries: [ci], run: shardRed, commit: COMMIT });
  assert.equal(report.ok, false);
  assert.match(report.entries[0]!.detail, /test \(ubuntu-26\.04, 2\/4\)/);
  assert.ok(paths.some((p) => p.includes(`head_sha=${COMMIT}`) && p.includes("event=merge_group")));
});

test("the package entry passes only when every manifest is at 1.0.0 with the peer ^1.0.0", () => {
  const pkg = readEntries().find((e) => e.check === "package")!;
  const tree = twoPackTree();
  const at = runGate({ entries: [pkg], root: tree, run: passing, commit: COMMIT });
  assert.equal(at.entries[0]!.status, "pass", at.entries[0]!.detail);
  const manifest = join(tree, "packages", "fixture-tiles", "package.json");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8").replace('"version":"1.0.0"', '"version":"0.3.0"'),
  );
  const below = runGate({ entries: [pkg], root: tree, run: passing, commit: COMMIT });
  assert.equal(below.entries[0]!.status, "fail");
  assert.match(below.entries[0]!.detail, /fixture-tiles\/package\.json: version is 0\.3\.0/);
});

test("an uncommitted change fails every entry run against the working tree, not the commit's CI entry", () => {
  const dirty: Runner = (argv, cwd) =>
    argv[0] === "git" && argv[1] === "status"
      ? { status: 0, stdout: " M src/cli.ts\n?? scratch.txt\n", stderr: "" }
      : passing(argv, cwd);
  const entries = readEntries().filter(
    (e) => e.kind === "dispatch" || e.command || e.check === "ci-main",
  );
  const report = runGate({ entries, run: dirty, commit: COMMIT, requireClean: true });
  assert.equal(report.ok, false);
  for (const e of report.entries) {
    const tree = e.kind === "automated" && e.id !== "ci-main";
    assert.equal(e.status === "fail", tree, `${e.id}: ${e.status}`);
    if (tree) assert.match(e.detail, /differs from 0{40}.*2 uncommitted/);
  }
  assert.equal(runGate({ entries, run: passing, commit: COMMIT, requireClean: true }).ok, true);
});

test("the skills step installs assetgrove and every pack's skill from the repository into a temporary folder", () => {
  const skills = readEntries().find((e) => e.check === "skill-install")!;
  const calls: { argv: string[]; cwd: string }[] = [];
  const sources = Object.fromEntries(
    gateSkills(root).map((skill) => [skill.name, join(root, skill.dir)]),
  );
  // Stands in for `npx skills add`: copies the named skill where Claude Code's skills live.
  const installing =
    (only?: string): Runner =>
    (argv, cwd) => {
      calls.push({ argv, cwd });
      const name = argv[argv.indexOf("--skill") + 1]!;
      if (name !== only && only !== undefined) return { status: 0, stdout: "", stderr: "" };
      cpSync(sources[name]!, join(cwd, ".claude/skills", name), { recursive: true });
      return { status: 0, stdout: "", stderr: "" };
    };
  const report = runGate({ entries: [skills], run: installing(), commit: COMMIT });
  assert.equal(report.entries[0]!.status, "pass", report.entries[0]!.detail);
  assert.deepEqual(
    calls.map((c) => c.argv.slice(0, 5).concat(c.argv[c.argv.indexOf("--skill") + 1]!)),
    [
      ["npx", "-y", "skills@1.8.1", "add", root, "assetgrove"],
      ["npx", "-y", "skills@1.8.1", "add", root, "assetgrove-godot"],
      ["npx", "-y", "skills@1.8.1", "add", root, "assetgrove-icons"],
      ["npx", "-y", "skills@1.8.1", "add", root, "assetgrove-search"],
      ["npx", "-y", "skills@1.8.1", "add", root, "assetgrove-tiles"],
    ],
  );
  for (const call of calls) assert.equal(call.cwd, calls[0]!.cwd);
  assert.ok(!calls[0]!.cwd.startsWith(root), "installs into a temporary folder");

  const half = runGate({ entries: [skills], run: installing("assetgrove"), commit: COMMIT });
  assert.equal(half.entries[0]!.status, "fail");
  // The first pack skill not installed is named.
  assert.match(half.entries[0]!.detail, /assetgrove-godot: missing or changed after install/);
});

/** A repository with core's skill and two packs, each with its own skill, at the release version. */
function twoPackTree(): string {
  const tree = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-gate-packs-")));
  temporary.push(tree);
  cpSync(join(root, "skills/assetgrove"), join(tree, "skills/assetgrove"), { recursive: true });
  writeFileSync(
    join(tree, "package.json"),
    JSON.stringify({
      name: "@clockgrove/assetgrove",
      version: "1.0.0",
      files: ["skills", "dist", "policy", "rig"],
    }),
  );
  for (const [dir, skill] of [
    ["fixture-tiles", "fixture-tiles-skill"],
    ["fixture-voice", "fixture-voice-skill"],
  ] as const) {
    mkdirSync(join(tree, "packages", dir, "skills", skill), { recursive: true });
    writeFileSync(
      join(tree, "packages", dir, "package.json"),
      JSON.stringify({
        name: `@clockgrove/${dir}`,
        version: "1.0.0",
        files: ["dist", "skills"],
        peerDependencies: { "@clockgrove/assetgrove": "^1.0.0" },
        assetgrove: { api: 3, entry: "./dist/extension.js" },
      }),
    );
    writeFileSync(
      join(tree, "packages", dir, "skills", skill, "SKILL.md"),
      `---\nname: ${skill}\ndescription: Load for the ${dir} fixture pack.\n---\n# ${skill}\n`,
    );
  }
  return tree;
}

test("a second pack's skill is in the gate's list, read from its package, with no gate edit", () => {
  const tree = twoPackTree();
  assert.deepEqual(gateSkills(tree), [
    { name: "assetgrove", dir: "skills/assetgrove" },
    { name: "fixture-tiles-skill", dir: "packages/fixture-tiles/skills/fixture-tiles-skill" },
    { name: "fixture-voice-skill", dir: "packages/fixture-voice/skills/fixture-voice-skill" },
  ]);

  const installed: string[] = [];
  const installing: Runner = (argv, cwd) => {
    if (argv[0] !== "npx") return { status: 0, stdout: "", stderr: "" };
    const name = argv[argv.indexOf("--skill") + 1]!;
    installed.push(name);
    const source = gateSkills(tree).find((skill) => skill.name === name)!;
    cpSync(join(tree, source.dir), join(cwd, ".claude/skills", name), { recursive: true });
    return { status: 0, stdout: "", stderr: "" };
  };
  const entries = readEntries().filter((e) => e.check === "skill-install" || e.check === "package");
  const report = runGate({ entries, root: tree, run: installing, commit: COMMIT });
  for (const entry of report.entries) assert.equal(entry.status, "pass", entry.detail);
  assert.deepEqual(installed, ["assetgrove", "fixture-tiles-skill", "fixture-voice-skill"]);
  assert.match(
    report.entries.find((e) => e.id === "package")!.detail,
    /@clockgrove\/fixture-voice 1.0.0/,
  );

  const ci = readEntries().find((e) => e.check === "ci-main")!;
  const legs = requiredJobs(tree, ci).filter((job) => job.startsWith("pack ("));
  assert.deepEqual(legs, [
    "pack (fixture-tiles, ubuntu-26.04)",
    "pack (fixture-voice, ubuntu-26.04)",
  ]);
});

test("the sample-set entry passes a complete record and names each missing or failed load", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-gate-samples-")));
  temporary.push(dir);
  const path = join(dir, "evidence.json");
  const entries = readEntries().filter((e) => e.id === "sample-set");
  const gate = (samples: unknown) => {
    const record = { commits: ["a".repeat(40)], runs: ["run-1"], samples };
    const body = { format: "assetgrove-gate-evidence/1", entries: { "sample-set": record } };
    writeFileSync(path, JSON.stringify(body));
    return runGate({ entries, run: passing, commit: COMMIT, evidence: path }).entries[0]!;
  };
  assert.equal(gate(sampleResults()).status, "pass");
  const broken = sampleResults();
  delete broken.sound!.threejs;
  broken["tile-set"]!.godot = "failed";
  const failed = gate(broken);
  assert.equal(failed.status, "fail");
  assert.match(failed.detail, /no threejs load result for sound/);
  assert.match(failed.detail, /tile-set failed to load in godot/);
});
