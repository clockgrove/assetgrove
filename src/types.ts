/** Core data types. Everything game-specific reaches Assetgrove as one of these, as data. */
import type { LocalImage } from "./local-use.ts";
import type { DigitalSourceType } from "./metadata.ts";
import type { MaterialProfile } from "./material/profile.ts";
import type { TransformStep } from "./transform/types.ts";

export type Rgb = readonly [number, number, number];

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Box extends Point, Size {}

/** One requested asset. `kind` selects the generator; generators read the fields they need. */
export interface AssetSpec {
  kind: string;
  assetId: string;
  /** The bible subject (character, prop) this asset depicts; defaults to `assetId`. */
  subject?: string;
  /** What this picture or animation shows, overriding conflicting bible details for this picture. */
  description?: string;
  /** How closely a still follows subject references. Defaults to exact. */
  likeness?: "exact" | "concept";
  /**
   * The bible look this asset follows, for example `character` or `environment`, when the bible
   * declares looks per domain. Unset uses only the bible's shared style.
   */
  look?: string;
  animationFamily?: string;
  /**
   * The action `animationFamily` shows, for example `walk`; set with `facing`, and the family's
   * engine animation is `<action>_<facing>` (docs/animation.md#facing).
   */
  action?: string;
  /** Which way `animationFamily` faces: `north`, `east`, `south`, `west` or a diagonal (src/animation/facing.ts). */
  facing?: string;
  /**
   * How the subject moves, for example `biped` or `quadruped`; animation QA uses the motion
   * template's rule for it (docs/animation.md). Overrides the profile's `animation.gait`.
   */
  gait?: string;
  /** The rigged .glb `fill-facings` renders generated facings from, relative to the spec's directory. */
  model?: string;
  /** The facings to generate rather than mirror when filling a character's set; over the profile's `animation.facings.generate`. */
  generateFacings?: string[];
  /**
   * The motion template `animationFamily` is judged by (a template's name, or `none` when no
   * template applies). Unset: the template named like the family, else a `motion-template`
   * decision chooses (docs/animation.md).
   */
  template?: string;
  /** A still’s width to height, e.g. "16:9". */
  aspectRatio?: string;
  frames?: {
    count?: number;
    /** Finished raster strip cells in playback order, indexed from zero across rows. */
    cells?: number[];
    width?: number;
    height?: number;
    durationMs?: number;
    /**
     * Under `style.rendering: "pixel"`, the art's asked height in art pixels (one art pixel per
     * frame pixel); the result is fitted to it within one sixth (docs/target-profile.md). Ignored
     * by other renderings.
     */
    artHeight?: number;
  };
  anchor?: Point;
  /** Path (relative to the spec file) of an author-approved key pose; frames are edits of it. */
  keyPose?: string;
  /**
   * `still`: a composition reference, the caller's image of the scene's layout, relative to
   * the spec file, and the named landmarks in it the candidate must keep in place.
   */
  composition?: Composition;
  /**
   * `still`: a whole opaque scene, asked of the route edge to edge and delivered with no
   * background removal. Unset: true with a `composition`, else false.
   */
  fullFrame?: boolean;
  /** Repaint light and shadow after a full-frame still passes review. Defaults to true. */
  relight?: boolean;
  /** Exact lettering on a still, one token per word in reading order. */
  paintedWords?: string[];
  /** Extra values the target profile's manifest template may read, such as `semantic`. */
  fields?: Record<string, unknown>;
  /** `character-3d`: the animation families to retarget onto the rig; see src/model3d/spec-schema.ts. */
  clips?: string[];
  /** `character-3d`, `prop-3d`: the height in metres; see src/model3d/spec-schema.ts. */
  heightM?: number;
  /** `character-3d`, `prop-3d`: the size box in metres; see src/model3d/spec-schema.ts. */
  bounds?: { widthM: number; heightM: number; depthM: number };
  /** `character-3d`, `prop-3d`: the quality tier; see src/model3d/spec-schema.ts. */
  tier?: string;
  /** `character-3d`, `prop-3d`: the class tiers and budgets are read under; see src/model3d/spec-schema.ts. */
  tierClass?: string;
}

/** A still's composition reference and its landmarks, all given by the caller. */
export interface Composition {
  /** The layout image, relative to the spec file. */
  image: string;
  landmarks: Landmark[];
}

