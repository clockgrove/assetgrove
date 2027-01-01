/**
 * What a kind may declare to check its own input: `specSchema` for every spec of the kind and
 * `profileSchema` for `kinds.<kind>` in the target profile. Neither may declare a routing field:
 * model, tier and price stay on the route in settings.
 */
import { z } from "zod";
import type { ZodType } from "zod";
import type { KindTraits } from "./frames.ts";
import { checkSpecValues } from "./paths.ts";
import { InputError } from "./errors.ts";
import { refuseSettingsBlocks } from "./shared-settings.ts";
import type { Generator } from "./generators/generator.ts";
import type { AssetSpec, TargetProfile } from "./types.ts";

/** Property names (lower-cased, without `-` and `_`) no kind schema may declare. */
export const FORBIDDEN_SCHEMA_FIELDS: readonly string[] = [
  "endpoint",
  "endpoints",
  "baseurl",
  "url",
  "urls",
  "model",
  "models",
  "provider",
  "providers",
  "provideroptions",
  "graph",
  "graphs",
  "command",
  "commands",
  "extensionsettings",
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isForbidden = (name: string): boolean =>
  FORBIDDEN_SCHEMA_FIELDS.includes(name.toLowerCase().replace(/[-_]/g, ""));

/** The spellings a key pattern is tried against: each forbidden field and its usual camel and snake forms. */
const FORBIDDEN_SPELLINGS: readonly string[] = [
  ...FORBIDDEN_SCHEMA_FIELDS,
  "baseURL",
  "baseUrl",
  "base_url",
  "base-url",
  "providerOptions",
  "provider_options",
  "provider-options",
  "extensionSettings",
  "extension_settings",
  "extension-settings",
];

/**
 * Names no routing field: a key pattern that matches these as well admits any name, like
 * `additionalProperties`, and so declares no field.
 */
const NEUTRAL_NAMES: readonly string[] = ["zzzz", "palette", "frames", "x1"];

/** The forbidden spelling a key pattern names, when it names one rather than admitting any key. */
function forbiddenByPattern(pattern: unknown): string | undefined {
  if (typeof pattern !== "string") return undefined;
  const regex = new RegExp(pattern, "u");
  if (NEUTRAL_NAMES.some((name) => regex.test(name))) return undefined;
  return FORBIDDEN_SPELLINGS.find((name) => regex.test(name));
}

/** The forbidden names a `propertyNames` schema admits: its `const`, `enum` and `pattern`. */
function forbiddenKeyNames(node: Record<string, unknown>): string | undefined {
  const names = [
    ...(typeof node["const"] === "string" ? [node["const"]] : []),
    ...(Array.isArray(node["enum"]) ? node["enum"].filter((v) => typeof v === "string") : []),
  ];
  return names.find(isForbidden) ?? forbiddenByPattern(node["pattern"]);
}

/**
 * The dotted path of the first field a JSON Schema node declares with a routing name: through
 * `properties`, `required`, `propertyNames` (const, enum, pattern) and `patternProperties`, at any
 * depth.
 */
function walk(node: unknown, path: string[]): string | undefined {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = walk(item, path);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isRecord(node)) return undefined;
  for (const [key, value] of Object.entries(node)) {
    let found: string | undefined;
    if (key === "properties" && isRecord(value)) {
      for (const [name, child] of Object.entries(value)) {
        if (isForbidden(name)) return [...path, name].join(".");
        found = walk(child, [...path, name]);
        if (found !== undefined) return found;
      }
    } else if (key === "patternProperties" && isRecord(value)) {
      for (const [pattern, child] of Object.entries(value)) {
        const name = forbiddenByPattern(pattern);
        if (name !== undefined) return [...path, name].join(".");
        found = walk(child, [...path, `/${pattern}/`]);
        if (found !== undefined) return found;
      }
    } else if (key === "propertyNames" && isRecord(value)) {
      const name = forbiddenKeyNames(value);
      if (name !== undefined) return [...path, name].join(".");
      found = walk(value, path);
    } else if (key === "required" && Array.isArray(value)) {
      const name = value.find((v): v is string => typeof v === "string" && isForbidden(v));
      if (name !== undefined) return [...path, name].join(".");
    } else if (key === "$defs" || key === "definitions") {
      if (isRecord(value))
        for (const child of Object.values(value)) {
          found = walk(child, path);
          if (found !== undefined) return found;
        }
    } else {
      found = walk(value, path);
    }
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The dotted path of the first routing field a schema declares, or undefined when it has none.
 * Both sides are read: what the schema accepts (`io: "input"`) and what it gives (`io: "output"`),
 * so a pipe or transform cannot hide a field on either side.
 */
export function forbiddenSchemaField(schema: ZodType): string | undefined {
  for (const io of ["input", "output"] as const) {
    const found = walk(z.toJSONSchema(schema, { unrepresentable: "any", io }), []);
    if (found !== undefined) return found;
  }
  return undefined;
}

const isZod = (schema: unknown): schema is ZodType =>
  typeof schema === "object" &&
  schema !== null &&
  typeof (schema as { safeParse?: unknown }).safeParse === "function";

/** Refuses, at load, a kind whose schemas are not zod schemas or declare a routing field. */
export function checkKindSchemas(kind: Generator, refuse: (why: string) => Error): void {
  for (const name of ["specSchema", "profileSchema"] as const) {
    const schema: unknown = kind[name];
    if (schema === undefined) continue;
    if (!isZod(schema)) throw refuse(`the ${name} of kind ${kind.kind} must be a zod schema`);
    let field: string | undefined;
    try {
      field = forbiddenSchemaField(schema);
    } catch (cause) {
      throw refuse(
        `the ${name} of kind ${kind.kind} cannot be inspected: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    if (field !== undefined)
      throw refuse(
        `the ${name} of kind ${kind.kind} declares "${field}", a routing field: model, tier and price stay on the route in settings (an endpoint, model, provider options, graph, command or extension settings is never a spec or profile field)`,
      );
  }
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + Number(a[i - 1] !== b[j - 1]));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/** Only top-level properties count, including the alternatives of a union such as speech. */
function declaredFields(node: unknown, fields: Set<string>): void {
  if (!isRecord(node)) return;
  if (isRecord(node["properties"]))
    for (const key of Object.keys(node["properties"])) fields.add(key);
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    const variants = node[key];
    if (Array.isArray(variants)) for (const variant of variants) declaredFields(variant, fields);
  }
}

function knownFields(
  profile: TargetProfile | undefined,
  schema: ZodType | undefined,
  reads: Set<string>,
): Set<string> {
  // Shared readers include frame layout, motion templates and fill-facings.
  for (const key of [
    "action",
    "anchor",
    "animationFamily",
    "assetId",
    "facing",
    "fields",
    "frames",
    "gait",
    "generateFacings",
    "keyPose",
    "kind",
    "look",
    "model",
    "subject",
    "template",
  ] satisfies (keyof AssetSpec)[])
    reads.add(key);
  for (const rule of profile?.rules ?? [])
    if (rule.kind === "required" && rule.source === "spec") reads.add(rule.field.split(".")[0]!);
  if (schema)
    declaredFields(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }), reads);
  return reads;
}

/** Commands that reuse an asset spec but need not render its handoff. */
export function checkCommandSpec(
  spec: AssetSpec,
  profile: TargetProfile,
  registry: KindTraits,
  requireValues = false,
): void {
  const reads = new Set<string>();
  checkSpecValues(profile, spec, requireValues ? undefined : () => {}, reads);
  checkSpecFields(
    spec,
    profile,
    registry.kinds.find((k) => k.kind === spec.kind)?.specSchema,
    reads,
  );
}

/** A recorded run may predate field checks. Keep the original intact and report obsolete keys. */
export function specForNewRound(
  spec: AssetSpec,
  profile: TargetProfile,
  schema: ZodType | undefined,
  log: (message: string) => void,
): AssetSpec {
  const reads = new Set<string>();
  checkSpecValues(profile, spec, undefined, reads);
  const known = knownFields(profile, schema, reads);
  const copy = { ...spec };
  for (const key of Object.keys(spec)) {
    if (known.has(key)) continue;
    log(`Omitting unread field "${key}" from the recorded spec for this round.`);
    Reflect.deleteProperty(copy, key);
  }
  return copy;
}

export function checkSpecFields(
  spec: AssetSpec,
  profile: TargetProfile,
  schema: ZodType | undefined,
  templateReads: Set<string> | "family",
): void {
  // Family templates and profile rules see a rebuilt spec, never the original extra keys.
  const reads =
    templateReads === "family"
      ? knownFields(undefined, schema, new Set())
      : knownFields(profile, schema, templateReads);
  for (const field of Object.keys(spec)) {
    if (reads.has(field)) continue;
    let closest = "";
    let best = Infinity;
    for (const candidate of reads) {
      const d = distance(field, candidate);
      if (d < best) {
        closest = candidate;
        best = d;
      }
    }
    const hint =
      templateReads === "family"
        ? ` Put extra values in "fields", for example "fields": {"region": "north"} read as {{spec.fields.region}}.`
        : "";
    throw new InputError(`Unread spec field "${field}". Did you mean "${closest}"?${hint}`);
  }
}

/** Refuses a spec its kind's `specSchema` does not accept, naming each field. */
export function validateKindSpec(kind: Generator, spec: AssetSpec): void {
  refuseSettingsBlocks(spec, `the ${kind.kind} spec`);
  if (kind.specSchema === undefined) return;
  const parsed = kind.specSchema.safeParse(spec);
  if (parsed.success) return;
  const issues = parsed.error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
  throw new InputError(`the ${kind.kind} spec is invalid: ${issues.join("; ")}`, {
    cause: parsed.error,
  });
}

/** Refuses a `kinds.<kind>` profile block its kind's `profileSchema` does not accept, excluding shared fields. */
export function validateKindProfile(
  kind: Generator,
  profile: TargetProfile,
  source?: string,
): void {
  const block: unknown = profile.kinds?.[kind.kind];
  if (block === undefined) return;
  const where = `target profile${source !== undefined ? ` ${source}` : ""}`;
  if (!isRecord(block)) throw new InputError(`${where} kinds.${kind.kind} must be an object`);
  const { values, layout: _layout, ...rest } = block;
  void _layout;
  if (values !== undefined && !isRecord(values))
    throw new InputError(`${where} kinds.${kind.kind}.values must be an object`);
  if (kind.profileSchema !== undefined) {
    const parsed = kind.profileSchema.safeParse(rest);
    if (parsed.success) return;
    const issues = parsed.error.issues.map((issue) => {
      const path = issue.path.map(String).join(".");
      return `${where} kinds.${kind.kind}${path ? `.${path}` : ""}: ${issue.message}`;
    });
    throw new InputError(issues.join("; "), { cause: parsed.error });
  }
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined)
    throw new InputError(
      `${where} kinds.${kind.kind} has unknown field "${unknown}"; kind ${kind.kind} declares no profile fields, so the block accepts only values and layout`,
    );
}
