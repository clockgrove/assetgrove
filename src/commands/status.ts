/**
 * `status`: where the project stands, read from the repository and Assetgrove's records, so a new
 * session can pick up where the last one stopped. Free: no provider call, no ledger entry, no write.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, parse, relative } from "node:path";
import { loadBible } from "../bible.ts";
import type { IdentityLock } from "../bible.ts";
import { EXIT } from "../errors.ts";
import { BIBLE_PATH } from "../init.ts";
import { parseReview } from "../library/review.ts";
import { readRun } from "../loop.ts";
import { previewFields, runPreviews } from "../previews.ts";
import { realPathOf } from "../real-path.ts";
import type { SharedText } from "../request.ts";
import { RUN_RECORD_FILE } from "../runs/dir.ts";
import type { CommandRunRecord } from "../runs/dir.ts";
import { loadAssets, openProject, projectDir } from "../tree/project.ts";
import { runIds } from "../tree/read.ts";
import { isTurnaroundRun, readTurnaround, TURNAROUND_FILE } from "../turnaround.ts";
import type { Reason } from "../types.ts";
import { missingConfig } from "./context.ts";
import { annotationText } from "./review.ts";
import { summary } from "./runs.ts";
import { spendStanding } from "./spend.ts";
import { defineCommand } from "./types.ts";

interface StatusArgs {
  target?: string;
}

/** A record status could not read: reported, never read as an empty run. */
interface Problem {
  file: string;
  message: string;
}

interface Rejection {
  candidate: string;
  rejectedBy: "qa" | "review";
  failed: { check: string; reason: string }[];
  annotations?: string[];
}

interface RunInfo {
  runId: string;
  runDir: string;
  command: string | null;
  status: string;
  exitCode: number | null;
  target?: string;
  createdAt: string;
  kind: string | null;
  subject: string | null;
  /** What the run makes beyond its kind and subject: a fix must make the same. */
  assetId: string | null;
  family: string | null;
  spec: Record<string, unknown>;
  staged: string[];
  picked: string | null;
  rejected: Rejection[];
}

