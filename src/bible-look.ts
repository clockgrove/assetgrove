/**
 * A caller's look for `init`: the parts of a style bible a JSON file may set. Assetgrove only
 * validates the values and merges them over a preset; no model is called.
 */
import { readFile } from "node:fs/promises";
import { validateBible, type ArtBible } from "./bible.ts";
import { InputError } from "./errors.ts";

/** A refused look value; `field` is its dotted path in the look file. */
export class LookError extends InputError {
  readonly field: string;
  /** The values `field` takes, when it takes one of a fixed set. */
  readonly allowed: readonly string[] | undefined;

  constructor(field: string, problem: string, allowed?: readonly string[]) {
    super(problem.startsWith(`${field} `) ? problem : `${field}: ${problem}`);
    this.name = "LookError";
    this.field = field;
    this.allowed = allowed;
  }
}

type Obj = Record<string, unknown>;

const RENDERING = ["painterly", "naturalistic", "flat-cartoon", "pixel", "stylised-3d"];
const SHADING = ["soft", "cel-2-3-tone", "flat"];
const WEIGHT = ["none", "thin", "bold"];
const AUDIENCE = ["young-kids", "all-ages", "teen", "mature"];
const TOKEN_KEYS = ["palette", "light", "rim", "fog", "valueRange", "saturation", "outline"];
const TEXT_AXES = ["realism", "proportions", "detailDensity", "texture", "lightingKey"];

export async function readLook(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new LookError("look", `cannot read ${path} as JSON: ${(error as Error).message}`);
  }
}

function obj(value: unknown, field: string, allowed: readonly string[]): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new LookError(field, "must be an object");
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new LookError(
        field === "look" ? key : `${field}.${key}`,
        `unknown key; use ${allowed.join(", ")}`,
        allowed,
      );
  return value as Obj;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new LookError(field, "must be a non-empty string");
  return value;
}

function oneOf(value: unknown, field: string, values: readonly string[]): string {
  if (typeof value !== "string" || !values.includes(value))
    throw new LookError(field, `must be one of ${values.join(", ")}`, values);
  return value;
}

function texts(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new LookError(field, "must be a non-empty array of strings");
  return value.map((entry, i) => text(entry, `${field}[${i}]`));
}

function unit(value: unknown, field: string): number {
  if (typeof value !== "number" || !(value >= 0 && value <= 1))
    throw new LookError(field, "must be a number from 0 to 1");
  return value;
}

const ROLES = ["ground", "ink", "mid", "accent"];

/** A palette colour's `$extensions.assetgrove.role`; nothing else may sit in `$extensions`. */
function role(value: unknown, field: string): void {
  const base = `${field}.$extensions`;
  const extensions = obj(value, base, ["assetgrove"]);
  const own = obj(extensions["assetgrove"], `${base}.assetgrove`, ["role"]);
  oneOf(own["role"], `${base}.assetgrove.role`, ROLES);
}