/** A named place in the composition image, in its pixels from the top-left corner. */
export interface Landmark {
  name: string;
  x: number;
  y: number;
  /** How far, in the composition image's pixels, the candidate's landmark may lie from (x, y). */
  tolerance: number;
}

/** Whether the developer marks art as theirs (`own`) or licensed for use as a generation reference (`licensed`). */
export type StyleReferenceRights = "own" | "licensed";

/** One BIBLE.md `styleReferences` entry. */
export interface StyleReferenceEntry {
  /** Path of a listed positive anchor. Exactly one of `anchor` and `asset`. */
  anchor?: string;
  /** A library asset id. Exactly one of `anchor` and `asset`. */
  asset?: string;
  /** The developer's mark that the art is theirs or licensed for use as a generation reference. */
  rights: StyleReferenceRights;
  /** An asset kind such as `still`, or a subject kind such as `character`. */
  kind?: string;
  /** A declared look; the entry is then sent only for that look. */
  look?: string;
  /** `local`: its image may be read and measured, never sent to a provider. */
  use?: "local";
}

/** A style reference of a bible: the game's approved art that steers generation. */
export interface StyleReference {
  source: "anchor" | "asset";
  /** anchor: path relative to the bible; asset: the library asset id */
  ref: string;
  rights: StyleReferenceRights;
  kind?: string;
  look?: string;
  /** anchor only: its licence, from the anchor or the bible's referenceLicense. */
  license?: string;
  /** `local` when the entry or its anchor is marked so: never sent. */
  use?: "local";
}

export interface BibleReference {
  /** Path relative to the bible file. */
  path: string;
  /** For example `character`, `turnaround`, `prop`, `perspective`. */
  role: string;
  /** The bible subject this reference shows, if any. */
  subject?: string;
  /** The look this reference belongs to; it is sent only for assets of that look. Unset: every look. */
  look?: string;
  /**
   * For a 3D character's references: which view the image shows (`front`, `left`, `right`, `back`,
   * `three-quarter`, `sheet` or `detail`). Unset: a model judges it from the image.
   */
  view?: string;
  /** This reference's licence (SPDX, `LicenseRef-*` or `NOASSERTION`); the bible's `referenceLicense` otherwise. */
  license?: string;
  /** `local`: the image may be read and measured, never sent to a provider. */
  use?: "local";
}

/** A named look in the bible (characters, environment...): style notes for assets of that look. */
export interface BibleLook {
  notes?: string[];
}

/** What a bible subject is: a character by default, or a prop or a structure. */
export type SubjectKind = "character" | "prop" | "structure";
export const SUBJECT_KINDS: readonly SubjectKind[] = ["character", "prop", "structure"];

/** A subject's declared size in metres: width across, height up, depth front to back. */
export interface SubjectBounds {
  widthM: number;
  heightM: number;
  depthM: number;
}

/** A bible subject as the style view gives it. */
export interface StyleSubject {
  description: string;
  /** Unset: a character. */
  kind?: SubjectKind;
  /** The subject's declared size, which shapes its turnaround's cells. */
  bounds?: SubjectBounds;
}

/**
 * The style view of the project's BIBLE.md (`styleBibleOf`): what the generation commands read. It
 * is derived on every load and never written; BIBLE.md is the only style bible file.
 */
export interface StyleBible {
  /** Lock membership is independent of which reference images can be sent. */
  lockedSubjects?: string[];
  /** The BIBLE.md's format line, `assetgrove-style-bible/<n>`. */
  format?: string;
  version: string;
  /** The licence of the listed references (SPDX, `LicenseRef-*` or `NOASSERTION`); required when it lists any. */
  referenceLicense?: string;
  palette: string[];
  /** How picture requests use the palette. Older hand-built views default to palette. */
  colorRule?: "full" | "palette";
  /** Token names in palette order, only for a bible with the palette colour rule. */
  inkNames?: string[];
  references: BibleReference[];
  /**
   * Path (relative to the bible file) of the perspective sample. Optional; a request that sends
   * the sample refuses without it (exit 2), naming the field.
   */
  perspective?: string;
  /** Positive anchors used only for perspective. Keep their licences outside subject selection. */
  perspectiveAnchors?: BibleReference[];
  /** How the perspective sample's view is described, for example `isometric, three-quarter view`. */
  perspectiveDescription?: string;
  subjects?: Record<string, StyleSubject>;
  /** The game's approved art the bible marks as usable style references. */
  styleReferences?: StyleReference[];
  mood?: string[];
  /** Style notes for every asset. */
  notes?: string[];
  /**
   * Those of `notes` that describe characters (the bible's figure proportions), which a prop's or
   * a structure's request leaves out.
   */
  characterNotes?: string[];
  /** Looks per domain, keyed by name; a spec's `look` adds that look's notes and references. */
  looks?: Record<string, BibleLook>;
}

