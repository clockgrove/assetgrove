import { competingFigure, figureScope, writtenBuild } from "./proportions.ts";
import { isGitMarker } from "./git-marker.ts";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse, stringify } from "yaml";
import { homeDir } from "./env.ts";
import { InputError } from "./errors.ts";
import { formatLine, readFormat } from "./formats.ts";
import { IMAGE_USES, markBible } from "./local-use.ts";
import { refuseSettingsBlocks } from "./shared-settings.ts";
import type { ImageUse } from "./local-use.ts";
import type {
  BibleReference,
  ReferenceLicense,
  StyleReferenceEntry,
  SubjectBounds,
  SubjectKind,
} from "./types.ts";
import { SUBJECT_KINDS } from "./types.ts";

/** The kinds of Markdown bible a file can be: the project's BIBLE.md or a style preset. */
export type BibleKind = "style-bible" | "style-preset";

export interface IdentityLock {
  version: string;
  approved: true;
  turnaround: string;
  /** Further approved references of the character (paths relative to the bible), if any. */
  references?: string[];
  signatureFeatures: string[];
  /** A written build, independent of the approved visual references. */
  proportions?: string;
  /** A preset replaced this inherited value. Keep the original words until a subject edit. */
  inheritedProportions?: string;
  palette: string[];
  /** What the subject is; unset: a character (`subjects.<subject>.kind` wins where both are set). */
  kind?: SubjectKind;
  /** The subject's declared size (`subjects.<subject>.bounds` wins where both are set). */
  bounds?: SubjectBounds;
  /** Features that must stay on one side of the character, by the character's own left and right. */
  sidedFeatures?: { feature: string; side: "left" | "right" }[];
  /** `local`: the turnaround and every reference may be read and measured, never sent to a provider. */
  use?: ImageUse;
}
/**
 * A lock's signature features with the subject's `description` in them: kept as they are
 * when they hold it, else it takes the place of the feature that was the description before
 * (`previous`), else it comes first. Every other feature (one a person wrote) stays.
 */
export function describedFeatures(
  features: readonly string[],
  description: string,
  previous?: string,
): string[] {
  if (features.includes(description)) return [...features];
  const at = previous === undefined ? -1 : features.indexOf(previous);
  return at < 0
    ? [description, ...features]
    : features.map((feature, i) => (i === at ? description : feature));
}

/**
 * The version of a lock whose signature features changed without a new pick: `version` (any
 * earlier such suffix dropped) and `+features-<hash>`, the first 8 hex digits of the features'
 * sha256. A changed fingerprint is a new version (docs/generation-knobs.md).
 */
export function lockVersion(version: string, features: readonly string[]): string {
  const base = version.replace(/\+features-[0-9a-f]{8}$/, "");
  const hash = createHash("sha256").update(JSON.stringify(features)).digest("hex");
  return `${base}+features-${hash.slice(0, 8)}`;
}

/** The previous description survives a direct Markdown edit in the picked fingerprint. */
export function quotedDescription(lock: IdentityLock | undefined) {
  if (!lock?.proportions) return undefined;
  return lock.signatureFeatures.find((feature) => writtenBuild(feature) === lock.proportions);
}

/** Older picks copied the whole axis. Keep the stored words until a write, but never
 * present that copy as independent evidence of this character's identity. */
export function ownProportions(bible: ArtBible, subject: string) {
  const lock = bible.identities[subject];
  const value = lock?.proportions;
  if (!value || value === lock.inheritedProportions) return {};
  const description = bible.subjects?.[subject]?.description;
  if (value === writtenBuild(description)) return { proportions: value };
  if (description && quotedDescription(lock)) return {};
  if (
    value === bible.axes.proportions ||
    competingFigure(value, description ?? lock.signatureFeatures.join("; "))
  )
    return {};
  return { proportions: value };
}

export function bibleFigureScope(bible: ArtBible, subject?: string, kind?: string) {
  return figureScope(
    kind,
    subject === undefined
      ? undefined
      : (bible.subjects?.[subject]?.kind ?? bible.identities[subject]?.kind),
    subject !== undefined && Object.hasOwn(bible.identities, subject),
  );
}

export function figureDescription(bible: ArtBible, subject: string, picture?: string): string {
  const lock = bible.identities[subject];
  const entry = bible.subjects?.[subject];
  if ((entry?.kind ?? lock?.kind ?? "character") !== "character") return "";
  return [
    entry?.description,
    picture,
    ...(lock?.signatureFeatures ?? []).filter((f) => f !== subject),
    lock && ownProportions(bible, subject).proportions,
  ]
    .filter(Boolean)
    .join("; ");
}

