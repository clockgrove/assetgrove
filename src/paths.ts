/**
 * Path rules for every OS (design section 14). Relative paths in records and JSON output use `/`,
 * and readers accept `/` only. A set of writes in which two name the same file or differ only by
 * case, or a written path segment Windows cannot hold, is refused as invalid input before anything
 * is written, so a run behaves the same on case-insensitive file systems and on Windows, where `:`
 * names an alternate data stream. Long paths need nothing here: on Windows, Node's fs namespaces
 * absolute paths itself.
 */
import { posix, relative, resolve, sep } from "node:path";
import { AUDIO_KINDS } from "./audio/profile.ts";
import { InputError } from "./errors.ts";
import { DEFAULT_HANDOFF } from "./handoff/presets/index.ts";
import type { LibraryOrigin } from "./origin.ts";
import { lookup } from "./template.ts";
import { staticPrefix, within } from "./library/write.ts";
import { libraryPath } from "./library/paths.ts";
import type { AssetSpec, Provenance, TargetProfile } from "./types.ts";

/** `rel` as records and JSON output carry it: `/`-separated. */
export function recordPath(rel: string): string {
  return sep === "/" ? rel : rel.split(sep).join("/");
}

/** `path` relative to `root`, as a record path. */
export function relativeRecordPath(root: string, path: string): string {
  return recordPath(relative(root, path));
}

/** A relative path read from a record: `/`-separated only. */
export function readRecordPath(rel: string, what = "record path"): string {
  if (rel.includes("\\")) {
    throw new InputError(`${what} "${rel}" must use "/" separators`);
  }
  return rel;
}

/**
 * `name` as one file-name segment: lower-case letters, digits and hyphens, every other run of
 * characters (`:` and `/` included) one hyphen. Core asset kinds pass unchanged; `ext:tile`
 * becomes `ext-tile`; a name with nothing left becomes `kind`.
 */
export function safeSegment(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "kind"
  );
}

