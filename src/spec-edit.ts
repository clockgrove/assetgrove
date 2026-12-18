import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { digestOf } from "./confirm/records.ts";
import type { KindRequest } from "./confirm/index.ts";
import { InputError } from "./errors.ts";
import { sha256 } from "./request.ts";
import { applyTextEdits, changedLines, jsonEdits } from "./text-edit.ts";
import type { ChangedLines } from "./text-edit.ts";

/** A refused value of a spec edit; `field` names the option (`spec`, `field`, `value`). */
export class SpecFieldError extends InputError {
  readonly field: string;

  constructor(field: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SpecFieldError";
    this.field = field;
  }
}

/** A change to one field of an asset spec: set it to `value`, or remove it. */
export interface SpecChange {
  field: string;
  value?: unknown;
  remove?: boolean;
}

export interface SpecValueChange {
  path: string;
  before: unknown;
  after: unknown;
}

export interface SpecEditPlan {
  spec: string;
  changed: boolean;
  text: string;
  before: string;
  after: string;
  changes: SpecValueChange[];
  diff: ChangedLines[];
}

const textHash = (text: string) => sha256(Buffer.from(text, "utf8"));

/** The sha256 of a spec file's text, as a plan's `before` holds it. */
export const specTextHash = textHash;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseObject(text: string, field: string, what: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SpecFieldError(field, `${what} is not valid JSON`, { cause: error });
  }
  if (!isObject(parsed)) throw new SpecFieldError(field, `${what} is not a JSON object`);
  return parsed;
}

function valueAt(root: unknown, path: readonly (string | number)[]): unknown {
  let at = root;
  for (const key of path) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) return null;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at ?? null;
}

/** The path of a dotted `field`: a digit segment indexes the array it falls in. */
function pathOf(root: unknown, field: string): (string | number)[] {
  const segments = field.split(".");
  if (field === "" || segments.some((s) => s === ""))
    throw new SpecFieldError("field", "field needs a dotted path such as fields.size");
  const path: (string | number)[] = [];
  let at = root;
  for (const segment of segments) {
    const index = /^\d+$/.test(segment) && Array.isArray(at) ? Number(segment) : segment;
    path.push(index);
    at = at !== null && typeof at === "object" ? (at as Record<string, unknown>)[index] : undefined;
  }
  return path;
}

/** What `change` does to the spec at `specPath`, with nothing written. */
export async function planSpecEdit(specPath: string, change: SpecChange): Promise<SpecEditPlan> {
  const remove = change.remove === true;
  if (remove === (change.value !== undefined))
    throw new SpecFieldError("value", "give exactly one of a value and remove");
  const spec = resolve(specPath);
  let source: string;
  try {
    source = await readFile(spec, "utf8");
  } catch (error) {
    throw new SpecFieldError("spec", `cannot read ${spec}`, { cause: error });
  }
  const was = parseObject(source, "spec", spec);
  const path = pathOf(was, change.field);
  if (remove && !Object.hasOwn(valueAt(was, path.slice(0, -1)) ?? {}, path.at(-1)!))
    throw new SpecFieldError("field", `${change.field} is not in ${spec}; nothing to remove`);
  const edits = jsonEdits(source, path, remove ? undefined : change.value);
  const text = applyTextEdits(source, edits);
  const now = parseObject(text, "field", `${spec} with ${change.field} changed`);
  const before = valueAt(was, path);
  const after = valueAt(now, path);
  return {
    spec,
    changed: text !== source,
    text,
    before: textHash(source),
    after: textHash(text),
    changes:
      JSON.stringify(before) === JSON.stringify(after)
        ? []
        : [{ path: change.field, before, after }],
    diff: changedLines(source, edits),
  };
}

const shown = (value: unknown) => (value === null ? "(none)" : JSON.stringify(value));

/** The write request that asks a person to confirm `plan`: each changed line, before and after. */
export function specEditRequest(plan: SpecEditPlan, change: SpecChange): KindRequest {
  const body = {
    command: "spec edit",
    spec: plan.spec,
    change,
    before: plan.before,
    after: plan.after,
  };
  const id = digestOf(body);
  return {
    kind: "write",
    id,
    summary: `edit ${plan.spec}: change ${change.field}`,
    details: { spec: plan.spec, changes: plan.changes, digest: id },
    lines: [
      ...plan.changes.map((c) => `${c.path}: ${shown(c.before)} -> ${shown(c.after)}`),
      ...plan.diff.flatMap((d) => [
        ...d.before.map((l, i) => `line ${d.line + i} before: ${l}`),
        ...d.after.map((l, i) => `line ${d.line + i} after: ${l}`),
      ]),
    ],
    body,
  };
}

/** The request again from a saved body, for `assetgrove confirm`; undefined when it no longer holds. */
export async function rebuildSpecEditRequest(
  body: Record<string, unknown>,
): Promise<KindRequest | undefined> {
  const { spec, change, before } = body;
  if (typeof spec !== "string" || typeof change !== "object" || change === null) return undefined;
  const plan = await planSpecEdit(spec, change as SpecChange);
  if (!plan.changed || plan.before !== before) return undefined;
  return specEditRequest(plan, change as SpecChange);
}
