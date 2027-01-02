import { isDeepStrictEqual } from "node:util";
import { aacTool } from "./audio/aac.ts";
import { audioDelivery, RENDITION_EXTENSION } from "./audio/delivery.ts";
import { AUDIO_KINDS } from "./audio/profile.ts";
import { layerSetHandoff, shapeAudioHandoff } from "./audio/handoff.ts";
import type { LayerCard } from "./audio/layer-set.ts";
import type { RuleFinding } from "./project-rules.ts";
import { canCarryMark, markableMediaType, markProblems } from "./handoff/mark-check.ts";
import {
  canCarryCredentials,
  credentialed,
  credentialProblem,
  sidecarCredentialProblem,
  readSidecarCredentials,
  DEVELOPMENT_SIGNER_WARNING,
  resolveSigner,
  sidecarCredentialed,
  sidecarName,
  takesSidecar,
} from "./credentials.ts";
import type { ContentSigner, SignerRecord } from "./credentials.ts";
import { requireLfsMedia, requireWorkTree } from "./gitlfs.ts";
import {
  defaultLevel,
  EMPTY_STORAGE,
  restrictedIgnoreText,
  isRestricted,
  readStorageField,
  relPosix as storageRel,
  requireNotPublic,
  stricter,
} from "./storage.ts";
import type { StorageField } from "./storage.ts";
import { lfsPullCommand, readMedia, MediaMissingError } from "./library/lfs.ts";
import { parseCard } from "./library/card.ts";
import { originOf } from "./origin.ts";
import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import type { DigitalSourceType } from "./metadata.ts";
import {
  combineDigitalSourceTypes,
  embedDigitalSourceType,
  readDigitalSourceType,
  metadataStep,
  parseDigitalSourceType,
  requireDeclared,
} from "./metadata.ts";
import { KTX2_ENCODER, ktx2Texture, texturesOf } from "./image/ktx2.ts";
import { imageSize } from "./model3d/scene.ts";
import { decodeImage } from "./image/raster.ts";
import { pixelHash } from "./transform/run.ts";
import { InputError } from "./errors.ts";
import { targetPaths } from "./machine-identity.ts";
import { checkFacing } from "./animation/facing.ts";
import { commandIdentity, defaultGate, requireApproval, resolveProgram } from "./approvals.ts";
import type { ApprovalGate, CommandStep } from "./approvals.ts";
import { makerOf } from "./maker.ts";
import { licenseFields, requireLicensable } from "./license.ts";
import { bindingOf, callsSha256 } from "./provenance-binding.ts";
import { validatorCommand } from "./validator-command.ts";
import { validatorDecision, type ValidatorContext } from "./validator-decision.ts";
import type { Script } from "./gateway/scripted.ts";
import { manifestPreset } from "./handoff/presets/manifest.ts";
import { checkPresetTools, presetToolRunner, toolExecutable } from "./extension/tools.ts";
import type { ToolRunner, ToolStep } from "./extension/tools.ts";
import { GLB_MEDIA_TYPE } from "./model3d/glb.ts";
import { handoffSettings, shapeModelHandoff } from "./model3d/handoff.ts";
import { readRun, writeRun } from "./loop.ts";
import type { RunRecord, StagedCandidate } from "./loop.ts";
import type { CandidateSummary } from "./library/summary.ts";
import {
  checkLayout,
  checkSidecarName,
  checkSpecValues,
  checkKindLayoutPaths,
  layoutFor,
  layoutValues,
  checkWrites,
  embedsProvenance,
  inGitDir,
  readRecordPath,
  relativeRecordPath,
} from "./paths.ts";
import { sha256 } from "./request.ts";
import { isInside } from "./settings.ts";
import { renderString, setPath, TemplateValueError } from "./template.ts";
import { styleSnapshot } from "./handoff/style-recipe.ts";
import {
  writeOrder,
  SharedPages,
  shareAtlasPages,
  shareLayerFiles,
} from "./handoff/shared-pages.ts";
import { pickProfile } from "./handoff/current-profile.ts";
import type { CurrentProfile } from "./handoff/current-profile.ts";
import { acquireLibraryLock, waitForLock, LOCK_FILE } from "./runs/lock.ts";
import {
  assetgroveVersion,
  commitLibraryWrite,
  checkLibraryRules,
  libraryFile,
  libraryDestinations,
  AssetIdError,
  scanCards,
  assetIdOf,
  libraryWritePaths,
  prepareLibraryWrite,
  recheckLibraryWrite,
  writeAtomic,
} from "./library/write.ts";
import type { CandidateReview, LibraryPlan, LibraryVersionInput } from "./library/write.ts";
import { WriteJournal } from "./library/undo.ts";
import type { VersionStatus } from "./library/review.ts";
import {
  HandoffCheckError,
  presetsFor,
  resolveHandoff,
  skippedWarnings,
} from "./handoff/presets/index.ts";
import type {
  FamiliesContext,
  HandedOffFamily,
  PresetContext,
  PresetRegistry,
  ResolvedPreset,
  TargetRead,
} from "./handoff/presets/index.ts";
import { CORE_REGISTRY, ExtensionRegistry } from "./extensions/registry.ts";
import { frameLayoutOf, framesOf } from "./frames.ts";
import type { HandoffProblem, PresetFile } from "./handoff/presets/index.ts";
import type { AssetSpec, ConfirmationRecord, Provenance, TargetProfile } from "./types.ts";

export interface PickOptions {
  /** Script for a decision route served by the scripted provider. */
  validatorScript?: Script;
  validatorContext?: ValidatorContext;
  runDir: string;
  candidateId: string;
  /** The target repository (or directory) the pick is written into. */
  targetDir: string;
  now?: () => Date;
  /** How the profile's validator is approved; the developer settings with no prompt when absent. */
  gate?: ApprovalGate;
  /** The presets the profile's `handoff` list chooses among; core's when absent. */
  registry?: PresetRegistry;
  /** The person's confirmation of this pick (design section 7), copied into its provenance. */
  confirmation?: ConfirmationRecord;
  acceptedFaults?: Provenance["acceptedFaults"];
  /** The version the confirmed pick replaces (sha256), or null for a first pick (TargetWrite.replaces). */
  replaces?: string | null;
  /** Refuse, before writing, media Git does not send to LFS (TargetWrite.requireLfs). */
  requireLfs?: boolean;
  /**
   * The target's profile as it is now (src/handoff/current-profile.ts): used for the hand-off when
   * it differs from the run's snapshot only in hand-off fields, refused (plan_changed) otherwise.
   */
  currentProfile?: CurrentProfile;
  /**
   * Output fields a person confirmed with the pick (a generated tile sheet's cell labels,
   * `pick --labels`), over the candidate's staged ones.
   */
  fields?: Record<string, unknown>;
  /** What the presets read before the target (TargetWrite.overlay). */
  overlay?: TargetOverlay;
  /** The music masters prepared before this one in its batch (TargetWrite.layerPeers). */
  layerPeers?: readonly LayerCard[];
  /** Steps run under the library write lock (TargetWrite.underLock). */
  underLock?: UnderLock;
}

/** Steps a write runs under the library write lock (TargetWrite.underLock). */
export interface UnderLock {
  before?: (plan: LibraryPlan) => Promise<void>;
  after?: (plan: LibraryPlan, result: TargetWriteResult) => Promise<void>;
}

export interface PickResult {
  ruleFindings?: RuleFinding[];
  candidate: StagedCandidate;
  mediaPath: string;
  manifestPath: string;
  provenancePath?: string;
  /** Each hand-off preset that ran, with the files it wrote. */
  handoff?: PresetResult[];
  /** Each entry of the profile's `handoff` the kind once ran that did not run (`TargetWriteResult`). */
  handoffWarnings?: string[];
  /** The C2PA content credentials signed into the images, and which certificate signed. */
  contentCredentials?: CredentialsResult;
  /** The card, review record, indexes and log the pick wrote. */
  library?: LibraryResult;
  validator?: ValidatorResult;
  /** An audio pick's findings, such as a variant-set member outside the set's loudness. */
  audioWarnings?: string[];
}

/** One hand-off preset that ran: its name and the files it wrote, relative to the target. */
export interface PresetResult {
  preset: string;
  files: string[];
  /** Each tool run the preset made through its context's `run`, approved, in order; absent when none. */
  tools?: ToolStep[];
  /**
   * What the preset's `warnings` said about the target, such as an engine setting the assets need
   * changed; advisory, never a failed hand-off. Absent when there are none.
   */
  warnings?: string[];
}

/** What the target's validator said, and the approved command step that ran it. */
export interface ValidatorResult {
  accepted: boolean;
  command: string[];
  output: string;
  /** The command's hash and approval method (design section 8). */
  approval: CommandStep;
}

function inside(root: string, path: string): string {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new InputError(`profile layout path "${path}" leaves the target directory`);
  }
  return full;
}

/** The real path of `path`, or of its nearest existing ancestor joined with the rest. */
export function realOf(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : join(realOf(parent), basename(path));
}

/**
 * Whether two paths reach one file: compared as real paths, so a link, a short (8.3) name or a
 * case-insensitive file system's other spelling of the same file is the same file.
 */
export function sameFilePath(a: string, b: string): boolean {
  const [x, y] = [realOf(resolve(a)), realOf(resolve(b))];
  return x === y || (process.platform !== "linux" && x.toLowerCase() === y.toLowerCase());
}

function checkResource(root: string, assetId: string, mediaPath: string): void {
  const owner = scanCards(root).find(
    (card) =>
      card.id !== assetId &&
      card.resource !== undefined &&
      sameFilePath(resolve(card.dir, card.resource), mediaPath),
  );
  if (owner)
    throw new AssetIdError("asset_conflict", `${mediaPath} already belongs to asset "${owner.id}"`);
}

/** What every hand-off write is checked against. */
interface TargetGuard {
  targetDir: string;
  /** The target's real path. */
  realTarget: string;
  /** The real paths of the settings and state directories. */
  protectedDirs: string[];
  /** The real paths of the files the validator's argv names, which its approval hashes. */
  commandFiles: string[];
}

/**
 * The guard of a target. Refuses a target that is, holds or lies in the settings or state
 * directory: a hand-off never writes the developer's settings, approvals or confirmations.
 */
function targetGuard(
  targetDir: string,
  settings: { configDir: string; stateDir: string },
  validator: readonly string[] | undefined,
): TargetGuard {
  const realTarget = realOf(targetDir);
  const protectedDirs = [settings.configDir, settings.stateDir].map((dir) => realOf(resolve(dir)));
  for (const dir of protectedDirs) {
    if (isInside(dir, realTarget) || isInside(realTarget, dir)) {
      throw new InputError(
        `the target ${targetDir} holds or lies in the Assetgrove settings or state directory ${dir}`,
      );
    }
  }
  const commandFiles = (validator ?? [])
    .filter((arg) => arg !== "" && !arg.includes("{{"))
    .map((arg) => realOf(resolve(targetDir, arg)));
  return { targetDir, realTarget, protectedDirs, commandFiles };
}

/**
 * The absolute path of a hand-off write, checked on its real path: inside the target (a link in the
 * target cannot send it elsewhere), outside the settings and state directories, in no `.git`
 * directory, and not a file the validator's command names.
 */
function targetPath(guard: TargetGuard, rel: string): string {
  const full = inside(guard.targetDir, rel);
  if (inGitDir(rel)) throw new InputError(`profile layout path "${rel}" writes into .git`);
  const real = realOf(full);
  if (real === guard.realTarget || !isInside(real, guard.realTarget)) {
    throw new InputError(`profile layout path "${rel}" leaves the target directory through a link`);
  }
  if (guard.protectedDirs.some((dir) => isInside(real, dir))) {
    throw new InputError(`profile layout path "${rel}" reaches the Assetgrove settings or state`);
  }
  if (guard.commandFiles.some((file) => isInside(real, file) && isInside(file, real))) {
    throw new InputError(
      `profile layout path "${rel}" overwrites a file the validator command names`,
    );
  }
  return full;
}

