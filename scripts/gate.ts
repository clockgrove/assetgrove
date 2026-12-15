// The 1.0 release gate: `pnpm gate [--json]`. Reads scripts/gate-entries.json and reports one entry
// per gate id on the checked-out commit. Automated entries are checked here, by a command or a
// built-in check; dispatch entries are read from their workflow's latest run on the commit, one
// `gh api` call each; evidence entries are read from the JSON file ASSETGROVE_GATE_EVIDENCE names,
// kept outside the repository so the repository names no game; manual-owner entries are listed with
// the evidence a person owes. GitHub is only read, through `gh api`.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { listPacks } from "./packs.ts";

export type Kind = "automated" | "dispatch" | "evidence" | "manual-owner";
export type Status = "pass" | "fail" | "missing" | "pending" | "owed";

export interface GateEntry {
  id: string;
  kind: Kind;
  title: string;
  command?: string[];
  check?: string;
  workflow?: string;
  /** For a dispatch entry: the name the workflow's run must carry (its `run-name`). */
  runName?: string;
  jobs?: string[];
  /** For `ci-main`: the systems each pack's CI leg must be green on. */
  packSystems?: string[];
  evidence?: string;
}

export interface EntryResult {
  id: string;
  kind: Kind;
  title: string;
  status: Status;
  detail: string;
  evidence?: string;
  run?: string;
}

export interface GateReport {
  ok: boolean;
  commit: string;
  entries: EntryResult[];
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs one argv; injected so tests make no network call and run no suite. */
export type Runner = (argv: string[], cwd: string) => RunResult;

export const KINDS: readonly Kind[] = ["automated", "dispatch", "evidence", "manual-owner"];
export const SKILLS_CLI = "skills@1.8.1";
export const VERSION = "1.0.0";
/** Each pack's peer range on core. */
export const CORE_PEER = "^1.0.0";

/** Core's manifest, its name and the files it ships. */
export const CORE_PACKAGE = {
  dir: ".",
  name: "@clockgrove/assetgrove",
  files: ["dist", "policy", "rig", "skills"],
} as const;

/** Core's skill. */
export const CORE_SKILL = { name: "assetgrove", dir: "skills/assetgrove" } as const;

export interface PackageWanted {
  dir: string;
  name: string;
  /** The files it must ship, sorted. */
  files: readonly string[];
}

/**
 * The release candidate's packages: core, then every pack of the one list (scripts/packs.ts). A
 * pack ships `dist`, and `skills` when it has a skill.
 */
export function releasePackages(root: string): PackageWanted[] {
  return [
    CORE_PACKAGE,
    ...listPacks(root).map((pack) => ({
      dir: pack.dir,
      name: pack.name,
      files: pack.skills.length > 0 ? ["dist", "skills"] : ["dist"],
    })),
  ];
}

/**
 * The skills the gate installs with `npx skills add` from the repository, and where each lives:
 * core's, then each pack's, named by its SKILL.md.
 */
export function gateSkills(root: string): { name: string; dir: string }[] {
  return [CORE_SKILL, ...listPacks(root).flatMap((pack) => pack.skills)];
}

/**
 * The jobs the `ci-main` entry requires: its own `jobs`, then `pack (<short>, <os>)` for every pack
 * of the list on each of its `packSystems`.
 */
export function requiredJobs(root: string, entry: GateEntry): string[] {
  const legs = listPacks(root).flatMap((pack) =>
    (entry.packSystems ?? []).map((os) => `pack (${pack.short}, ${os})`),
  );
  return [...(entry.jobs ?? []), ...legs];
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export const defaultRunner: Runner = (argv, cwd) => {
  const [file, ...args] = argv;
  if (!file) return { status: 1, stdout: "", stderr: "empty command" };
  const out = spawnSync(file, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    // pnpm, npx and gh are .cmd shims on Windows.
    shell: process.platform === "win32",
  });
  return {
    status: out.status,
    stdout: out.stdout ?? "",
    stderr: out.error ? String(out.error.message) : (out.stderr ?? ""),
  };
};

export function readEntries(path = join(ROOT, "scripts/gate-entries.json")): GateEntry[] {
  const data = JSON.parse(readFileSync(path, "utf8")) as { format: string; entries: GateEntry[] };
  if (data.format !== "assetgrove-gate/1")
    throw new Error(`${path}: unknown format ${data.format}`);
  return data.entries;
}

function tail(text: string, lines = 20): string {
  return text.trimEnd().split(/\r?\n/).slice(-lines).join("\n");
}

function slugOf(root: string): string {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    repository?: { url?: string };
  };
  const match = /github\.com[/:]([^/]+\/[^/.]+)/.exec(pkg.repository?.url ?? "");
  if (!match?.[1]) throw new Error("package.json repository.url names no repository");
  return match[1];
}