export interface ArtBible {
  /** `assetgrove-style-bible/<n>` (or `assetgrove-style-preset/<n>` in a preset file). */
  format?: string;
  version: string;
  /** The licence of the listed references (SPDX, `LicenseRef-*` or `NOASSERTION`); required when it lists any. */
  referenceLicense?: string;
  world: string;
  preset: string;
  axes: {
    rendering: "painterly" | "naturalistic" | "flat-cartoon" | "pixel" | "stylised-3d";
    realism: string;
    proportions: string;
    outline: { weight: "none" | "thin" | "bold"; colour: string };
    shading: "soft" | "cel-2-3-tone" | "flat";
    detailDensity: string;
    texture: string;
    lightingKey: string;
  };
  tone: {
    audience: "young-kids" | "all-ages" | "teen" | "mature";
    moodRange: string[];
    contentLimits: string[];
  };
  /**
   * Looks per domain (characters, environment...), keyed by name: each overrides some axes for
   * assets whose spec names it. Anchors with a `look` are used only for that look.
   */
  looks?: Record<string, Partial<ArtBible["axes"]>>;
  anchors: { positive: BibleReference[]; negative: BibleReference[] };
  colorRule: "full" | "palette";
  tokens: Record<string, unknown>;
  adjustable: Record<string, string[] | { min: number; max: number }> & { mood: string[] };
  identities: Record<string, IdentityLock>;
  /**
   * Path (relative to the bible) of the perspective sample: the image whose camera angle every
   * stage, sheet and still matches. Optional; a request that sends the sample refuses without it.
   */
  perspective?: string;
  /** How the perspective sample's view is described, for vision QA (`isometric, three-quarter view`). */
  perspectiveDescription?: string;
  /**
   * A plain description per subject (characters, props), keyed as specs name them, with what it is
   * (`kind`, a character when unset) and its declared size (`bounds`), both optional.
   */
  subjects?: Record<string, { description: string; kind?: SubjectKind; bounds?: SubjectBounds }>;
  /** The game's approved art that may steer generation as style references. */
  styleReferences?: StyleReferenceEntry[];
  [section: string]: unknown;
}
export interface BibleDocument {
  path: string;
  dir: string;
  hash: string;
  data: ArtBible;
  prose: string;
}

type Obj = Record<string, unknown>;

/** An image entry's `use`, when it has one: one of `IMAGE_USES`. */
function imageUse(value: unknown, label: string): void {
  if (value !== undefined && !(IMAGE_USES as readonly unknown[]).includes(value))
    throw new InputError(
      `${label}.use must be ${IMAGE_USES.join(" or ")}, got ${JSON.stringify(value)}`,
    );
}
function object(value: unknown, label: string): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new InputError(`${label} must be an object`);
  return value as Obj;
}
function text(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "")
    throw new InputError(`${label} must be a nonempty string`);
}
function strings(value: unknown, label: string, empty = false): asserts value is string[] {
  if (!Array.isArray(value) || (!empty && !value.length))
    throw new InputError(`${label} must be an array of strings`);
  for (const entry of value) text(entry, label);
}
function choice(value: unknown, allowed: string[], label: string) {
  if (typeof value !== "string" || !allowed.includes(value))
    throw new InputError(`${label} must be one of ${allowed.join(", ")}`);
}
/** A subject's optional `kind` and `bounds`. */
function subjectShape(subject: Obj, label: string): void {
  if (subject["kind"] !== undefined) choice(subject["kind"], [...SUBJECT_KINDS], `${label}.kind`);
  if (subject["bounds"] !== undefined) {
    const bounds = object(subject["bounds"], `${label}.bounds`);
    for (const key of ["widthM", "heightM", "depthM"]) {
      const value = bounds[key];
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
        throw new InputError(`${label}.bounds.${key} must be a positive number of metres`);
    }
  }
}