/** One bible reference's licence, as provenance records it. */
export interface ReferenceLicense {
  path: string;
  role: string;
  license: string;
}

/** A reference image loaded from disk and sent to a model as an image input. */
export interface LoadedReference {
  role: string;
  path: string;
  mediaType: string;
  bytes: Uint8Array;
  /** Of `bytes` as loaded. A call sends them without any metadata they carry (`leaving`). */
  sha256: string;
  /** Set when the bytes are not the file's: a region of it, or the file as `sentImage` changed it. */
  region?: SourceRegion;
  /** Set when the image is marked `use: local` (src/local-use.ts): it is never sent to a provider. */
  local?: LocalImage;
  /**
   * Set on a file given as `--photo` (`loadPhotos`): it leaves only on an operation
   * `OPERATION_SENDS` lists with `photos`. The role says nothing of it: a bible may name any
   * reference's role `photo`.
   */
  photo?: true;
  /** Set on a video's frame given as a photo (src/turnaround-video.ts): its video and time. */
  frame?: { video: { label: string; sha256: string; mediaType: string }; timeS: number };
}

/**
 * A region cropped from a source image: its selector, and the whole file's sha256, media type and
 * embedded digital source type (a crop carries no metadata, so the file's mark is kept here). An
 * image read whole has one too, with no selector or mask, when its bytes are not the file's: its
 * metadata was removed, or it was decoded as displayed and encoded again (src/image/sent.ts).
 */
export interface SourceRegion {
  /** The box's selector (`xywh=…`), when one is given. */
  selector?: string;
  /** The mask applied, when one is given: its path as written and the sha256 of its file. */
  mask?: { path: string; sha256: string };
  sha256: string;
  mediaType: string;
  digitalSourceType?: DigitalSourceType;
}

/**
 * The world's style profile, read as part of the target profile. It
 * decides post-processing: soft 8-bit alpha and full colour for a painterly world, binary alpha,
 * crisp edges or a fixed palette for a flat-cartoon or pixel-art one. Every field is optional.
 */
export interface StyleProfile {
  /** Relightable material channels, renditions and target rendering commands; defaults apply when absent. */
  materials?: MaterialProfile;
  /** `soft` keeps 8-bit alpha; `binary` writes only 0 or 255. `threshold` is the opacity bounds use. */
  alpha?: { mode: "soft" | "binary"; threshold?: number };
  /** `full` keeps every colour; `palette` snaps to `palette` (or the bible's palette). */
  color?: { rule: "full" | "palette"; palette?: string[] };
  /** `crisp` resamples nearest-neighbour (pixel art); `antialiased` filters. */
  edges?: "antialiased" | "crisp";
  /**
   * How the world is drawn, as the bible's `axes.rendering`. `pixel` has `stage` recover each image
   * candidate's art-pixel grid (`regrid`), place the art one art pixel per frame pixel and run the
   * `pixel-grid` and `pixel-fit` checks (docs/target-profile.md); the other values change nothing.
   */
  rendering?: "painterly" | "naturalistic" | "flat-cartoon" | "pixel" | "stylised-3d";
}

/** A parallel camera and its light, declared by a target profile (docs/rendered-sprites.md). */
export interface SpriteCamera {
  projection: "parallel";
  /** The turntable's convention: 0 looks from +z. */
  yawDeg: number;
  /** Degrees above the horizon: 0 side-on, 90 straight down. */
  elevationDeg: number;
  /** The scale: pixels per world unit. */
  pixelsPerUnit: number;
  /**
   * The fixed light: `direction` points toward the light in camera space (x right, y up, z toward the
   * camera) and `ambient` is 0..1. Default direction `[-1, 1, 1]`, ambient 0.35.
   */
  light?: { direction: [number, number, number]; ambient: number };
}

