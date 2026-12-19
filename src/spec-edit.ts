import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { KindRequest } from "./confirm/index.ts";
import { type EditPlan, editRequest, rebuildEdit, textHash } from "./confirmed-edit.ts";
import { InputError } from "./errors.ts";
import { CORE_REGISTRY } from "./extensions/registry.ts";
import type { ExtensionRegistry } from "./extensions/registry.ts";
import { validateKindSpec } from "./kind-schemas.ts";
import type { AssetSpec } from "./types.ts";
import { type TextEdit, applyTextEdits, changedLines, jsonEdits } from "./text-edit.ts";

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

export interface SpecEditPlan extends EditPlan {
  spec: string;
}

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

/**
 * The path of a dotted `field`: a digit segment indexes the array it falls in, and must name an
 * element of it (or, for the last segment of a set, the place just past its end).
 */
function pathOf(root: unknown, field: string, remove: boolean): (string | number)[] {
  const segments = field.split(".");
  if (field === "" || segments.some((s) => s === ""))
    throw new SpecFieldError("field", "field needs a dotted path such as fields.size");
  const path: (string | number)[] = [];
  let at = root;
  segments.forEach((segment, i) => {
    const index = /^\d+$/.test(segment) && Array.isArray(at) ? Number(segment) : segment;
    if (Array.isArray(at)) {
      const last = i === segments.length - 1 && !remove ? at.length : at.length - 1;
      if (typeof index !== "number" || index > last)
        throw new SpecFieldError(
          "field",
          `${segments.slice(0, i).join(".")} has ${at.length} element(s): ${segment} is not an index of it`,
        );
    }
    path.push(index);
    at = at !== null && typeof at === "object" ? (at as Record<string, unknown>)[index] : undefined;
  });
  return path;
}

/** The deepest prefix of `path` that `root` holds as an object or array: the one whose entry is set. */
function holderDepth(root: unknown, path: readonly (string | number)[]): number {
  let at = root;
  let depth = 0;
  for (const key of path.slice(0, -1)) {
    const next = (at as Record<string | number, unknown>)[key];
    if (next === null || typeof next !== "object") break;
    at = next;
    depth++;
  }
  return depth;
}

/** Refuses an edited spec that `plan` or `stage` would refuse for its kind. */
function requireValidSpec(spec: Record<string, unknown>, registry: ExtensionRegistry): void {
  const refuse = (error: unknown): never => {
    throw new SpecFieldError("field", (error as Error).message, { cause: error });
  };
  if (typeof spec["kind"] !== "string")
    refuse(new Error(`the spec's "kind" must be a string naming an asset kind`));
  const kind = spec["kind"] as string;
  try {
    registry.requireKind(kind);
    const generator = registry.kinds.find((g) => g.kind === kind);
    if (!generator) throw new InputError(`no generator handles asset kind "${kind}"`);
    validateKindSpec(generator, spec as unknown as AssetSpec);
  } catch (error) {
    refuse(error);
  }
}

/** What `change` does to the spec at `specPath`, with nothing written. */
export async function planSpecEdit(
  specPath: string,
  change: SpecChange,
  registry: ExtensionRegistry = CORE_REGISTRY,
): Promise<SpecEditPlan> {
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
  const path = pathOf(was, change.field, remove);
  if (remove && !Object.hasOwn(valueAt(was, path.slice(0, -1)) ?? {}, path.at(-1)!))
    throw new SpecFieldError("field", `${change.field} is not in ${spec}; nothing to remove`);
  // A set under objects the spec lacks adds them, as one entry of the deepest object it has.
  const depth = holderDepth(was, path);
  const at = path.slice(0, depth + 1);
  const value = path
    .slice(depth + 1)
    .reduceRight<unknown>((inner, key) => ({ [key]: inner }), change.value);
  if (!remove && path.slice(depth + 1).some((key) => typeof key === "number"))
    throw new SpecFieldError("field", `${change.field} indexes an array the spec does not have`);
  let edits: TextEdit[];
  try {
    edits = jsonEdits(source, at, remove ? undefined : value);
  } catch (error) {
    throw new SpecFieldError("field", (error as Error).message, { cause: error });
  }
  const text = applyTextEdits(source, edits);
  const now = parseObject(text, "field", `${spec} with ${change.field} changed`);
  requireValidSpec(now, registry);
  // Removing one of two equal items leaves the same value at the index: name the nearest
  // enclosing value that changed, so the person sees the change (["ear", "ear"] -> ["ear"]).
  let shown = path;
  while (
    shown.length > 1 &&
    text !== source &&
    JSON.stringify(valueAt(was, shown)) === JSON.stringify(valueAt(now, shown))
  )
    shown = shown.slice(0, -1);
  const before = valueAt(was, shown);
  const after = valueAt(now, shown);
  return {
    spec,
    path: spec,
    changed: text !== source,
    text,
    before: textHash(source),
    after: textHash(text),
    changes:
      JSON.stringify(before) === JSON.stringify(after)
        ? []
        : [{ path: shown === path ? change.field : shown.join("."), before, after }],
    diff: changedLines(source, edits),
  };
}

/** The write request that asks a person to confirm `plan`: each changed line, before and after. */
export const specEditRequest = (plan: SpecEditPlan, change: SpecChange): KindRequest =>
  editRequest(plan, "spec edit", "spec", change, `edit ${plan.spec}: change ${change.field}`);

/** The request again from a saved body, for `assetgrove confirm`; undefined when it no longer holds. */
export const rebuildSpecEditRequest = (
  body: Record<string, unknown>,
  registry: ExtensionRegistry = CORE_REGISTRY,
) =>
  rebuildEdit(
    body,
    "spec",
    (path: string, change: SpecChange) => planSpecEdit(path, change, registry),
    specEditRequest,
  );
