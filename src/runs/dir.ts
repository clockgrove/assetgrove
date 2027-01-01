/**
 * A request's run directory (design section 6): `<runs>/r-<first 16 hex of the digest>/`, holding
 * `request.json` (the WorkPlan) and `run.json` (the run record). Records are named by hex only.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { sha256Hex } from "../library/canonical.ts";
import type { LocalImage } from "../local-use.ts";
import type { PromptPolicyRecord } from "../policy/text.ts";
import type { WorkPlan } from "./plan.ts";

export const REQUEST_FILE = "request.json";
export const RUN_RECORD_FILE = "run.json";

/** The run id of a digest: `r-` and its first 16 hex digits. */
export function runIdOf(digest: string): string {
  return `r-${digest.slice(0, 16)}`;
}

/** The run directory of a digest under a runs directory. */
export function runDirOf(runsDir: string, digest: string): string {
  return join(runsDir, runIdOf(digest));
}

export function modelRunDir(root: string, digest: string, index: number): string {
  return runDirOf(root, sha256Hex(`${digest}:${index}`));
}

export function puppetMemberDir(root: string, index: number) {
  return join(root, "member-" + (index + 1));
}

/** Only follow stage children at the directories assigned by the request, including on replay. */
export function modelRuns(
  command: string,
  fields: Record<string, unknown>,
  root: string,
  digest: string,
) {
  const puppet = command === "puppet";
  const runs = fields[puppet ? "members" : "runs"];
  if ((!puppet && command !== "stage") || !Array.isArray(runs)) return [];
  return runs.filter(
    (run, i): run is Record<string, unknown> & { runDir: string } =>
      run?.runDir === (puppet ? puppetMemberDir(root, i) : modelRunDir(root, digest, i)),
  );
}

/** Creates the run directory and writes the WorkPlan to its `request.json`. */
export async function openRunDir(plan: WorkPlan): Promise<string> {
  await mkdir(plan.runDir, { recursive: true });
  await writeFile(join(plan.runDir, REQUEST_FILE), `${JSON.stringify(plan, null, 2)}\n`);
  return plan.runDir;
}

/** The run record the runner writes for a command that writes none of its own. */
export interface CommandRunRecord {
  runId: string;
  runDir: string;
  command: string;
  digest: string;
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  exitCode: number;
  error?: string;
  spentUsd?: number;
  /** The numbered contact sheet in the run directory, when the command wrote one. */
  contactSheet?: string;
  /** The prompt policy's check of the request's prompt text. */
  promptPolicy?: PromptPolicyRecord;
  /** The person's confirmation of the request's spend (design section 7), when it needed one. */
  confirmation?: import("../types.ts").ConfirmationRecord;
  /** Each image marked `use: local` the run read, by sha256. */
  localImages?: LocalImage[];
}

/** Writes a command's run record to `run.json` in its run directory. */
export async function writeRunRecord(record: CommandRunRecord): Promise<void> {
  await writeFile(join(record.runDir, RUN_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
}

/** Adds the local images a run read to its `run.json`, whoever wrote it; none, no change. */
export async function recordLocalImages(runDir: string, images: LocalImage[]): Promise<void> {
  if (images.length === 0) return;
  const path = join(runDir, RUN_RECORD_FILE);
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch {
    return;
  }
  await writeFile(path, `${JSON.stringify({ ...record, localImages: images }, null, 2)}\n`);
}

/** The run id of a run directory: its base name. */
export function runIdOfDir(runDir: string): string {
  return basename(runDir);
}