function number(value: unknown, label: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new InputError(`${label} must be a finite number`);
}
function range(min: unknown, max: unknown, label: string) {
  number(min, label);
  number(max, label);
  if (min < 0 || max > 1 || min > max) throw new InputError(`${label} must be ordered within 0..1`);
}
function hex(value: unknown, label: string) {
  if (typeof value !== "string" || !/^#[\da-f]{6}$/i.test(value))
    throw new InputError(`${label} must be a six-digit hex colour`);
}

/** Validate the DTCG types used for art direction, including aliases and inherited group types. */
export function validateTokens(input: unknown): void {
  const root = object(input, "tokens");
  const tokens = new Map<string, { node: Obj; type: unknown }>();
  function collect(group: Obj, path: string[], inherited?: unknown) {
    const type = group["$type"] ?? inherited;
    for (const [name, value] of Object.entries(group)) {
      if (name.startsWith("$")) continue;
      if (/[.{}]/.test(name)) throw new InputError(`invalid DTCG token name ${name}`);
      const node = object(value, `token ${[...path, name].join(".")}`);
      const next = [...path, name];
      if ("$value" in node) {
        if (Object.keys(node).some((key) => !key.startsWith("$")))
          throw new InputError(`DTCG token ${next.join(".")} cannot also be a group`);
        tokens.set(next.join("."), { node, type: node["$type"] ?? type });
      } else collect(node, next, type);
    }
  }
  collect(root, []);
  const active = new Set<string>();
  const complete = new Map<string, unknown>();
  function validate(path: string): unknown {
    const entry = tokens.get(path);
    if (!entry) throw new InputError(`unknown DTCG alias ${path}`);
    if (active.has(path)) throw new InputError(`circular DTCG alias ${path}`);
    if (complete.has(path)) return complete.get(path);
    active.add(path);
    const { node } = entry;
    let type = entry.type;
    const value = node["$value"];
    if (typeof value === "string" && /^\{.+\}$/.test(value)) {
      const referredType = validate(value.slice(1, -1));
      if (node["$type"] !== undefined && node["$type"] !== referredType)
        throw new InputError(`DTCG alias ${path} has a different type`);
      type = node["$type"] ?? referredType;
    } else {
      const label = `DTCG ${path}`;
      switch (type) {
        case "color": {
          const c = object(value, label);
          choice(
            c["colorSpace"],
            [
              "srgb",
              "srgb-linear",
              "hsl",
              "hwb",
              "lab",
              "lch",
              "oklab",
              "oklch",
              "display-p3",
              "a98-rgb",
              "prophoto-rgb",
              "rec2020",
              "xyz-d50",
              "xyz-d65",
            ],
            `${label} colorSpace`,
          );
          if (!Array.isArray(c["components"]) || c["components"].length !== 3)
            throw new InputError(`${label} needs three components`);
          for (const v of c["components"]) if (v !== "none") number(v, label);
          if (
            ["srgb", "srgb-linear", "display-p3", "a98-rgb", "prophoto-rgb", "rec2020"].includes(
              c["colorSpace"] as string,
            )
          )
            for (const v of c["components"])
              if (v !== "none" && ((v as number) < 0 || (v as number) > 1))
                throw new InputError(`${label} RGB components must be 0..1`);
          if (c["alpha"] !== undefined) range(c["alpha"], c["alpha"], label);
          if (c["hex"] !== undefined) hex(c["hex"], label);
          break;
        }
        case "number":
          number(value, label);
          break;
        case "duration": {
          const duration = object(value, label);
          number(duration["value"], label);
          if (duration["value"] < 0) throw new InputError(`${label} duration must be nonnegative`);
          choice(duration["unit"], ["ms", "s"], label);
          break;
        }
        case "cubicBezier": {
          if (!Array.isArray(value) || value.length !== 4)
            throw new InputError(`${label} needs four values`);
          for (const v of value) number(v, label);
          range(value[0], value[0], label);
          range(value[2], value[2], label);
          break;
        }
        default:
          throw new InputError(`${label} uses unsupported DTCG type ${String(type)}`);
      }
    }
    active.delete(path);
    complete.set(path, type);
    return type;
  }
  for (const path of tokens.keys()) validate(path);
}

function tokenType(tokens: Obj, path: string, active = new Set<string>()): unknown {
  if (active.has(path)) throw new InputError(`circular DTCG alias ${path}`);
  active.add(path);
  let node: unknown = tokens;
  let inherited: unknown;
  for (const key of path.split(".")) {
    const group = object(node, `tokens.${path}`);
    inherited = group["$type"] ?? inherited;
    node = group[key];
  }
  const token = object(node, `tokens.${path}`);
  if (token["$type"] !== undefined) return token["$type"];
  const value = token["$value"];
  if (typeof value === "string" && /^\{.+\}$/.test(value))
    return tokenType(tokens, value.slice(1, -1), active);
  return inherited;
}
function tokenValue(tokens: Obj, path: string): unknown {
  let value: unknown = tokens;
  for (const key of path.split(".")) value = object(value, `tokens.${path}`)[key];
  const token = object(value, `tokens.${path}`);
  if (!("$value" in token)) throw new InputError(`tokens.${path} must be a DTCG token`);
  const result = token["$value"];
  return typeof result === "string" && /^\{.+\}$/.test(result)
    ? tokenValue(tokens, result.slice(1, -1))
    : result;
}
export function bibleInkNames(bible: ArtBible): string[] {
  const palette = object(bible.tokens["palette"], "tokens.palette");
  return Object.keys(palette).filter((name) => !name.startsWith("$"));
}
export function biblePalette(bible: ArtBible): string[] {
  return bibleInkNames(bible).map((name) => {
    if (tokenType(bible.tokens, `palette.${name}`) !== "color")
      throw new InputError("palette must use color tokens");
    const color = object(tokenValue(bible.tokens, `palette.${name}`), `palette.${name}`);
    if (color["colorSpace"] !== "srgb") throw new InputError("bible palette colours must use sRGB");
    const components = color["components"] as number[];
    if (components.some((v) => typeof v !== "number"))
      throw new InputError("palette colours cannot have missing components");
    return `#${components
      .map((v) =>
        Math.round(v * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  });
}
const AXIS_TEXT = ["realism", "proportions", "detailDensity", "texture", "lightingKey"];
function validateAxes(a: Obj, label: string, partial: boolean) {
  const has = (key: string) => !partial || a[key] !== undefined;
  for (const key of Object.keys(a))
    if (![...AXIS_TEXT, "rendering", "outline", "shading"].includes(key))
      throw new InputError(`${label}.${key} is not a style axis`);
  if (has("rendering"))
    choice(
      a["rendering"],
      ["painterly", "naturalistic", "flat-cartoon", "pixel", "stylised-3d"],
      "rendering",
    );
  for (const key of AXIS_TEXT) if (has(key)) text(a[key], `${label}.${key}`);
  if (has("outline")) {
    const outline = object(a["outline"], `${label}.outline`);
    choice(outline["weight"], ["none", "thin", "bold"], "outline.weight");
    text(outline["colour"], "outline.colour");
    if (!/^\{[^{}]+\}$/.test(outline["colour"] as string))
      throw new InputError("outline.colour must reference a DTCG color token");
  }
  if (has("shading")) choice(a["shading"], ["soft", "cel-2-3-tone", "flat"], "shading");
}
/**
 * The project root of a shared file in `dir`: the nearest ancestor (inclusive) holding `.git` or
 * `.assetgrove`, else `dir` itself. As in settings, the home directory is never a project root (it
 * would hold every private file), so the walk stops below it. Reference paths in shared files must
 * resolve inside the root.
 */
export function projectRoot(dir: string, home: string = homeDir()): string {
  return markedProjectRoots(dir, home).next().value ?? realish(resolve(dir));
}

/** Enclosing projects from nearest to outermost, excluding the home directory and its parents. */
export function* markedProjectRoots(
  dir: string,
  home: string = homeDir(),
): Generator<string, void> {
  const start = realish(resolve(dir));
  const stop = realish(resolve(home));
  for (let current = start; current !== stop; current = dirname(current)) {
    if (isGitMarker(join(current, ".git")) || existsSync(join(current, ".assetgrove")))
      yield current;
    if (dirname(current) === current) break;
  }
}

/** `path` with symlinks resolved as far as it exists, so a link cannot leave the root unseen. */
function realish(path: string): string {
  const missing: string[] = [];
  let current = path;
  while (!existsSync(current)) {
    if (dirname(current) === current) return path;
    missing.unshift(basename(current));
    current = dirname(current);
  }
  return join(realpathSync.native(current), ...missing);
}

/**
 * Refuses (exit 2 `invalid_input`) any of `paths`, relative to `baseDir`, that resolves outside the
 * project root of `baseDir`, so a shared file cannot send a private file from elsewhere.
 */
export function requireInsideProject(
  paths: string[],
  baseDir: string,
  source: string,
  home: string = homeDir(),
): void {
  const root = projectRoot(baseDir, home);
  for (const path of paths) {
    const full = realish(resolve(baseDir, path));
    const rel = relative(root, full);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      throw new InputError(
        `${source}: reference ${path} resolves outside the project root ${root}; move it into the project`,
      );
  }
}

/**
 * Checks the licence fields of a bible's reference images: the bible needs `referenceLicense`
 * when it lists any, and each reference's own `license`, when set, must be text.
 */
function checkReferenceLicense(
  referenceLicense: unknown,
  references: { path: string; license?: unknown }[],
  source: string,
): void {
  if (referenceLicense !== undefined) text(referenceLicense, `${source} referenceLicense`);
  for (const reference of references)
    if (reference.license !== undefined)
      text(reference.license, `${source} reference ${reference.path} license`);
  if (references.length && referenceLicense === undefined)
    throw new InputError(
      `${source} lists references but no referenceLicense; add "referenceLicense" (an SPDX ID, LicenseRef-* or NOASSERTION)`,
    );
}

/** Every reference image a Markdown bible lists: its anchors and its identity locks' images. */
/** The perspective sample as a reference, when the bible names one. */
export function perspectiveReference(bible: ArtBible): BibleReference[] {
  return bible.perspective === undefined ? [] : [{ path: bible.perspective, role: "perspective" }];
}
export function bibleReferences(bible: ArtBible): BibleReference[] {
  return [
    ...bible.anchors.positive,
    ...bible.anchors.negative,
    ...Object.values(bible.identities).flatMap((lock) => [
      { path: lock.turnaround, role: "turnaround" },
      ...(lock.references ?? []).map((path) => ({ path, role: "identity reference" })),
    ]),
  ];
}

/**
 * The licence of each listed reference, as provenance records it; empty when none is listed. Each
 * path is resolved against `bibleDir`, the bible's folder, so a hand-off judges it against the target.
 */
export function referenceLicenses(
  referenceLicense: string | undefined,
  references: BibleReference[],
  bibleDir: string,
): ReferenceLicense[] {
  return references.map((reference) => ({
    path: resolve(bibleDir, reference.path),
    role: reference.role,
    license: reference.license ?? referenceLicense ?? "NOASSERTION",
  }));
}

export function validateBible(input: unknown): ArtBible {
  refuseSettingsBlocks(input, "style bible");
  const b = object(input, "bible");
  for (const field of ["version", "world", "preset"]) text(b[field], field);
  const a = object(b["axes"], "axes");
  validateAxes(a, "axes", false);
  const outline = object(a["outline"], "outline");
  const looks = b["looks"] === undefined ? {} : object(b["looks"], "looks");
  for (const [name, look] of Object.entries(looks)) {
    text(name, "look name");
    validateAxes(object(look, `looks.${name}`), `looks.${name}`, true);
  }
  const tone = object(b["tone"], "tone");
  choice(tone["audience"], ["young-kids", "all-ages", "teen", "mature"], "audience");
  strings(tone["moodRange"], "moodRange");
  strings(tone["contentLimits"], "contentLimits");
  const anchors = object(b["anchors"], "anchors");
  for (const kind of ["positive", "negative"]) {
    if (!Array.isArray(anchors[kind])) throw new InputError(`anchors.${kind} must be an array`);
    for (const value of anchors[kind]) {
      const anchor = object(value, `anchor ${kind}`);
      text(anchor["path"], "anchor.path");
      text(anchor["role"], "anchor.role");
      if (anchor["subject"] !== undefined) text(anchor["subject"], "anchor.subject");
      if (anchor["view"] !== undefined) text(anchor["view"], "anchor.view");
      if (anchor["license"] !== undefined) text(anchor["license"], "anchor.license");
      imageUse(anchor["use"], `anchor ${String(anchor["path"])}`);
      if (anchor["look"] !== undefined && !Object.hasOwn(looks, anchor["look"] as string))
        throw new InputError(`anchor ${anchor["path"]} names undeclared look ${anchor["look"]}`);
    }
  }
  if (b["styleReferences"] !== undefined) {
    if (!Array.isArray(b["styleReferences"]))
      throw new InputError("styleReferences must be an array");
    const positive = new Set((anchors["positive"] as Obj[]).map((x) => x["path"]));
    b["styleReferences"].forEach((value, i) => {
      const label = `styleReferences[${i}]`;
      const entry = object(value, label);
      if ((entry["anchor"] === undefined) === (entry["asset"] === undefined))
        throw new InputError(`${label} needs exactly one of anchor and asset`);
      if (entry["anchor"] !== undefined) {
        text(entry["anchor"], `${label}.anchor`);
        if (!positive.has(entry["anchor"]))
          throw new InputError(
            `${label}.anchor ${entry["anchor"]} is not a listed positive anchor`,
          );
      } else text(entry["asset"], `${label}.asset`);
      choice(entry["rights"], ["own", "licensed"], `${label}.rights`);
      if (entry["kind"] !== undefined) text(entry["kind"], `${label}.kind`);
      imageUse(entry["use"], label);
      if (entry["look"] !== undefined && !Object.hasOwn(looks, entry["look"] as string))
        throw new InputError(`${label} names undeclared look ${entry["look"]}`);
    });
  }
  choice(b["colorRule"], ["full", "palette"], "colorRule");
  if (b["perspective"] !== undefined) text(b["perspective"], "perspective");
  if (b["perspectiveDescription"] !== undefined)
    text(b["perspectiveDescription"], "perspectiveDescription");
  if (b["subjects"] !== undefined)
    for (const [name, value] of Object.entries(object(b["subjects"], "subjects"))) {
      const subject = object(value, `subjects.${name}`);
      text(subject["description"], `subjects.${name}.description`);
      subjectShape(subject, `subjects.${name}`);
    }
  validateTokens(b["tokens"]);
  const tokens = object(b["tokens"], "tokens");
  const outlineTokens = [outline, ...Object.values(looks).map((l) => (l as Obj)["outline"])]
    .filter((o): o is Obj => o !== undefined)
    .map((o) => (o["colour"] as string).slice(1, -1));
  for (const p of ["light", "rim", "fog.colour", ...outlineTokens]) {
    if (tokenType(tokens, p) !== "color") throw new InputError(`tokens.${p} must have color type`);
    object(tokenValue(tokens, p), `tokens.${p}`);
  }
  for (const p of [
    "fog.density",
    "valueRange.min",
    "valueRange.max",
    "saturation.min",
    "saturation.max",
  ])
    if (tokenType(tokens, p) !== "number")
      throw new InputError(`tokens.${p} must have number type`);
  const density = tokenValue(tokens, "fog.density");
  range(density, density, "fog.density");
  range(tokenValue(tokens, "valueRange.min"), tokenValue(tokens, "valueRange.max"), "valueRange");
  range(tokenValue(tokens, "saturation.min"), tokenValue(tokens, "saturation.max"), "saturation");
  const adjustable = object(b["adjustable"], "adjustable");
  strings(adjustable["mood"], "adjustable.mood");
  const protectedFields = new Set([
    "audience",
    "tone",
    "palette",
    "colorRule",
    "identity",
    "identities",
    "contentLimits",
    "rendering",
    "proportions",
    "signatureFeatures",
    "turnaround",
  ]);
  for (const [key, value] of Object.entries(adjustable)) {
    if (protectedFields.has(key) || protectedFields.has(key.split(".")[0] as string))
      throw new InputError(`adjustable.${key} cannot override the constitution`);
    if (Array.isArray(value)) strings(value, `adjustable.${key}`);
    else {
      const bounds = object(value, `adjustable.${key}`);
      number(bounds["min"], `adjustable.${key}.min`);
      number(bounds["max"], `adjustable.${key}.max`);
      if (bounds["min"] > bounds["max"]) throw new InputError(`invalid adjustable.${key} bounds`);
      const tokenRange =
        key === "saturation"
          ? "saturation"
          : ["value", "valueRange"].includes(key)
            ? "valueRange"
            : undefined;
      if (
        tokenRange &&
        (bounds["min"] < (tokenValue(tokens, `${tokenRange}.min`) as number) ||
          bounds["max"] > (tokenValue(tokens, `${tokenRange}.max`) as number))
      )
        throw new InputError(`adjustable.${key} exceeds constitutional token bounds`);
    }
  }
  if (
    (adjustable["mood"] as string[]).some((mood) => !(tone["moodRange"] as string[]).includes(mood))
  )
    throw new InputError("adjustable moods must lie within tone.moodRange");
  const identities = object(b["identities"], "identities");
  for (const [name, value] of Object.entries(identities)) {
    const lock = object(value, `identity ${name}`);
    if (lock["approved"] !== true)
      throw new InputError(`identity ${name} needs an approved turnaround`);
    if (lock["inheritedProportions"] !== undefined)
      text(lock["inheritedProportions"], `identity.${name}.inheritedProportions`);
    if (lock["proportions"] !== undefined)
      text(lock["proportions"], `identity.${name}.proportions`);
    for (const key of ["version", "turnaround"]) text(lock[key], `identity.${name}.${key}`);
    strings(lock["signatureFeatures"], `identity.${name}.signatureFeatures`);
    strings(lock["palette"], `identity.${name}.palette`);
    if (lock["references"] !== undefined)
      strings(lock["references"], `identity.${name}.references`);
    imageUse(lock["use"], `identity.${name}`);
    for (const colour of lock["palette"] as string[]) hex(colour, `identity.${name}.palette`);
    if (lock["sidedFeatures"] !== undefined) {
      const sided = lock["sidedFeatures"];
      if (!Array.isArray(sided))
        throw new InputError(`identity.${name}.sidedFeatures must be an array`);
      for (const item of sided) {
        const entry = object(item, `identity.${name}.sidedFeatures entry`);
        text(entry["feature"], `identity.${name}.sidedFeatures.feature`);
        if (entry["side"] !== "left" && entry["side"] !== "right")
          throw new InputError(`identity.${name}.sidedFeatures.side must be "left" or "right"`);
      }
    }
    subjectShape(lock, `identity.${name}`);
  }
  const bible = b as unknown as ArtBible;
  if (!biblePalette(bible).length)
    throw new InputError("palette must contain at least one colour token");
  checkReferenceLicense(
    b["referenceLicense"],
    [...bibleReferences(bible), ...perspectiveReference(bible)],
    "bible",
  );
  return bible;
}
/** The front matter of a Markdown bible, unparsed, and the prose after it. */
export function splitFrontMatter(source: string): { front: string; prose: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source);
  if (!match) throw new InputError("style bible must be Markdown with YAML front matter");
  return { front: match[1] as string, prose: match[2] as string };
}
/**
 * Parses a Markdown bible: its front matter must carry the format line of `kind` (a refusal is
 * exit 2 `format_unsupported`), then the bible is validated.
 */
export function parseBible(
  source: string,
  kind: BibleKind = "style-bible",
  name = "style bible",
): { data: ArtBible; prose: string } {
  const { front, prose: body } = splitFrontMatter(source);
  try {
    let yaml: unknown;
    try {
      yaml = parse(front);
    } catch (error) {
      throw new InputError(`invalid bible YAML: ${(error as Error).message}`);
    }
    const data = validateBible(readFormat(kind, yaml, name).value);
    const prose = body;
    if (!/^##\s+Do['’]s and Don['’]ts\s*$/im.test(prose))
      throw new InputError("style bible must contain a Do's and Don'ts section");
    return { data, prose };
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`invalid bible YAML: ${(error as Error).message}`);
  }
}
/** Writes a Markdown bible with the current format line of `kind` first. */
export function serializeBible(
  data: ArtBible,
  prose: string,
  kind: BibleKind = "style-bible",
): string {
  const versioned = { format: formatLine(kind), ...data } as ArtBible;
  versioned.format = formatLine(kind);
  validateBible(versioned);
  return `---\n${stringify(versioned)}---\n${prose}`;
}
/**
 * Loads a Markdown bible of `kind`: format line, validation, and every reference path inside the
 * project root (exit 2 before any provider call).
 */
export async function loadBible(
  path: string,
  kind: BibleKind = "style-bible",
): Promise<BibleDocument> {
  const full = resolve(path);
  let source: string;
  try {
    source = await readFile(full, "utf8");
  } catch (error) {
    throw new InputError(`cannot read style bible ${full}`, { cause: error });
  }
  const parsed = parseBible(source, kind, full);
  requireInsideProject(
    [...bibleReferences(parsed.data), ...perspectiveReference(parsed.data)].map(
      (reference) => reference.path,
    ),
    dirname(full),
    full,
  );
  // Imported here: local-marks.ts reaches the project and library modules, which import this one.
  const { localAssetFiles } = await import("./local-marks.ts");
  markBible(full, dirname(full), parsed.data, await localAssetFiles(dirname(full), parsed.data));
  return {
    path: full,
    dir: dirname(full),
    hash: createHash("sha256").update(source).digest("hex"),
    ...parsed,
  };
}

const color = (hex: string) => ({
  $type: "color",
  $value: {
    colorSpace: "srgb",
    components: [1, 3, 5].map((n) => parseInt(hex.slice(n, n + 2), 16) / 255),
  },
});
const numeric = (value: number) => ({ $type: "number", $value: value });
function preset(
  rendering: ArtBible["axes"]["rendering"],
  shading: ArtBible["axes"]["shading"],
  audience: ArtBible["tone"]["audience"],
  texture: string,
  lightingKey: string,
): ArtBible {
  return {
    format: formatLine("style-bible"),
    version: "1",
    world: "Your world",
    preset: "",
    axes: {
      rendering,
      realism: "clearly stylised, original fictional forms",
      proportions: "readable silhouettes with expressive heads",
      outline: { weight: rendering === "flat-cartoon" ? "bold" : "none", colour: "{outline}" },
      shading,
      detailDensity: rendering === "flat-cartoon" ? "low" : "medium",
      texture,
      lightingKey,
    },
    tone: {
      audience,
      moodRange:
        audience === "young-kids"
          ? ["cheerful", "calm", "curious"]
          : ["warm", "calm", "mildly eerie"],
      contentLimits: ["no graphic violence", "no sexual content", "no hateful imagery"],
    },
    anchors: { positive: [], negative: [] },
    colorRule: "full",
    tokens: {
      palette: { ink: color("#292433"), warm: color("#c49b70"), cool: color("#7c93a8") },
      light: color("#fff0d6"),
      rim: color("#a6c4e8"),
      fog: { colour: color("#a1aabd"), density: numeric(0.1) },
      valueRange: { min: numeric(0.1), max: numeric(0.95) },
      saturation: { min: numeric(0.2), max: numeric(0.8) },
      outline: color("#292433"),
    },
    adjustable: {
      mood:
        audience === "young-kids"
          ? ["cheerful", "calm", "curious"]
          : ["warm", "calm", "mildly eerie"],
    },
    identities: {},
  };
}
export const BIBLE_PRESETS: Record<string, ArtBible> = {
  "cozy-storybook": preset(
    "painterly",
    "soft",
    "all-ages",
    "visible gentle brushwork, soft tactile surfaces",
    "soft diffuse warm key light",
  ),
  "flat-cartoon-kids": preset(
    "flat-cartoon",
    "flat",
    "young-kids",
    "clean solid colour regions, no surface grain",
    "even bright illumination",
  ),
  "dark-gritty-isometric": preset(
    "stylised-3d",
    "cel-2-3-tone",
    "teen",
    "weathered surfaces with restrained fine grain",
    "low-key directional light, isometric camera",
  ),
};
for (const [name, value] of Object.entries(BIBLE_PRESETS)) value.preset = name;
BIBLE_PRESETS["dark-gritty-isometric"]!.tone.moodRange = ["somber", "tense", "mildly eerie"];
BIBLE_PRESETS["dark-gritty-isometric"]!.adjustable.mood = ["somber", "tense", "mildly eerie"];
BIBLE_PRESETS["dark-gritty-isometric"]!.tokens["palette"] = {
  ink: color("#292433"),
  warm: color("#a3815d"),
  cool: color("#66798a"),
};
BIBLE_PRESETS["dark-gritty-isometric"]!.tokens["saturation"] = {
  min: numeric(0.1),
  max: numeric(0.5),
};
BIBLE_PRESETS["dark-gritty-isometric"]!.tokens["valueRange"] = {
  min: numeric(0.05),
  max: numeric(0.65),
};

export interface BibleWarning {
  field: string;
  message: string;
}

/** Palette colours outside the bible's value or saturation range; an `accent` role is exempt. */
export function paletteWarnings(bible: ArtBible): BibleWarning[] {
  const tokens = bible.tokens;
  const bound = (path: string) => tokenValue(tokens, path) as number;
  const checks = [
    { name: "value", min: bound("valueRange.min"), max: bound("valueRange.max") },
    { name: "saturation", min: bound("saturation.min"), max: bound("saturation.max") },
  ];
  const warnings: BibleWarning[] = [];
  for (const [name, token] of Object.entries(object(tokens["palette"], "tokens.palette"))) {
    if (name.startsWith("$")) continue;
    const extensions = (token as Obj)?.["$extensions"] as Obj | undefined;
    if ((extensions?.["assetgrove"] as Obj | undefined)?.["role"] === "accent") continue;
    const rgb = (
      object(tokenValue(tokens, `palette.${name}`), `palette.${name}`)["components"] as number[]
    ).slice(0, 3);
    const high = Math.max(...rgb);
    const measured = {
      value: high,
      saturation: high === 0 ? 0 : (high - Math.min(...rgb)) / high,
    };
    for (const { name: axis, min, max } of checks) {
      const got = measured[axis as keyof typeof measured];
      if (got < min || got > max)
        warnings.push({
          field: `tokens.palette.${name}`,
          message: `${name} has ${axis} ${pastBound(got, got < min ? min : max)}, outside the bible's ${axis} range ${min} to ${max}`,
        });
    }
  }
  return warnings;
}