export interface TargetProfile {
  /** Which forms 2D outputs are delivered in, and the KTX2 settings (docs/handoff.md). */
  textures?: import("zod").input<typeof import("./image/ktx2.ts").texturesSchema>;
  rules?: import("./project-rules.ts").ProjectRule[];
  /** What a release delivery must meet beyond selecting no placeholder (docs/target-profile.md). */
  release?: import("./release-policy.ts").ReleasePolicy;
  /** `assetgrove-target-profile/<n>`; required in a file, optional in memory. */
  format?: string;
  name: string;
  /** The world's style profile; post-processing of imported sheets follows it. */
  style?: StyleProfile;
  /** Public style words and the name of the hand-off snapshot. */
  styleRecipe?: { name: string; style: string };
  /** The license value the target accepts for generated output (for example `MIT`). */
  license: string;
  /**
   * Licences the target accepts on purpose beyond its own, for outputs whose provider grant does
   * not let the target relabel them (for example `["CC-BY-4.0"]`). Non-commercial grants are
   * refused whatever this lists (docs/target-profile.md).
   */
  acceptedLicenses?: string[];
  /** Free values for the manifest template, for example `{ "creator": "My Studio" }`. */
  values?: Record<string, unknown>;
  frames?: { width: number; height: number; maxEdge?: number; durationMs?: number };
  /** Smallest displayed long edge of a scene piece and its solid backgrounds. */
  pieceDisplay?: { minEdge: number; grounds: { name: string; color: string }[] };
  /** The fixed camera `render-sprite` draws a 3D model at; without it that command refuses. */
  camera?: SpriteCamera;
  /**
   * Per-kind settings, keyed by kind id (`kinds["pixel:tile"]`). `values` is free; any other field
   * is checked against the kind's `profileSchema`, except the shared `layout` override.
   */
  kinds?: Record<
    string,
    {
      values?: Record<string, unknown>;
      layout?: { media: string; manifest?: string };
      [field: string]: unknown;
    }
  >;
  /**
   * Path templates relative to the target directory, with `{{a.b}}` placeholders (the same values
   * as the manifest template, for example `{{spec.assetId}}` and `{{output.extension}}`).
   * `provenance` writes the full provenance record as its own file; when it is unset and the
   * manifest template does not embed `{{provenance}}`, the record goes beside the media file as
   * `<media path>.provenance.json`, so every picked file carries its provenance.
   */
  layout: { media: string; manifest: string; provenance?: string };
  /** JSON manifest template: `"{{path}}"` inserts any value, `"a {{path}} b"` interpolates. */
  manifest: unknown;
  /** Where the review status sits in the manifest, and the only value Assetgrove writes there. */
  review: { path: string; pending: string; write?: boolean };
  /**
   * The asset library written at hand-off (docs/library.md). `root`: path inside the target,
   * defaults to the static directory prefix of `layout.media`, else the target root. `game`: the
   * game id, the first segment of `asset://` addresses, default a slug of `name`. `log`: `false`
   * turns `log.md` off, default true.
   */
  library?: { root?: string; game?: string; log?: boolean };
  /** Command run in the target directory after hand-off; `{{manifest}}` and `{{media}}` are replaced. */
  validator?: { command: string[] };
  /**
   * Identity scoring of characters with an identity lock (docs/generation-knobs.md). `mode`:
   * `shadow` (default) scores and records without filtering, `enforce` filters candidates below
   * `threshold` (0..1), `off` skips scoring. `question` picks the typed decision (default `score`);
   * `cast` judges the candidate as a choice among every identity in the bible.
   */
  identity?: {
    mode?: "off" | "shadow" | "enforce";
    threshold?: number;
    question?: "score" | "boolean" | "cast";
  };
  /**
   * Provider spend limits across runs (docs/target-profile.md#spend): USD over the last 24 hours,
   * and USD per work item. The stricter of these and the environment's applies. `projectLimitUsd`
   * caps all that the ledger records for this profile's target; no settings cap matches it.
   */
  spend?: { dailyLimitUsd?: number; workItemLimitUsd?: number; projectLimitUsd?: number };
  /** 3D characters: format, budgets, forward axis, units and turntable (docs/characters-3d.md). */
  model3d?: import("./model3d/profile.ts").Model3dProfile;
  /** Audio kinds: sample rate, channels, tolerances and the `loudness` block (docs/target-profile.md). */
  audio?: import("./audio/profile.ts").AudioProfile;
  /** Motion templates the target adds or overrides, and the animation QA thresholds. */
  animation?: import("./animation/types.ts").AnimationProfile;
  /**
   * The hand-off presets, in order (docs/target-profile.md#hand-off-presets); each entry's
   * `options` is validated against its preset's schema, and `kinds` names the kinds it hands off
   * (absent: the kinds its preset supports). Default `[{ preset: "manifest" }]`.
   */
  handoff?: Array<{ preset: string; options?: Record<string, unknown>; kinds?: string[] }>;
}

