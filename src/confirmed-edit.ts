/**
 * The one way a bible or an asset spec is edited: plan the change, show it, write it only after a
 * person says yes (#1194). `confirmedEdit` hashes nothing itself: the plan holds the file's hash,
 * and the file is hashed again after the yes, so a file that changed meanwhile is never overwritten.
 */
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { type KindRequest, gateOf, requireConfirmation } from "./confirm/index.ts";
import { formLines, formText } from "./confirm/prompt.ts";
import { digestOf } from "./confirm/records.ts";
import type { Outcome, RunContext } from "./commands/types.ts";
import { refusal } from "./commands/result.ts";
import { sha256 } from "./request.ts";
import { waitForLock } from "./runs/lock.ts";
import type { ChangedLines } from "./text-edit.ts";

/** One value an edit changes: its dotted `path`, and the value before and after (null when absent). */
export interface ValueChange {
  path: string;
  before: unknown;
  after: unknown;
}

export interface EditPlan {
  path: string;
  changed: boolean;
  text: string;
  before: string;
  after: string;
  changes: ValueChange[];
  diff: ChangedLines[];
  /** More lines the person is shown, after the changed ones (a file the edit copies in). */
  notes?: string[];
  /** The same as `notes` in plain words for a phone's form: no hash or path. */
  points?: string[];
  /** Extra facts the body of the request carries, so a yes covers them too. */
  covers?: Record<string, unknown>;
  /** Runs after the yes and before the write; it writes nothing the plan does not show. */
  beforeWrite?: () => Promise<void>;
  /** Whatever else the yes covered (a file the edit overwrites) is as it was planned; checked with the file's hash. */
  holds?: () => Promise<boolean>;
  /** The result fields the command adds to its answer, given whether the file was written. */
  fields?: (written: boolean) => Promise<Record<string, unknown>>;
  /** The human line the command adds, from those fields. */
  describe?: (fields: Record<string, unknown>) => string;
}

/** The sha256 of a file's text, as a plan's `before` holds it. */
export const textHash = (text: string) => sha256(Buffer.from(text, "utf8"));

const shown = (value: unknown) => (value === null ? "(none)" : JSON.stringify(value));

/**
 * What the form says changes: each changed value, before and after. An edit that changes the text
 * always shows something: with no changed value to name, its changed lines are shown instead.
 */
function factsOf(plan: EditPlan): string[] {
  const values = plan.changes.map((c) => `${c.path}: ${shown(c.before)} -> ${shown(c.after)}`);
  if (values.length > 0 || !plan.changed) return values;
  return plan.diff.flatMap((d) => [
    ...d.before.map((l, i) => `line ${d.line + i} before: ${l.trim()}`),
    ...d.after.map((l, i) => `line ${d.line + i} after: ${l.trim()}`),
  ]);
}

/** `fact` cut to `limit` characters with its own marker saying how much was left out. */
function shorten(fact: string, limit: number): string {
  if (fact.length <= limit) return fact;
  const marker = (kept: number) => ` … (${fact.length - kept} more characters)`;
  const kept = Math.max(0, limit - marker(limit).length);
  return `${fact.slice(0, kept)}${marker(kept)}`;
}

/**
 * The request with each over-long fact cut, with its own omission marker, to the longest length at
 * which the form shows every fact: a long value never pushes the other changes off the form.
 */
function fitFacts(request: KindRequest): KindRequest {
  const facts = request.facts ?? [];
  const longest = Math.max(0, ...facts.map((f) => f.length));
  let fitted = request;
  for (let limit = longest; limit >= 24; limit -= 1) {
    fitted = { ...request, facts: facts.map((f) => shorten(f, limit)) };
    const shown = formLines(fitted).lines.slice(1, 1 + facts.length);
    if ((fitted.facts ?? []).every((f, i) => shown[i] === `- ${formText(f)}`)) return fitted;
  }
  return fitted;
}

/**
 * The lock file that serializes edits of `path`, keyed on the file's real path (the resolved path
 * when it does not exist), so each way to one file (a symlink, a relative path) takes the same lock.
 */
export function editLockPath(stateDir: string, path: string): string {
  const real = existsSync(path) ? realpathSync(path) : resolve(path);
  return join(stateDir, "edit-locks", `${sha256(Buffer.from(real, "utf8")).slice(0, 16)}.lock`);
}

/**
 * The write request that asks a person to confirm `plan`: the changes, then each changed line before
 * and after. The form shows every change; a long one is cut there and is whole in `lines`.
 */