/** Only media inputs resolve pointers. A missing object must never look like an absent file. */
async function targetMedia(path: string, sha256?: string) {
  const media = await readMedia(path, { sha256 });
  if (media.kind === "lfs-pointer") {
    throw new InputError(
      `The Git LFS object for "${path}" is unavailable. Fetch it with \`${lfsPullCommand(path, "file")}\`.`,
    );
  }
  return media;
}

/**
 * What a preset's `write` reads the target through: a path the target-path rule refuses is refused
 * (exit 2); a missing file is undefined, and one that is there but cannot be read is refused (exit
 * 2), so no preset takes it for missing and replaces it.
 */
function targetRead(guard: TargetGuard, overlay?: TargetOverlay): TargetRead {
  return async (rel, kind) => {
    const planned = overlay?.get(rel.replaceAll("\\", "/"));
    if (planned !== undefined) return planned;
    let path: string;
    try {
      path = targetPath(guard, rel);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new InputError(`a preset may not read "${rel}": ${why}`, { cause: error });
    }
    const content =
      kind === "media" ? targetMedia(path).then((media) => media.bytes) : readFile(path);
    return content.then(
      (bytes) => new Uint8Array(bytes),
      (error: unknown) => {
        if (
          error instanceof MediaMissingError &&
          (error.cause as NodeJS.ErrnoException).code === "ENOENT"
        )
          return undefined;
        if (error instanceof InputError) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        const why = error instanceof Error ? error.message : String(error);
        throw new InputError(`"${rel}" is in the target but cannot be read: ${why}`, {
          cause: error,
        });
      },
    );
  };
}

/**
 * Files an earlier hand-off of the same batch is about to write, by path relative to the target with
 * `/`: a preset reads them in place of the target's (`pick --batch` into a shared `atlas-pack`).
 */
export type TargetOverlay = ReadonlyMap<string, Uint8Array>;

/**
 * Takes the files of the preset at `presetIndex` (only those in `only`, when given) out of a
 * prepared hand-off, so another hand-off of the batch that packed them over this one's writes them
 * instead. A restricted asset's storage
 * already names them, so it keeps them: false, and the batch refuses the shared write.
 */
export function dropPresetFiles(
  p: PreparedTargetWrite,
  presetIndex: number,
  only?: ReadonlySet<string>,
): boolean {
  if (p.storage !== undefined) return false;
  const files = p.presetFiles[presetIndex] ?? [];
  const rels = new Set(files.map((f) => f.path).filter((rel) => only?.has(rel) ?? true));
  const paths = new Set([...rels].map((rel) => targetPath(p.guard, rel)));
  p.presetFiles[presetIndex] = files.filter((f) => !rels.has(f.path));
  p.rels = p.rels.filter((rel) => !rels.has(rel));
  p.writes = p.writes.filter(([path]) => !paths.has(path));
  if (p.credentials) p.credentials.rels = p.credentials.rels.filter((rel) => !rels.has(rel));
  return true;
}

/** Refuses two writes that reach one file, through a link or a case-insensitive file system. */
function sameFile(paths: readonly string[]): void {
  const collision = checkBatchPaths(paths.map((path, index) => ({ index, paths: [path] })));
  if (collision)
    throw new InputError(
      `conflicting writes: ${paths[collision.first]} and ${paths[collision.second]}`,
    );
}

/**
 * Refuses, before the first of several hand-offs into one target writes anything, any two of their
 * writes that name or reach one file, so no hand-off replaces another's file.
 */
export function checkPreparedWrites(prepared: readonly PreparedTargetWrite[]): void {
  checkWrites(prepared.flatMap((p) => p.rels));
  sameFile(
    prepared.flatMap((p) => [
      ...p.writes.map(([path]) => path),
      ...(p.styleSet ? [p.styleSet.path] : []),
      ...p.obsoleteCredentials.keys(),
      ...libraryFiles(p.library),
    ]),
  );
}

/** Two picks that need the same path as files or as a file and a directory. */
export interface BatchCollision {
  parentConflict?: true;
  first: number;
  second: number;
  path: string;
}

/**
 * Finds, before the first of several picks writes anything, two picks that reach one file, through
 * a link or a case-insensitive file system. The hand-offs may go into different targets, so only
 * absolute paths are compared. `prepared` holds each pick's index in the batch beside its writes.
 */
export function checkBatchWrites(
  prepared: readonly { index: number; write: PreparedTargetWrite }[],
): BatchCollision | undefined {
  return checkBatchPaths(
    prepared.map(({ index, write }) => ({
      index,
      paths: [
        ...write.writes.map(([p]) => p),
        ...(write.styleSet ? [write.styleSet.path] : []),
        ...libraryFiles(write.library),
      ],
    })),
  );
}

export function checkBatchPaths(
  entries: readonly { index: number; paths: string[] }[],
): BatchCollision | undefined {
  const files = new Map<string, number>();
  const folders = new Map<string, number>();
  for (const { index, paths } of entries)
    for (const path of paths) {
      const key = realOf(path).toLowerCase();
      const other = files.get(key);
      if (other !== undefined && other !== index) return { first: other, second: index, path };
      const child = folders.get(key);
      if (child !== undefined && child !== index)
        return { first: child, second: index, path, parentConflict: true };
      files.set(key, index);
      for (let dir = dirname(key); dir !== dirname(dir); dir = dirname(dir)) {
        const parent = files.get(dir);
        if (parent !== undefined && parent !== index)
          return { first: parent, second: index, path: dir, parentConflict: true };
        folders.set(dir, index);
      }
    }
  return undefined;
}

/** The asset's own library files, which no hand-off write may also name. */
function libraryFiles(plan: LibraryPlan): string[] {
  return [plan.cardPath, plan.reviewPath];
}

/** What a hand-off writes: one media file with its fields and provenance. */
export interface TargetWrite {
  /**
   * Before anything is written, ask Git (`check-attr filter`) whether the media and its image
   * sidecars go to LFS: outside a work tree exit 2 `git_required`, else `lfs_required`.
   */
  requireLfs?: boolean;
  profile: TargetProfile;
  spec: AssetSpec;
  bibleVersion: string;
  output: {
    bytes: Uint8Array;
    mediaType: string;
    extension: string;
    fields: Record<string, unknown>;
    /** Files written beside the media; each is exposed to the templates as `output.<field>`. */
    sidecars?: Array<{
      name: string;
      bytes: Uint8Array;
      mediaType: string;
      field: string;
      extra?: Record<string, unknown>;
      /**
       * The key of the sidecar's output entry that records the media's sha256 as written, marked
       * and signed: an audio rendition's `masterSha256`.
       */
      mediaSha256Field?: string;
      /**
       * A sidecar whose type takes a C2PA sidecar manifest (an Ogg): one is signed beside it as
       * `<name>.c2pa`, and the entry names it as `contentCredentials`.
       */
      credentials?: true;
      /** A rendition of the media: its entry is also recorded in the provenance's `renditions`. */
      rendition?: true;
    }>;
  };
  provenance: Provenance;
  /** Values the templates read as `{{run.*}}`. */
  run: Record<string, unknown>;
  targetDir: string;
  /** What the presets read before the target (TargetOverlay). */
  overlay?: TargetOverlay;
  /**
   * The music masters prepared before this one in its batch, whose cards are not written yet: a
   * layer set's members, in place of the library's (docs/audio.md).
   */
  layerPeers?: readonly LayerCard[];
  /** How the profile's validator is approved; the developer settings with no prompt when absent. */
  gate?: ApprovalGate;
  /** The presets the profile's `handoff` list chooses among; core's when absent. */
  registry?: PresetRegistry;
  /** The person's confirmation of the hand-off, recorded with the version in the review record. */
  confirmation?: ConfirmationRecord;
  /** The candidate's review record, whose annotations are carried into the asset's. */
  candidateReview?: CandidateReview;
  /**
   * The asset's version this hand-off confirmed replacing: its sha256, or null when it confirmed
   * a first pick. Another current version exits 2 `version_changed` before any write.
   */
  replaces?: string | null;
  /** The picked candidate's model-written summary; never set for an adopt. */
  summary?: CandidateSummary;
  /** The candidate answers a change request: the version it was made on and the requests' ids. */
  answers?: { version: string; answers: string[] };
  /** The clock the library's version and log line are stamped with. */
  now?: () => Date;
  /**
   * A person's hand edit adopted as the next version (`library adopt`): the media's C2PA claim
   * records the edit of `original` (the AI-made version, a `parentOf` ingredient), the version is
   * appended with the annotation action `adopt`, and the validator runs before the library, so a
   * rejection records no version.
   */
  adopt?: {
    original: Uint8Array;
    /** Run under the library write lock before the first write; it throws to stop the adopt. */
    underLock?: () => Promise<void>;
  };
  /**
   * Run under the library write lock, with the asset's exact library plan: `before` ahead of the
   * first write (it throws to stop the write), `after` once the library and validator ran, before
   * the lock is released (a pick's own approval).
   */
  underLock?: UnderLock;
  /**
   * The provider's file the master was decoded from, as received (Lyria's MP3): when it
   * carries the vendor's C2PA manifest, the master's credentials name it as a `componentOf` ingredient.
   */
  vendorSource?: { bytes: Uint8Array; mediaType: string; name: string };
}

/** What a hand-off wrote into the library (docs/library.md). */
export interface LibraryResult {
  assetId: string;
  /** The current version's position in the stack. */
  version: number;
  sha256: string;
  state: VersionStatus;
  /** Whether this hand-off appended the version; false when completing an earlier one. */
  appended: boolean;
  /** Every library file this hand-off changed, relative to the target, in write order. */
  files: string[];
  /**
   * Cards and review records that do not parse, relative to the target; their assets' rows in
   * `index.md` and `log.md` were kept as those files had them. Absent when there are none.
   */
  unreadable?: { file: string; code: "card_invalid" | "review_invalid" | "index_invalid" }[];
}

/** The C2PA content credentials a hand-off signed into its images (docs/disclosure.md, "Content credentials"). */
export interface CredentialsResult extends SignerRecord {
  /** Each image carrying them, relative to the target. */
  files: string[];
  /** Present when the local development certificate signed: no C2PA trust list holds it. */
  warning?: string;
}

export { DEVELOPMENT_SIGNER_WARNING } from "./credentials.ts";

export interface TargetWriteResult {
  ruleFindings?: RuleFinding[];
  mediaPath: string;
  manifestPath: string;
  provenancePath?: string;
  /** Every written file, relative to the target directory. */
  files: string[];
  /** Each hand-off preset of the profile's `handoff` list, in order, with the files it wrote. */
  handoff: PresetResult[];
  /**
   * Each entry of the profile's `handoff` that does not support the kind and did not run, when
   * only presets that support every kind (such as `manifest`) ran; absent when there are none.
   */
  handoffWarnings?: string[];
  /** The C2PA content credentials signed into the images, and which certificate signed. */
  contentCredentials?: CredentialsResult;
  /** The card, review record, indexes and log the hand-off wrote. */
  library?: LibraryResult;
  validator?: ValidatorResult;
  /**
   * An adopt the validator rejected: each file that could not be put back, with the reason. Absent
   * when every file was.
   */
  notRestored?: string[];
}

/**
 * The failure that stopped a hand-off, with each file that could not be put back named in its
 * message and listed as `notRestored`; the error itself when every file was put back.
 */
async function undone(journal: WriteJournal, error: unknown): Promise<unknown> {
  const failed = await journal.restore();
  if (failed.length === 0) return error;
  const note = `; these files could not be put back: ${failed.join(", ")}`;
  const stopped = error instanceof Error ? error : new Error(String(error));
  stopped.message += note;
  (stopped as Error & { notRestored?: string[] }).notRestored = failed;
  return stopped;
}