export interface Reason {
  /** Scale and centered trim in delivered pixels. */
  fit?: { scale: number; left: number; right: number; top: number; bottom: number };
  /** Number of partially transparent pixels rejected by the binary alpha rule. */
  partialAlphaPixels?: number;
  /** First empty frame (one-based) and expected strip length. */
  emptyFrame?: { index: number; count: number };
  /** A provider failure left this check unanswered. */
  notMade?: true;
  words?: { read: string[] } & (
    | { status: "unreadable" }
    | {
        status: "match" | "mismatch";
        missing: string[];
        extra: string[];
        misspelt: { expected: string; read: string }[];
      }
  );
  check: string;
  passed: boolean;
  reason: string;
  source: "deterministic" | "vision" | "decision";
  /** Set on a shadow-mode check: recorded beside QA, never used to filter. */
  shadow?: true;
}

export interface QaResult {
  passed: boolean;
  reasons: Reason[];
}

/** One provider call as recorded in provenance. */
export interface CallRecord {
  /** For extension operations whose role may be unavailable when credits are rebuilt. */
  makesMedia?: boolean;
  useLimits?: import("./use-limits.ts").UseLimit[];
  modelDeclarations?: import("./model-declarations.ts").ModelDeclarationRecord;
  operation: string;
  model: string;
  route: string;
  prompt: string;
  parameters: Record<string, unknown>;
  referenceHashes: string[];
  /** The audio an audio call was given (an edit's parent, a reference); absent when none. */
  inputAudio?: Array<{ role: string; sha256: string; mediaType: string }>;
  /** The edit an audio call made of its parent, as given; recorded, not sent. */
  edit?: Record<string, unknown>;
  /** The style references this call sent, in order; absent when none. */
  styleReferences?: Array<{ role: string; path: string; sha256: string; sourceSha256?: string }>;
  /**
   * An image call's prompt layout: `labelled` on a Gemini image route given one (the look
   * first, each image with its role, the subject last), else `flat` (all text, then the images).
   */
  promptLayout?: "flat" | "labelled";
  /**
   * An image call's output settings: what it asked, what the provider reports it made and
   * what the returned image is, with every mismatch among them.
   */
  output?: import("./image-output.ts").OutputRecord;
  seed?: number;
  requestId: string;
  /** `provider` when the gateway reported the ID; `local` when Assetgrove had to generate one. */
  requestIdSource: "provider" | "local";
  startedAt: string;
  finishedAt: string;
  costUsd: number | null;
  costSource: "provider" | "estimate" | "plan";
  sound?: import("./gateway/provider.ts").SoundProvenance;
  /**
   * The credits the call consumed in the provider's own unit, for a provider whose adapter meters in credits; null when the provider
   * meters in credits but reported no count for the call.
   */
  credits?: number | null;
  /**
   * The input, output and reasoning token counts the provider reported, so a call that
   * settles above its forecast names the term that ran over; absent when it reports none.
   */
  tokens?: import("./gateway/provider.ts").TokenCounts;
  /**
   * Set when the call settled above what it reserved: a forecast defect at its route. Under
   * fan-out a run's settled spend passes its cap only by such overruns of calls in flight together.
   */
  overrun?: { model: string; reservedUsd: number; settledUsd: number };
  /**
   * Where a router sent the request (OpenRouter): the upstream provider it reports serving it, and
   * the data-collection setting the request carried; absent when the adapter reports none.
   */
  upstream?: { provider?: string; dataCollection: "deny" };
  /** Text the model returned beside its output (Lyria's account of the piece); absent when none. */
  description?: string;
  /** The provider terms of its route; absent when the route records none. */
  providerTerms?: string;
  /** The date (YYYY-MM-DD) those terms were read, from its route. */
  providerTermsAsOf?: string;
  /**
   * What the provider grants for this call's output, from its route; `plan` is the account's own
   * plan where the provider reports one (an ElevenLabs tier).
   */
  outputGrant?: OutputGrant;
  /** Only for a missing grant supplied after generation. The declarant is self-reported. */
  outputGrantDeclaration?: { afterCall: true; by: string; at: string; source: string };
  /**
   * The training opt-out the developer declared for its route in settings, with the date it was
   * set. No vendor's opt-out can be read through its API, so it is recorded as declared, never
   * assumed; absent when none is declared.
   */
  trainingOptOut?: { optedOut: boolean; since: string; source: "declared by the developer" };
  /** For a typed decision call: what it answered, how sure and how long it took. */
  decision?: DecisionLog;
}

