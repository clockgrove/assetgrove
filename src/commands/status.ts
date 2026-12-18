/**
 * `status`: where the project stands, read from the repository and Assetgrove's records, so a new
 * session can pick up where the last one stopped. Free: no provider call, no ledger entry, no write.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadBible } from "../bible.ts";
import { BIBLE_PATH } from "../init.ts";
import { parseReview } from "../library/review.ts";
import { spendLedger } from "../providers/index.ts";
import { readHolds } from "../spend.ts";
import type { SharedText } from "../request.ts";
import { TURNAROUND_FILE } from "../turnaround.ts";
import type { Reason } from "../types.ts";
import { loadAssets, openProject, projectDir } from "../tree/project.ts";
import { RUN_RECORD_FILE } from "../runs/dir.ts";
import { runIds } from "../tree/read.ts";
import { annotationText } from "./review.ts";
import { readJsonFile, summary } from "./runs.ts";
import { defineCommand } from "./types.ts";

interface StatusArgs {
  target?: string;
}

interface Fixed {
  runId: string;
  candidate: string;
  /** The dotted spec paths whose values differ between the rejected run's spec and this one's. */
  changed: string[];
}

interface Lesson {
  runId: string;
  subject: string | null;
  candidate: string;
  /** `qa`: the run's checks rejected it; `review`: a person did, with `review --reject`. */
  rejectedBy: "qa" | "review";
  failed: { check: string; reason: string }[];
  /** The ids of the reject annotations; their text is under the summary's `sharedText`. */
  annotations?: string[];
  fixedBy: Fixed | null;
}

interface RunInfo {
  runId: string;
  runDir: string;
  command: string | null;
  status: string;
  createdAt: string;
  kind: string | null;
  subject: string | null;
  /** What the run makes, beyond its kind and subject: a fix must make the same. */
  assetId: string | null;
  family: string | null;
  spec: Record<string, unknown>;
  staged: string[];
  picked: string | null;
  rejections: { candidate: string; reasons: Reason[] }[];
  reviewRejections: { candidate: string; annotations: string[]; sharedText: SharedText[] }[];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

function leaves(value: unknown, prefix: string, out: Map<string, string>): void {
  if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      leaves(child, prefix === "" ? key : `${prefix}.${key}`, out);
    }
    return;
  }
  out.set(prefix, JSON.stringify(value) ?? "undefined");
}

function changedPaths(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  leaves(before, "", a);
  leaves(after, "", b);
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
}