/** Windows device names, which name no file with or without an extension. */
const RESERVED_NAME =
  /^(con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(\..*)?$/i;

/** Why Windows cannot hold `segment` as a file or directory name, or undefined when it can. */
function windowsProblem(segment: string): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the pattern matches control characters on purpose
  const bad = /[<>:"|?*\\\u0000-\u001f]/.exec(segment);
  if (bad) return `has ${JSON.stringify(bad[0])} in "${segment}"`;
  if (/[. ]$/.test(segment) && segment !== "." && segment !== "..") {
    return `ends "${segment}" with a dot or a space`;
  }
  if (RESERVED_NAME.test(segment)) return `names the reserved device "${segment}"`;
  return undefined;
}

/**
 * `name` as one file-name segment `windowsProblem` accepts: each character Windows refuses
 * (`<>:"|?*`, a backslash, a control character) and `/` becomes `-`, a trailing dot or space
 * becomes `-`, a device name gets a `_` prefix, and `""`, `.` and `..` become `artifact`.
 */
export function safeFileName(name: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the pattern matches control characters on purpose
  let safe = name.replace(/[<>:"|?*\\/\u0000-\u001f]/g, "-");
  if (safe === "" || safe === "." || safe === "..") return "artifact";
  safe = safe.replace(/[. ]$/, "-");
  if (RESERVED_NAME.test(safe)) safe = `_${safe}`;
  return safe;
}

/**
 * Run-relative record paths for a candidate's artifacts in `dir`: the last segment of each name,
 * made safe and unique ignoring case (`a.png`, `A.png` -> `a.png`, `A-2.png`). `artifactNames`
 * lists each file written under a name other than the name's last `/` segment, which is what was
 * written before names were mapped; so `sub\file.png` is listed and `dir/file.png` is not.
 */
export function artifactPaths(dir: string, named: ReadonlyArray<{ name: string }> = []) {
  const used = new Set<string>();
  const artifacts: string[] = [];
  const artifactNames: Array<{ file: string; original: string }> = [];
  function add(name: string): string {
    const given = name.split(/[\\/]/).pop() ?? "";
    const safe = safeFileName(given);
    let unique = safe;
    const dot = safe.lastIndexOf(".");
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const extension = dot > 0 ? safe.slice(dot) : "";
    for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${stem}-${n}${extension}`;
    used.add(unique.toLowerCase());
    const file = posix.join(dir, unique);
    artifacts.push(file);
    if (unique !== name.split("/").pop()) artifactNames.push({ file, original: name });
    return file;
  }
  for (const { name } of named) add(name);
  return { artifacts, artifactNames, add };
}

/**
 * Refuses, before anything is written, a set of `/`-separated relative paths in which two name the
 * same file or differ only by case, or a segment Windows cannot hold: one with `<>:"|?*`, a
 * backslash or a control character, one ending in a dot or a space, or a device name such as `con`
 * or `lpt1.txt`. The rules hold on every OS, so a target checked out anywhere holds every file.
 */
export function checkWrites(rels: readonly string[]): void {
  const seen = new Map<string, string>();
  for (const rel of rels) {
    for (const segment of rel.split("/")) {
      const problem = windowsProblem(segment);
      if (problem !== undefined) throw new InputError(`written path "${rel}" ${problem}`);
    }
    const normal = posix.normalize(rel);
    const key = normal.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined) {
      throw new InputError(
        other === normal
          ? `two writes name the same path "${normal}"`
          : `written paths "${other}" and "${normal}" differ only by case`,
      );
    }
    seen.set(key, normal);
  }
}

/** Search JSON in document order, including arrays, without a call-stack depth limit. */
function findInManifest<T>(root: unknown, matches: (value: unknown) => value is T): T | undefined {
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (matches(value)) return value;
    if (value !== null && typeof value === "object") {
      const children = Object.values(value);
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
    }
  }
  return undefined;
}

/** Whether the manifest template embeds the whole provenance record as "{{provenance}}". */
export function embedsProvenance(template: unknown): boolean {
  return (
    findInManifest(
      template,
      (value): value is string =>
        typeof value === "string" && /^\{\{\s*provenance\s*\}\}$/.test(value),
    ) !== undefined
  );
}

/** The first record in a sidecar or manifest. Readers check the fields they consume. */
export function findProvenance(value: unknown) {
  return findInManifest(
    value,
    (entry): entry is Provenance & Record<string, unknown> =>
      entry !== null &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      "route" in entry &&
      typeof entry.route === "string" &&
      "models" in entry &&
      Array.isArray(entry.models) &&
      "bibleVersion" in entry &&
      typeof entry.bibleVersion === "string" &&
      "license" in entry &&
      typeof entry.license === "string" &&
      "finishedAt" in entry &&
      typeof entry.finishedAt === "string",
  );
}

/**
 * The shared layout with this kind's media and optional manifest override. A sound has no animation
 * family: given its spec, a layout that names one uses the asset id, so one layout serves every kind.
 */
export function layoutFor(
  profile: TargetProfile,
  of: string | Pick<AssetSpec, "kind" | "assetId" | "animationFamily" | "fields">,
): TargetProfile["layout"] {
  const kind = typeof of === "string" ? of : of.kind;
  const override = profile.kinds?.[kind]?.layout;
  const layout = override === undefined ? profile.layout : { ...profile.layout, ...override };
  if (
    typeof of === "string" ||
    !(AUDIO_KINDS as readonly string[]).includes(kind) ||
    (of.animationFamily ?? of.fields?.["animationFamily"]) !== undefined
  )
    return layout;
  return Object.fromEntries(
    Object.entries(layout ?? {}).map(([key, value]) => [
      key,
      typeof value === "string"
        ? value.replace(/\{\{\s*spec\.animationFamily\s*\}\}/g, "{{spec.assetId}}")
        : value,
    ]),
  ) as TargetProfile["layout"];
}

/**
 * Refuses a kind's layout override that renders outside the library root, naming the kind and the
 * field. Only overridden fields are checked; the root is `library.root` or the fixed prefix of the
 * shared `layout.media`. At profile load the default render fills `{{profile.*}}` from the
 * profile's values, name and style, and every other value with a plain segment.
 */
export function checkKindLayoutPaths(
  profile: TargetProfile,
  kind: string,
  render: (template: string) => string = loadRender(profile),
  targetDir?: string,
): void {
  const override = profile.kinds?.[kind]?.layout;
  if (override === undefined) return;
  const base = resolve(targetDir ?? ".");
  const shared = (profile.layout as Partial<TargetProfile["layout"]> | undefined)?.media;
  const rootTemplate =
    profile.library?.root ?? (typeof shared === "string" ? staticPrefix(shared) : undefined);
  if (rootTemplate === undefined) {
    throw new InputError(
      `kinds.${kind}.layout.media needs a library root: set library.root or layout.media`,
    );
  }
  const rootRel = rootTemplate.replaceAll("\\", "/");
  if (posix.isAbsolute(rootRel) || /^[a-z]:/i.test(rootRel)) {
    throw new InputError(`library.root "${rootRel}" must be a path inside the target`);
  }
  const root = resolve(base, rootRel);
  for (const field of ["media", "manifest"] as const) {
    const template = override[field];
    if (template === undefined) continue;
    const path = render(template);
    const normalized = path.replaceAll("\\", "/");
    if (
      posix.isAbsolute(normalized) ||
      /^[a-z]:/i.test(normalized) ||
      !within(root, resolve(base, normalized)) ||
      resolve(base, normalized) === root
    ) {
      throw new InputError(`kinds.${kind}.layout.${field} path "${path}" leaves the library root`);
    }
    if (targetDir !== undefined) {
      libraryPath(root, base, path, `kinds.${kind}.layout.${field}`);
    }
  }
}

function specValues(spec: AssetSpec) {
  return { ...spec.fields, ...spec };
}

/** Use only the values known at this phase. The declared licence belongs to the output. */
export function layoutValues(
  profile: TargetProfile,
  spec?: AssetSpec,
  kind?: LibraryOrigin["kind"],
  license?: string,
) {
  return {
    ...(kind !== undefined && { sourceKind: kind === "ai-generated" ? "generated" : kind }),
    ...(spec !== undefined && { spec: specValues(spec) }),
    profile: {
      ...profile.values,
      name: profile.name,
      ...(license !== undefined && { license }),
      ...(profile.style !== undefined && { style: profile.style }),
    },
  };
}

/** The load-time render: `{{profile.*}}` from the profile, any other value as `value`. */
function loadRender(profile: TargetProfile): (template: string) => string {
  const context = layoutValues(profile);
  return (template) =>
    template.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_, path: string) => {
      const value = path.startsWith("profile.") ? lookup(context, path) : undefined;
      if (value === undefined || value === null) return "value";
      return typeof value === "string" ? value : JSON.stringify(value);
    });
}

const SPEC_VALUE = /\{\{\s*spec\.([\w.-]+)(\?)?\s*\}\}/g;
const WHOLE_OPTIONAL = /^\{\{\s*[\w.-]+\?\s*\}\}$/;

/**
 * Refuses a profile whose layout (`media`, `manifest`, `provenance`) or manifest template names a
 * spec value this spec does not set, as `layout.media needs spec.animationFamily`. The manifest
 * template is checked only when the profile's hand-off lists the `manifest` preset, the one preset
 * that renders it. A whole-string `"{{spec.x?}}"` in the manifest is optional and passes. The hand-off renders the same values, so
 * this refusal comes before any paid call instead of as a render error at pick.
 */
export function checkSpecValues(
  profile: TargetProfile,
  spec: AssetSpec,
  missing: (path: string, message: string) => void = (_path, message) => {
    throw new InputError(message);
  },
): void {
  const values = specValues(spec);
  const check = (field: string, template: unknown): void => {
    if (typeof template === "string") {
      if (WHOLE_OPTIONAL.test(template)) return;
      // Inline, `{{spec.x?}}` is not a template value and renders as written.
      for (const [, path, optional] of template.matchAll(SPEC_VALUE)) {
        if (path !== undefined && !optional && lookup(values, path) === undefined) {
          missing(path, `${field} needs spec.${path}, which the spec does not set`);
        }
      }
    } else if (Array.isArray(template)) {
      template.forEach((item, i) => check(`${field}.${i}`, item));
    } else if (template !== null && typeof template === "object") {
      for (const [key, item] of Object.entries(template)) check(`${field}.${key}`, item);
    }
  };
  const layout = layoutFor(profile, spec) as Partial<TargetProfile["layout"]> | undefined;
  for (const key of ["media", "manifest", "provenance"] as const) {
    if (typeof layout?.[key] === "string") {
      const overridden =
        key !== "provenance" && profile.kinds?.[spec.kind]?.layout?.[key] !== undefined;
      check(overridden ? `kinds.${spec.kind}.layout.${key}` : `layout.${key}`, layout[key]);
    }
  }
  const handoff: unknown = profile.handoff ?? DEFAULT_HANDOFF;
  const appliesTo = (entry: { kinds?: unknown }, kind: string) =>
    !Array.isArray(entry.kinds) || entry.kinds.includes(kind);
  const rendersManifest =
    Array.isArray(handoff) &&
    handoff.some(
      (entry: unknown) =>
        entry !== null &&
        typeof entry === "object" &&
        (entry as { preset?: unknown }).preset === "manifest" &&
        appliesTo(entry as { kinds?: unknown }, spec.kind),
    );
  if (rendersManifest) check("manifest", profile.manifest);
}

/**
 * Refuses, before any paid call, a profile layout whose paths for this spec could never be written:
 * `media`, `manifest` and `provenance` are rendered from the spec and the profile, with each value
 * only known at hand-off standing in as its own name, and checked as the hand-off checks them.
 */
export function checkLayout(
  profile: TargetProfile,
  spec: AssetSpec,
  kind?: LibraryOrigin["kind"],
): void {
  checkSpecValues(profile, spec);
  const layout = layoutFor(profile, spec) as Partial<TargetProfile["layout"]> | undefined;
  if (typeof layout?.media !== "string" || typeof layout.manifest !== "string") return;
  const context = layoutValues(profile, spec, kind);
  const stub = (template: string) =>
    template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, path: string) => {
      const value = lookup(context, path);
      if (value === undefined) return path;
      return typeof value === "string" ? value : JSON.stringify(value);
    });
  checkKindLayoutPaths(profile, spec.kind, stub);
  const media = stub(layout.media);
  const rels = [media, stub(layout.manifest)];
  if (typeof layout.provenance === "string") rels.push(stub(layout.provenance));
  else if (!embedsProvenance(profile.manifest)) rels.push(`${media}.provenance.json`);
  const git = rels.find(inGitDir);
  if (git !== undefined) throw new InputError(`profile layout path "${git}" writes into .git`);
  checkWrites(rels);
}

/** Whether a relative path has a `.git` segment, in any case. */
export function inGitDir(rel: string): boolean {
  return rel.split(/[\\/]/).some((segment) => segment.toLowerCase() === ".git");
}