/**
 * What a provider grants for an output, on the plan or route it was made on. Field names are a
 * contract shared with the target's asset manifest.
 */
export interface OutputGrant {
  /** An SPDX ID (`CC-BY-4.0`), or `LicenseRef-<provider>-<plan>` when the terms are not one. */
  license: string;
  /** The provider plan or route the output was made on (`free`, `pro`, `api`, ...). */
  plan: string;
  /** Whether the grant allows commercial use. */
  commercial: boolean;
  /** Whether the target may declare its own licence (the grant gives ownership). */
  relabel: boolean;
  /** The credit line the grant requires, when it requires one. */
  attribution?: string;
  /**
   * False when the provider may give other users the same or a similar output (ElevenLabs' terms:
   * output may not be unique across users); absent when the terms say nothing.
   */
  exclusive?: boolean;
}

/** One typed decision call's answer, as logged in its call record. */
export type DecisionLog = DecisionLogBase &
  (
    | {
        question: "score" | "boolean";
        /** The answer on 0..1: a Score normalised over its levels, or a Boolean's probability of true. */
        value: number;
        /** The raw answer: a Score's position on its levels or a Boolean's probability. */
        raw: number;
        /** A Score's probability per level index (lowest level `0`), when the model reports them. */
        probabilities?: Record<string, number>;
      }
    | {
        question: "choice";
        /** The chosen option's probability on 0..1, when the model reports one; unset otherwise. */
        value?: number;
        /** The chosen option's probability as reported, when the model reports one. */
        raw?: number;
        /** A Choice's probability per option, when the model reports them. */
        probabilities?: Record<string, number>;
      }
  );

interface DecisionLogBase {
  /** The answer's label: the nearest Score level's description, `true`/`false`, or the Choice. */
  label: string;
  /** The provider's confidence, else the selected level's probability, when either is known. */
  confidence?: number;
  /** How the answer was made: `decision-model` or `structured-output`, when the provider says. */
  decisionSource?: "decision-model" | "structured-output";
  latencyMs: number;
}

/** One step applied to a frame on its way from the source sheet to the strip. */
export interface Transform {
  op: string;
  [parameter: string]: unknown;
}

/** Where a strip's frame came from and what was done to it. */
export interface FrameProvenance {
  /** Zero-based position in the written strip. */
  index: number;
  /** The frame's number in the import (1-based, reading order on the sheet). */
  frame: number;
  /** The grid cell (or, without a grid, the row and column in reading order) and its box. */
  cell: { row: number; column: number; box: Box };
  /** The model or tool that made the sheet, for example "image generator". */
  tool: string;
  sheetSha256: string;
  transforms: Transform[];
}

/** The source contact sheet of an imported strip. */
export interface SheetSource {
  path: string;
  sha256: string;
  mediaType: string;
  /** The model or tool that made the sheet. */
  tool: string;
  /** `local` when the sheet was marked so: neither it nor a frame of it is ever sent. */
  use?: "local";
}