/** The candidates a person rejected with `review --candidate <id> --reject <reason>`. */
function reviewRejections(runDir: string, runId: string): RunInfo["reviewRejections"] {
  const dir = join(runDir, "reviews");
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((n) => n.endsWith(".review.json"))
      .sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const candidate = name.slice(0, -".review.json".length);
    let rejects;
    try {
      const path = join(dir, name);
      rejects = parseReview(readFileSync(path, "utf8"), path).annotations.filter(
        (a) => a["ag:action"] === "reject",
      );
    } catch {
      return [];
    }
    if (rejects.length === 0) return [];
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

function readRun(runDir: string, looks: Map<string, string>): RunInfo {
  const base = summary(runDir);
  const reviewed = reviewRejections(runDir, base.runId);
  const refused = new Set(reviewed.map((r) => r.candidate));
  const common = {
    runId: base.runId,
    runDir,
    command: base.command,
    status: base.status,
    reviewRejections: reviewed,
  };
  // A turnaround keeps its candidates, pass flags and reasons in turnaround.json, not run.json; its
  // pick is the bible's identity lock, whose version is `<run>/<candidate>`.
  const turnaround = readJsonFile(join(runDir, TURNAROUND_FILE));
  if (turnaround !== undefined) {
    const subject = text(turnaround["subject"]);
    const candidates = (
      Array.isArray(turnaround["candidates"]) ? turnaround["candidates"] : []
    ).filter((c): c is Record<string, unknown> => isObject(c) && typeof c["id"] === "string");
    const look = subject === null ? undefined : looks.get(subject);
    const pickedId = look?.startsWith(`${base.runId}/`) ? look.slice(base.runId.length + 1) : null;
    return {
      ...common,
      command: common.command ?? "turnaround",
      createdAt: text(turnaround["createdAt"]) ?? "",
      kind: "turnaround",
      subject,
      assetId: null,
      family: null,
      spec: { photos: turnaround["photos"], layout: turnaround["layout"] },
      staged: candidates
        .filter((c) => c["passed"] === true && !refused.has(c["id"] as string))
        .map((c) => c["id"] as string),
      picked: pickedId,
      rejections: candidates
        .filter((c) => c["passed"] !== true)
        .map((c) => ({
          candidate: c["id"] as string,
          reasons: Array.isArray(c["reasons"]) ? (c["reasons"] as Reason[]) : [],
        })),
    };
  }
  const record = readJsonFile(join(runDir, RUN_RECORD_FILE));
  const spec = isObject(record?.["spec"]) ? record["spec"] : {};
  const candidates = Array.isArray(record?.["candidates"]) ? record["candidates"] : [];
  const rejections = Array.isArray(record?.["rejections"]) ? record["rejections"] : [];
  return {
    ...common,
    createdAt: text(record?.["createdAt"]) ?? "",
    kind: text(spec["kind"]),
    subject: text(spec["subject"]) ?? text(spec["assetId"]),
    assetId: text(spec["assetId"]),
    family: text(spec["animationFamily"]),
    spec,
    staged: candidates.flatMap((c) =>
      isObject(c) && typeof c["id"] === "string" && !refused.has(c["id"]) ? [c["id"]] : [],
    ),
    picked: isObject(record?.["picked"]) ? text(record["picked"]["candidateId"]) : null,
    rejections: rejections.filter(isObject).flatMap((r) =>
      typeof r["candidate"] === "number"
        ? [
            {
              candidate: typeof r["id"] === "string" ? r["id"] : `c${r["candidate"]}`,
              reasons: Array.isArray(r["reasons"]) ? (r["reasons"] as Reason[]) : [],
            },
          ]
        : [],
    ),
  };
}

/**
 * The later run that made the same thing (kind, subject, asset and animation family all equal)
 * and staged a candidate no one rejected; null when the records establish none.
 */
function fixedBy(run: RunInfo, all: RunInfo[]): Fixed | null {
  if (run.subject === null || run.kind === null) return null;
  const later = all.find(
    (other) =>
      other.runId !== run.runId &&
      other.kind === run.kind &&
      other.subject === run.subject &&
      other.assetId === run.assetId &&
      other.family === run.family &&
      (other.picked !== null || other.staged.length > 0) &&
      (other.createdAt > run.createdAt ||
        (other.createdAt === run.createdAt && other.runId > run.runId)),
  );
  if (later === undefined) return null;
  return {
    runId: later.runId,
    candidate: later.picked ?? later.staged[0]!,
    changed: changedPaths(run.spec, later.spec),
  };
}

export const statusCommand = defineCommand<StatusArgs>({
  name: "status",
  tool: "status",
  summary:
    "summarise the project: subjects and looks, approved assets, open runs, holds, spend and lessons",
  details: `Reads the project's bible, library cards, runs directory and spend ledger and reports the
subjects with their picked looks, the approved assets, the runs still open (running, interrupted,
failed, or with staged candidates and no pick), the spend holds, today's spend and the lessons
recorded on runs: why a candidate was rejected, by its checks or by a person (review --reject; the
reason's text only under sharedText), and the later run of the same kind, subject, asset and
animation family that staged a candidate, with what changed; null when no run establishes a fix.
Turnaround runs are read from turnaround.json; a turnaround is picked when the subject's identity
lock names it. Spends nothing and writes nothing.`,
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

    const biblePath = join(project.dir, BIBLE_PATH);
    // A bible that cannot be read leaves the rest of the summary standing: its problem is reported.
    let bible: Awaited<ReturnType<typeof loadBible>>["data"] | undefined;
    let bibleProblem: string | undefined;
    if (existsSync(biblePath)) {
      try {
        bible = (await loadBible(biblePath)).data;
      } catch (error) {
        bibleProblem = (error as Error).message;
      }
    }
    const names = bible
      ? [
          ...new Set([
            ...Object.keys(bible.subjects ?? {}),
            ...Object.keys(bible.identities ?? {}),
          ]),
        ].sort()
      : [];
    const subjects = names.map((subject) => {
      const described = bible?.subjects?.[subject];
      const lock = bible?.identities?.[subject];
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

    const looks = new Map(
      Object.entries(bible?.identities ?? {}).map(([subject, lock]) => [subject, lock.version]),
    );

    const approved = [...loadAssets(project).values()]
      .filter((a) => a.state === "approved")
      .map((a) => ({
        id: a.id,
        ...(a.kind && { kind: a.kind }),
        ...(a.subject && { subject: a.subject }),
        ...(a.version !== undefined && { version: a.version }),
      }))
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

    const runs = runIds(project)
      .map((id) => readRun(join(project.runsDir, id), looks))
      .sort((x, y) =>
        x.createdAt !== y.createdAt
          ? x.createdAt < y.createdAt
            ? -1
            : 1
          : x.runId < y.runId
            ? -1
            : x.runId > y.runId
              ? 1
              : 0,
      );
    const openRuns = runs
      .filter(
        (r) =>
          r.status === "running" ||
          r.status === "interrupted" ||
          r.status === "failed" ||
          (r.staged.length > 0 && r.picked === null),
      )
      .map((r) => ({
        runId: r.runId,
        runDir: r.runDir,
        command: r.command,
        status: r.status,
        subject: r.subject,
        staged: r.staged,
        picked: r.picked,
      }));

    const lessons: Lesson[] = runs.flatMap((run) => [
      ...run.rejections.map((rejection) => ({
        runId: run.runId,
        subject: run.subject,
        candidate: rejection.candidate,
        rejectedBy: "qa" as const,
        failed: rejection.reasons
          .filter((r) => !r.passed && r.shadow !== true)
          .map((r) => ({ check: r.check, reason: r.reason })),
        fixedBy: fixedBy(run, runs),
      })),
      ...run.reviewRejections.map((rejection) => ({
        runId: run.runId,
        subject: run.subject,
        candidate: rejection.candidate,
        rejectedBy: "review" as const,
        failed: [],
        annotations: rejection.annotations,
        fixedBy: fixedBy(run, runs),
      })),
    ]);
    // A person's words reach the result only under sharedText, as `review` returns them.
    const sharedText = runs.flatMap((run) => run.reviewRejections.flatMap((r) => r.sharedText));

    const daily = spendLedger(ctx, ctx.workItem)
      .status()
      .limits.find((l) => l.limit === "daily");
    const today = { spentUsd: daily?.spentUsd ?? 0 };
    const acknowledged = new Set(
      ctx.settings.spend.acknowledgedHolds.map((id) => id.toLowerCase()),
    );
    const holds = readHolds(ctx.settings.stateDir).map((h) => ({
      ...h,
      acknowledged: acknowledged.has(h.id.toLowerCase()),
    }));

    const fields = {
      project: project.dir,
      bible: bible ? biblePath : null,
      ...(bibleProblem !== undefined && { bibleProblem }),
      subjects,
      approved,
      openRuns,
      holds,
      today,
      lessons,
      sharedText,
    };
    const human = [
      `project ${project.dir}`,
      ...(bible ? [] : [bibleProblem ?? "no bible"]),
      ...subjects.map(
        (s) =>
          `subject ${s.subject}: ${s.look ? `look v${s.look.version} (turnaround ${s.look.turnaround})` : "no look picked"}`,
      ),
      ...approved.map((a) => `approved ${a.id}${a.subject ? ` (${a.subject})` : ""}`),
      ...openRuns.map(
        (r) =>
          `open run ${r.runId} ${r.command ?? "?"} ${r.subject ?? "?"}: ${r.status}, ${r.staged.length} staged, ${r.picked === null ? "no pick" : `picked ${r.picked}`}`,
      ),
      ...holds.map(
        (h) =>
          `hold ${h.id} ${h.provider} run ${h.runId}${h.acknowledged ? ", acknowledged" : ", open"}`,
      ),
      `spent today $${today.spentUsd.toFixed(2)}`,
      ...lessons.map(
        (l) =>
          `lesson ${l.runId} ${l.candidate} ${l.subject ?? "?"}: ${l.rejectedBy === "review" ? `rejected in review (${l.annotations!.join(", ")})` : l.failed.map((f) => `${f.check}: ${f.reason}`).join("; ")}; ${l.fixedBy ? `fixed by ${l.fixedBy.runId} ${l.fixedBy.candidate} (changed ${l.fixedBy.changed.join(", ") || "nothing"})` : "not fixed yet"}`,
      ),
    ].join("\n");
    return { exitCode: 0, fields, human };
  },
});
