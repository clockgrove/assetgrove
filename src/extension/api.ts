/**
 * The extension ("pack") contract (design section 11), published as
 * `@clockgrove/assetgrove/extension`. A package declares `"assetgrove": {"api": 3, "entry": "..."}`
 * in its package.json and a peer range on `@clockgrove/assetgrove`; core loads it only when the
 * developer settings list it, it speaks an api core speaks and the range admits core's version
 * (src/extensions/registry.ts, src/extensions/version.ts). Its entry's default export is an
 * `Extension`, or a function of the `ExtensionContext` that returns one. Runtime helpers reach a
 * pack through the context, never through imports of core by path; this module exports types,
 * `EXTENSION_API`, `EXTENSION_APIS` and zod's `z`.
 */
import { z } from "zod";
import type { ZodType } from "zod";
import type { HandoffPreset } from "../handoff/presets/index.ts";
import type { Generator } from "../generators/generator.ts";
import type { AdapterContext, ProviderAdapter } from "../providers/adapter.ts";
import type { prompt, qa, raster } from "./helpers.ts";
import type { SetupContext } from "./setup.ts";

/**
 * The extension API version this build of Assetgrove speaks. Api 3 added the `audio` call kind
 * (`CallKind`, `Caller.audio`, `GenerationProvider.generateAudio`).
 */
export const EXTENSION_API = 3;

/** Every extension API version this build loads; a pack declaring another is refused. */
export const EXTENSION_APIS: readonly number[] = [EXTENSION_API];

/** The zod core validates preset options with, the same instance the context hands a pack. */
export { z };

export type { FrameLayout, FramesTrait } from "../frames.ts";
export type { AudioContext, MediaTrait } from "../media.ts";

/** An asset kind: one spec `kind`, its planned calls and how one candidate is made. */
export type AssetKind = Generator;

/**
 * An engine hand-off preset a target profile's `handoff` list names: its async `write` gets `read`
 * for the target, and `scope: "families"` makes it write for every family of an asset so far.
 */
export type EnginePreset<Options = unknown> = HandoffPreset<Options>;

/** What an extension supplies. Every id is `<name>:<id>`. */
export interface Extension {
  api: typeof EXTENSION_API;
  /** Lower-case letters, digits and hyphens; never `core`. */
  name: string;
  kinds?: AssetKind[];
  presets?: EnginePreset[];
  adapters?: ProviderAdapter[];
  /**
   * The zod schema of the pack's own settings, its block at `extensionSettings.<package>` in the
   * developer settings. Core parses the block (`{}` when the developer wrote none), so the schema's
   * defaults sit under the developer's values, and hands the result over as `context.settings`. An
   * invalid block is refused at load, naming the pack and each field; without a schema, any block
   * for the pack is refused.
   */
  settingsSchema?: ZodType;
  /**
   * The programs the pack may run, each `{ id: "<name>:<id>", setting }`: `setting` names the
   * top-level field of the pack's own settings that holds the executable's absolute path, so the
   * program comes from the developer settings, never from a profile. A preset runs one only through
   * its context's `run` (`ToolRunner`), under core's approval rules; an id it does not declare is
   * refused.
   */
  tools?: ToolDeclaration[];
  /**
   * Installs what the pack needs, when a person runs `assetgrove extensions setup <name>`: every
   * download goes through `ctx.download`, pinned to a version and a sha256 or sha512 the pack ships.
   */
  setup?(ctx: SetupContext): Promise<Record<string, unknown>>;
  /**
   * The http(s) origins (`https://host[:port]`, no path) the pack's `setup` downloads from.
   * `assetgrove doctor` checks that each answers (skipped with `--offline`).
   */
  downloadOrigins?: string[];
  /**
   * Set when the pack loads but cannot run on this OS and CPU (its calls refuse with
   * `extension_unavailable`): why, naming the platform. `assetgrove doctor` reports it `unsupported`.
   */
  unsupported?: string;
}

/** A program a pack declares (`Extension.tools`). */
export interface ToolDeclaration {
  /** `<name>:<id>`. */
  id: string;
  /** The top-level field of the pack's settings holding the executable's absolute path. */
  setting: string;
}

/** Core's raster functions: decode, encode, crop, scale, palette and grid (src/extension/helpers.ts). */
export type RasterHelpers = typeof raster;
/** Core's deterministic QA checks. */
export type QaHelpers = typeof qa;
/** The bible-to-prompt compiler. */
export type PromptHelpers = typeof prompt;
/** Core's audio helpers (src/extension/helpers.ts). */
export interface AudioHelpers {
  /** The first forward loop of a WAV's RIFF `smpl` chunk in sample frames, `end` exclusive as Godot reads it; undefined without one. */
  wavLoop(bytes: Uint8Array): { start: number; end: number } | undefined;
  /**
   * The Ogg Vorbis rendition of a WAV master, as `rendition` builds it with the recipe
   * `[{ op: "encode", params: { quality } }]` (quality default 5): the master's AI mark carried as
   * Vorbis comments. Unsigned: a hand-off signs its C2PA sidecar. Reads no settings, writes nothing
   * the caller sees.
   */
  oggRendition(
    master: Uint8Array,
    options?: { quality?: number },
  ): Promise<{
    bytes: Uint8Array;
    /** The rendition's build: source sha256, resolved recipe, encoders (as `rendition`'s `build`). */
    build: Record<string, unknown>;
    digest: string;
  }>;
}