/** An editable artwork file a strip was rendered from, and the part of it that was read. */
export interface EditableSource {
  /**
   * The file's absolute path when it was staged; in the provenance `pick` writes into the target,
   * its path relative to the library root.
   */
  path: string;
  /** The sha256 of the file's bytes when it was staged. */
  sha256: string;
  format: "aseprite" | "glb";
  use?: "local";
  /**
   * The tag whose frames were read, or a glb's clip; absent when the file has no tags and every
   * frame was, or a glb was rendered at its rest pose.
   */
  tag?: string;
  /** The source frames read, 0-based, in strip order; for a glb, the sampled frame indices. */
  frames: number[];
  /** Each source frame's own duration in milliseconds, in strip order. */
  durationsMs: number[];
}

export interface SceneFault {
  name: "piece" | "background" | "rebuilt" | "removal" | "shadow" | "depth" | "ground" | "mirror";
  detail: string;
}

export interface Provenance {
  acceptedFaults?: SceneFault[];
  /** Requested light/weather siblings, including names still awaiting a successful pick. */
  weatherSet?: {
    source: { asset: string; sha256: string };
    name: string;
    versions: Array<{ name: string; asset: string; description: string }>;
  };
  /** Judgement of the finished media, separate from the generation calls hashed into it. */
  validatorDecision?: {
    question: string;
    answer: import("./gateway/provider.ts").DecisionAnswer;
    call: CallRecord;
  };
  origin?: import("./origin.ts").OriginRecord;
  digitalSourceType?: DigitalSourceType;
  /** The prompt policy's check of the prompts that made the file (design section 16). */
  promptPolicy?: import("./policy/text.ts").PromptPolicyRecord;
  sourceDeclaration?: import("./metadata.ts").SourceDeclaration;
  generator: string;
  route: string;
  models: string[];
  prompt: string;
  parameters: Record<string, unknown>;
  seed?: number;
  requestIds: string[];
  referenceHashes: string[];
  bibleVersion: string;
  /** The licence of each bible reference listed, as the bible declares it; it gates nothing. */
  referenceLicenses?: ReferenceLicense[];
  /**
   * The licence the output is declared under: the target's licence when the output grant allows
   * relabelling (or there is none), else the granted licence the target accepts.
   */
  license: string;
  /** The combined grant of every call (the most restrictive wins), when any call records one. */
  outputGrant?: OutputGrant;
  providerTerms: string[];
  startedAt: string;
  finishedAt: string;
  costUsd: number | null;
  calls: CallRecord[];
  /** For strips imported from a contact sheet: the sheet, and each frame's cell and transforms. */
  sheet?: SheetSource;
  frames?: FrameProvenance[];
  /**
   * The transformation steps (docs/transform.md) that made the output, in order: operation,
   * parameters, engine and version, and input and output pixel hashes.
   */
  steps?: TransformStep[];
  /** The identity score against the character's identity lock, when the character has one. */
  identity?: import("./identity.ts").IdentityScore;
  /** Each command a developer wrote that ran for this output: its hash and approval method. */
  commands?: import("./approvals.ts").CommandStep[];
  /** The person's confirmation of the pick that wrote this output (design section 7). */
  confirmation?: ConfirmationRecord;
  /**
   * The target's current profile the pick handed off with, when it differed from the run's
   * snapshot only in hand-off fields: its path, its file's sha256 and the fields taken from it.
   */
  currentProfile?: import("./handoff/current-profile.ts").CurrentProfileRecord;
  /** Which certificate signed the C2PA content credentials of the images hand-off wrote. */
  contentCredentials?: import("./credentials.ts").SignerRecord;
  /**
   * The renditions the hand-off made from the media and wrote beside it (an audio target's
   * `audio.delivery`, docs/audio.md): each file's path, hash and the master's hash, the recipe with
   * every setting resolved, and the encoder and its version.
   */
  renditions?: Array<Record<string, unknown> & { path: string; sha256: string }>;
  /**
   * Set when the media was made outside Assetgrove: its record came with no model call, and the
   * media's mark neither records calls nor names a model; never on a strip imported from a sheet
   * whose mark names its sheet tool (src/provenance-binding.ts).
   */
  madeOutsideAssetgrove?: true;
  /** For a strip rendered from an editable artwork file (`stage-source`): that file and what was read. */
  editableSource?: EditableSource;
  /**
   * For a file the developer already had, staged as given by `stage-source` (a still image or 3D model): its
   * file name, the sha256 of its bytes and the media type they are, and the region staged when the
   * source named one.
   */
  sourceFile?: {
    name: string;
    sha256: string;
    mediaType: string;
    region?: string;
    mask?: { path: string; sha256: string };
    /** `local` when the source was marked `#use=local`: it may be read, never sent. */
    use?: "local";
  };
  /**
   * Set beside `madeOutsideAssetgrove` when the media's mark (another tool's) says a model made it:
   * that digital source type, and that Assetgrove checked no licence grant for it. It stays when a
   * later step (look-dev, fix-frame) adds a call: the grant of that call says nothing of the source.
   */
  modelMadeOutsideAssetgrove?: ModelMadeOutsideAssetgrove;
  /** The record's tie to the bytes it describes, written last by each writer (src/provenance-binding.ts). */
  binding?: ProvenanceBinding;
}

