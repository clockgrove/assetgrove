/**
 * init (design section 17): writes a target project's starter files and returns the steps a
 * person, or the agent for them, must take next. It never writes a key, the developer settings
 * file or a project-scope harness config, and it is idempotent: a second run changes nothing.
 */
import { lstatSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { sha256Hex } from "./library/canonical.ts";
import { EBU_R128_REFERENCE } from "./audio/profile.ts";
import { ART_DIRECTION_SKILL, type ArtBible, BIBLE_PRESETS, serializeBible } from "./bible.ts";
import { shellWord } from "./bible-edit.ts";
import { applyLook, LookError, lookOrigins, readLook } from "./bible-look.ts";
import {
  credentialRows,
  providerFacts,
  providerKeys,
  suggestedRoutes,
  type ProviderFacts,
} from "./dataflows.ts";
import { harnessConfigEnv, type Env } from "./env.ts";
import { InputError } from "./errors.ts";
import { formatLine } from "./formats.ts";
import { loadProfile } from "./inputs.ts";
import { realPathOf, isInside } from "./real-path.ts";
import { libraryConfig } from "./library/write.ts";
import {
  BLOCK_RULES,
  installLfsHooks,
  lfsHooksInstalled,
  lfsSize,
  lfsVersion,
  requireWorkTree,
  withBlock,
} from "./gitlfs.ts";
import { checkTrackedKeys, KeyTrackedError } from "./guard.ts";
import {
  adapterKeyEnv,
  HARNESSES,
  keyRecipe,
  markedHarness,
  paidRunsChecks,
  type Harness,
  type ProjectFile,
} from "./keys.ts";
import { type ExtensionRegistry } from "./extensions/registry.ts";
import { CORE_PACKAGE } from "./extensions/version.ts";
import { adapterOf, CORE_ADAPTERS, type ProviderAdapter } from "./providers/adapter.ts";
import { defaultRoutePrices, type RoutePrice } from "./prices.ts";
import { limitProviderIds, type RouteSuggestion, type SuggestedRoute } from "./providers/set.ts";
import { SENT_KINDS } from "./routes.ts";
import type { Settings } from "./settings.ts";
import type { TargetProfile } from "./types.ts";

/** Where init puts the art direction and prompt template, relative to the target. */
export const BIBLE_PATH = ".assetgrove/art-direction/BIBLE.md";
export const TEMPLATE_PATH = ".assetgrove/prompts/default.md";
export const PROFILE_PATH = ".assetgrove/profile.json";
/** The folders harnesses read skills from: Claude Code `.claude/skills`, Codex `.agents/skills`. */
export const SKILL_ROOTS = [".claude/skills", ".agents/skills"] as const;
/** The package's own skill, which init copies into each of `SKILL_ROOTS`. */
export const ASSETGROVE_SKILL = "assetgrove";
/** The default output folders init keeps out of Git. */
export const GITIGNORE_RULES = [
  ".assetgrove/runs/",
  ".assetgrove/imports/",
  ".assetgrove/animation/",
] as const;

function spriteProfile(size: number, crisp: boolean): TargetProfile {
  return {
    format: formatLine("target-profile"),
    name: "my-game",
    license: "NOASSERTION",
    style: crisp
      ? { alpha: { mode: "binary", threshold: 128 }, color: { rule: "full" }, edges: "crisp" }
      : { alpha: { mode: "soft" }, color: { rule: "full" }, edges: "antialiased" },
    values: { creator: "" },
    frames: { width: size, height: size, maxEdge: size * 8, durationMs: 250 },
    layout: {
      media: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
      manifest: "assets/manifests/{{spec.assetId}}/{{spec.animationFamily}}.json",
    },
    manifest: {
      assetManifestVersion: 1,
      maker: "{{maker?}}",
      assetId: "{{spec.assetId}}",
      animationFamily: "{{spec.animationFamily?}}",
      source: {
        kind: "{{sourceKind}}",
        path: "{{output.path}}",
        mediaType: "{{output.mediaType}}",
        creator: "{{profile.creator}}",
        tool: "assetgrove",
      },
      license: "{{profile.license}}",
      provenance: { prompt: "{{provenance.prompt}}", references: "{{provenance.referenceHashes}}" },
      frames: "{{output.frames?}}",
      anchor: "{{output.anchor?}}",
      bounds: "{{output.bounds?}}",
      palette: "{{output.palette?}}",
      contentHash: "{{output.sha256}}",
    },
    review: { path: "review.status", pending: "pending", write: false },
  } as TargetProfile;
}

/**
 * A profile for painted stills and scenes: soft alpha, no sprite frame size (a still keeps its own
 * size), and files keyed by the asset id alone.
 */
function paintedProfile(): TargetProfile {
  return {
    format: formatLine("target-profile"),
    name: "my-game",
    license: "NOASSERTION",
    style: { alpha: { mode: "soft" }, color: { rule: "full" }, edges: "antialiased" },
    values: { creator: "" },
    layout: {
      media: "assets/source/{{spec.assetId}}.{{output.extension}}",
      manifest: "assets/manifests/{{spec.assetId}}.json",
    },
    manifest: {
      assetManifestVersion: 1,
      maker: "{{maker?}}",
      assetId: "{{spec.assetId}}",
      source: {
        kind: "{{sourceKind}}",
        path: "{{output.path}}",
        mediaType: "{{output.mediaType}}",
        creator: "{{profile.creator}}",
        tool: "assetgrove",
      },
      license: "{{profile.license}}",
      provenance: { prompt: "{{provenance.prompt}}", references: "{{provenance.referenceHashes}}" },
      frames: "{{output.frames}}",
      bounds: "{{output.bounds}}",
      palette: "{{output.palette?}}",
      contentHash: "{{output.sha256}}",
    },
    review: { path: "review.status", pending: "pending", write: false },
  } as unknown as TargetProfile;
}

/**
 * A profile for 3D characters and props (docs/characters-3d.md, docs/props-3d.md): the `model3d`
 * section, no sprite frame size, and files keyed by the asset id alone, the manifest beside its
 * model inside the library root. The manifest's fields are the sample set's, the ones
 * docs/threejs.md reads (`source.path`, `bounds`, `clips`); clips are a character's alone, so
 * they are optional.
 */
function model3dProfile(): TargetProfile {
  return {
    format: formatLine("target-profile"),
    name: "my-game",
    license: "NOASSERTION",
    values: { creator: "" },
    model3d: {
      format: "glb",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      forward: "+z",
      units: "m",
    },
    layout: {
      media: "assets/source/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "assets/source/{{spec.assetId}}/{{spec.assetId}}.manifest.json",
    },
    manifest: {
      assetManifestVersion: 1,
      maker: "{{maker?}}",
      assetId: "{{spec.assetId}}",
      kind: "{{spec.kind}}",
      source: {
        kind: "{{sourceKind}}",
        digitalSourceType: "{{provenance.digitalSourceType?}}",
        path: "{{output.path}}",
        mediaType: "{{output.mediaType}}",
        creator: "{{profile.creator}}",
        tool: "assetgrove",
      },
      license: "{{profile.license}}",
      bounds: "{{output.bounds}}",
      triangles: "{{output.triangles}}",
      textureMaxPx: "{{output.textureMaxPx}}",
      materials: "{{output.materials}}",
      bones: "{{output.bones}}",
      lods: "{{output.lods}}",
      clips: "{{output.clips?}}",
      missingClips: "{{output.missingClips?}}",
      contentHash: "{{output.sha256}}",
    },
    review: { path: "review.status", pending: "pending", write: false },
  } as unknown as TargetProfile;
}

/** The target profile presets init starts from. */
export const PROFILE_PRESETS: Record<string, () => TargetProfile> = {
  "sprite-32": () => spriteProfile(32, true),
  "sprite-64": () => spriteProfile(64, false),
  painted: paintedProfile,
  "model-3d": model3dProfile,
};

/** The presets init uses when the caller names none. */
export const DEFAULT_PROFILE_PRESET = "sprite-32";
export const DEFAULT_STYLE_PRESET = "cozy-storybook";

/**
 * `axes.realism` when the subjects are real (pets, objects the developer owns): the look stays
 * stylised, and each subject keeps its own shape where the presets ask for invented forms.
 */
export const REAL_SUBJECTS_REALISM =
  "clearly stylised, faithful to each real subject's own shape, colours and markings";

/** What the written bible's `axes.realism` says, and which input set it. */
export interface RealismOrigin {
  field: "axes.realism";
  value: string;
  from: "look" | "realSubjects" | "stylePreset";
}

/** The options init filled because the caller left them out, with the value it used. */
export interface InitDefaults {
  profilePreset?: string;
  stylePreset?: string;
  world?: string;
}

export interface InitOptions {
  directory: string;
  /** Default {@link DEFAULT_PROFILE_PRESET}. */
  profilePreset?: string;
  /** Default {@link DEFAULT_STYLE_PRESET}; a `look` overrides what it sets. */
  stylePreset?: string;
  /** Default: the target directory's name. */
  world?: string;
  harness?: string;
  providers?: string[];
  overwrite?: boolean;
  /** A JSON file with the bible's look; what it leaves out comes from the style preset. */
  look?: string;
  /** The subjects are real: the bible and its presets get {@link REAL_SUBJECTS_REALISM}. */
  realSubjects?: boolean;
  /** Run `git lfs install --local` in the repository when its Git LFS hooks are not set. */
  lfsHooks?: boolean;
  /** Write nothing: report each file with the status the same call without it would give. */
  preview?: boolean;
}

export type FileRole =
  | "profile"
  | "bible"
  | "style-preset"
  | "template"
  | "skill"
  | "assetgrove-skill"
  | "gitignore"
  | "gitattributes";
/**
 * What init did to a file: `written` (it was absent), `changed` (shared rules changed or
 * an obsolete generated guide was removed), `overwritten` (it differed, with `overwrite`, or it is a file of
 * a packaged skill, which init keeps at its own version) or `unchanged`.
 * With `preview` nothing is written, and the status says what the same call without it would do:
 * `would-write`, `would-change`, `would-overwrite`, `unchanged`, or `conflict`, a differing file
 * that call would refuse.
 */
export type FileStatus =
  | "written"
  | "changed"
  | "overwritten"
  | "unchanged"
  | "would-write"
  | "would-change"
  | "would-overwrite"
  | "conflict";

const PREVIEW_STATUS = {
  written: "would-write",
  changed: "would-change",
  overwritten: "would-overwrite",
  unchanged: "unchanged",
} as const;

export interface InitFile {
  /** Absolute. */
  path: string;
  role: FileRole;
  status: FileStatus;
  /** Lines added or removed from shared rules or a retired guide. */
  adds?: string[];
  removes?: string[];
}

export type StepStatus = "done" | "refused" | "needs-person" | "to-run" | "notice";

export interface InitStep {
  id: string;
  status: StepStatus;
  detail: string;
  /** The MCP tool that does the step, when one does. */
  tool?: string;
  /** The CLI command that does the step, when one does. */
  command?: string;
  /** For a key step: the rules the recipe's step adds to the harness's user settings. */
  rules?: unknown;
  /** A key step's harness config keys and their values. */
  settings?: Record<string, boolean>;
  /** A key step's repository file for the agent to write, path relative to the repository. */
  projectFile?: ProjectFile;
  /**
   * For the settings step: the entries the settings' `roles` and `routes` need so that no
   * operation is left to two providers (`suggestRoutes`), for the person to add as given; both
   * empty when they need none.
   */
  suggestedRoles?: Record<string, SuggestedRoute>;
  suggestedRoutes?: Record<string, SuggestedRoute>;
  /** For the settings step: the route of the prompt-policy check with them, and whether a cut is measured for it. */
  promptPolicyRoute?: RouteSuggestion["promptPolicy"];
  /** For the settings step: the ids a `settings_change` limit takes as `provider` under these settings. */
  providerIds?: string[];
  /** For the settings step: the ids among `providerIds` whose adapter meters in credits with no default rate and whose settings have no `usdPerCredit`. */
  rates?: string[];
  /** For the retention notice: how a reference image leaves for a provider (src/image/sent.ts). */
  referenceImages?: { orientation: "applied"; metadata: "removed" };
}

export interface BibleQuestion {
  field: string;
  question: string;
}

/** A question for the audio block the developer answers; the agent puts it to them. */
export interface AudioQuestion {
  field: string;
  question: string;
  /** The values init offers, never writes. */
  offered: Record<string, number>;
  /** Where the offered numbers come from. */
  source: string;
}

/** One adapter a loaded extension pack brings, with where its data goes and the key it needs. */
export interface PackAdapter {
  adapter: string;
  extension: string;
  package: string;
  hosts: string[];
  endpointFromSettings: boolean;
  /**
   * The environment variable the adapter reads its key from: a configured provider's `keyEnv`,
   * else the adapter's default; null when neither names one.
   */
  keyEnv: string | null;
}

/**
 * One listed pack's settings as core hands them to it: its `extensionSettings` block parsed by its
 * `settingsSchema`, defaults filled; `{}` when it declares none. Init shows them and never writes them.
 */
export interface PackSettings {
  package: string;
  extension: string;
  settings: Record<string, unknown>;
}

/** The harness whose key steps init gives, and how it was chosen (as doctor's `harness`). */
export interface InitHarness {
  id: Harness;
  source: "argument" | "environment" | "default";
}

export interface InitResult {
  /** Each option init filled, with the value it used; `{}` when every one was passed. */
  defaults: InitDefaults;
  harness: InitHarness;
  steps: InitStep[];
  adapters: PackAdapter[];
  packSettings: PackSettings[];
  bibleQuestions: BibleQuestion[];
  audioQuestions: AudioQuestion[];
  /**
   * Each provider the project uses or will use (the settings' entries, `--providers`, else the
   * gateway): its account pages, key variable and whether this process sees it, limit kinds,
   * host, upstream vendors, routes and what they carry (`receives`, by `sentKinds`).
   */
  providers: ProviderFacts[];
  /** What each kind under a provider's `receives` is. */
  sentKinds: typeof SENT_KINDS;
  /** Each default route's list price, read from core's route table with no key. */
  prices: RoutePrice[];
  files: InitFile[];
  /** With `preview`: nothing was written, and each file's status says what a real run would do. */
  preview?: true;
  /** With `preview`: the differing files a real run would refuse without `overwrite`. */
  conflicts?: string[];
  /** With `preview`: the same call without it, as a command line and as the tool's arguments. */
  apply?: { command: string; mcp: { tool: "init"; arguments: Record<string, unknown> } };
  realism: RealismOrigin;
  /** With a look: the bible fields it set, and those the style preset did. */
  fromLook?: string[];
  fromPreset?: string[];
}

/** The questions the agent asks the developer to draft BIBLE.md with them. */
export const BIBLE_QUESTIONS: readonly BibleQuestion[] = [
  { field: "world", question: "What is the world called, and what is it about in one sentence?" },
  {
    field: "tone.audience",
    question: "Who is the game for: young kids, all ages, teens or adults?",
  },
  {
    field: "axes.rendering",
    question: "How is it drawn: pixel art, flat cartoon, painterly or stylised 3D?",
  },
  { field: "tokens.palette", question: "Which colours define the world? Name three to six." },
  { field: "tone.moodRange", question: "What moods should the art carry, and which never?" },
  {
    field: "anchors",
    question:
      "Which of your own images show the look to follow, and which show what to avoid? Paths inside this repository.",
  },
  { field: "tone.contentLimits", question: "What must never appear in the art?" },
  {
    field: "referenceLicense",
    question:
      "Under what licence are your reference images (an SPDX id, LicenseRef-* or NOASSERTION)?",
  },
];

/**
 * The questions for the audio block (docs/target-profile.md, "Audio"). The loudness block has no
 * default: init offers the EBU R128 reference and writes nothing.
 */
export const AUDIO_QUESTIONS: readonly AudioQuestion[] = [
  {
    field: "audio.loudness",
    question: `What loudness should audio masters have: the target (LUFS), the tolerance (LU), the true-peak ceiling (dBTP) and the encoder headroom (dB)? EBU R128's reference is ${EBU_R128_REFERENCE.target} LUFS and ${EBU_R128_REFERENCE.truePeakCeiling} dBTP. The block has no default: put the answer in the target profile's audio.loudness, or in the developer settings' audio.loudness for a headless setup. Audio kinds are refused at plan without it.`,
    offered: {
      target: EBU_R128_REFERENCE.target,
      truePeakCeiling: EBU_R128_REFERENCE.truePeakCeiling,
    },
    source: EBU_R128_REFERENCE.source,
  },
];

interface Desired {
  path: string;
  role: FileRole;
  content: string;
  /** Assetgrove's own file, kept at this version: a differing one is replaced, never refused. */
  managed?: true;
}

function bibleProse(world: string): string {
  return `# ${world} art direction\n\nGenerate original work using the axes and tokens above. Add rationale and reference images here.\n\n## Do's and Don'ts\n\nDo follow the positive anchors. Don't reproduce the negative anchors or violate content limits.\n`;
}

type ResolvedOptions = InitOptions &
  Required<Pick<InitOptions, "profilePreset" | "stylePreset" | "world">>;

/** The options with each one left out filled by its default, and which ones were. */
export function withDefaults(options: InitOptions): {
  options: ResolvedOptions;
  defaults: InitDefaults;
} {
  const defaults: InitDefaults = {};
  if (options.profilePreset === undefined) defaults.profilePreset = DEFAULT_PROFILE_PRESET;
  if (options.stylePreset === undefined) defaults.stylePreset = DEFAULT_STYLE_PRESET;
  if (options.world === undefined) defaults.world = basename(resolve(options.directory));
  return { options: { ...options, ...defaults } as ResolvedOptions, defaults };
}

/** A style preset, with the realism of real subjects when the caller says they are. */
function stylePreset(name: string, realSubjects: boolean | undefined): ArtBible {
  const style = BIBLE_PRESETS[name];
  if (!style)
    throw new InputError(
      `unknown style preset ${name}; use one of ${Object.keys(BIBLE_PRESETS).join(", ")}`,
    );
  const data = structuredClone(style);
  if (realSubjects) data.axes.realism = REAL_SUBJECTS_REALISM;
  return data;
}

/**
 * The BIBLE.md `init` writes for a preset, world and look, which fields the look set, and what
 * its realism axis says.
 */
export async function previewBible(options: {
  stylePreset: string;
  world?: string;
  look?: string;
  realSubjects?: boolean;
}): Promise<{ bible: string; fromLook: string[]; fromPreset: string[]; realism: RealismOrigin }> {
  let data = stylePreset(options.stylePreset, options.realSubjects);
  const world = options.world ?? "Your world";
  if (!world.trim()) throw new LookError("world", "must be a non-empty string");
  data.world = world;
  data.referenceLicense = "NOASSERTION";
  const look = options.look === undefined ? undefined : await readLook(options.look);
  if (look !== undefined) data = applyLook(data, look);
  const origins = lookOrigins(data, look);
  const from = origins.fromLook.includes("axes.realism")
    ? "look"
    : options.realSubjects
      ? "realSubjects"
      : "stylePreset";
  return {
    bible: serializeBible(data, bibleProse(world)),
    fromLook: origins.fromLook,
    fromPreset: origins.fromPreset.filter(
      (field) => from !== "realSubjects" || field !== "axes.realism",
    ),
    realism: { field: "axes.realism", value: data.axes.realism, from },
  };
}

/** Match the old init template exactly, including its world-specific YAML header. */
async function retiredGuides(directory: string, world: string): Promise<Change[]> {
  const header = `---\n${stringify({ name: "art-direction", description: `Load when generating or reviewing art for ${world}.` })}---\n`;
  const changes: Change[] = [];
  for (const root of SKILL_ROOTS) {
    const path = join(directory, root, "art-direction", "SKILL.md");
    if (
      !lstatSync(path, { throwIfNoEntry: false })?.isFile() ||
      realPathOf(path) !== join(realPathOf(directory), root, "art-direction", "SKILL.md")
    )
      continue;
    const before = await readFile(path, "utf8");
    const text = before.replaceAll("\r\n", "\n");
    if (
      text.startsWith(header) &&
      sha256Hex(text.slice(header.length)) ===
        "bcb9f405a24c400525f51f6db63f20980c96dfc28b8f1f13e1a5849f40ce8c0c"
    )
      changes.push({ path, role: "skill", before, content: "", retire: true, lines: true });
  }
  return changes;
}

/** Every project file init wants and its content, apart from .gitignore. */
async function desiredFiles(directory: string, options: ResolvedOptions): Promise<Desired[]> {
  const profile = PROFILE_PRESETS[options.profilePreset];
  if (!profile)
    throw new InputError(
      `unknown profile preset ${options.profilePreset}; use one of ${Object.keys(PROFILE_PRESETS).join(", ")}`,
    );
  if (!options.world.trim()) throw new InputError("world must be a non-empty string");
  const { bible } = await previewBible(options);
  const prose = bibleProse(options.world);
  const biblePath = join(directory, BIBLE_PATH);
  const skills = await readdir(CORE_SKILLS, { withFileTypes: true });
  const template = await readFile(join(CORE_SKILLS, ART_DIRECTION_SKILL, "default.md"), "utf8");
  return [
    {
      path: join(directory, PROFILE_PATH),
      role: "profile",
      content: `${JSON.stringify({ ...profile(), name: options.world }, null, 2)}\n`,
    },
    { path: biblePath, role: "bible", content: bible },
    ...Object.keys(BIBLE_PRESETS).map((name) => ({
      path: join(dirname(biblePath), "presets", `${name}.md`),
      role: "style-preset" as const,
      content: serializeBible(stylePreset(name, options.realSubjects), prose, "style-preset"),
    })),
    { path: join(directory, TEMPLATE_PATH), role: "template", content: template },
    ...(
      await Promise.all(
        skills
          .filter((entry) => entry.isDirectory())
          .map((entry) => skillFiles(directory, CORE_SKILLS, entry.name)),
      )
    ).flat(),
  ];
}

const CORE_SKILLS = fileURLToPath(new URL("../skills/", import.meta.url));

async function skillFiles(directory: string, source: string, name: string): Promise<Desired[]> {
  const root = join(source, name);
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
  const desired: Desired[] = [];
  for (const file of files) {
    const content = await readFile(join(root, file), "utf8");
    for (const target of SKILL_ROOTS)
      desired.push({
        path: join(directory, target, name, file),
        role: name === ART_DIRECTION_SKILL && file === "SKILL.md" ? "skill" : "assetgrove-skill",
        content,
        managed: true,
      });
  }
  return desired;
}

/** A pack may ship its own namesake skill. Never copy over another pack's guidance. */
export async function installPackSkill(
  directory: string,
  pack: string,
  name: string,
): Promise<void> {
  const source = join(pack, "skills");
  if ((await existing(join(source, name, "SKILL.md"))) === undefined) return;
  const desired = await skillFiles(directory, source, name);
  await applyChanges(await fileChanges(desired), {});
}

async function existing(path: string): Promise<string | undefined> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) throw new InputError(`refusing to overwrite ${path}: not a regular file`);
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** One file init wants in a given state: what is there now, and what it would hold. */
interface Change extends Desired {
  before: string | undefined;
  /** A file the developer shares with init, which only adds or replaces its own lines in it. */
  lines?: true;
  retire?: true;
}