export function editRequest(
  plan: EditPlan,
  command: "bible edit" | "spec edit",
  key: "bible" | "spec",
  change: unknown,
  summary: string,
): KindRequest {
  const body = {
    command,
    [key]: plan.path,
    change,
    before: plan.before,
    after: plan.after,
    ...plan.covers,
  };
  const id = digestOf(body);
  return fitFacts({
    kind: "write",
    id,
    summary,
    question: `Change ${basename(plan.path)}?`,
    facts: factsOf(plan),
    points: plan.points ?? [],
    details: { [key]: plan.path, changes: plan.changes, digest: id },
    lines: [
      ...plan.changes.map((c) => `${c.path}: ${shown(c.before)} -> ${shown(c.after)}`),
      ...plan.diff.flatMap((d) => [
        ...d.before.map((l, i) => `line ${d.line + i} before: ${l}`),
        ...d.after.map((l, i) => `line ${d.line + i} after: ${l}`),
      ]),
      ...(plan.notes ?? []),
    ],
    body,
  });
}

/** The request again from a saved body, for `assetgrove confirm`; undefined when it no longer holds. */
export async function rebuildEdit<P extends EditPlan>(
  body: Record<string, unknown>,
  key: "bible" | "spec",
  plan: (path: string, change: never) => Promise<P>,
  request: (plan: P, change: never) => KindRequest,
): Promise<KindRequest | undefined> {
  const { change, before } = body;
  const path = body[key];
  if (typeof path !== "string" || typeof change !== "object" || change === null) return undefined;
  const planned = await plan(path, change as never);
  if (!planned.changed || planned.before !== before) return undefined;
  const again = request(planned, change as never);
  return again.id === digestOf(body) ? again : undefined;
}

/** The lines a person reads: `12 - old` then `12 + new` for each changed line. */
const linesOf = (diff: ChangedLines[]) =>
  diff.flatMap((d) => [
    ...d.before.map((l, i) => `${d.line + i} - ${l}`),
    ...d.after.map((l, i) => `${d.line + i} + ${l}`),
  ]);

/**
 * `--preview` returns the change; an unchanged file returns as it is; otherwise a person's yes is
 * required (never a setting or a delegation), the file is hashed again, and only then are the plan's
 * side effects done and the text written.
 */
export async function confirmedEdit(options: {
  plan: EditPlan;
  request: KindRequest;
  key: "bible" | "spec";
  ctx: RunContext;
  preview: boolean;
}): Promise<Outcome> {
  const { plan, request, key, ctx } = options;
  const { changed, changes, diff, path } = plan;
  const lines = [...linesOf(diff), ...(plan.notes ?? [])];
  const human = changed ? lines.join("\n") : "Nothing changed.";
  const notes = plan.notes ?? [];
  if (options.preview)
    return {
      exitCode: 0,
      fields: { changed, changes, diff, notes, ...plan.covers, written: false },
      human,
    };
  const extra = async (written: boolean) => {
    const fields = (await plan.fields?.(written)) ?? {};
    return { fields, human: plan.describe ? `${human}\n${plan.describe(fields)}` : human };
  };
  if (!changed) {
    const more = await extra(false);
    return {
      exitCode: 0,
      fields: { changed, written: false, ...more.fields },
      human: plan.describe ? plan.describe(more.fields) : human,
    };
  }
  const confirmation = await requireConfirmation(request, gateOf(ctx), {
    person: true,
    undelegated: true,
  });
  // One edit of a file at a time, across processes: the check and the write are one step, so a
  // second edit confirmed against the same text finds it changed instead of overwriting it.
  const lock = await waitForLock(editLockPath(ctx.settings.stateDir, path));
  try {
    if (
      textHash(await readFile(path, "utf8")) !== plan.before ||
      (plan.holds !== undefined && !(await plan.holds()))
    )
      return refusal(
        "plan_changed",
        `${path} or a file it copies in changed since the edit was confirmed; nothing was written`,
        { [key]: path },
        "",
      );
    await plan.beforeWrite?.();
    await writeFile(path, plan.text);
  } finally {
    lock.release();
  }
  const more = await extra(true);
  return {
    exitCode: 0,
    fields: {
      changed,
      written: true,
      [key]: path,
      changes,
      diff,
      notes,
      confirmation,
      ...more.fields,
    },
    human: plan.describe ? more.human : `Wrote ${path}:\n${human}`,
  };
}