interface Ctx {
  root: string;
  commit: string;
  run: Runner;
  /** The evidence file, read once when an evidence entry first asks. */
  evidence: () => EvidenceFile | undefined;
}

type Outcome = Pick<EntryResult, "status" | "detail"> & { run?: string };

function ghJson<T>(ctx: Ctx, path: string): T {
  const out = ctx.run(["gh", "api", path], ctx.root);
  if (out.status !== 0) throw new Error(`gh api ${path} failed: ${tail(out.stderr, 3)}`);
  return JSON.parse(out.stdout) as T;
}

interface WorkflowRun {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  display_title?: string;
}

function latestRun(ctx: Ctx, workflow: string, query = ""): WorkflowRun | undefined {
  const slug = slugOf(ctx.root);
  const runs = ghJson<{ workflow_runs?: WorkflowRun[] }>(
    ctx,
    `repos/${slug}/actions/workflows/${workflow}/runs?head_sha=${ctx.commit}&per_page=1${query}`,
  );
  return runs.workflow_runs?.[0];
}

/** A dispatch entry's run: its outcome, once it is the run the entry's `runName` names. */
function dispatchOutcome(run: WorkflowRun | undefined, entry: GateEntry): Outcome {
  const workflow = entry.workflow!;
  if (run && entry.runName && run.display_title !== entry.runName) {
    return {
      status: "fail",
      detail: `the latest ${workflow} run on this commit is "${run.display_title}", not "${entry.runName}"`,
      run: run.html_url,
    };
  }
  return runOutcome(run, workflow);
}

function runOutcome(run: WorkflowRun | undefined, workflow: string): Outcome {
  if (!run) return { status: "missing", detail: `no ${workflow} run on this commit` };
  if (run.status !== "completed") {
    return { status: "pending", detail: `${workflow} run is ${run.status}`, run: run.html_url };
  }
  return run.conclusion === "success"
    ? { status: "pass", detail: `${workflow} run succeeded`, run: run.html_url }
    : { status: "fail", detail: `${workflow} run concluded ${run.conclusion}`, run: run.html_url };
}

function checkPackage(ctx: Ctx): Outcome {
  const faults: string[] = [];
  const wanted = releasePackages(ctx.root);
  for (const want of wanted) {
    const pkg = JSON.parse(readFileSync(join(ctx.root, want.dir, "package.json"), "utf8")) as {
      name?: string;
      version?: string;
      files?: string[];
      peerDependencies?: Record<string, string>;
    };
    const where = `${want.dir}/package.json`;
    if (pkg.name !== want.name) faults.push(`${where}: name is ${pkg.name}`);
    if (pkg.version !== VERSION) faults.push(`${where}: version is ${pkg.version}, not ${VERSION}`);
    const files = JSON.stringify([...(pkg.files ?? [])].sort());
    if (files !== JSON.stringify(want.files)) faults.push(`${where}: files is ${files}`);
    const peer = pkg.peerDependencies?.[CORE_PACKAGE.name];
    if (want.dir !== CORE_PACKAGE.dir && peer !== CORE_PEER)
      faults.push(`${where}: peer on core is ${peer}, not ${CORE_PEER}`);
  }
  return faults.length === 0
    ? {
        status: "pass",
        detail: wanted.map((p) => `${p.name} ${VERSION}, files ${p.files.join(", ")}`).join("; "),
      }
    : { status: "fail", detail: faults.join("; ") };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => name.split("\\").join("/"))
    .sort();
}