/** A hand-off checked and rendered, with nothing written yet (see `prepareTargetWrite`). */
export interface PreparedTargetWrite {
  validatorRun?: { runDir: string; script?: Script; context: ValidatorContext };
  libraryInput?: LibraryVersionInput;
  ruleFindings?: RuleFinding[];
  /** Every path the hand-off writes, relative to the target. */
  rels: string[];
  write: TargetWrite;
  targetDir: string;
  gate: ApprovalGate;
  guard: TargetGuard;
  presets: ResolvedPreset[];
  embedsRecord: boolean;
  /** Each profile entry the kind once ran that this hand-off left out (`skippedWarnings`). */
  handoffWarnings: string[];
  /** A music master's layer-set warnings: a member unmeasured, or its frames not the root's. */
  layerWarnings?: string[];
  presetContext: PresetContext;
  presetFiles: PresetFile[][];
  /**
   * The context of each `scope: "families"` preset this hand-off ran, by the preset's index; such a
   * preset runs on one hand-off per asset (the last of `prepareTargetWrites`), so on the others it
   * is absent and the preset wrote nothing here.
   */
  familyContexts: Array<FamiliesContext | undefined>;
  /** The tool runner the preset at each index is handed: its own pack's tools only. */
  runnerOf: (i: number) => ToolRunner;
  /** Each preset's approved tool runs, by the preset's index. */
  toolSteps: ToolStep[][];
  /**
   * Signs the images a preset writes and gives each Ogg a C2PA sidecar beside it (added to the
   * files); records both in `credentials`.
   */
  signPresetFiles: (files: PresetFile[]) => Promise<PresetFile[]>;
  mediaRel: string;
  manifestRel: string;
  mediaPath: string;
  manifestPath: string;
  provenancePath?: string;
  writes: Array<[string, Uint8Array | string]>;
  styleSet?: { path: string; members: PreparedTargetWrite[] };
  validatorStep?: CommandStep;
  /** The library write, checked. */
  library: LibraryPlan;
  /** The media bytes and provenance as written. */
  mediaBytes: Uint8Array;
  provenance: Provenance;
  provenanceBytes?: string;
  /** Where each sidecar is written, relative to the target. */
  sidecarRels: string[];
  /** Managed sidecars to retire, with the bytes verified against the old rendition. */
  obsoleteCredentials: Map<string, Uint8Array>;
  /** Each sidecar's own C2PA sidecar manifest and the sidecar it is for, relative to the target. */
  sidecarCredentialRels: Array<[string, string]>;
  /**
   * The images carrying C2PA content credentials, relative to the target, and their signer; present
   * whenever the hand-off signs, its `rels` empty when no image was signed.
   */
  credentials?: { signer: SignerRecord; rels: string[] };
  /** Identity of the marked image, independent of its signing settings. */
  contentSha256?: string;
  /**
   * A restricted asset's storage: the card's `storage` field, and its files relative to the target,
   * which Git is told to ignore before they are written. Absent for a public asset.
   */
  storage?: { field: StorageField; rels: string[] };
}

/**
 * Writes one output into the target through the profile's hand-off presets (design section 14;
 * src/handoff/presets): first every preset's options are validated (exit 2), then the media,
 * sidecars and provenance are written with each preset's files (the `manifest` preset renders the
 * profile's template with the pending value when enabled), then each preset
 * checks what it wrote. A failed check throws a HandoffCheckError (exit 6 `handoff_check_failed`)
 * and the validator does not run. Then runs the target's validator, when the profile declares one;
 * the validator must be approved (src/approvals.ts) before anything is written, no write replaces a
 * file its command names, and its approval is checked again on the written target before it runs.
 * The provenance records its hash and approval method. Every write is checked on its real path
 * before the first one: it stays in the target, outside the settings and state directories and
 * any `.git` directory. Assetgrove never writes any review value other than pending. Refuses with
 * a LicenseError, before writing, an output whose provider grant the target cannot declare, or
 * whose third-party origin's terms do not allow it (src/license.ts); `{{profile.license}}` renders the licence the output is declared under.
 */
export async function writeToTarget(write: TargetWrite): Promise<TargetWriteResult> {
  return commitTargetWrite(await prepareTargetWrite(write));
}

/** What the profile's layout and templates read as `spec`, `profile`, `bible`, `output`, `provenance`, `maker` and `run`. */
function layoutContext(
  write: TargetWrite,
  provenance: Provenance,
  output: Pick<TargetWrite["output"], "bytes" | "mediaType" | "extension" | "fields">,
): Record<string, unknown> {
  const { profile, spec } = write;
  return {
    ...layoutValues(profile, spec, originOf(provenance).kind, provenance.license),
    bible: { version: write.bibleVersion },
    output: {
      ...output.fields,
      mediaType: output.mediaType,
      extension: output.extension,
      sha256: sha256(output.bytes),
    },
    provenance,
    maker: makerOf(provenance.calls, provenance.parameters),
    run: write.run,
  };
}

function embedsRecordInManifest(profile: TargetProfile, presets: ResolvedPreset[]): boolean {
  return (
    presets.some(({ preset }) => preset === manifestPreset) && embedsProvenance(profile.manifest)
  );
}

/** The provenance file of its own a hand-off writes, relative to the target; undefined when the manifest embeds it. */
function ownProvenanceRel(
  layout: TargetProfile["layout"],
  context: Record<string, unknown>,
  mediaRel: string | undefined,
  embedsRecord: boolean,
): string | undefined {
  return layout.provenance !== undefined
    ? renderString(layout.provenance, context, "layout.provenance")
    : embedsRecord || mediaRel === undefined
      ? undefined
      : `${mediaRel}.provenance.json`;
}

/**
 * Where a hand-off of `write` whose media is at `mediaRel` (relative to the target) keeps the
 * provenance, relative to the target: its own file, else the manifest that embeds it. Rendered as
 * `prepareTargetWrite` renders it; undefined when the layout cannot be rendered from `write`.
 */
export function provenanceLayout(write: TargetWrite, mediaRel: string): string | undefined {
  try {
    const presets = presetsFor(resolveHandoff(write.profile, write.registry), write.spec.kind, {
      kinds: write.registry?.kinds ?? CORE_REGISTRY.kinds,
    });
    return recordLayout(write, mediaRel, embedsRecordInManifest(write.profile, presets));
  } catch {
    return undefined;
  }
}

// An adopt has no run. Give run-dependent record paths an identity per edit
// without claiming a new run on the review version or moving the media.
function recordContext(write: TargetWrite, context: Record<string, unknown>, mediaRel: string) {
  if (!write.adopt) return context;
  const key = JSON.stringify([mediaRel, write.replaces]);
  return { ...context, run: { ...write.run, runId: `adopt-${sha256(Buffer.from(key))}` } };
}

function recordLayout(write: TargetWrite, mediaRel: string, embedsRecord: boolean): string {
  const context = recordContext(
    write,
    layoutContext(write, write.provenance, write.output),
    mediaRel,
  );
  const layout = layoutFor(write.profile, write.spec);
  return (
    ownProvenanceRel(layout, context, mediaRel, embedsRecord) ??
    renderString(layout.manifest, context, "layout.manifest")
  );
}

/**
 * The absolute directory of the record a hand-off of `write` keeps (`provenanceLayout`), rendered
 * from the media as given, before it is marked; the target when the layout cannot be rendered,
 * which the hand-off then refuses.
 */
function handoffRecordDir(write: TargetWrite, embedsRecord: boolean): string {
  const targetDir = resolve(write.targetDir);
  let rel: string | undefined;
  try {
    const context = layoutContext(write, write.provenance, write.output);
    const mediaRel = renderString(
      layoutFor(write.profile, write.spec).media,
      context,
      "layout.media",
    );
    rel = recordLayout(write, mediaRel, embedsRecord);
  } catch {
    rel = undefined;
  }
  return rel === undefined ? targetDir : dirname(resolve(targetDir, rel));
}

/** Everything `writeToTarget` checks and renders before its first write; writes nothing. */
export async function prepareTargetWrite(write: TargetWrite): Promise<PreparedTargetWrite> {
  return (await prepareTargetWrites([write]))[0] as PreparedTargetWrite;
}

/**
 * Prepares several hand-offs into one target (each as `prepareTargetWrite`), then runs each
 * `scope: "families"` preset once per asset, over every family handed off for it so far: the
 * library's, with these hand-offs' families in place of their own. Its files go with the last of
 * that asset's hand-offs. Refuses, before anything is written, any two writes that reach one file.
 */
export async function prepareTargetWrites(
  writes: readonly TargetWrite[],
): Promise<PreparedTargetWrite[]> {
  return (await prepareSharedWrites(writes)).prepared;
}

/**
 * `prepareTargetWrites`, with the hand-offs into one target sharing their `atlas-pack` pages as
 * `pick --batch` does: each is prepared reading the earlier ones' atlas files, so the last
 * packs every sprite. `writer` gives, by hand-off, the one that writes its pages (see `writeOrder`).
 */
export async function prepareSharedWrites(
  writes: readonly TargetWrite[],
): Promise<{ prepared: PreparedTargetWrite[]; writer: number[] }> {
  const prepared: PreparedTargetWrite[] = [];
  const shared = new SharedPages();
  for (const write of writes) {
    const key = resolve(write.targetDir);
    const overlay = shared.overlay(key);
    const peers = [...(write.layerPeers ?? []), ...shared.layerPeers(key)];
    const p = await prepareOne({
      ...write,
      ...(overlay.size > 0 && { overlay: new Map([...(write.overlay ?? []), ...overlay]) }),
      ...(peers.length > 0 && { layerPeers: peers }),
    });
    shared.add(key, p);
    prepared.push(p);
  }
  await runFamilyPresets(prepared);
  const targets = prepared.map((p) => resolve(p.targetDir));
  const writer = shareAtlasPages(prepared, targets);
  shareLayerFiles(prepared, targets);
  groupStyleSets(prepared, writer);
  if (prepared.length > 1) checkPreparedWrites(prepared);
  for (const item of prepared)
    item.ruleFindings = await checkLibraryRules(
      item.library,
      libraryVersionInput(item),
      item.write.profile.rules,
    );
  return { prepared, writer };
}

/** Only the last commit in a set can read every member's written card. */
export function groupStyleSets(
  entries: readonly (PreparedTargetWrite | undefined)[],
  writer: readonly number[],
) {
  if (!entries.some((p) => p?.write.profile.styleRecipe)) return;
  const sets = new Map<string, PreparedTargetWrite[]>();
  for (const i of writeOrder(writer)) {
    const p = entries[i];
    if (!p) continue;
    delete p.styleSet;
    const recipe = p.write.profile.styleRecipe;
    if (!recipe) continue;
    const path = recipeDestination(p.guard, recipe.name);
    const members = sets.get(path) ?? [];
    const first = members[0];
    if (
      first &&
      (first.write.profile.styleRecipe?.style !== recipe.style ||
        first.library.config.root !== p.library.config.root)
    )
      throw new InputError("a style set needs one style and library root");
    members.push(p);
    sets.set(path, members);
  }
  for (const [path, members] of sets) {
    const last = members.at(-1)!;
    sameFile([
      path,
      ...last.writes.map(([file]) => file),
      ...last.obsoleteCredentials.keys(),
      ...libraryFiles(last.library),
    ]);
    last.styleSet = { path, members };
  }
}

/** The hand-offs of each asset, by target and spec `assetId`, in order. */
function byAsset(prepared: readonly PreparedTargetWrite[]): PreparedTargetWrite[][] {
  const groups = new Map<string, PreparedTargetWrite[]>();
  for (const p of prepared) {
    const key = JSON.stringify([p.targetDir, p.write.spec.assetId]);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.values()];
}

/**
 * A local or private strip may be absent on this machine. Its card still describes the
 * family for presets that need only metadata. A pointer on disk is a media input, so
 * failure to resolve it or verify its digest must reach the caller.
 */
async function earlierStrip(guard: TargetGuard, media: string, sha256: string) {
  const path = targetPath(guard, media);
  try {
    const strip = await targetMedia(path, sha256);
    if (strip.kind === "lfs-object" && strip.matches === false) {
      throw new InputError(`The sha256 of "${media}" differs from its library card`);
    }
    return strip;
  } catch (error) {
    if (error instanceof MediaMissingError) return undefined;
    throw error;
  }
}

/**
 * Every family handed off for the asset of `group` so far: each library card that records an
 * `animationFamily` and whose id is `<the spec's assetId>-<that family>` (the id a hand-off of that
 * asset and family gives it; the library holds one card per id), with a locked version; the
 * group's own families in place of theirs, sorted by name.
 */