/** A measured number with the fewest decimals (at least two) that still show it differs from the bound it crosses. */
function pastBound(got: number, bound: number): string {
  for (let digits = 2; digits < 10; digits++) {
    const shown = got.toFixed(digits);
    if (Number(shown) !== bound) return shown;
  }
  return String(got);
}

export async function describeBible(path: string) {
  const document = await loadBible(path);
  return {
    ...document.data,
    path: document.path,
    hash: document.hash,
    prose: document.prose,
    palette: biblePalette(document.data),
    presets: Object.keys(BIBLE_PRESETS),
    doDont: doDontSection(document.prose),
    warnings: paletteWarnings(document.data),
  };
}
export function doDontSection(prose: string): string {
  return (
    /^##\s+Do['’]s and Don['’]ts\s*\r?\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/im
      .exec(prose)?.[1]
      ?.trim() ?? ""
  );
}
/** The name, and folder, of the art-direction skill init writes (src/init.ts). */
export const ART_DIRECTION_SKILL = "assetgrove-art-direction";

/** The colours of the project's DESIGN.md, or undefined when it has none. Whether an asset is UI is decided by the caller. */
export async function loadDesignColors(directory: string): Promise<unknown | undefined> {
  let source: string;
  try {
    source = await readFile(join(directory, "DESIGN.md"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source);
  const blocks = [
    ...(front ? [front[1] as string] : []),
    ...Array.from(
      source.matchAll(/^```ya?ml[^\n]*\r?\n([\s\S]*?)^```\s*$/gm),
      (match) => match[1] as string,
    ),
  ];
  const colors: Obj = {};
  for (const block of blocks) {
    const parsed = parse(block);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const candidate = (parsed as Obj)["colors"];
    if (candidate !== undefined) Object.assign(colors, object(candidate, "DESIGN.md colors"));
  }
  return Object.keys(colors).length ? colors : undefined;
}