/** The run a call is made in, when a paid command's executor opened one. */
export interface RunInfo {
  /** Whether the run holds a verified confirmation to spend. */
  cleared: boolean;
  /** The run's id and directory, when it has a run directory. */
  id?: string;
  dir?: string;
}

/**
 * What core hands an entry's default export when it is a function: everything a pack needs from
 * core, so it imports none of core's modules by path.
 */
export interface ExtensionContext<Settings = Record<string, unknown>> {
  api: typeof EXTENSION_API;
  /**
   * The pack's settings: its `extensionSettings` block parsed by its `settingsSchema`, defaults
   * filled; `{}` when it declares none. Core fills it once the entry has returned the extension and
   * the block has passed, so reading it inside the entry's factory throws: read it when a kind,
   * preset or adapter runs. Optional in the type only so a hand-made context still compiles.
   */
  readonly settings?: Readonly<Settings>;
  /** The zod core validates preset options with. */
  z: typeof z;
  raster: RasterHelpers;
  qa: QaHelpers;
  prompt: PromptHelpers;
  audio: AudioHelpers;
  /**
   * The guarded `fetch` for one provider instance: it refuses any host outside the adapter's
   * `fixedHosts` and the settings `baseURL` (when `endpointFromSettings`), re-checking every
   * redirect hop. Core hands the same as `AdapterContext.fetch`. It guards provider-steered URLs,
   * not pack code: a pack's SDK must take it as its `fetch`.
   */
  http(
    adapter: Pick<ProviderAdapter, "id" | "fixedHosts" | "endpointFromSettings">,
    c?: Pick<AdapterContext, "baseURL">,
  ): typeof fetch;
  run: {
    /** The current run, or undefined outside one. */
    current(): RunInfo | undefined;
  };
  /** One line to stderr, prefixed with the pack's package name. */
  log(message: string): void;
}

/** An entry module's default export. */
export type ExtensionEntry =
  Extension | ((context: ExtensionContext) => Extension | Promise<Extension>);

export type {
  GeneratedCandidate,
  GeneratorContext,
  KindCheck,
  KindCheckInput,
  KindImport,
  KindImportInput,
  KindConfirmLabelsInput,
  KindProposedLabels,
  KindProposeInput,
  KindRead,
  PlannedCall,
} from "../generators/generator.ts";
export type { Caller } from "../calls.ts";
export type { ToolOutputFile, ToolResult, ToolRunOptions, ToolRunner, ToolStep } from "./tools.ts";
export type { PinnedDownload, SetupContext } from "./setup.ts";
export type { FilteringState, StabilityEntry } from "../qa/stability.ts";
export type {
  CallParameterName,
  CallParameters,
  KeyedCallParameters,
  PlannedCallParameters,
} from "../call-parameters.ts";
export type { Raster } from "../image/raster.ts";
export type {
  DoctorContext,
  DoctorFinding,
  FamiliesContext,
  HandedOffFamily,
  PresetContext,
  PresetFile,
  PresetKind,
  TargetEntry,
  TargetRead,
  UsageCache,
  UsageContext,
  UsageReference,
  UsageReport,
} from "../handoff/presets/index.ts";
export type { AdapterContext, Capability, ProviderAdapter } from "../providers/adapter.ts";
export type {
  AccountReading,
  AccountRoute,
  AnimateRequest,
  AudioRequest,
  AudioResult,
  Billing,
  CallKind,
  CallTypes,
  DecisionAnswer,
  DecisionQuestion,
  DecisionRequest,
  DecisionResult,
  DecisionSource,
  DeclaredLimit,
  GenerationProvider,
  ImageInput,
  ImageOutputParameters,
  ImageRequest,
  ImageResult,
  JobProvider,
  JobStatus,
  LimitReading,
  ModelRequest,
  ModelResult,
  ModelView,
  ProviderJobs,
  ProviderResult,
  RigRequest,
  VideoRequest,
  VideoResult,
  VisionRequest,
  VisionResult,
} from "../gateway/provider.ts";
export type { Route, Routes } from "../routes.ts";
export type { AudioParameterName, AudioParameters } from "../audio-parameters.ts";
export type { ProviderSettings } from "../settings.ts";
export type {
  AssetSpec,
  Box,
  LoadedReference,
  MediaOutput,
  Point,
  QaResult,
  Reason,
  Rgb,
  Size,
  StyleBible,
  StyleProfile,
  TargetProfile,
} from "../types.ts";
export type { ResolvedStyle } from "../style.ts";
export type { SpecExpectation } from "../qa.ts";
export type { FrameGrid } from "../request.ts";
export { lookupPiece } from "../piece-lookup.ts";