async function handedOffFamilies(
  group: readonly PreparedTargetWrite[],
): Promise<HandedOffFamily[]> {
  const last = group.at(-1) as PreparedTargetWrite;
  const { spec } = last.write;
  const families = new Map<string, HandedOffFamily>();
  const replacing = new Set(group.map((p) => p.write.spec.animationFamily));
  for (const card of last.library.cards) {
    const name = card.animationFamily;
    if (name === undefined || replacing.has(name) || card.id !== `${spec.assetId}-${name}`)
      continue;
    if (card.sha256 === undefined || card.resource === undefined) continue;
    const file = join(card.dir, card.resource);
    const media = relativeRecordPath(last.targetDir, file);
    const strip = await earlierStrip(last.guard, media, card.sha256);
    // Two hand edits must be adoptable in either order. Measure the working file
    // for layout, but only supply bytes that belong to the recorded version.
    const layout = card.frames;
    const size = layout && strip && imageSize(strip.bytes);
    families.set(name, {
      name,
      id: card.id,
      ...(layout &&
        size &&
        layout.width * layout.count === size.width &&
        layout.height === size.height && { frames: layout }),
      media,
      sha256: card.sha256,
      ...(card.action !== undefined &&
        card.facing !== undefined && { action: card.action, facing: card.facing }),
      ...(strip?.matches && { content: strip.bytes }),
    });
  }
  for (const p of group) {
    const name = p.write.spec.animationFamily as string;
    const layout = frameLayoutOf(p.write.output.fields);
    families.set(name, {
      name,
      id: p.library.assetId,
      media: relativeRecordPath(p.targetDir, p.mediaPath),
      sha256: sha256(p.mediaBytes),
      ...(p.write.spec.action !== undefined &&
        p.write.spec.facing !== undefined && {
          action: p.write.spec.action,
          facing: p.write.spec.facing,
        }),
      content: p.mediaBytes,
      ...(layout !== undefined && { frames: layout }),
    });
  }
  return [...families.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Runs each `scope: "families"` preset once per asset, on the last of its hand-offs, and adds its
 * files to that hand-off's writes, checked as every other write is. A hand-off whose spec names no
 * animation family is invalid input for such a preset.
 */
async function runFamilyPresets(prepared: readonly PreparedTargetWrite[]): Promise<void> {
  for (const group of byAsset(prepared)) {
    const last = group.at(-1) as PreparedTargetWrite;
    for (const [i, { preset, options }] of last.presets.entries()) {
      if (preset.scope !== "families") continue;
      for (const p of group) {
        if (p.write.spec.animationFamily === undefined) {
          throw new InputError(
            `the preset "${preset.name}" writes every family of an asset, and the spec of "${p.write.spec.assetId}" names no animationFamily`,
          );
        }
      }
      const ctx: FamiliesContext = {
        profile: last.write.profile,
        assetId: last.write.spec.assetId,
        families: await handedOffFamilies(group),
        run: last.runnerOf(i),
      };
      const ran = last.toolSteps[i]?.length ?? 0;
      let files = await preset.write(ctx, options, targetRead(last.guard));
      const steps = last.toolSteps[i]?.slice(ran) ?? [];
      if (steps.length > 0) await recordFamilyToolSteps(last, steps);
      // An image a preset writes is signed like the media.
      files = sealed(last.presets[i]!, await last.signPresetFiles(files));
      const at = 1 + last.presetFiles.slice(0, i).flat().length;
      last.presetFiles[i] = files;
      last.familyContexts[i] = ctx;
      last.rels.splice(at, 0, ...files.map((file) => file.path));
      checkWrites(last.rels);
      last.writes.splice(
        at,
        0,
        ...files.map((file): [string, Uint8Array | string] => [
          targetPath(last.guard, file.path),
          file.content,
        ]),
      );
      sameFile([...last.writes.map(([path]) => path), ...libraryFiles(last.library)]);
      if (last.storage !== undefined) addRestrictedFiles(last, last.storage, files);
    }
  }
}

/** A restricted asset's storage takes the binary files a families preset adds, as its own. */
function addRestrictedFiles(
  p: PreparedTargetWrite,
  storage: NonNullable<PreparedTargetWrite["storage"]>,
  files: ReadonlyArray<{ path: string; content: Uint8Array | string }>,
): void {
  const binary = files.filter((file) => typeof file.content !== "string");
  const paths = binary.map((file) => targetPath(p.guard, file.path));
  requireNotPublic(p.targetDir, p.gate.settings.storage ?? EMPTY_STORAGE, paths);
  const cardDir = dirname(p.library.cardPath);
  const recorded = storage.field.files ?? [];
  binary.forEach((file, i) => {
    const path = storageRel(cardDir, paths[i]!);
    const bytes = file.content as Uint8Array;
    const entry = { path, sha256: sha256(bytes), size: bytes.length };
    const at = recorded.findIndex((f) => f.path === path);
    if (at === -1) recorded.push(entry);
    else recorded[at] = entry;
    const rel = storageRel(p.targetDir, paths[i]!);
    if (!storage.rels.includes(rel)) storage.rels.push(rel);
  });
  storage.field.files = recorded;
}

/**
 * A preset's files once signed, as its `seal` gives them back (an index that records its pages'
 * checksums); a seal that changes the paths or their order is a fault in the preset.
 */
function sealed({ preset, options }: ResolvedPreset, files: PresetFile[]): PresetFile[] {
  if (preset.seal === undefined) return files;
  const out = (preset.seal as (f: PresetFile[], o: unknown) => PresetFile[])(files, options);
  if (JSON.stringify(out.map((f) => f.path)) !== JSON.stringify(files.map((f) => f.path)))
    throw new Error(`the preset "${preset.name}" sealed other files than it wrote`);
  return out;
}

/** A provenance record as its own file holds it. */
const provenanceText = (provenance: Provenance) => `${JSON.stringify(provenance, null, 2)}\n`;

/**
 * The tool runs that made a hand-off's files join its record's commands, beside the validator's,
 * and the record is bound again to the media's bytes.
 */
function recordToolSteps(provenance: Provenance, steps: ToolStep[], media: Uint8Array): void {
  provenance.commands = [...(provenance.commands ?? []), ...steps];
  provenance.binding = bindingOf(provenance, media);
}

/**
 * A families preset's tool runs, recorded on the hand-off its files go with: the record's commands
 * and binding, its own provenance file, and every preset of it that ran no tool rendered again from
 * the record, to the same paths.
 */
async function recordFamilyToolSteps(p: PreparedTargetWrite, steps: ToolStep[]): Promise<void> {
  recordToolSteps(p.provenance, steps, p.mediaBytes);
  const replace = (path: string, content: Uint8Array | string) => {
    const entry = p.writes.find(([at]) => at === path);
    if (entry) entry[1] = content;
  };
  if (p.provenancePath !== undefined) {
    p.provenanceBytes = provenanceText(p.provenance);
    replace(p.provenancePath, p.provenanceBytes);
  }
  const read = targetRead(p.guard, p.write.overlay);
  for (const [i, { preset, options }] of p.presets.entries()) {
    if (preset.scope === "families" || (p.toolSteps[i]?.length ?? 0) > 0) continue;
    const files = sealed(
      p.presets[i]!,
      await p.signPresetFiles(
        await preset.write({ ...p.presetContext, run: p.runnerOf(i) }, options, read),
      ),
    );
    const before = (p.presetFiles[i] ?? []).map((file) => file.path);
    if (JSON.stringify(files.map((file) => file.path)) !== JSON.stringify(before)) {
      throw new InputError(
        `the preset "${preset.name}" wrote other files when rendered again with the record's tool runs`,
      );
    }
    p.presetFiles[i] = files;
    for (const file of files) replace(targetPath(p.guard, file.path), file.content);
  }
}

function handoffPresets(profile: TargetProfile, spec: AssetSpec, registry?: PresetRegistry) {
  // First: every spec value the layout and manifest name is set (a run staged before stage
  // checked this reaches here with a spec that lacks one).
  checkSpecValues(profile, spec);
  checkFacing("the spec", spec);
  // Then: the profile's hand-off presets and their options, and those that apply to this kind.
  const kinds = registry?.kinds ?? CORE_REGISTRY.kinds;
  const resolved = resolveHandoff(profile, registry);
  const presets = presetsFor(resolved, spec.kind, { kinds });
  if (
    spec.kind === "sfx" &&
    "voiceGroup" in spec &&
    !presets.some(({ preset }) => preset === manifestPreset)
  )
    throw new InputError("voiceGroup requires the manifest preset to record the picked takes");
  if (presets.length === 0) {
    throw new InputError(
      `no preset of the profile's handoff applies to the kind "${spec.kind}": name it in an entry's kinds`,
    );
  }
  return { kinds, resolved, presets };
}

function declaredOutput(profile: TargetProfile, provenance: Provenance, registry?: PresetRegistry) {
  const licensed = requireLicensable(profile, provenance, registry?.operations);
  if (provenance.digitalSourceType === "undeclared") requireDeclared("undeclared");
  return licensed;
}

function binarySidecar({ mediaType }: { mediaType: string }): boolean {
  return (
    !mediaType.startsWith("text/") &&
    mediaType !== "application/json" &&
    !mediaType.endsWith("+json")
  );
}

function recipeDestination(guard: TargetGuard, name: string): string {
  const rel = `style-recipes/${name}.json`;
  checkWrites([rel]);
  const path = targetPath(guard, rel);
  checkDestination(path);
  return path;
}

function checkDestination(path: string): void {
  if (existsSync(path) && !statSync(path).isFile())
    throw new InputError(`the destination ${path} is not a file`);
  let parent = dirname(path);
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  if (!statSync(parent).isDirectory())
    throw new InputError(`the parent ${parent} is not a directory`);
}

function knownPath(render: () => string | undefined): string | undefined {
  try {
    return render();
  } catch (error) {
    // A path that needs the rendered output is checked in full at write time.
    if (!(error instanceof TemplateValueError)) throw error;
    return undefined;
  }
}

function candidateContext(
  profile: TargetProfile,
  run: Pick<RunRecord, "runId" | "spec" | "bibleVersion">,
  candidate: StagedCandidate,
  license: string,
) {
  const { provenance } = candidate;
  return {
    ...layoutValues(profile, run.spec, provenance && originOf(provenance).kind, license),
    bible: { version: run.bibleVersion },
    run: { runId: run.runId, candidateId: candidate.id },
    output: { extension: candidate.extension, mediaType: candidate.mediaType },
  };
}

/** Use the write's grant decision. Preflight enforces refusals after the digest check. */
export function plannedLicense(profile: TargetProfile, candidate: StagedCandidate): string {
  const calls = candidate.provenance?.calls;
  return licenseFields(profile, Array.isArray(calls) ? calls : []).license;
}

/**
 * The absolute path a pick of `candidate` writes its media to, or undefined when the layout needs a
 * value only the rendered output has. The write checks the path itself.
 */
export function plannedMedia(
  profile: TargetProfile,
  run: Pick<RunRecord, "runId" | "spec" | "bibleVersion">,
  candidate: StagedCandidate,
  targetDir: string,
): string | undefined {
  const context = candidateContext(profile, run, candidate, plannedLicense(profile, candidate));
  const { media } = layoutFor(profile, run.spec);
  const rel = knownPath(() => renderString(media, context, "layout.media"));
  return rel === undefined ? undefined : resolve(targetDir, rel);
}

/** Check the hand-off without writing, asking for command approval or creating a signer. */
export async function preflightPick(
  profile: TargetProfile,
  run: Pick<RunRecord, "runId" | "spec" | "bibleVersion">,
  targetDir: string,
  settings: Pick<
    ApprovalGate["settings"],
    "configDir" | "stateDir" | "contentCredentials" | "audio"
  >,
  registry: PresetRegistry | undefined,
  candidates: readonly StagedCandidate[],
  verified: ReadonlySet<string>,
  runDir: string,
): Promise<string[]> {
  const { spec } = run;
  const { presets } = handoffPresets(profile, spec, registry);
  for (const { preset } of presets) checkPresetTools(preset, registry?.tools);
  checkLayout(profile, spec);
  const guard = targetGuard(targetDir, settings, profile.validator?.command);
  if (existsSync(targetDir) && !statSync(targetDir).isDirectory())
    throw new InputError(`the target ${targetDir} is not a directory`);
  if (profile.validator) {
    const template = profile.validator.command;
    if (!template[0]) throw new InputError("the profile's validator command is empty");
    resolveProgram(template[0], targetDir);
    commandIdentity("validator", template, targetDir);
  }
  const recipe = profile.styleRecipe && recipeDestination(guard, profile.styleRecipe.name);
  let common: string[] | undefined;
  let failure: unknown;
  for (const candidate of candidates) {
    try {
      const paths = await candidatePaths(candidate);
      // Only paths shared by viable answers are certain batch destinations.
      if (common === undefined) common = paths;
      else {
        const keys = new Set(paths.map((path) => realOf(path).toLowerCase()));
        common = common.filter((path) => keys.has(realOf(path).toLowerCase()));
      }
    } catch (error) {
      failure ??= error;
    }
  }
  if (common === undefined) throw failure;
  return common;

  async function candidatePaths(candidate: StagedCandidate): Promise<string[]> {
    if (!verified.has(candidate.id))
      throw new InputError(`staged file ${candidate.file} changed since it was staged`);
    const formats =
      candidate.mediaType === "audio/wav" && (AUDIO_KINDS as readonly string[]).includes(spec.kind)
        ? audioDelivery(profile).formats
        : [];
    if (formats.includes("aac")) toolExecutable(aacTool(settings));
    const licensed = declaredOutput(profile, candidate.provenance, registry);
    for (const sidecar of candidate.sidecars ?? []) await stagedBytes(runDir, sidecar);
    await providerSource(runDir, candidate);
    const context = candidateContext(profile, run, candidate, licensed.license);
    const layout = layoutFor(profile, spec);
    const media = knownPath(() => renderString(layout.media, context, "layout.media"));
    const rels: string[] = [];
    const binary: string[] = [];
    if (media !== undefined) {
      const values = { ...context, output: { ...context.output, path: media } };
      for (const { preset, options } of presets) {
        if (!preset.toolsForPick) continue;
        const requiredTools = await preset.toolsForPick(values, options, targetRead(guard));
        checkPresetTools({ name: preset.name, requiredTools }, registry?.tools);
      }
      rels.push(media);
      binary.push(media);
      for (const format of formats) {
        if (format === "wav") continue;
        const rel = sidecarPath(media, `${assetIdOf(spec)}.${RENDITION_EXTENSION[format]}`);
        binary.push(rel);
        rels.push(rel);
      }
      const texture = textureName(texturesOf(profile), media, candidate.mediaType);
      if (texture !== undefined) {
        const rel = sidecarPath(media, texture);
        binary.push(rel);
        rels.push(rel);
      }
      const embedded =
        candidate.mediaType === GLB_MEDIA_TYPE &&
        handoffSettings(profile).sideImages === "embedded";
      for (const sidecar of candidate.sidecars ?? []) {
        if (embedded && sidecar.mediaType !== GLB_MEDIA_TYPE) continue;
        const rel = sidecarPath(media, sidecar.name);
        rels.push(rel);
        if (binarySidecar(sidecar)) binary.push(rel);
      }
    }
    const provenance = knownPath(() =>
      ownProvenanceRel(layout, context, media, embedsRecordInManifest(profile, presets)),
    );
    if (provenance !== undefined) rels.push(provenance);
    if (presets.some(({ preset }) => preset === manifestPreset)) {
      const manifest = knownPath(() => renderString(layout.manifest, context, "layout.manifest"));
      if (manifest !== undefined) rels.push(manifest);
    }
    checkWrites(rels);
    const paths = rels.map((rel) => targetPath(guard, rel));
    if (media !== undefined) {
      const mediaPath = targetPath(guard, media);
      const { config, assetId, cardPath, reviewPath } = libraryDestinations({
        profile,
        spec,
        targetDir,
        mediaPath,
      });
      checkResource(config.root, assetId, mediaPath);
      paths.push(cardPath, reviewPath);
    }
    for (const path of paths) checkDestination(path);
    sameFile(recipe ? [...paths, recipe] : paths);
    if (media === undefined) requireWorkTree(targetDir);
    else requireLfsMedia(binary.map((rel) => targetPath(guard, rel)));
    if (
      canCarryCredentials(candidate.mediaType) ||
      candidate.sidecars?.some((sidecar) =>
        canCarryCredentials(markableMediaType(sidecar.name) ?? ""),
      )
    )
      resolveSigner(settings);
    return paths;
  }
}

function textureName(
  textures: ReturnType<typeof texturesOf>,
  media: string,
  mediaType: string,
): string | undefined {
  return textures.formats.includes("ktx2") && ["image/png", "image/jpeg"].includes(mediaType)
    ? `${basename(media).replace(/\.[^.]*$/, "")}.ktx2`
    : undefined;
}

function sidecarPath(media: string, name: string): string {
  checkSidecarName(name);
  return posix.join(posix.dirname(media.replaceAll("\\", "/")), name);
}

/** One hand-off checked and rendered, its `scope: "families"` presets not yet run. */
async function prepareOne(write: TargetWrite): Promise<PreparedTargetWrite> {
  const { profile, spec } = write;
  const { kinds, resolved, presets } = handoffPresets(profile, spec, write.registry);
  // The record names each absolute path relative to its own directory, and a file outside
  // the target by its name and sha256, before the mark's calls sha256 and the binding are
  // taken of it, so both describe the record as written.
  const embedsRecord = embedsRecordInManifest(profile, presets);
  const licensed = declaredOutput(profile, write.provenance, write.registry);
  const recordDir = handoffRecordDir({ ...write, provenance: licensed }, embedsRecord);
  const portable = targetPaths(licensed, recordDir, resolve(write.targetDir));
  const known = [
    write.provenance.digitalSourceType,
    readDigitalSourceType(write.output.bytes, write.output.mediaType),
  ].filter((value) => value !== undefined);
  const digitalSourceType = known.length ? combineDigitalSourceTypes(known) : "undeclared";
  requireDeclared(digitalSourceType);
  // The mark carries the sha256 of the record's calls: evidence outside the provenance file that
  // it is the record of these bytes (src/provenance-binding.ts).
  const marks = callsSha256(portable);
  const output = {
    ...write.output,
    bytes: embedDigitalSourceType(write.output.bytes, write.output.mediaType, digitalSourceType, {
      models: write.provenance.models,
      callsSha256: marks,
    }),
  };
  // A sidecar in a format that can carry the mark is marked like the media.
  const sidecars = (write.output.sidecars ?? []).map((sidecar) => {
    checkSidecarName(sidecar.name);
    const type = markableMediaType(sidecar.name);
    return type === undefined
      ? { ...sidecar }
      : {
          ...sidecar,
          bytes: embedDigitalSourceType(sidecar.bytes, type, digitalSourceType, {
            models: write.provenance.models,
            callsSha256: marks,
          }),
        };
  });
  // A binding the record came with describes other bytes; this hand-off binds it again below.
  // "Made outside Assetgrove" means no call, so it is read from the final calls: a step that added
  // a call to outside media (look-dev, fix-frame) leaves it behind.
  // modelMadeOutsideAssetgrove stays: a call a later step added says nothing of the source's grant.
  const { binding: _stale, madeOutsideAssetgrove: _outside, ...unbound } = portable;
  void _stale;
  void _outside;
  const provenance: Provenance = {
    ...unbound,
    digitalSourceType,
    ...(_outside === true && unbound.calls.length === 0 && { madeOutsideAssetgrove: true }),
  };
  const last = provenance.steps?.at(-1);
  if (
    last?.op !== "embed-digital-source-type" ||
    last.params["digitalSourceType"] !== digitalSourceType
  ) {
    const hashes = ["image/png", "image/jpeg"].includes(output.mediaType)
      ? [pixelHash(decodeImage(output.bytes))]
      : [];
    provenance.steps = [...(provenance.steps ?? []), metadataStep(digitalSourceType, hashes)];
  }
  const targetDir = resolve(write.targetDir);
  // The target's provenance names the editable source by its library-relative path, as the version's
  // lineage does, never this machine's absolute path; the run keeps the absolute one.
  const sourcePath = write.provenance.editableSource?.path;
  if (provenance.editableSource !== undefined && sourcePath !== undefined) {
    provenance.editableSource = {
      ...provenance.editableSource,
      path: libraryFile(profile, targetDir, sourcePath),
    };
  }
  const gate = write.gate ?? defaultGate();
  const guard = targetGuard(targetDir, gate.settings, profile.validator?.command);
  // With a configured certificate, every PNG, JPEG and WebP is signed with C2PA content credentials beside the IPTC mark.
  // A rendition that takes a sidecar manifest (an Ogg) is signed too (docs/audio.md).
  const signs =
    canCarryCredentials(output.mediaType) ||
    sidecars.some((sidecar) => {
      const type = markableMediaType(sidecar.name) ?? "";
      return canCarryCredentials(type) || (sidecar.credentials === true && takesSidecar(type));
    });
  const signer = signs ? resolveSigner(gate.settings) : undefined;
  if (signer) provenance.contentCredentials = signer.record;
  else delete provenance.contentCredentials;
  // Before anything is written: the validator a profile names runs only with an approval.
  let validatorStep: CommandStep | undefined;
  if (profile.validator) {
    const template = profile.validator.command;
    if (!template[0]) throw new InputError("the profile's validator command is empty");
    resolveProgram(template[0], targetDir);
    const identity = commandIdentity("validator", template, targetDir);
    validatorStep = await requireApproval(identity, gate);
    provenance.commands = [...(provenance.commands ?? []), validatorStep];
  }
  const context = layoutContext(write, provenance, output);
  const layout = layoutFor(profile, spec);
  checkKindLayoutPaths(
    profile,
    spec.kind,
    (template) => renderString(template, context, `kinds.${spec.kind}.layout`),
    targetDir,
  );
  const signed: string[] = [];
  const sign = signer && credentialSigner(signer, guard, digitalSourceType, provenance.models);
  const contentSha256 = canCarryCredentials(output.mediaType) ? sha256(output.bytes) : undefined;
  if (sign && contentSha256 !== undefined) {
    // The path is rendered first to find the file already there, then again with the signed bytes.
    const rel = renderString(layout.media, context, "layout.media");
    output.bytes = await sign(
      rel,
      output.bytes,
      output.mediaType,
      write.adopt?.original,
      write.vendorSource,
    );
    (context["output"] as Record<string, unknown>)["sha256"] = sha256(output.bytes);
  }
  const mediaRel = renderString(layout.media, context, "layout.media");
  if (sign && canCarryCredentials(output.mediaType)) signed.push(mediaRel);
  const destination = recordContext(write, context, mediaRel);
  const manifestRel = renderString(
    layout.manifest,
    embedsRecord ? destination : context,
    "layout.manifest",
  );
  const provenanceRel = ownProvenanceRel(layout, destination, mediaRel, embedsRecord);
  if (dirname(resolve(targetDir, provenanceRel ?? manifestRel)) !== recordDir) {
    // The mark already carries the sha256 of calls whose paths are relative to recordDir.
    throw new InputError(
      "the profile's layout puts the provenance in a folder named by the media's bytes: name its folder from the spec",
    );
  }
  (context["output"] as Record<string, unknown>)["path"] = mediaRel;
  // A stem edit records its parent by the final hash, so the layer set is read with the final bytes.
  const layers =
    output.mediaType === "audio/wav"
      ? await layerSetHandoff({
          profile,
          spec,
          targetDir,
          bytes: output.bytes,
          fields: output.fields,
          mediaRel,
          ...(write.layerPeers !== undefined && { peers: write.layerPeers }),
        })
      : undefined;
  if (layers !== undefined)
    (context["output"] as Record<string, unknown>)["layerSet"] = layers.layerSet;
  const textures = texturesOf(profile);
  const name = textureName(textures, mediaRel, output.mediaType);
  if (name !== undefined) {
    const ktx2Rel = sidecarPath(mediaRel, name);
    const settings = textures.ktx2;
    const made = await ktx2Texture(ktx2Rel, decodeImage(output.bytes), settings);
    sidecars.push({
      name,
      bytes: embedDigitalSourceType(made.bytes, "image/ktx2", digitalSourceType, {
        models: write.provenance.models,
        callsSha256: marks,
      }),
      mediaType: "image/ktx2",
      field: "ktx2",
      rendition: true,
      mediaSha256Field: "masterSha256",
      extra: {
        format: "ktx2",
        mode: settings.mode,
        mipmaps: settings.mipmaps,
        colorSpace: settings.colorSpace,
        rmse: made.rmse,
        maxRmse: made.maxRmse,
        encoder: `${KTX2_ENCODER.name} ${KTX2_ENCODER.version}`,
      },
    });
    if (!textures.formats.includes("png"))
      (context["output"] as Record<string, unknown>)["masterInSourceOnly"] = true;
  }
  const obsoleteCredentials = new Map<string, Uint8Array>();
  const retireSidecar = async (rel: string, manifestRel: string) => {
    // A neighbouring file is ours only if its Assetgrove input assertion binds the old audio.
    const read = targetRead(guard);
    const manifest = await read(manifestRel);
    if (!manifest) return;
    const audio = await read(rel);
    if (!audio) return;
    const credentials = await readSidecarCredentials(manifest, audio);
    if (credentials && credentials.state !== "Invalid" && credentials.inputSha256 === sha256(audio))
      obsoleteCredentials.set(targetPath(guard, manifestRel), manifest);
  };
  const sidecarRels: string[] = [];
  // Each sidecar's own C2PA sidecar manifest: `<name>.c2pa`, so two renditions of one master
  // never share one.
  const credentialFiles: Array<[string, Uint8Array]> = [];
  const sidecarCredentialRels: Array<[string, string]> = [];
  for (const sidecar of sidecars) {
    const rel = sidecarPath(mediaRel, sidecar.name);
    const type = markableMediaType(sidecar.name);
    if (sign && type !== undefined && canCarryCredentials(type)) {
      sidecar.bytes = await sign(rel, sidecar.bytes, type);
      signed.push(rel);
    }
    let credentialsRel: string | undefined;
    const needsManifest = sidecar.credentials === true && type !== undefined && takesSidecar(type);
    if (!signer && needsManifest) await retireSidecar(rel, `${rel}.c2pa`);
    if (signer && needsManifest) {
      credentialsRel = `${rel}.c2pa`;
      const existing = await readFile(targetPath(guard, credentialsRel)).then(
        (data) => new Uint8Array(data),
        () => undefined,
      );
      const content = await sidecarCredentialed(
        sidecar.bytes,
        type,
        { digitalSourceType, models: provenance.models, title: sidecar.name },
        signer,
        assetgroveVersion(),
        existing,
      );
      credentialFiles.push([credentialsRel, content]);
      sidecarCredentialRels.push([credentialsRel, rel]);
      signed.push(credentialsRel);
    }
    const entry = {
      ...sidecar.extra,
      path: rel,
      sha256: sha256(sidecar.bytes),
      ...(sidecar.mediaSha256Field !== undefined && {
        [sidecar.mediaSha256Field]: sha256(output.bytes),
      }),
      ...(credentialsRel !== undefined && { contentCredentials: credentialsRel }),
    };
    setPath(context["output"] as Record<string, unknown>, sidecar.field, entry);
    // A rendition's recipe, encoder and master are in the provenance whatever the manifest names.
    if (sidecar.rendition === true)
      provenance.renditions = [...(provenance.renditions ?? []), structuredClone(entry)];
    sidecarRels.push(rel);
  }
  if (provenanceRel !== undefined) context["provenancePath"] = provenanceRel;
  // Last, once the media's bytes are final (marked and signed): the record is bound to them, so
  // the manifest, the provenance file and the template context carry the binding.
  provenance.binding = bindingOf(provenance, output.bytes);

  const frames = framesOf(spec.kind, { kinds });
  const presetContext: PreparedTargetWrite["presetContext"] = {
    profile,
    context,
    manifestRel,
    ...(frames !== undefined && { frames }),
    mediaBytes: output.bytes,
  };
  // A preset reads the target as it is before this hand-off writes, and runs only its own pack's
  // tools, in scratch, under the approval rules, with the game project as the approval's project.
  const read = targetRead(guard, write.overlay);
  const toolSteps: ToolStep[][] = presets.map(() => []);
  const runnerOf = (i: number): ToolRunner =>
    presetToolRunner(presets[i]?.preset.name ?? "", {
      tools: write.registry?.tools,
      gate,
      projectDir: targetDir,
      onStep: (step) => toolSteps[i]?.push(step),
    });
  const presetFiles: PresetFile[][] = [];
  for (const [i, { preset, options }] of presets.entries()) {
    presetFiles.push(
      preset.scope === "families"
        ? []
        : await preset.write({ ...presetContext, run: runnerOf(i) }, options, read),
    );
  }
  // A tool that made files is in the record: its steps join the commands, the record is bound
  // again, and every preset that ran no tool (the manifest) is rendered again from it.
  if (toolSteps.some((steps) => steps.length > 0)) {
    recordToolSteps(provenance, toolSteps.flat(), output.bytes);
    for (const [i, { preset, options }] of presets.entries()) {
      if (preset.scope === "families" || (toolSteps[i]?.length ?? 0) > 0) continue;
      presetFiles[i] = await preset.write({ ...presetContext, run: runnerOf(i) }, options, read);
    }
  }
  // An image a preset writes is signed like the media; an Ogg takes a C2PA sidecar beside it, signed
  // by the hand-off's signer (resolved now when the media alone needed none).
  let credentials = signer && { signer: signer.record, rels: signed };
  const later: { target?: PreparedTargetWrite } = {};
  // A preset's mark (PresetFile.mark) discloses at least what this hand-off's own does: a known
  // source type that this hand-off's combines into unchanged, and every model of its record. Core
  // signs the file with it, so a mark that hides this hand-off's AI use is refused.
  const requireDisclosing = (path: string, mark: NonNullable<PresetFile["mark"]>): void => {
    const known = parseDigitalSourceType(mark.digitalSourceType);
    const models = new Set(mark.models);
    if (
      known === undefined ||
      known !== mark.digitalSourceType ||
      combineDigitalSourceTypes([known, digitalSourceType]) !== known ||
      write.provenance.models.some((model) => !models.has(model))
    ) {
      throw new InputError(
        `a hand-off preset marked ${path} ${mark.digitalSourceType} with the models [${mark.models.join(", ")}], which discloses less than this hand-off's ${digitalSourceType} with [${write.provenance.models.join(", ")}]`,
      );
    }
  };
  let presetSigner = signer;
  const signPresetFiles = async (files: PresetFile[]): Promise<PresetFile[]> => {
    const out: PresetFile[] = [];
    for (const file of files) {
      if (file.mark !== undefined) requireDisclosing(file.path, file.mark);
      const type = markableMediaType(file.path);
      if (type === undefined || (!takesSidecar(type) && !canCarryCredentials(type))) {
        out.push(file);
        continue;
      }
      const rel = file.path.replaceAll("\\", "/");
      const own = (presetSigner ??= resolveSigner(gate.settings));
      if (own) {
        credentials ??= { signer: own.record, rels: signed };
        if (later.target !== undefined) later.target.credentials ??= credentials;
      }
      if (typeof file.content === "string") {
        out.push(file);
        continue;
      }
      if (takesSidecar(type)) {
        const sidecarRel = posix.join(posix.dirname(rel), sidecarName(posix.basename(rel)));
        if (!own) {
          await retireSidecar(rel, sidecarRel);
          out.push(file);
          continue;
        }
        const existing = await readFile(targetPath(guard, sidecarRel)).then(
          (data) => new Uint8Array(data),
          () => undefined,
        );
        const content = await sidecarCredentialed(
          file.content,
          type,
          {
            digitalSourceType: file.mark?.digitalSourceType ?? digitalSourceType,
            models: file.mark?.models ?? provenance.models,
            title: posix.basename(rel),
          },
          own,
          assetgroveVersion(),
          existing,
        );
        if (!signed.includes(sidecarRel)) signed.push(sidecarRel);
        out.push(file, { path: sidecarRel, content });
      } else if (own) {
        // A shared image is signed with the mark the preset gave it (PresetFile.mark).
        const signFile = credentialSigner(
          own,
          guard,
          file.mark?.digitalSourceType ?? digitalSourceType,
          file.mark?.models ?? provenance.models,
        );
        const content = await signFile(rel, file.content, type);
        if (!signed.includes(rel)) signed.push(rel);
        out.push({ ...file, content });
      } else out.push(file);
    }
    return out;
  };
  for (const [i, files] of presetFiles.entries())
    presetFiles[i] = sealed(presets[i]!, await signPresetFiles(files));

  // Before anything is written: no two writes name one file or differ only by case, and Windows
  // can hold every segment.
  const rels = [
    mediaRel,
    ...presetFiles.flat().map((file) => file.path),
    ...sidecarRels,
    ...credentialFiles.map(([rel]) => rel),
    ...(provenanceRel === undefined ? [] : [provenanceRel]),
  ];
  checkWrites(rels);
  const mediaPath = targetPath(guard, mediaRel);
  const manifestPath = targetPath(guard, manifestRel);
  const provenancePath = provenanceRel === undefined ? undefined : targetPath(guard, provenanceRel);
  const writes: Array<[string, Uint8Array | string]> = [
    [mediaPath, output.bytes],
    ...presetFiles
      .flat()
      .map((file): [string, Uint8Array | string] => [targetPath(guard, file.path), file.content]),
  ];
  sidecars.forEach((sidecar, i) => {
    writes.push([targetPath(guard, sidecarRels[i] as string), sidecar.bytes]);
  });
  for (const [rel, content] of credentialFiles) writes.push([targetPath(guard, rel), content]);
  const provenanceBytes = provenancePath ? provenanceText(provenance) : undefined;
  if (provenancePath && provenanceBytes !== undefined)
    writes.push([provenancePath, provenanceBytes]);
  // Before anything is written: the asset id is free and the library's own files are readable.
  if (write.requireLfs) {
    requireLfsMedia([
      mediaPath,
      // The list the writes walk, so a KTX2 made here is asked about too.
      ...sidecars
        .map((sidecar, i) => [sidecar, sidecarRels[i] as string] as const)
        .filter(([sidecar]) => binarySidecar(sidecar))
        .map(([, rel]) => targetPath(guard, rel)),
    ]);
  }
  const library = await prepareLibraryWrite({
    profile,
    spec,
    targetDir,
    mediaPath,
    manifestPath,
    ...(provenancePath !== undefined && { provenancePath }),
    mediaBytes: output.bytes,
    ...(contentSha256 !== undefined && { contentSha256 }),
    ...(write.replaces !== undefined && { replaces: write.replaces }),
    ...(write.answers && { answers: write.answers }),
    ...(provenance.weatherSet && { variantOf: provenance.weatherSet.source }),
    ...(provenance.editableSource !== undefined &&
      sourcePath !== undefined && {
        sources: [
          {
            relation: "derived-from" as const,
            path: sourcePath,
            sha256: provenance.editableSource.sha256,
          },
        ],
      }),
  });
  sameFile([
    ...writes.map(([path]) => path),
    ...obsoleteCredentials.keys(),
    ...libraryFiles(library),
  ]);
  const storage = await decideStorage(provenance, library.cardPath, targetDir, writes, gate);
  const prepared: PreparedTargetWrite = {
    rels,
    write,
    targetDir,
    gate,
    guard,
    presets,
    embedsRecord,
    handoffWarnings: skippedWarnings(resolved, presets, spec.kind),
    ...(layers !== undefined && layers.warnings.length > 0 && { layerWarnings: layers.warnings }),
    presetContext,
    presetFiles,
    familyContexts: presets.map(() => undefined),
    runnerOf,
    toolSteps,
    signPresetFiles,
    mediaRel,
    manifestRel,
    mediaPath,
    manifestPath,
    ...(provenancePath !== undefined && { provenancePath }),
    writes,
    ...(validatorStep !== undefined && { validatorStep }),
    library,
    mediaBytes: output.bytes,
    provenance,
    ...(provenanceBytes !== undefined && { provenanceBytes }),
    sidecarRels,
    sidecarCredentialRels,
    obsoleteCredentials,
    // A families preset run later may sign more images into the same list.
    ...(credentials && { credentials }),
    ...(contentSha256 !== undefined && { contentSha256 }),
    ...(storage !== undefined && { storage }),
  };
  later.target = prepared;
  return prepared;
}

/**
 * The asset's storage (src/storage.ts): the stricter of its origin's default and the level its card
 * already records. A restricted asset's files are every binary file the hand-off writes, each with
 * its sha256 (a families preset's are added when it runs); before anything is written, restricted
 * media bound for a repository the settings call public is refused (exit 2
 * `restricted_media_public`). Undefined for a public asset.
 */
async function decideStorage(
  provenance: Provenance,
  cardPath: string,
  targetDir: string,
  writes: Array<[string, Uint8Array | string]>,
  gate: ApprovalGate,
): Promise<PreparedTargetWrite["storage"]> {
  const text = await readFile(cardPath, "utf8").catch(() => undefined);
  let recorded: StorageField | undefined;
  if (text !== undefined) {
    try {
      recorded = readStorageField(parseCard(text, cardPath).data["storage"]);
    } catch {
      recorded = undefined;
    }
  }
  const level = stricter(defaultLevel(originOf(provenance)), recorded?.level ?? "public");
  if (!isRestricted(level)) return undefined;
  const binary = writes.filter(([, content]) => typeof content !== "string");
  const paths = binary.map(([path]) => path);
  requireNotPublic(targetDir, gate.settings.storage ?? EMPTY_STORAGE, paths);
  const cardDir = dirname(cardPath);
  return {
    field: {
      level,
      files: binary.map(([path, content]) => ({
        path: storageRel(cardDir, path),
        sha256: sha256(content as Uint8Array),
        size: (content as Uint8Array).length,
      })),
    },
    rels: paths.map((path) => storageRel(targetDir, path)),
  };
}

/**
 * Signs one image for a hand-off: the file already at `rel` is kept when its manifest holds for
 * these bytes and this signer, so re-running an unchanged hand-off leaves its bytes as they were.
 */
function credentialSigner(
  signer: ContentSigner,
  guard: TargetGuard,
  digitalSourceType: DigitalSourceType,
  models: readonly string[],
): (
  rel: string,
  bytes: Uint8Array,
  mediaType: string,
  original?: Uint8Array,
  vendor?: { bytes: Uint8Array; mediaType: string; name: string },
) => Promise<Uint8Array> {
  return async (rel, bytes, mediaType, original, vendor) => {
    const path = targetPath(guard, rel);
    const existing = await readFile(path).then(
      (data) => new Uint8Array(data),
      () => undefined,
    );
    const title = posix.basename(rel.replaceAll("\\", "/"));
    // An adopted hand edit records the edit of its original, a `parentOf` ingredient.
    const claim = {
      digitalSourceType,
      models,
      title,
      ...(original !== undefined && { original: { bytes: original, mediaType, title } }),
      ...(vendor !== undefined && {
        vendor: { bytes: vendor.bytes, mediaType: vendor.mediaType, title: vendor.name },
      }),
    };
    return credentialed(bytes, mediaType, claim, signer, assetgroveVersion(), existing);
  };
}

/**
 * Writes a prepared hand-off under the library write lock, each file through a temporary file
 * renamed over it: the media, its files and provenance, then each preset's check, then the library
 * (review record, card, indexes, log); then runs the approved validator. A failed hand-off check undoes
 * the writes under the lock. An adopt reads every file
 * before its first write (a file it cannot read stops it there), writes through symbolic links,
 * runs its validator before the library, and when any step fails, the validator rejects or the
 * library write fails, puts back every file it wrote (see `WriteJournal`).
 */
export async function commitTargetWrite(prepared: PreparedTargetWrite): Promise<TargetWriteResult> {
  const lock = acquireLibraryLock(prepared.library.config.root, prepared.gate.settings.stateDir);
  try {
    return await commitLocked(prepared);
  } finally {
    lock.release();
  }
}

function libraryVersionInput(prepared: PreparedTargetWrite): LibraryVersionInput {
  if (prepared.libraryInput) return prepared.libraryInput;
  const { write } = prepared;
  const frames = write.spec.animationFamily && frameLayoutOf(write.output.fields);
  return (prepared.libraryInput = {
    ...(frames && { frames }),
    mediaBytes: prepared.mediaBytes,
    provenance: prepared.provenance,
    ...(prepared.provenanceBytes !== undefined && { provenanceBytes: prepared.provenanceBytes }),
    ...(prepared.contentSha256 !== undefined && { contentSha256: prepared.contentSha256 }),
    spec: write.spec,
    run: String(write.run["runId"] ?? ""),
    candidate: String(write.run["candidateId"] ?? ""),
    ...(write.confirmation && { confirmation: write.confirmation }),
    ...(write.answers && { answers: write.answers.answers }),
    ...(write.candidateReview && { candidateReview: write.candidateReview }),
    ...(write.summary !== undefined && write.adopt === undefined && { summary: write.summary }),
    ...(write.adopt !== undefined && {
      action: "adopt" as const,
      digitalSourceType: prepared.provenance.digitalSourceType,
    }),
    now: (write.now ?? (() => new Date()))(),
    assetgrove: assetgroveVersion(),
    ...(prepared.storage !== undefined && { storage: prepared.storage.field }),
  });
}

async function commitLocked(prepared: PreparedTargetWrite): Promise<TargetWriteResult> {
  const { writes } = prepared;
  // Another writer may have committed since this was prepared: check again before any write.
  await recheckLibraryWrite(prepared.library);
  checkResource(prepared.library.config.root, prepared.library.assetId, prepared.mediaPath);
  await prepared.write.underLock?.before?.(prepared.library);
  await prepared.write.adopt?.underLock?.();
  prepared.ruleFindings = await checkLibraryRules(
    prepared.library,
    libraryVersionInput(prepared),
    prepared.write.profile.rules,
  );
  const adopting = prepared.write.adopt !== undefined;
  const journal = new WriteJournal(adopting ? "follow" : "replace");
  if (adopting || prepared.obsoleteCredentials.size > 0) {
    // Read every destination before adopting or retiring an old manifest.
    for (const [path] of writes) await journal.snapshot(path);
    for (const path of libraryWritePaths(prepared.library)) await journal.snapshot(path);
  }
  let result: TargetWriteResult;
  try {
    if (prepared.storage !== undefined) {
      // Ignore restricted media before writing it and undo the ignore change last.
      const path = targetPath(prepared.guard, ".gitignore");
      const text = restrictedIgnoreText(prepared.targetDir, prepared.storage.rels);
      if (text !== undefined) await journal.write(path, text);
    }
    // Never leave an old manifest paired with new audio, even if read-back fails.
    for (const [path, manifest] of prepared.obsoleteCredentials)
      await journal.remove(path, manifest);
    for (const [path, content] of writes) await journal.write(path, content);
    result = await commitWritten(prepared, journal);
  } catch (error) {
    throw await undone(journal, error);
  }
  if (adopting && result.validator?.accepted === false) {
    const failed = await journal.restore();
    if (failed.length > 0) result.notRestored = failed;
  }
  // A pick-time approval changes the card the last member is about to publish.
  await prepared.write.underLock?.after?.(prepared.library, result);
  if (prepared.styleSet && result.library) {
    const {
      targetDir,
      guard,
      styleSet: { path, members },
    } = prepared;
    try {
      const rel = relativeRecordPath(targetDir, path);
      const text = await styleSnapshot(members, (file) => targetPath(guard, file));
      await journal.write(targetPath(guard, rel), text);
      result.files.push(rel);
    } catch (error) {
      throw await undone(journal, error);
    }
  }
  return result;
}

/**
 * Everything after a hand-off's files are written: the read-back, the validator and the library.
 * An adopt runs the validator before the library and stops at a rejection.
 */
async function commitWritten(
  prepared: PreparedTargetWrite,
  journal: WriteJournal,
): Promise<TargetWriteResult> {
  const { targetDir, guard, presets, presetContext, presetFiles, writes } = prepared;
  const result: TargetWriteResult = {
    ...(prepared.ruleFindings?.length && { ruleFindings: prepared.ruleFindings }),
    mediaPath: prepared.mediaPath,
    manifestPath: prepared.manifestPath,
    ...(prepared.provenancePath !== undefined && { provenancePath: prepared.provenancePath }),
    files: writes.map(([path]) => relativeRecordPath(targetDir, path)),
    handoff: presets.map(({ preset }, i) => ({
      preset: preset.name,
      files: (presetFiles[i] ?? []).map((file) =>
        relativeRecordPath(targetDir, inside(targetDir, file.path)),
      ),
    })),
    ...(prepared.handoffWarnings.length > 0 && { handoffWarnings: prepared.handoffWarnings }),
  };
  if (prepared.credentials && prepared.credentials.rels.length > 0) {
    const { signer, rels } = prepared.credentials;
    result.contentCredentials = {
      ...signer,
      files: rels.map((rel) => relativeRecordPath(targetDir, inside(targetDir, rel))),
      ...(signer.development && { warning: DEVELOPMENT_SIGNER_WARNING }),
    };
  }

  // Each preset checks what it wrote; a failed check stops the hand-off before the validator.
  const read = (rel: string) =>
    readFile(targetPath(guard, rel)).then(
      (bytes) => new Uint8Array(bytes),
      () => undefined,
    );
  const problems: HandoffProblem[] = [];
  const { write } = prepared;
  for (const [i, { preset, options }] of presets.entries()) {
    const files = presetFiles[i] ?? [];
    // A families preset that ran on another hand-off of this asset is checked there; this
    // hand-off's media is still read back for its mark below.
    const families = prepared.familyContexts[i];
    const found =
      preset.scope !== "families"
        ? await preset.check({ ...presetContext, run: prepared.runnerOf(i) }, options, files, read)
        : families === undefined
          ? []
          : await preset.check(families, options, files, read);
    problems.push(...found.map((problem) => ({ preset: preset.name, problem })));
    // A preset's warnings are advisory: listed in the result, never a problem.
    const warned =
      preset.warnings === undefined
        ? []
        : preset.scope !== "families"
          ? await preset.warnings({ ...presetContext, run: prepared.runnerOf(i) }, options, read)
          : families === undefined
            ? []
            : await preset.warnings(families, options, read);
    const entry = result.handoff[i];
    if (warned.length > 0 && entry !== undefined) entry.warnings = [...warned];
    // The mark is read back from the media and from every file this preset wrote that can carry it.
    const expected = {
      digitalSourceType: prepared.provenance.digitalSourceType ?? "undeclared",
      models: prepared.provenance.models,
    };
    const marked: Array<[string, string]> = [];
    if (canCarryMark(write.output.mediaType))
      marked.push([prepared.mediaRel, write.output.mediaType]);
    const shared = new Map<string, NonNullable<PresetFile["mark"]>>();
    for (const file of presetFiles[i] ?? []) {
      const type = markableMediaType(file.path);
      if (type !== undefined) marked.push([file.path, type]);
      if (file.mark !== undefined) shared.set(file.path, file.mark);
    }
    for (const [path, type] of marked) {
      const adopted = write.adopt !== undefined && path === prepared.mediaRel;
      problems.push(
        ...(await fileProblems(
          path,
          await read(path),
          type,
          { ...expected, ...shared.get(path), adopted },
          preset.name,
          prepared.credentials !== undefined,
        )),
      );
    }
  }
  // Sidecars are read back whatever the presets are.
  for (const rel of prepared.sidecarRels) {
    const type = markableMediaType(rel);
    if (type === undefined) continue;
    const expected = {
      digitalSourceType: prepared.provenance.digitalSourceType ?? "undeclared",
      models: prepared.provenance.models,
    };
    problems.push(
      ...(await fileProblems(
        rel,
        await read(rel),
        type,
        expected,
        "sidecar",
        prepared.credentials !== undefined,
      )),
    );
  }
  // A sidecar's own C2PA manifest is read back and validated against the sidecar as written.
  for (const [manifestRel, rel] of prepared.sidecarCredentialRels) {
    const bytes = await read(rel);
    const found =
      bytes === undefined
        ? undefined
        : await sidecarCredentialProblem(manifestRel, await read(manifestRel), bytes, {
            digitalSourceType: prepared.provenance.digitalSourceType ?? "undeclared",
            models: prepared.provenance.models,
          });
    if (found) problems.push({ preset: "sidecar", file: manifestRel, ...found });
  }
  // Each preset's tool runs, its checks' included, once every check has run.
  for (const [i, entry] of result.handoff.entries()) {
    const steps = prepared.toolSteps[i] ?? [];
    if (steps.length > 0) entry.tools = [...steps];
  }
  if (problems.length > 0) throw new HandoffCheckError(problems);
  // The library hashes the completed provenance. Only an adopt rolls back on rejection.
  const beforeLibrary =
    write.adopt !== undefined || write.profile.validator?.command.includes("{{decide}}");
  if (beforeLibrary) {
    const validator = await runValidator(prepared);
    if (validator !== undefined) result.validator = validator;
    if (write.adopt !== undefined && validator?.accepted === false) return result;
  }
  // Every preset check passed: the version goes into the library.
  const library = await commitLibraryWrite(
    prepared.library,
    libraryVersionInput(prepared),
    journal,
  );
  result.library = {
    ...library,
    files: library.files.map((path) => relativeRecordPath(targetDir, path)),
    ...(library.unreadable && {
      unreadable: library.unreadable.map((u) => ({
        ...u,
        file: relativeRecordPath(targetDir, u.file),
      })),
    }),
  };
  if (!beforeLibrary) {
    const validator = await runValidator(prepared);
    if (validator !== undefined) result.validator = validator;
  }
  return result;
}

async function recordValidatorDecision(
  p: PreparedTargetWrite,
  decision: NonNullable<Provenance["validatorDecision"]>,
) {
  p.provenance.validatorDecision = decision;
  p.provenance.binding = bindingOf(p.provenance, p.mediaBytes);
  if (p.provenancePath !== undefined) {
    const rel = relative(p.targetDir, p.provenancePath);
    p.provenanceBytes = provenanceText(p.provenance);
    libraryVersionInput(p).provenanceBytes = p.provenanceBytes;
    await writeAtomic(targetPath(p.guard, rel), p.provenanceBytes);
  }
  if (p.embedsRecord && manifestPreset.scope !== "families") {
    const files = await manifestPreset.write(p.presetContext, {}, targetRead(p.guard));
    for (const file of files) await writeAtomic(targetPath(p.guard, file.path), file.content);
  }
}

/** Runs the profile's approved validator on the written target, when it declares one. */
async function runValidator(prepared: PreparedTargetWrite): Promise<ValidatorResult | undefined> {
  const { targetDir } = prepared;
  const { profile } = prepared.write;
  if (profile.validator && prepared.validatorStep) {
    // The approval must hold for the command as the written target now has it.
    const identity = commandIdentity("validator", profile.validator.command, targetDir);
    const approval =
      identity.hash === prepared.validatorStep.hash
        ? prepared.validatorStep
        : await requireApproval(identity, prepared.gate);
    const vars = { manifest: prepared.manifestRel, media: prepared.mediaRel };
    const enabled = profile.validator.command.includes("{{decide}}");
    const command = profile.validator.command.map((part) =>
      part === "{{decide}}" ? "--assetgrove-decide" : renderString(part, vars, "validator"),
    );
    const [file, ...args] = command;
    if (!file) throw new InputError("the profile's validator command is empty");
    const program = resolveProgram(file, targetDir);
    let decision: Provenance["validatorDecision"];
    const decide = async (question: string) => {
      const { validatorRun, mediaBytes, write } = prepared;
      const { mediaType } = write.output;
      if (!validatorRun || !mediaType.startsWith("image/")) return { refusal: "unavailable" };
      const result = await validatorDecision(
        validatorRun.runDir,
        { mediaType, bytes: mediaBytes },
        question,
        validatorRun.script,
        prepared.gate,
        validatorRun.context,
      );
      if ("refusal" in result) return result;
      decision = result;
      return { answer: result.answer };
    };
    const verdict = await validatorCommand(
      program,
      args,
      targetDir,
      enabled ? decide : undefined,
      prepared.validatorRun?.context,
    );
    if (decision) await recordValidatorDecision(prepared, decision);
    return { ...verdict, command, approval };
  }
  return undefined;
}

/**
 * The problems of one written file's marks: its IPTC mark, and for a PNG, JPEG or WebP its C2PA
 * content credentials, read back and validated. Each problem names the file.
 */
async function fileProblems(
  path: string,
  bytes: Uint8Array | undefined,
  type: string,
  expected: { digitalSourceType: DigitalSourceType; models: readonly string[]; adopted?: boolean },
  preset: string,
  signed: boolean,
): Promise<HandoffProblem[]> {
  const problems: HandoffProblem[] = markProblems(path, bytes, type, expected).map(
    ({ code, message }) => ({
      preset,
      problem: message,
      file: path,
      code,
    }),
  );
  if (signed && bytes !== undefined && canCarryCredentials(type)) {
    const found = await credentialProblem(path, bytes, type, {
      digitalSourceType: expected.digitalSourceType,
      models: expected.models,
      ...(expected.adopted === true && { adopted: true }),
    });
    if (found) problems.push({ preset, file: path, ...found });
  }
  return problems;
}

/** A pick checked and rendered, with nothing written yet (see `preparePick`). */
export interface PreparedPick {
  prepared: PreparedTargetWrite;
  commit(): Promise<PickResult>;
}

/**
 * Writes the author's pick into the target (see `writeToTarget`) and records the pick in the run.
 */
export async function pick(options: PickOptions): Promise<PickResult> {
  return (await preparePick(options)).commit();
}

/**
 * The provider's file an audio candidate was decoded from, as received (`fields.audio.source`,
 * src/audio/kinds.ts), read from its artifact and checked against the hash recorded at stage;
 * undefined for a candidate without one.
 */
async function providerSource(
  runDir: string,
  candidate: StagedCandidate,
): Promise<{ bytes: Uint8Array; mediaType: string; name: string } | undefined> {
  const audio = candidate.fields?.["audio"] as { source?: Record<string, unknown> } | undefined;
  const source = audio?.source;
  if (source === undefined) return undefined;
  const file = candidate.artifacts?.find((path) => posix.basename(path) === source["file"]);
  if (file === undefined || typeof source["mediaType"] !== "string")
    throw new InputError(`the candidate's provider file ${String(source["file"])} was not staged`);
  const bytes = await readFile(join(runDir, readRecordPath(file, "staged artifact"))).then(
    (read) => new Uint8Array(read),
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      throw new InputError(`the candidate's provider file ${file} is missing from the run`);
    },
  );
  if (sha256(bytes) !== source["sha256"])
    throw new InputError(`staged file ${file} changed since it was staged`);
  return { bytes, mediaType: source["mediaType"], name: posix.basename(file) };
}

async function stagedBytes(
  runDir: string,
  staged: { file: string; sha256: string },
): Promise<Uint8Array> {
  const bytes = new Uint8Array(
    await readFile(join(runDir, readRecordPath(staged.file, "staged file"))),
  );
  if (sha256(bytes) !== staged.sha256)
    throw new InputError(`staged file ${staged.file} changed since it was staged`);
  return bytes;
}

/** Checks and renders the author's pick (see `prepareTargetWrite`); `commit` writes it and records it. */
export async function preparePick(options: PickOptions): Promise<PreparedPick> {
  const record = await readRun(options.runDir);
  const candidate = record.candidates.find((c) => c.id === options.candidateId);
  if (!candidate) {
    const ids = record.candidates.map((c) => c.id).join(", ") || "none";
    throw new InputError(
      `"${options.candidateId}" is not a QA-passing candidate of run ${record.runId} (passing: ${ids})`,
    );
  }
  const faults = candidate.sceneFaults ?? [];
  if (
    !isDeepStrictEqual(faults, options.acceptedFaults ?? []) ||
    (faults.length &&
      (!options.confirmation || ["headless", "delegated"].includes(options.confirmation.method)))
  )
    throw new InputError("Scene faults require human confirmation");
  // The snapshot, or the target's current profile where only its hand-off fields changed.
  const chosen = pickProfile(record.profile, options.currentProfile, record.runId);
  const profile = chosen.profile;
  const bytes = await stagedBytes(options.runDir, candidate);
  const sidecars = [];
  for (const staged of candidate.sidecars ?? []) {
    const sidecarBytes = await stagedBytes(options.runDir, staged);
    sidecars.push({
      name: staged.name,
      bytes: sidecarBytes,
      mediaType: staged.mediaType,
      field: staged.field,
      ...(staged.extra !== undefined && { extra: staged.extra }),
    });
  }
  const vendorSource = await providerSource(options.runDir, candidate);
  const fields = { ...candidate.fields, ...options.fields };
  // A 3D output takes the shape its target declares: clip fields, side images.
  const targetDir = resolve(options.targetDir);
  // An audio master takes the engine-neutral contract and its target's renditions (docs/audio.md).
  const audio =
    candidate.mediaType === "audio/wav"
      ? await shapeAudioHandoff({
          profile,
          spec: record.spec,
          targetDir,
          gate: options.gate ?? defaultGate(),
          bytes,
          fields,
          sidecars,
        })
      : undefined;
  const shaped =
    candidate.mediaType === GLB_MEDIA_TYPE && profile.model3d !== undefined
      ? await shapeModelHandoff(
          profile,
          { bytes, fields, sidecars },
          candidate.provenance.sourceFile?.sha256 === candidate.sha256,
        )
      : audio !== undefined
        ? { bytes, fields: audio.fields, sidecars: audio.sidecars }
        : { bytes, fields, sidecars };
  const now = options.now ?? (() => new Date());
  const provenance = options.confirmation
    ? {
        ...candidate.provenance,
        confirmation: options.confirmation,
        ...(faults.length && { acceptedFaults: faults }),
      }
    : candidate.provenance;
  const prepared = await prepareTargetWrite({
    profile,
    spec: record.spec,
    bibleVersion: record.bibleVersion,
    output: {
      bytes: shaped.bytes,
      mediaType: candidate.mediaType,
      extension: candidate.extension,
      fields: shaped.fields,
      ...(shaped.sidecars.length > 0 && { sidecars: shaped.sidecars }),
    },
    provenance:
      chosen.record === undefined ? provenance : { ...provenance, currentProfile: chosen.record },
    run: { runId: record.runId, candidateId: candidate.id, pickedAt: now().toISOString() },
    targetDir,
    ...(options.gate && { gate: options.gate }),
    ...(options.registry && { registry: options.registry }),
    ...(options.confirmation && { confirmation: options.confirmation }),
    ...(options.replaces !== undefined && { replaces: options.replaces }),
    ...(options.requireLfs && { requireLfs: true }),
    ...(options.overlay && { overlay: options.overlay }),
    ...(options.layerPeers && { layerPeers: options.layerPeers }),
    ...(options.underLock && { underLock: options.underLock }),
    ...(record.changeRequest && {
      answers: { version: record.changeRequest.version, answers: record.changeRequest.answers },
    }),
    ...(candidate.summary !== undefined && { summary: candidate.summary }),
    ...(vendorSource !== undefined && { vendorSource }),
    candidateReview: {
      path: join(options.runDir, "reviews", `${candidate.id}.review.json`),
      root: resolve(options.runDir),
    },
    now,
  });
  prepared.validatorRun = {
    context: {
      ...(options.registry instanceof ExtensionRegistry && { extensions: options.registry }),
      ...options.validatorContext,
    },
    runDir: options.runDir,
    ...(options.validatorScript && { script: options.validatorScript }),
  };
  const audioWarnings = [...(audio?.warnings ?? []), ...(prepared.layerWarnings ?? [])];
  return {
    prepared,
    async commit() {
      const { files, ...rest } = await commitTargetWrite(prepared);
      // A validator or another pick may have spent from the run since preparation.
      const lock = await waitForLock(join(options.runDir, LOCK_FILE));
      try {
        const latest = await readRun(options.runDir);
        latest.picked = {
          candidateId: candidate.id,
          at: now().toISOString(),
          target: targetDir,
          files,
        };
        await writeRun(options.runDir, latest);
      } finally {
        lock.release();
      }
      return {
        candidate,
        ...rest,
        ...(audioWarnings.length > 0 && { audioWarnings }),
      };
    },
  };
}