/** Where a picked turnaround came from, from the typed `run` and `candidate` of its view provenance. */
interface PickedFrom {
  runId: string;
  candidate: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function leaves(value: unknown, prefix: string, out: Map<string, string>): void {
  if (isObject(value) || Array.isArray(value)) {
    for (const [key, child] of Object.entries(value))
      leaves(child, prefix === "" ? key : `${prefix}.${key}`, out);
    return;
  }
  out.set(prefix, JSON.stringify(value) ?? "undefined");
}

/** The dotted spec paths whose values differ between two specs. */
function changedPaths(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  leaves(before, "", a);
  leaves(after, "", b);
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
}

const isText = (v: unknown): v is string => typeof v === "string";
const isReasons = (v: unknown): v is Reason[] =>
  Array.isArray(v) && v.every((r) => isObject(r) && isText(r["check"]));

/** What a record lacks that status reads from it; undefined when it has it all. */
function turnaroundFault(record: unknown): string | undefined {
  if (!isObject(record)) return "is not an object";
  if (!isText(record["subject"])) return "names no subject";
  if (!isText(record["createdAt"])) return "has no createdAt";
  const photos = record["photos"];
  if (!Array.isArray(photos) || !photos.every((p) => isObject(p) && isText(p["sha256"])))
    return "has no photos with a sha256";
  const candidates = record["candidates"];
  if (
    !Array.isArray(candidates) ||
    !candidates.every(
      (c) =>
        isObject(c) &&
        isText(c["id"]) &&
        typeof c["passed"] === "boolean" &&
        isReasons(c["reasons"]),
    )
  )
    return "has no candidates with an id, passed and reasons";
  const picked = record["picked"];
  const bible = record["bible"];
  if (
    picked != null &&
    !(isObject(picked) && isText(picked["candidateId"]) && isObject(bible) && isText(bible["path"]))
  )
    return "has a pick with no candidateId or bible path";
  return undefined;
}

/** A staged run's record (spec and candidates) or the runner's record of another command. */
function runFault(record: unknown): "command" | "staged" | string {
  if (!isObject(record)) return "is not an object";
  if (record["spec"] === undefined && isText(record["command"])) return "command";
  const spec = record["spec"];
  if (!isObject(spec) || !isText(spec["kind"])) return "has no spec with a kind";
  if (!isText(record["createdAt"])) return "has no createdAt";
  const candidates = record["candidates"];
  if (!Array.isArray(candidates) || !candidates.every((c) => isObject(c) && isText(c["id"])))
    return "has no candidates with an id";
  const rejections = record["rejections"];
  if (
    rejections !== undefined &&
    (!Array.isArray(rejections) || !rejections.every((r) => isObject(r) && isReasons(r["reasons"])))
  )
    return "has rejections without reasons";
  const picked = record["picked"];
  if (
    picked !== undefined &&
    picked !== null &&
    !(isObject(picked) && isText(picked["candidateId"]))
  )
    return "has a pick with no candidateId";
  return "staged";
}

const failedChecks = (reasons: Reason[]) =>
  reasons
    .filter((r) => !r.passed && r.shadow !== true)
    .map((r) => ({ check: r.check, reason: r.reason }));

/** The candidates a person rejected with `review --candidate <id> --reject <reason>`. */
function reviewRejections(runDir: string, runId: string, problems: Problem[]) {
  const dir = join(runDir, "reviews");
  if (!existsSync(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((n) => n.endsWith(".review.json"))
      .sort();
  } catch (error) {
    problems.push({ file: dir, message: message(error) });
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    let rejects;
    try {
      rejects = parseReview(readFileSync(path, "utf8"), path).annotations.filter(
        (a) => a["ag:action"] === "reject",
      );
    } catch (error) {
      problems.push({ file: path, message: message(error) });
      return [];
    }
    if (rejects.length === 0) return [];
    const candidate = name.slice(0, -".review.json".length);
    return [
      {
        candidate,
        annotations: rejects.map((a) => a.id),
        sharedText: rejects.flatMap((a) =>
          annotationText(a).map((t) => ({ ...t, source: `run ${runId} ${candidate} ${t.source}` })),
        ),
      },
    ];
  });
}

/** One run read through its typed record; undefined, with a problem, when the record is unreadable. */
async function readRunInfo(
  runDir: string,
  picks: Map<string, PickedFrom>,
  problems: Problem[],
  sharedText: SharedText[],
): Promise<RunInfo | undefined> {
  const base = summary(runDir);
  const reviewed = reviewRejections(runDir, base.runId, problems);
  const refused = new Set(reviewed.map((r) => r.candidate));
  const common = {
    runId: base.runId,
    runDir,
    command: base.command,
    status: base.status,
    exitCode: base.exitCode,
  };
  let info: RunInfo;
  if (isTurnaroundRun(runDir)) {
    let record;
    try {
      record = await readTurnaround(runDir);
    } catch (error) {
      problems.push({ file: join(runDir, TURNAROUND_FILE), message: message(error) });
      return undefined;
    }
    const fault = turnaroundFault(record);
    if (fault !== undefined) {
      problems.push({ file: join(runDir, TURNAROUND_FILE), message: fault });
      return undefined;
    }
    const pick = picks.get(record.subject);
    info = {
      ...common,
      command: common.command ?? "turnaround",
      createdAt: record.createdAt,
      kind: "turnaround",
      subject: record.subject,
      assetId: null,
      family: null,
      // A crop or mask of the same photo is a different source: the sha256 alone names the file.
      spec: {
        photos: record.photos.map((p) => ({
          sha256: p.sha256,
          ...(p.region !== undefined && { region: p.region }),
          ...(p.mask !== undefined && { mask: p.mask.sha256 }),
        })),
        layout: record.layout,
      },
      staged: record.candidates.filter((c) => c.passed && !refused.has(c.id)).map((c) => c.id),
      picked: pick?.runId === base.runId ? pick.candidate : (record.picked?.candidateId ?? null),
      ...(record.picked && { target: dirname(record.bible.path) }),
      rejected: record.candidates
        .filter((c) => !c.passed)
        .map((c) => ({ candidate: c.id, rejectedBy: "qa", failed: failedChecks(c.reasons) })),
    };
  } else if (existsSync(join(runDir, RUN_RECORD_FILE))) {
    let record;
    try {
      record = await readRun(runDir);
    } catch (error) {
      problems.push({ file: join(runDir, RUN_RECORD_FILE), message: message(error) });
      return undefined;
    }
    const shape = runFault(record);
    if (shape === "command") {
      // The runner's record of a command that stages nothing (turnaround --check-photos): a run
      // with a status and no candidates, so no lesson.
      const command = record as unknown as CommandRunRecord;
      info = { ...blank(common), command: common.command ?? command.command };
      info.createdAt = command.startedAt ?? "";
      return withReviews(info, reviewed, sharedText);
    }
    if (shape !== "staged") {
      problems.push({ file: join(runDir, RUN_RECORD_FILE), message: shape });
      return undefined;
    }
    const spec = record.spec as unknown as Record<string, unknown>;
    info = {
      ...common,
      createdAt: record.createdAt,
      kind: record.spec.kind,
      subject: record.spec.subject ?? record.spec.assetId,
      assetId: record.spec.assetId,
      family: record.spec.animationFamily ?? null,
      spec,
      staged: record.candidates.map((c) => c.id).filter((id) => !refused.has(id)),
      picked: record.picked?.candidateId ?? null,
      ...(record.picked && isText(record.picked.target) && { target: record.picked.target }),
      rejected: (record.rejections ?? []).map((r) => ({
        candidate: r.id ?? `c${r.candidate}`,
        rejectedBy: "qa",
        failed: failedChecks(r.reasons),
      })),
    };
  } else {
    // Planned and not yet finished: only its request and state are written.
    info = blank(common);
  }
  return withReviews(info, reviewed, sharedText);
}

const blank = (
  common: Pick<RunInfo, "runId" | "runDir" | "command" | "status" | "exitCode">,
): RunInfo => ({
  ...common,
  createdAt: "",
  kind: null,
  subject: null,
  assetId: null,
  family: null,
  spec: {},
  staged: [],
  picked: null,
  rejected: [],
});

function withReviews(
  info: RunInfo,
  reviewed: ReturnType<typeof reviewRejections>,
  sharedText: SharedText[],
): RunInfo {
  for (const r of reviewed) {
    info.rejected.push({
      candidate: r.candidate,
      rejectedBy: "review",
      failed: [],
      annotations: r.annotations,
    });
    sharedText.push(...r.sharedText);
  }
  return info;
}

/** Where each subject's picked turnaround came from, read from its view provenance. */
function readPicks(
  bibleDir: string,
  identities: Record<string, IdentityLock>,
  problems: Problem[],
): Map<string, PickedFrom> {
  const picks = new Map<string, PickedFrom>();
  for (const [subject, lock] of Object.entries(identities)) {
    const { dir, name } = parse(lock.turnaround);
    const path = join(bibleDir, dir, `${name}.provenance.json`);
    // A lock written by hand, not by a turnaround pick, has no view provenance.
    if (!existsSync(path)) continue;
    try {
      const view = JSON.parse(readFileSync(path, "utf8")) as { run?: unknown; candidate?: unknown };
      if (typeof view.run !== "string" || typeof view.candidate !== "string")
        throw new Error("names no run and candidate");
      picks.set(subject, { runId: view.run, candidate: view.candidate });
    } catch (error) {
      problems.push({ file: path, message: message(error) });
    }
  }
  return picks;
}

const later = (a: RunInfo, b: RunInfo) =>
  a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.runId > b.runId;

const sameThing = (a: RunInfo, b: RunInfo) =>
  a.runId !== b.runId &&
  a.kind === b.kind &&
  a.subject === b.subject &&
  a.assetId === b.assetId &&
  a.family === b.family;

/**
 * The later runs that made the same thing (kind, subject, asset and animation family). The fix is
 * the first whose candidate was picked and whose spec differs, with what changed; the rest are
 * only facts.
 */
function followUps(run: RunInfo, all: RunInfo[]) {
  if (run.kind === null) return { fixedBy: null, laterRuns: [] };
  const after = all.filter((other) => sameThing(run, other) && later(other, run));
  for (const other of after) {
    const changed = changedPaths(run.spec, other.spec);
    if (other.picked !== null && changed.length > 0) {
      return {
        fixedBy: { runId: other.runId, candidate: other.picked, changed },
        laterRuns: after.filter((r) => r !== other).map((r) => r.runId),
      };
    }
  }
  return { fixedBy: null, laterRuns: after.map((r) => r.runId) };
}

/** What an agent does next with an open run. */
function runNext(run: RunInfo): "wait" | "resume" | "pick" | "change-spec" {
  if (run.status === "running") return "wait";
  if (run.status === "failed" && run.exitCode === EXIT.qa_found_nothing) return "change-spec";
  if (run.status === "interrupted" || run.status === "failed") return "resume";
  return "pick";
}

export const statusCommand = defineCommand<StatusArgs>({
  name: "status",
  tool: "status",
  summary:
    "summarise the project: subjects and looks, approved assets, open runs, holds, spend and lessons",
  details: `Reads the project's bible, library cards, runs directory, spend ledger and holds and
reports the subjects with their picked looks, the approved assets, the runs still open (running,
interrupted, failed, or with staged candidates and no pick), the spend holds and today's spend as
spend status gives them, and the lessons recorded on runs: each candidate its checks rejected
(failed check ids and reasons) or a person rejected (review --reject; the reason's text only under
sharedText). A lesson's fixedBy is the later run of the same kind, subject, asset and animation
family whose candidate was picked and whose spec differs, with the paths that changed; other later
runs are listed under laterRuns. Each open run and hold says what to do next. Open runs list previews;
pickedRuns names the candidate and target folder for picks written to disk. A record that cannot
be read is listed under problems (the bible's under bibleProblem). Spends nothing and writes
nothing.`,
  input: {
    type: "object",
    properties: {
      target: {
        type: "string",
        description:
          "the project directory; the Git top level of the working directory when absent",
        placeholder: "<dir>",
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const project = await openProject(projectDir(args.target), ctx.settings.stateDir);
    const problems: Problem[] = [];

    const biblePath = join(project.dir, BIBLE_PATH);
    // A bible that cannot be read leaves the rest of the summary standing: its problem is reported.
    let bible: Awaited<ReturnType<typeof loadBible>>["data"] | undefined;
    let bibleProblem: string | undefined;
    if (existsSync(biblePath)) {
      try {
        bible = (await loadBible(biblePath)).data;
      } catch (error) {
        bibleProblem = message(error);
      }
    }
    const identities = bible?.identities ?? {};
    const names = [
      ...new Set([...Object.keys(bible?.subjects ?? {}), ...Object.keys(identities)]),
    ].sort();
    const subjects = names.map((subject) => {
      const described = bible?.subjects?.[subject];
      const lock = identities[subject];
      const kind = described?.kind ?? lock?.kind;
      return {
        subject,
        ...(described && { description: described.description }),
        ...(kind && { kind }),
        look: lock
          ? {
              version: lock.version,
              turnaround: lock.turnaround,
              ...(lock.references && { references: lock.references }),
            }
          : null,
      };
    });
    const picks = readPicks(dirname(biblePath), identities, problems);

    const approved = [...loadAssets(project).values()]
      .filter((a) => a.state === "approved")
      .map((a) => ({
        id: a.id,
        ...(a.kind && { kind: a.kind }),
        ...(a.subject && { subject: a.subject }),
        ...(a.version !== undefined && { version: a.version }),
      }))
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

    const sharedText: SharedText[] = [];
    const runs: RunInfo[] = [];
    const runsRoot = join(realPathOf(project.dir), relative(project.dir, project.runsDir));
    for (const id of runIds(project)) {
      const runDir = join(project.runsDir, id);
      if (realPathOf(runDir) !== join(runsRoot, id)) {
        problems.push({ file: runDir, message: "run directory follows a symbolic link" });
        continue;
      }
      const run = await readRunInfo(runDir, picks, problems, sharedText);
      if (run !== undefined) runs.push(run);
    }
    runs.sort((a, b) => (later(a, b) ? 1 : -1));

    // A turnaround whose subject was picked from it or a later run waits for no pick.
    const settled = (r: RunInfo) => {
      const pick = r.kind === "turnaround" && r.subject !== null ? picks.get(r.subject) : undefined;
      const from = pick && runs.find((o) => o.runId === pick.runId);
      return from !== undefined && (from === r || later(from, r));
    };
    const pickedRuns = runs.flatMap((r) =>
      r.picked !== null && r.target !== undefined
        ? [{ runId: r.runId, candidate: r.picked, target: r.target }]
        : [],
    );
    const openRuns = [];
    for (const r of runs) {
      if (r.picked !== null) continue;
      if (
        r.status !== "running" &&
        r.status !== "interrupted" &&
        r.status !== "failed" &&
        (r.staged.length === 0 || settled(r))
      )
        continue;
      const fields = r.staged.length ? previewFields(await runPreviews(r.runDir)) : {};
      openRuns.push({
        runId: r.runId,
        runDir: r.runDir,
        command: r.command,
        status: r.status,
        subject: r.subject,
        staged: r.staged,
        ...fields,
        previews: (fields.previews ?? []).filter(
          (p) => p.candidate === undefined || r.staged.includes(p.candidate),
        ),
        next: runNext(r),
      });
    }

    const lessons = runs.flatMap((run) =>
      run.rejected.map((rejection) => ({
        runId: run.runId,
        subject: run.subject,
        ...rejection,
        ...followUps(run, runs),
      })),
    );

    const { today, holds } = spendStanding(ctx);

    const missing = missingConfig(ctx);
    const fields = {
      ...(missing && { missingConfig: missing }),
      project: project.dir,
      bible: bible ? biblePath : null,
      ...(bibleProblem !== undefined && { bibleProblem }),
      subjects,
      approved,
      openRuns,
      pickedRuns,
      holds,
      today,
      lessons,
      sharedText,
      problems,
    };
    const nextSays = {
      "change-spec": "change the spec or start a new round: no candidate passed its checks",
      wait: "wait: it is still running",
      resume: "resume: repeat its request; it pays only for calls its journal lacks",
      pick: "pick: a person chooses one of its staged candidates",
    };
    const human = [
      `project ${project.dir}`,
      ...(missing ? [missing.fix] : []),
      ...(bible ? [] : [bibleProblem ?? "no bible"]),
      ...subjects.map(
        (s) =>
          `subject ${s.subject}: ${s.look ? `look ${s.look.version} (turnaround ${s.look.turnaround})` : "no look picked"}`,
      ),
      ...approved.map((a) => `approved ${a.id}${a.subject ? ` (${a.subject})` : ""}`),
      ...pickedRuns.map((r) => `picked ${r.runId} ${r.candidate} into ${r.target}`),
      ...openRuns.flatMap((r) => [
        `open run ${r.runId} ${r.command ?? "?"} ${r.subject ?? "?"}: ${r.status}, staged ${r.staged.join(", ") || "none"}; ${nextSays[r.next]}`,
        ...r.previews.map((p) => `  ${p.caption}: ${p.path}`),
        ...(r.previewsError ? [r.previewsError] : []),
      ]),
      ...holds.map(
        (h) =>
          `hold ${h.id} ${h.provider} run ${h.runId}: ${h.why}${h.next === null ? ", acknowledged" : `, open: ${h.next}`}`,
      ),
      `spent today $${today.spentUsd.toFixed(2)}`,
      ...lessons.map(
        (l) =>
          `lesson ${l.runId} ${l.candidate} ${l.subject ?? "?"}: ${l.rejectedBy === "review" ? `rejected in review (${l.annotations!.join(", ")})` : `failed ${l.failed.map((f) => f.check).join(", ")}`}; ${l.fixedBy ? `fixed by ${l.fixedBy.runId} ${l.fixedBy.candidate} (changed ${l.fixedBy.changed.join(", ")})` : `no fix picked${l.laterRuns.length > 0 ? `; later runs ${l.laterRuns.join(", ")}` : ""}`}`,
      ),
      ...problems.map((p) => `cannot read ${p.file}: ${p.message}`),
    ].join("\n");
    return { exitCode: 0, fields, human };
  },
});