function colour(value: unknown, field: string, inherited: unknown, withRole = false): void {
  const token = obj(value, field, [
    "$type",
    "$value",
    "$description",
    ...(withRole ? ["$extensions"] : []),
  ]);
  if (token["$extensions"] !== undefined) role(token["$extensions"], field);
  if ((token["$type"] ?? inherited) !== "color")
    throw new LookError(field, '$type must be "color"', ["color"]);
  const literal = token["$value"];
  if (typeof literal !== "object" || literal === null || Array.isArray(literal))
    throw new LookError(field, "must be a literal sRGB colour, not an alias");
  const v = obj(literal, `${field}.$value`, ["colorSpace", "components", "alpha", "hex"]);
  if (v["colorSpace"] !== "srgb") throw new LookError(field, 'colorSpace must be "srgb"', ["srgb"]);
  const parts = v["components"];
  if (!Array.isArray(parts) || parts.length !== 3)
    throw new LookError(field, "components must be three numbers from 0 to 1");
  parts.forEach((part) => unit(part, field));
  if (v["alpha"] !== undefined) unit(v["alpha"], field);
  if (v["hex"] === undefined) return;
  if (!(typeof v["hex"] === "string" && /^#[\da-f]{6}$/i.test(v["hex"])))
    throw new LookError(field, "hex must be a six-digit hex colour");
  const rounded = `#${(parts as number[])
    .map((part) =>
      Math.round(part * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
  if (v["hex"].toLowerCase() !== rounded)
    throw new LookError(field, `hex ${v["hex"]} disagrees with its components (${rounded})`);
}

/** A DTCG `number` token from 0 to 1, written with its `$type`. */
function numberToken(value: unknown, field: string): { $type: "number"; $value: number } {
  const token = obj(value, field, ["$type", "$value", "$description"]);
  if (token["$type"] !== undefined && token["$type"] !== "number")
    throw new LookError(field, '$type must be "number"', ["number"]);
  return { ...token, $type: "number", $value: unit(token["$value"], field) };
}

/** Merges the look's `min`/`max` number tokens for `tokens.<name>` and checks their order. */
function bounds(tokens: Obj, name: "valueRange" | "saturation", target: Obj): void {
  const field = `tokens.${name}`;
  const pair = obj(tokens[name], field, ["min", "max"]);
  const merged = { ...((target[name] as Obj | undefined) ?? {}) };
  for (const key of ["min", "max"] as const)
    if (pair[key] !== undefined) merged[key] = numberToken(pair[key], `${field}.${key}`);
  const min = (merged["min"] as Obj | undefined)?.["$value"];
  const max = (merged["max"] as Obj | undefined)?.["$value"];
  if (typeof min === "number" && typeof max === "number" && min > max)
    throw new LookError(field, `min ${min} is above max ${max}`);
  target[name] = merged;
}

function palette(value: unknown): void {
  const group = obj(value, "tokens.palette", Object.keys((value as Obj) ?? {}));
  if (group["$type"] !== undefined && group["$type"] !== "color")
    throw new LookError("tokens.palette", '$type must be "color"', ["color"]);
  const names = Object.keys(group).filter((name) => !name.startsWith("$"));
  if (names.length === 0) throw new LookError("tokens.palette", "must hold at least one colour");
  for (const name of names) {
    if (/[.{}]/.test(name))
      throw new LookError(`tokens.palette.${name}`, "name may not contain . { or }");
    colour(group[name], `tokens.palette.${name}`, group["$type"], true);
  }
}

/** Validates `look` and returns `base` with it merged in; `base` is not changed. */
export function applyLook(base: ArtBible, look: unknown): ArtBible {
  const top = obj(look, "look", [
    "axes",
    "tone",
    "tokens",
    "perspectiveDescription",
    "subjects",
    "adjustable",
    "colorRule",
  ]);
  const merged = structuredClone(base);
  if (top["axes"] !== undefined) {
    const axes = obj(top["axes"], "axes", ["rendering", "outline", "shading", ...TEXT_AXES]);
    const target = merged.axes as unknown as Obj;
    for (const [key, value] of Object.entries(axes)) {
      if (key === "rendering") target[key] = oneOf(value, "axes.rendering", RENDERING);
      else if (key === "shading") target[key] = oneOf(value, "axes.shading", SHADING);
      else if (key === "outline") {
        const outline = obj(value, "axes.outline", ["weight", "colour"]);
        if (outline["weight"] !== undefined)
          merged.axes.outline.weight = oneOf(
            outline["weight"],
            "axes.outline.weight",
            WEIGHT,
          ) as never;
        if (outline["colour"] !== undefined) {
          const reference = text(outline["colour"], "axes.outline.colour");
          if (!/^\{[^{}]+\}$/.test(reference))
            throw new LookError("axes.outline.colour", "must be a token reference like {outline}");
          merged.axes.outline.colour = reference;
        }
      } else target[key] = text(value, `axes.${key}`);
    }
  }
  if (top["tone"] !== undefined) {
    const tone = obj(top["tone"], "tone", ["audience", "moodRange", "contentLimits"]);
    if (tone["audience"] !== undefined)
      merged.tone.audience = oneOf(tone["audience"], "tone.audience", AUDIENCE) as never;
    if (tone["moodRange"] !== undefined)
      merged.tone.moodRange = texts(tone["moodRange"], "tone.moodRange");
    if (tone["contentLimits"] !== undefined)
      merged.tone.contentLimits = texts(tone["contentLimits"], "tone.contentLimits");
  }
  if (top["tokens"] !== undefined) {
    const tokens = obj(top["tokens"], "tokens", TOKEN_KEYS);
    const target = merged.tokens;
    if (tokens["palette"] !== undefined) {
      palette(tokens["palette"]);
      target["palette"] = structuredClone(tokens["palette"]);
    }
    for (const name of ["light", "rim", "outline"] as const)
      if (tokens[name] !== undefined) {
        colour(tokens[name], `tokens.${name}`, undefined);
        target[name] = structuredClone(tokens[name]);
      }
    if (tokens["fog"] !== undefined) {
      const fog = obj(tokens["fog"], "tokens.fog", ["colour", "density"]);
      const into = { ...((target["fog"] as Obj | undefined) ?? {}) };
      if (fog["colour"] !== undefined) {
        colour(fog["colour"], "tokens.fog.colour", undefined);
        into["colour"] = structuredClone(fog["colour"]);
      }
      if (fog["density"] !== undefined)
        into["density"] = numberToken(fog["density"], "tokens.fog.density");
      target["fog"] = into;
    }
    if (tokens["valueRange"] !== undefined) bounds(tokens, "valueRange", target);
    if (tokens["saturation"] !== undefined) bounds(tokens, "saturation", target);
  }
  if (top["colorRule"] !== undefined)
    merged.colorRule = oneOf(top["colorRule"], "colorRule", ["full", "palette"]) as never;
  if (top["perspectiveDescription"] !== undefined)
    merged.perspectiveDescription = text(top["perspectiveDescription"], "perspectiveDescription");
  if (top["subjects"] !== undefined) {
    const subjects = obj(top["subjects"], "subjects", Object.keys((top["subjects"] as Obj) ?? {}));
    merged.subjects = structuredClone(subjects) as NonNullable<ArtBible["subjects"]>;
  }
  if (top["adjustable"] !== undefined) {
    const adjustable = obj(
      top["adjustable"],
      "adjustable",
      Object.keys((top["adjustable"] as Obj) ?? {}),
    );
    texts(adjustable["mood"], "adjustable.mood");
    merged.adjustable = structuredClone(adjustable) as ArtBible["adjustable"];
  } else if ((top["tone"] as Obj | undefined)?.["moodRange"] !== undefined)
    merged.adjustable = { ...merged.adjustable, mood: [...merged.tone.moodRange] };
  for (const mood of merged.adjustable.mood)
    if (!merged.tone.moodRange.includes(mood))
      throw new LookError("adjustable.mood", `${mood} is outside tone.moodRange`);
  try {
    validateBible(merged);
  } catch (error) {
    if (!(error instanceof InputError) || error instanceof LookError) throw error;
    throw new LookError(lookField(error.message, merged, top), error.message);
  }
  return merged;
}

const BARE_FIELDS: Record<string, string> = {
  rendering: "axes.rendering",
  shading: "axes.shading",
  "outline.weight": "axes.outline.weight",
  "outline.colour": "axes.outline.colour",
  audience: "tone.audience",
  moodRange: "tone.moodRange",
  contentLimits: "tone.contentLimits",
};

/** The look field a refusal from `validateBible` concerns, read from its message. */
function lookField(message: string, merged: ArtBible, top: Obj): string {
  const outline = merged.axes.outline.colour.slice(1, -1);
  const outlineField =
    (top["axes"] as Obj | undefined)?.["outline"] !== undefined &&
    ((top["axes"] as Obj)["outline"] as Obj)["colour"] !== undefined
      ? "axes.outline.colour"
      : "tokens.palette";
  if (message.startsWith(`tokens.${outline} `) || message.endsWith(` ${outline}`))
    return outlineField;
  if (/^(?:bible )?palette /.test(message)) return "tokens.palette";
  if (message.startsWith("adjustable moods")) return "adjustable.mood";
  const path = /^(?:invalid )?([\w$-]+(?:(?:\.[\w$-]+)|\[\d+\])*)/.exec(message)?.[1] ?? "";
  for (const [bare, field] of Object.entries(BARE_FIELDS))
    if (path === bare || path.startsWith(`${bare}.`)) return field;
  const head = path.split(/[.[]/)[0] ?? "";
  if (["axes", "tone", "tokens", "subjects", "adjustable", "perspectiveDescription"].includes(head))
    return path.replace(/\.(min|max)$/, "");
  return "look";
}

/** The bible's fields at origin granularity: `axes.<axis>`, `tone.<key>`, `tokens.<name>`, other keys whole. */
function fieldPaths(data: object): string[] {
  const paths: string[] = [];
  const record = (value: unknown): value is Obj =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  for (const [key, value] of Object.entries(data)) {
    if (key === "world" || key === "referenceLicense") continue;
    if (!record(value) || !["axes", "tone", "tokens"].includes(key)) paths.push(key);
    else
      for (const [name, inner] of Object.entries(value)) {
        const split =
          (key === "axes" && name === "outline") ||
          (key === "tokens" && ["fog", "valueRange", "saturation"].includes(name));
        if (split && record(inner))
          paths.push(...Object.keys(inner).map((part) => `${key}.${name}.${part}`));
        else paths.push(`${key}.${name}`);
      }
  }
  return paths;
}

/** Which of the merged bible's fields the look set and which came from the preset, each sorted. */
export function lookOrigins(
  merged: ArtBible,
  look: unknown,
): { fromLook: string[]; fromPreset: string[] } {
  const set = new Set(look === undefined ? [] : fieldPaths(look as object));
  const top = (look ?? {}) as Obj;
  if (
    top["adjustable"] !== undefined ||
    (top["tone"] as Obj | undefined)?.["moodRange"] !== undefined
  )
    set.add("adjustable");
  const all = fieldPaths(merged).sort();
  return { fromLook: all.filter((p) => set.has(p)), fromPreset: all.filter((p) => !set.has(p)) };
}