const linesOf = (text: string) =>
  text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "");

// Git ignores trailing spaces in an ignore pattern, but leading spaces are literal.
function existingRules(text: string, role: "gitignore" | "gitattributes") {
  return new Set(
    linesOf(text).map((line) => (role === "gitignore" ? line.replace(/ +$/, "") : line.trim())),
  );
}

/** .gitignore with the output-folder rules it lacks; every other line is kept. */
async function gitignoreChange(directory: string): Promise<Change> {
  const path = join(directory, ".gitignore");
  const before = await existing(path);
  const text = before ?? "";
  const present = existingRules(text, "gitignore");
  const missing = GITIGNORE_RULES.filter((rule) => !present.has(rule));
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  const content =
    missing.length === 0
      ? text
      : `${text}${separator}${text === "" ? "" : "\n"}# Assetgrove output\n${missing.join("\n")}\n`;
  return { path, role: "gitignore", before, content, lines: true };
}

/** `<root>/.gitattributes` with the marked block put in; every other line is kept. */
async function gitattributesChange(root: string): Promise<Change> {
  const path = join(root, ".gitattributes");
  const before = await existing(path);
  return { path, role: "gitattributes", before, content: withBlock(before ?? ""), lines: true };
}

/** Every project file init wants, with what is there now, and .gitignore last. */
async function projectChanges(directory: string, options: ResolvedOptions): Promise<Change[]> {
  const desired = await desiredFiles(directory, options);
  return [
    ...(await fileChanges(desired)),
    ...(await retiredGuides(directory, options.world)),
    await gitignoreChange(directory),
  ];
}