/** Media another tool marked as made by a model: no licence grant was checked for it. */
export interface ModelMadeOutsideAssetgrove {
  digitalSourceType: string;
  licenceGrantChecked: false;
}

/** The sha256 of the exact media bytes a record describes, and of the record without `binding`. */
export interface ProvenanceBinding {
  mediaSha256: string;
  recordSha256: string;
}

/** How a confirmation was given (design section 7). */
export type ConfirmationMethod =
  "headless" | "tty" | "terminal" | "elicitation" | "delegated" | "github" | "self-reported";

/** What a GitHub approval records: the approving login, its comment and when it was made. */
export interface GithubApprovalFields {
  approver: string;
  url: string;
  at: string;
}

/**
 * A person's confirmation of a spend, pick or write, as written to
 * `<configDir>/confirmations/<hex>.json` and copied into `run.json` and the pick's provenance.
 */
export interface ConfirmationRecord {
  kind: "spend" | "pick" | "write" | "policy";
  /** The request digest the confirmation covers; the record's file is named by it. */
  digest: string;
  method: ConfirmationMethod;
  at: string;
  /** The confirmed forecast in USD; 0 for a pick or write. */
  forecastUsd: number;
  capUsd: number;
  /** The confirmed request's input hashes, by name. */
  inputs: Record<string, string>;
  /** A pick's chosen candidate. */
  choice?: string;
  /** A batch pick's candidate of each entry, in the batch's order. */
  choices?: string[];
  /** A pick's note, when the person gave one through a form. */
  note?: string;
  client?: string;
  protocolVersion?: string;
  /** Whether the tool asked was marked as requiring a user; false on the CLI. */
  toolMarkedRequiresUser: boolean;
  /**
   * A pick's `final` answer in its form: true when the person approved the picked version in the
   * same form; absent when the channel asked nothing (headless, delegated, TTY, terminal, GitHub
   * never approve).
   */
  approved?: boolean;
  /** The headless operator, for method `headless`. */
  operator?: string;
  /** For method `delegated`: the person whose settings delegated it, and the scope that did. */
  delegatedBy?: string;
  scope?: "pick" | "spend";
  /** For method `github`: the approver, their comment's URL and when they made it. */
  github?: GithubApprovalFields;
  /** The method is what the channel reported; Assetgrove cannot prove a person answered. */
  selfReported: true;
  /** A spend's command, from the confirmed request. */
  command?: string;
  /** The run a spend confirmation pays for: bound by its first run, it pays for no other. */
  run?: RunBinding;
  /** A plan's spend confirmation: the `digest` of the plan file its run saved. */
  savedPlan?: string;
  /** A plan's spend confirmation: the one apply run of that saved plan it covers. */
  coveredRun?: RunBinding;
  /** A run's spend record a batch confirmation wrote: the batch, and this run's place in its list. */
  batch?: { id: string; run: number; of: number; totalUsd: number };
  /** A spend batch's own record: the runs it listed, in order, as its digest covers them. */
  runs?: { command: string; digest: string; forecastUsd: number; capUsd: number }[];
  /** A spend batch's own record: when its runs' records were written. */
  issuedAt?: string;
}

/** The run directory a confirmation is bound to, and when that run finished (then it pays for none). */
export interface RunBinding {
  runDir: string;
  consumedAt?: string;
}

/** A file a generator produced. Each output declares its own media type and extension. */
export interface MediaOutput {
  mediaType: string;
  extension: string;
  bytes: Uint8Array;
  /** Values the manifest template may read as `{{output.*}}`, for example `bounds` and `palette`. */
  fields: Record<string, unknown>;
}