function checkSkillInstall(ctx: Ctx): Outcome {
  const target = mkdtempSync(join(tmpdir(), "assetgrove-gate-skill-"));
  try {
    const arrived: string[] = [];
    for (const skill of gateSkills(ctx.root)) {
      const source = join(ctx.root, skill.dir);
      const argv = ["npx", "-y", SKILLS_CLI, "add", ctx.root];
      argv.push("--skill", skill.name, "--agent", "claude-code", "--copy", "-y");
      const out = ctx.run(argv, target);
      if (out.status !== 0) {
        return {
          status: "fail",
          detail: `skills add ${skill.name} exited ${out.status}: ${tail(out.stderr, 5)}`,
        };
      }
      const installed = join(target, ".claude/skills", skill.name);
      const missing = filesUnder(source).filter((name) => {
        try {
          return !readFileSync(join(installed, name)).equals(readFileSync(join(source, name)));
        } catch {
          return true;
        }
      });
      if (missing.length > 0) {
        return {
          status: "fail",
          detail: `${skill.name}: missing or changed after install: ${missing.join(", ")}`,
        };
      }
      arrived.push(
        `${skill.name}: ${filesUnder(source).length} files intact in ${relative(target, installed)}`,
      );
    }
    return { status: "pass", detail: arrived.join("; ") };
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
}

function checkCiMain(ctx: Ctx, entry: GateEntry): Outcome {
  const workflow = entry.workflow ?? "ci.yml";
  // A push to main runs no tests: the merge queue ran a change's Linux legs on this same commit.
  const run = latestRun(ctx, workflow, "&event=merge_group");
  const outcome = runOutcome(run, `${workflow} merge-queue run`);
  if (!run || outcome.status !== "pass") return { ...outcome, status: "fail" };
  const { jobs } = ghJson<{ jobs: { name: string; conclusion: string | null }[] }>(
    ctx,
    `repos/${slugOf(ctx.root)}/actions/runs/${run.id}/jobs?per_page=100`,
  );
  const required = requiredJobs(ctx.root, entry);
  const failed = required.filter(
    (name) => jobs.find((job) => job.name === name)?.conclusion !== "success",
  );
  return failed.length === 0
    ? { ...outcome, detail: `jobs succeeded: ${required.join(", ")}` }
    : { status: "fail", detail: `jobs not green: ${failed.join(", ")}`, run: run.html_url };
}

/** The environment variable naming the evidence file, kept outside the repository. */
export const EVIDENCE_ENV = "ASSETGROVE_GATE_EVIDENCE";
export const EVIDENCE_FORMAT = "assetgrove-gate-evidence/1";
/** Where the data-dependent 1.0 bars are recorded, as a fenced JSON block with `dataBars`. */
export const BARS_FILE = "docs/decisions.md";

const Sha = z.string().regex(/^[0-9a-f]{40}$/, "a 40-character commit sha");
const PickRecord = z.strictObject({
  run: z.string().min(1),
  method: z.enum(["headless", "tty", "terminal", "elicitation"]),
});

export const SAMPLE_ITEMS = [
  "static-prop",
  "character",
  "sprite-strip",
  "tile-set",
  "sound",
] as const;
export const SAMPLE_ENGINES = ["godot", "threejs"] as const;
const LoadResult = z.enum(["loaded", "failed"]);

/** One evidence record: commit shas, run ids, sample load results, measures and picks' methods, no more. */
export const EvidenceRecord = z.strictObject({
  commits: z.array(Sha).min(1),
  runs: z.array(z.string().min(1)).optional(),
  samples: z
    .partialRecord(z.enum(SAMPLE_ITEMS), z.partialRecord(z.enum(SAMPLE_ENGINES), LoadResult))
    .optional(),
  measures: z.array(z.strictObject({ bar: z.string().min(1), value: z.number() })).optional(),
  confirmations: z
    .strictObject({ local: PickRecord.optional(), remote: PickRecord.optional() })
    .optional(),
});
export type EvidenceRecord = z.infer<typeof EvidenceRecord>;

export const EvidenceFile = z.strictObject({
  format: z.literal(EVIDENCE_FORMAT),
  entries: z.record(z.string(), EvidenceRecord),
});
export type EvidenceFile = z.infer<typeof EvidenceFile>;

/** The file's records, `undefined` when no path is set or no file is there; throws when invalid. */
export function readEvidence(path: string | undefined): EvidenceFile | undefined {
  if (!path) return undefined;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const parsed = EvidenceFile.safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new Error(`${EVIDENCE_ENV} file is invalid: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** docs/decisions.md's data bars, flattened to dotted names (`qa.minPrecision`). */
export function dataBars(root: string): Map<string, number> {
  const text = readFileSync(join(root, BARS_FILE), "utf8");
  for (const [, block = ""] of text.matchAll(/```json\r?\n([\s\S]*?)```/g)) {
    const data = JSON.parse(block) as { dataBars?: Record<string, Record<string, number>> };
    if (!data.dataBars) continue;
    return new Map(
      Object.entries(data.dataBars).flatMap(([group, bars]) =>
        Object.entries(bars).map(([name, value]): [string, number] => [`${group}.${name}`, value]),
      ),
    );
  }
  throw new Error(`${BARS_FILE} has no JSON block with dataBars`);
}

/** A `min*` bar is met at or above its value, a `max*` bar at or below it. */
function meets(bar: string, bound: number, value: number): boolean {
  return /\.max/.test(bar) ? value <= bound : value >= bound;
}

type EvidenceCheck = (record: EvidenceRecord, ctx: Ctx) => Outcome;

const EVIDENCE_CHECKS: Record<string, EvidenceCheck> = {
  "sample-set": (record) => {
    const faults = record.runs?.length ? [] : ["the record has no run ids"];
    for (const item of SAMPLE_ITEMS)
      for (const engine of SAMPLE_ENGINES) {
        const result = record.samples?.[item]?.[engine];
        if (!result) faults.push(`no ${engine} load result for ${item}`);
        else if (result === "failed") faults.push(`${item} failed to load in ${engine}`);
      }
    return faults.length === 0
      ? {
          status: "pass",
          detail: `${SAMPLE_ITEMS.length} items loaded in ${SAMPLE_ENGINES.join(" and ")} from ${record.runs?.length} runs`,
        }
      : { status: "fail", detail: faults.join("; ") };
  },
  measures: (record, ctx) => {
    const bars = dataBars(ctx.root);
    const faults: string[] = [];
    const recorded = new Set<string>();
    for (const { bar, value } of record.measures ?? []) {
      const bound = bars.get(bar);
      recorded.add(bar);
      if (bound === undefined) faults.push(`${bar} is not a bar in ${BARS_FILE}`);
      else if (!meets(bar, bound, value)) faults.push(`${bar} ${value} misses its bar ${bound}`);
    }
    const unrecorded = [...bars.keys()].filter((bar) => !recorded.has(bar));
    if (unrecorded.length > 0) faults.push(`no measure recorded for ${unrecorded.join(", ")}`);
    return faults.length === 0
      ? { status: "pass", detail: `${bars.size} bars met` }
      : { status: "fail", detail: faults.join("; ") };
  },
  confirmations: (record) => {
    const faults = (["local", "remote"] as const).flatMap((where) => {
      const pick = record.confirmations?.[where];
      if (!pick) return [`no ${where} pick recorded`];
      return pick.method === "headless" ? [`the ${where} pick was confirmed headless`] : [];
    });
    return faults.length === 0
      ? {
          status: "pass",
          detail: `local pick ${record.confirmations?.local?.method}, remote pick ${record.confirmations?.remote?.method}`,
        }
      : { status: "fail", detail: faults.join("; ") };
  },
};

function checkEvidence(ctx: Ctx, entry: GateEntry): Outcome {
  const check = EVIDENCE_CHECKS[entry.id];
  if (!check) return { status: "fail", detail: `no evidence check for ${entry.id}` };
  const file = ctx.evidence();
  const record = file?.entries[entry.id];
  if (!record) {
    return {
      status: "owed",
      detail: file
        ? `the evidence file has no ${entry.id} record`
        : `no evidence file at ${EVIDENCE_ENV}`,
    };
  }
  const outcome = check(record, ctx);
  return { ...outcome, detail: `${outcome.detail} (commits ${record.commits.join(", ")})` };
}

const CHECKS: Record<string, (ctx: Ctx, entry: GateEntry) => Outcome> = {
  package: checkPackage,
  "skill-install": checkSkillInstall,
  "ci-main": checkCiMain,
};

function evaluate(ctx: Ctx, entry: GateEntry): Outcome {
  switch (entry.kind) {
    case "manual-owner":
      return { status: "owed", detail: "a person supplies the evidence" };
    case "dispatch":
      if (!entry.workflow) return { status: "fail", detail: "entry names no workflow" };
      return dispatchOutcome(latestRun(ctx, entry.workflow), entry);
    case "evidence":
      return checkEvidence(ctx, entry);
    case "automated": {
      if (entry.command) {
        const out = ctx.run(entry.command, ctx.root);
        return out.status === 0
          ? { status: "pass", detail: `${entry.command.join(" ")} exited 0` }
          : {
              status: "fail",
              detail: `${entry.command.join(" ")} exited ${out.status}\n${tail(out.stderr || out.stdout)}`,
            };
      }
      const check = entry.check ? CHECKS[entry.check] : undefined;
      if (!check) return { status: "fail", detail: `unknown check ${entry.check}` };
      return check(ctx, entry);
    }
    default:
      return { status: "fail", detail: `unknown kind ${String(entry.kind)}` };
  }
}

/** Built-in checks that read GitHub for the commit rather than the working tree. */
const COMMIT_CHECKS = new Set(["ci-main"]);

/** True when the entry runs against the working tree, so a dirty tree is not the commit. */
function readsTree(entry: GateEntry): boolean {
  return entry.kind === "automated" && !(entry.check && COMMIT_CHECKS.has(entry.check));
}

/** `git status --porcelain` lines: tracked changes and untracked files; empty when clean. */
function treeChanges(run: Runner, root: string): string[] {
  const out = run(["git", "status", "--porcelain"], root);
  if (out.status !== 0) return [`git status failed: ${tail(out.stderr, 3)}`];
  return out.stdout.split(/\r?\n/).filter((line) => line.trim() !== "");
}

export function runGate(options: {
  entries?: GateEntry[];
  root?: string;
  run?: Runner;
  commit?: string;
  /** The evidence file's path; defaults to ASSETGROVE_GATE_EVIDENCE. */
  evidence?: string;
  /** Require a clean working tree for entries run against it; defaults to true when `commit` is not given. */
  requireClean?: boolean;
}): GateReport {
  const root = options.root ?? ROOT;
  const run = options.run ?? defaultRunner;
  const commit = options.commit ?? run(["git", "rev-parse", "HEAD"], root).stdout.trim();
  let evidence: { file: EvidenceFile | undefined } | undefined;
  const ctx: Ctx = {
    root,
    commit,
    run,
    evidence: () =>
      (evidence ??= { file: readEvidence(options.evidence ?? process.env[EVIDENCE_ENV]) }).file,
  };
  const changes =
    (options.requireClean ?? options.commit === undefined) ? treeChanges(run, root) : [];
  const entries = (options.entries ?? readEntries()).map((entry): EntryResult => {
    let outcome: Outcome;
    try {
      outcome = evaluate(ctx, entry);
    } catch (error) {
      outcome = { status: "fail", detail: error instanceof Error ? error.message : String(error) };
    }
    if (changes.length > 0 && readsTree(entry)) {
      outcome = {
        status: "fail",
        detail: `ran on a working tree that differs from ${commit} (${changes.length} uncommitted changes: ${changes.slice(0, 5).join("; ")}); commit or stash them and run the gate again\n${outcome.status}: ${outcome.detail}`,
      };
    }
    return {
      id: entry.id,
      kind: entry.kind,
      title: entry.title,
      ...outcome,
      ...(entry.evidence ? { evidence: entry.evidence } : {}),
    };
  });
  const ok = entries.every((entry) => entry.kind === "manual-owner" || entry.status === "pass");
  return { ok, commit, entries };
}

if (import.meta.main) {
  const report = runGate({});
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const entry of report.entries) {
      process.stdout.write(
        `${entry.status.padEnd(7)} ${entry.kind.padEnd(12)} ${entry.id}: ${entry.title}\n`,
      );
      if (entry.status !== "pass") {
        process.stdout.write(`        ${entry.detail.split("\n").join("\n        ")}\n`);
        if (entry.evidence) process.stdout.write(`        owes: ${entry.evidence}\n`);
      }
    }
    process.stdout.write(`${report.ok ? "ok" : "not ok"} ${report.commit}\n`);
  }
  process.exitCode = report.ok ? 0 : 1;
}