function fileChanges(desired: Desired[]): Promise<Change[]> {
  return Promise.all(desired.map(async (file) => ({ ...file, before: await existing(file.path) })));
}

/**
 * The one place a change becomes a file: each absent file is written, an identical one left
 * alone, a shared file (`lines`) given the lines it lacks, and a differing one refused (exit 2,
 * before anything is written) unless `overwrite`. With `preview` nothing is written or refused:
 * each entry's status says what the same call without it would do.
 */
async function applyChanges(
  changes: Change[],
  options: { overwrite?: boolean; preview?: boolean },
): Promise<InitFile[]> {
  const differs = (c: Change) =>
    !c.lines && !c.managed && c.before !== undefined && c.before !== c.content;
  const conflicts = options.overwrite ? [] : changes.filter(differs);
  if (conflicts.length > 0 && !options.preview)
    throw new InitConflictError(conflicts.map((c) => c.path));
  const files: InitFile[] = [];
  for (const change of changes) {
    const { path, role, before, content } = change;
    const done: keyof typeof PREVIEW_STATUS =
      before === content
        ? "unchanged"
        : before === undefined
          ? "written"
          : change.lines
            ? "changed"
            : "overwritten";
    const status = !options.preview
      ? done
      : conflicts.includes(change)
        ? "conflict"
        : PREVIEW_STATUS[done];
    const was = new Set(linesOf(before ?? ""));
    const now = new Set(linesOf(content));
    files.push({
      path,
      role,
      status,
      ...(change.lines &&
        done !== "unchanged" && {
          adds: [...now].filter((line) => !was.has(line)),
          removes: [...was].filter((line) => !now.has(line)),
        }),
    });
    if (options.preview || done === "unchanged") continue;
    if (change.retire) {
      if ((await existing(path)) === before) await unlink(path);
      continue;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  return files;
}

/**
 * Writes the project files (`applyChanges`); .gitignore gains the rules it lacks. With `preview`
 * it writes nothing and reports what it would.
 */
export async function writeProjectFiles(given: InitOptions): Promise<InitFile[]> {
  const { options } = withDefaults(given);
  return applyChanges(await projectChanges(resolve(options.directory), options), options);
}

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;

/** The Git LFS steps: the install, the hooks, and the metering notice with the library's size. */
function gitSteps(root: string, lfsHooks: boolean, preview: boolean): InitStep[] {
  const version = lfsVersion(root);
  if (version === undefined) {
    return [
      {
        id: "git-lfs",
        status: "needs-person",
        command: "git lfs version",
        detail:
          "Git LFS is not installed. Install it (https://git-lfs.com), then run init again; library media goes through LFS and pick refuses media Git would not send there.",
      },
      {
        id: "notice.lfs-metering",
        status: "notice",
        detail:
          "Your Git host meters LFS storage and bandwidth. The library's current LFS size cannot be measured without git-lfs.",
      },
    ];
  }
  const steps: InitStep[] = [{ id: "git-lfs", status: "done", detail: `${version} is installed.` }];
  if (!lfsHooksInstalled(root)) {
    const manual = "Git LFS hooks are not installed in this repository.";
    const failure = lfsHooks && !preview ? installLfsHooks(root) : undefined;
    if (lfsHooks && preview)
      steps.push({
        id: "git-lfs-install",
        status: "to-run",
        command: "git lfs install --local",
        detail: `${manual} The same call without preview installs them.`,
      });
    else if (lfsHooks && failure === undefined)
      steps.push({
        id: "git-lfs-install",
        status: "done",
        command: "git lfs install --local",
        detail: "Git LFS hooks installed in this repository.",
      });
    else
      steps.push({
        id: "git-lfs-install",
        status: "needs-person",
        command: "git lfs install",
        detail:
          failure !== undefined
            ? `${manual} git lfs install --local failed (${failure.code}): ${failure.message}`
            : `${manual} Run git lfs install yourself; init does only with --lfs-hooks.`,
      });
  }
  steps.push({
    id: "notice.lfs-metering",
    status: "notice",
    detail: `Your Git host meters LFS storage and bandwidth. This library currently holds ${mib(lfsSize(root))} in LFS (committed objects under ${root}).`,
  });
  return steps;
}

/** The files step: what was written, or with `preview` what the same call without it would do. */
function filesStep(
  files: InitFile[],
  changed: number,
  conflicts: string[],
  preview: boolean,
): InitStep {
  const count = `${changed} project file${changed === 1 ? "" : "s"}`;
  if (!preview)
    return {
      id: "files",
      status: "done",
      detail:
        changed === 0
          ? "Every project file is already in place; nothing changed."
          : `${count} written; ${files.length - changed} unchanged.`,
    };
  if (conflicts.length > 0)
    return {
      id: "files",
      status: "refused",
      detail: `Preview: nothing was written. The same call without preview would refuse (exit 2 invalid_input) and write nothing: ${conflicts.join(", ")} differ${conflicts.length === 1 ? "s" : ""} from what init writes (conflicts). Add overwrite to replace them.`,
    };
  return {
    id: "files",
    status: "to-run",
    tool: "init",
    command: "init",
    detail:
      changed === 0
        ? "Preview: nothing was written, and every project file is already in place, so the same call without preview changes nothing."
        : `Preview: nothing was written. The same call without preview (apply) would write or change ${count} and leave ${files.length - changed} unchanged; files lists each with its status, and adds for the lines put in .gitignore and .gitattributes.`,
  };
}

/** The call that writes what a preview listed: the same options without `preview`. */
function applyCall(given: InitOptions & { gitOnly?: true }): NonNullable<InitResult["apply"]> {
  const { directory, providers, overwrite, realSubjects, lfsHooks, preview: _, ...text } = given;
  const args: Record<string, unknown> = {
    directory: resolve(directory),
    ...text,
    ...(providers !== undefined && { providers: providers.join(",") }),
    ...(realSubjects && { realSubjects: true }),
    ...(lfsHooks && { lfsHooks: true }),
    ...(overwrite && { overwrite: true }),
  };
  const flag = (name: string) => `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  const words = Object.entries(args).flatMap(([name, value]) =>
    value === true ? [flag(name)] : [flag(name), shellWord(String(value))],
  );
  return {
    command: ["assetgrove", "init", ...words, "--json"].join(" "),
    mcp: { tool: "init", arguments: args },
  };
}

/** Project files that differ from what init writes, refused without `overwrite` (exit 2). */
export class InitConflictError extends InputError {
  /** Each differing file, absolute. */
  readonly conflicts: string[];

  constructor(conflicts: string[]) {
    super(
      `refusing to overwrite ${conflicts.join(", ")}: they differ from what init writes; pass --overwrite to replace them`,
    );
    this.name = "InitConflictError";
    this.conflicts = conflicts;
  }
}

/** A refused init: the guard's refusal, with the steps so far. */
export class InitRefusedError extends KeyTrackedError {
  readonly steps: InitStep[];

  constructor(cause: KeyTrackedError) {
    super(cause.message, cause.files);
    this.name = "InitRefusedError";
    this.steps = [{ id: "guard", status: "refused", detail: cause.message }];
  }
}

/**
 * Checks the options that do not touch the disk: the providers, and the harness, which is the one
 * named, else the one whose documented marker `env` carries (`markedHarness`, as doctor infers it),
 * else claude-code.
 */
function checkOptions(
  options: InitOptions,
  adapters: readonly ProviderAdapter[],
  env: Env | undefined,
): InitHarness {
  const known = adapters.map((adapter) => adapter.id);
  for (const id of options.providers ?? [])
    if (!known.includes(id))
      throw new InputError(`unknown provider adapter ${id}; use one of ${known.join(", ")}`);
  const given = options.harness;
  if (given === undefined) {
    const marked = markedHarness(env);
    return marked
      ? { id: marked.id, source: "environment" }
      : { id: "claude-code", source: "default" };
  }
  if (!(HARNESSES as readonly string[]).includes(given))
    throw new InputError(`unknown harness ${given}; use one of ${HARNESSES.join(", ")}`);
  return { id: given as Harness, source: "argument" };
}

/**
 * The paid-runs step (`paidRunsChecks`): for the harness named, or for one whose session marker
 * this process's environment carries, which the step then names.
 */
function paidRunsSteps(
  harness: Harness | undefined,
  keyEnvs: readonly string[],
  env: Env | undefined,
): InitStep[] {
  return paidRunsChecks(harness, keyEnvs, env).map((check) => ({
    id: "paid-runs",
    status: check.status,
    detail: check.detail,
  }));
}

/** What init runs under: the settings, the environment and the loaded packs. */
interface ProjectContext {
  settings: Settings;
  env?: Env;
  extensions?: ExtensionRegistry;
}

function guardProject(directory: string, context: ProjectContext) {
  requireWorkTree(directory);
  try {
    checkTrackedKeys(directory, {
      settings: context.settings,
      ...(context.env && { env: context.env }),
      ...(context.extensions && { adapters: context.extensions.adapters }),
    });
  } catch (error) {
    if (error instanceof KeyTrackedError) throw new InitRefusedError(error);
    throw error;
  }
}

async function repairRules(
  path: string,
  role: "gitignore" | "gitattributes",
  rules: readonly string[],
): Promise<Change> {
  const before = await existing(path);
  const text = before ?? "";
  const present = existingRules(text, role);
  const missing = rules.filter((rule) => !present.has(rule));
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const separator = text === "" || text.endsWith("\n") ? "" : newline;
  // Put attribute defaults before local overrides such as an explicit -filter.
  const additions = missing.join(newline) + newline;
  const content = !missing.length
    ? text
    : role === "gitattributes"
      ? text.replace(/^\uFEFF?/, (bom) => bom + additions)
      : text + separator + additions;
  return { path, role, before, content, lines: true };
}

/** Repair the project's own library, even when it no longer matches any preset. */
export async function repairGit(directory: string, preview: boolean, context: ProjectContext) {
  directory = resolve(directory);
  guardProject(directory, context);
  const { value } = await loadProfile(join(directory, PROFILE_PATH));
  const { root } = libraryConfig(value, directory);
  if (!isInside(realPathOf(root), realPathOf(directory)))
    throw new InputError("library.root leaves the target directory");
  const files = await applyChanges(
    [
      await repairRules(join(directory, ".gitignore"), "gitignore", GITIGNORE_RULES),
      await repairRules(join(root, ".gitattributes"), "gitattributes", BLOCK_RULES),
    ],
    { preview },
  );
  return {
    files,
    ...(preview && { preview, conflicts: [], apply: applyCall({ directory, gitOnly: true }) }),
  };
}

/**
 * Runs init: the tracked-key guard on the target (a refusal throws InitRefusedError before
 * anything is written), the project files, then the steps that remain.
 */
export async function initProject(
  given: InitOptions,
  context: ProjectContext,
): Promise<InitResult> {
  const { options, defaults } = withDefaults(given);
  const adapters = context.extensions?.adapters ?? CORE_ADAPTERS;
  const chosen = checkOptions(options, adapters, context.env);
  const harness = chosen.id;
  const directory = resolve(options.directory);
  guardProject(directory, context);
  const changes = await projectChanges(directory, options);
  const root = libraryConfig(PROFILE_PRESETS[options.profilePreset]!(), directory).root;
  const files = await applyChanges([...changes, await gitattributesChange(root)], options);
  const { realism, fromLook, fromPreset } = await previewBible(options);
  const written = files.filter((f) => f.status !== "unchanged").length;
  const conflicts = files.filter((f) => f.status === "conflict").map((f) => f.path);
  const packAdapters = (context.extensions?.loaded ?? [])
    .filter((extension) => extension.package !== CORE_PACKAGE)
    .flatMap((extension) =>
      extension.adapters.flatMap((id): PackAdapter[] => {
        const adapter = adapters.find((a) => a.id === id);
        if (adapter === undefined) return [];
        return [
          {
            adapter: id,
            extension: extension.name,
            package: extension.package,
            hosts: [...adapter.fixedHosts],
            endpointFromSettings: adapter.endpointFromSettings,
            keyEnv: adapterKeyEnv(adapter, context.settings.providers, adapters) ?? null,
          },
        ];
      }),
    );
  const packSettings = (context.extensions?.loaded ?? [])
    .filter((extension) => extension.package !== CORE_PACKAGE)
    .map(
      (extension): PackSettings => ({
        package: extension.package,
        extension: extension.name,
        settings: { ...context.extensions?.packSettings.get(extension.package) },
      }),
    );
  const providers = options.providers ?? [];
  const providerIds = limitProviderIds(context.settings, providers, adapters);
  const rates = providerIds.filter((id) => {
    const credits = adapterOf(id, context.settings.providers[id] ?? {}, adapters)?.credits;
    return (
      credits !== undefined &&
      credits.defaultUsdPerCredit === undefined &&
      context.settings.providers[id]?.usdPerCredit === undefined
    );
  });
  const projection = {
    asked: providers,
    ...(context.env && { env: context.env }),
    adapters,
    ...(context.extensions && { operations: context.extensions.operations }),
  };
  const facts = providerFacts(context.settings, projection);
  // The keys keys and doctor ask and report: the same pack-aware list, apart from the routing
  // projection, which leaves out a requested pack adapter that has no entry yet.
  const keyed = providerKeys(context.settings, {
    asked: providers,
    packs: true,
    adapters,
    ...(context.env && { env: context.env }),
  })
    .flatMap(credentialRows)
    .filter((k) => k.keyEnv !== null);
  const recipe = keyRecipe(
    harness,
    {
      configDir: context.settings.configDir,
      stateDir: context.settings.stateDir,
      env: harnessConfigEnv(context.env),
    },
    adapters,
    context.settings.providers,
    keyed.length === 0
      ? undefined
      : {
          keyEnvs: [...new Set(keyed.map((k) => k.keyEnv!))],
          // Only the requested adapters: keys adds the settings' entries itself, and refuses an id
          // that is no adapter (a configured provider such as `hosted`).
          providerIds: providers.filter((id) => adapters.some((a) => a.id === id)),
          providers: facts.map((f) => ({
            id: f.providerId,
            host: f.host,
            hosts: f.hosts,
            keyEnv: f.keyEnv,
            keyAttachable: adapters.find((a) => a.id === f.adapter)?.keyAttachable === true,
          })),
        },
  );
  const suggested = suggestedRoutes(context.settings, projection);
  const among = facts.map((f) => f.providerId).join(", ");
  const routing =
    Object.keys({ ...suggested.roles, ...suggested.routes }).length === 0
      ? `No roles or routes entry is needed for ${among}: no operation has two providers to choose between, so each takes its one provider's default route (suggestedRoles and suggestedRoutes are empty).`
      : `Two or more of ${among} have a default route for the same operation, and a command that needs one exits 2 settings_invalid until the settings choose. suggestedRoles and suggestedRoutes are the entries to add under roles and routes, exactly as given, once the confirmation has written the providers' entries: each such operation goes to the first of them (--providers order, then the settings' entries) on that provider's own default model (the prompt-policy check to the first with a measured cut), and the settings then load. To choose another provider, run init with --providers in that order; an entry with another model needs its own estimatedCostUsd.`;
  const policy = suggested.promptPolicy;
  const unmeasured =
    policy !== null && !policy.measured
      ? ` No cut is measured for the prompt-policy check's route (${policy.provider}, ${policy.model}; promptPolicyRoute), so plan refuses a request with prompt text (exit 2 route_unavailable) until promptPolicy.cuts records one, or a provider with a measured route is added (policy/prompt-policy-cuts.json lists them; docs/prompt-policy.md).`
      : "";
  const unseen = facts
    .flatMap(credentialRows)
    .filter((f) => f.keyEnv !== null && !f.keySeen && !f.keyAttached);
  const steps: InitStep[] = [
    {
      id: "guard",
      status: "done",
      detail: "No file the target's repository tracks holds a key.",
    },
    filesStep(files, written, conflicts, options.preview === true),
    {
      id: "accounts",
      status: unseen.length > 0 ? "needs-person" : "done",
      detail:
        unseen.length > 0
          ? `This process sees no key for ${unseen.map((f) => `${f.providerId} (${f.keyEnv})`).join(", ")}. providers gives each one's signUpUrl, keyUrl and limitKinds: the person opens the account, makes the key and sets a limit there, then follows a key step below. doctor's keys says when the server sees it.`
          : "This process sees the key of every provider under providers.",
    },
    ...recipe.steps.map(
      (step): InitStep => ({
        id: step.id,
        status: "needs-person",
        detail: `${step.title}. ${step.text}`,
        ...(step.command && { command: step.command }),
        ...(step.rules && { rules: step.rules }),
        ...(step.settings && { settings: step.settings }),
        ...(step.projectFile && { projectFile: step.projectFile }),
      }),
    ),
    ...paidRunsSteps(
      chosen.source === "argument" ? harness : undefined,
      [
        ...adapters.flatMap((adapter) => adapter.defaultKeyEnv ?? []),
        ...keyed.flatMap((k) => k.accountIdEnv ?? []),
        ...Object.values(context.settings.providers).flatMap((entry) => entry.keyEnv ?? []),
      ],
      context.env,
    ),
    {
      id: "settings",
      status: "needs-person",
      tool: "settings_change",
      command: "settings change",
      detail: `The agent calls settings_change once so the person declares the caps and every provider's limit; only their one confirmation writes ${context.settings.path}.${providerIds.length > 0 ? ` Its limits argument takes one entry per provider, {provider, kind, usd, period}, with provider among ${providerIds.join(", ")} (providerIds); on the command line each is --limit provider=<id>,kind=<kind>,usd=<usd>,period=<period>. A limit confirmed for an id with no entry in the settings creates the entry.` : ""}${rates.length > 0 ? ` For ${rates.join(", ")} the agent adds a rates entry per id ({provider}, no value, or the person's rate) to that same settings_change call, so the form asks the person once; a rate left blank stays unset, and the spend and balance of those providers are then reported in credits, with dollar figures only estimates from list prices.` : ""} Provider endpoints, roles and routes are the person's hand edits per docs/settings.md. ${routing}${unmeasured}`,
      ...(providerIds.length > 0 && { providerIds }),
      ...(rates.length > 0 && { rates }),
      suggestedRoles: suggested.roles,
      suggestedRoutes: suggested.routes,
      promptPolicyRoute: policy,
    },
    ...gitSteps(root, options.lfsHooks === true, options.preview === true),
    {
      id: "spend-check",
      status: "to-run",
      tool: "spend",
      command: "spend check",
      detail:
        "Run spend check once the limit is declared: it shows, per provider, whether a limit is declared and whether the provider's reading verifies it.",
    },
    {
      id: "notice.auto-answer",
      status: "notice",
      detail:
        "A harness can be set to answer confirmation prompts automatically. Assetgrove cannot prevent that; the record of each pick says how it was confirmed.",
    },
    {
      id: "notice.retention",
      status: "notice",
      detail:
        "Providers may retain what they receive, including prompts and reference images. Every image is sent with its metadata removed: where and when it was taken and the device that took it (EXIF, XMP, IPTC) stay on this machine. A reference image (a photo, an anchor, a bible's or spec's reference) is sent as displayed. providers lists, per provider, its host, upstream vendors, each route's terms and what its routes carry (receives). prices lists each default route's price per unit.",
      referenceImages: { orientation: "applied", metadata: "removed" },
    },
  ];
  return {
    defaults,
    harness: chosen,
    steps,
    adapters: packAdapters,
    packSettings,
    bibleQuestions: [...BIBLE_QUESTIONS],
    audioQuestions: AUDIO_QUESTIONS.map((q) => ({ ...q, offered: { ...q.offered } })),
    providers: facts,
    sentKinds: SENT_KINDS,
    prices: defaultRoutePrices(),
    files,
    ...(options.preview && { preview: true as const, conflicts, apply: applyCall(given) }),
    realism,
    ...(options.look !== undefined && { fromLook, fromPreset }),
  };
}
