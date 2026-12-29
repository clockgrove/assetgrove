import type { LibraryOrigin } from "../origin.ts";
import { frameLayoutOf, type FrameLayout } from "../frames.ts";
import type { StorageField } from "../storage.ts";
import {
  evaluateProjectRules,
  enforceProjectRules,
  type ProjectRule,
  type RuleFinding,
  measuredRuleMedia,
} from "../project-rules.ts";
/**
 * The library write of a hand-off (design sections 1 to 1.3): after the media and its provenance,
 * the version goes into `<assetId>.review.json` (the commit point), then the card `<assetId>.md`,
 * each `index.md` from the library root down, and the folder's `log.md`. Every file is written to
 * a temporary file in its own folder and renamed over the target, and the caller holds the library
 * write lock. Re-running a half-finished write completes it: a version already in the record is
 * not appended again, and the projections are rewritten from the records.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { committedMedia } from "../gitlfs.ts";
import { InputError } from "../errors.ts";
import type { AssetSpec, ConfirmationRecord, Provenance, TargetProfile } from "../types.ts";
import { sha256Hex } from "./canonical.ts";
import {
  CREDITS_JSON,
  CREDITS_MD,
  currentCredits,
  renderCreditsJson,
  renderCreditsMarkdown,
} from "./credits.ts";
import type { WriteJournal } from "./undo.ts";
import {
  applySummary,
  checkCardPaths,
  isCardText,
  machineFields,
  newCard,
  parseCard,
  provenanceResource,
  rewriteMachineFields,
  writeCard,
} from "./card.ts";
import type { Card } from "./card.ts";
import { checkedVocabulary, editLabels } from "./labels.ts";
import { summaryEntry, summaryState } from "./summary.ts";
import type { CandidateSummary } from "./summary.ts";
import {
  indexAssetsFor,
  logEntriesFromReview,
  logLinesFor,
  renderIndex,
  renderLog,
} from "./folder.ts";
import type { LogEntry } from "./folder.ts";
import { parseLfsPointer } from "./lfs.ts";
import { measureMediaBytes } from "./media-metadata.ts";
import { libraryPath } from "./paths.ts";
import {
  annotationId,
  appendAnnotation,
  appendVersion,
  checkReviewPaths,
  emptyReview,
  nextStamp,
  parseReview,
  recordHead,
  updateVersionLineage,
  versionNumber,
  versionStatus,
  writeReview,
} from "./review.ts";
import type {
  Annotation,
  AnnotationInput,
  RecordHead,
  ReviewRecord,
  VersionStatus,
} from "./review.ts";

/** Asset ids the asset tree uses for its own files and views (design section 1). */
export const RESERVED_IDS = [
  "index",
  "log",
  "by-kind",
  "by-subject",
  "by-tag",
  "stale",
  "runs",
] as const;

/**
 * A refused library write, exit 2: an id reserved (`asset_id_reserved`) or carded at another path
 * (`asset_conflict`); media identical to an older version of the asset (`version_exists`); or a
 * current version other than the one the pick confirmed replacing (`version_changed`).
 */
export type AssetIdErrorCode =
  "asset_id_reserved" | "asset_conflict" | "version_exists" | "version_changed";

export class AssetIdError extends InputError {
  readonly code: AssetIdErrorCode;
  constructor(code: AssetIdErrorCode, message: string) {
    super(message);
    this.name = "AssetIdError";
    this.code = code;
  }
}

export interface LibraryConfig {
  /** The library root, absolute. */
  root: string;
  /** The library root relative to the target, with `/`; empty for the target root. */
  rootRel: string;
  game: string;
  log: boolean;
}

/** The directory segments of a layout template before the first one holding a placeholder. */
export function staticPrefix(template: string): string {
  const segments = template.replaceAll("\\", "/").split("/").slice(0, -1);
  const fixed: string[] = [];
  for (const segment of segments) {
    if (segment.includes("{{")) break;
    fixed.push(segment);
  }
  return fixed.filter((s) => s !== "" && s !== ".").join("/");
}

/** A game id from a profile name: lower case, every run of other characters one `-`. */
export function gameSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "game" : slug;
}

export function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** The profile's `library` block with its defaults, for a target directory. */
export function libraryConfig(profile: TargetProfile, targetDir: string): LibraryConfig {
  const block = profile.library ?? {};
  const rootRel = (block.root ?? staticPrefix(profile.layout.media)).replaceAll("\\", "/");
  if (isAbsolute(rootRel) || posix.isAbsolute(rootRel)) {
    throw new InputError(`library.root "${rootRel}" must be a path inside the target`);
  }
  const root = resolve(targetDir, rootRel);
  if (!within(resolve(targetDir), root)) {
    throw new InputError(`library.root "${rootRel}" leaves the target directory`);
  }
  const game = block.game ?? gameSlug(profile.name);
  if (game === "" || /[/\\\s]/.test(game)) {
    throw new InputError(`library.game "${game}" must be one path segment without spaces`);
  }
  return {
    root,
    rootRel: relative(resolve(targetDir), root).split(sep).join("/"),
    game,
    log: block.log !== false,
  };
}

/** The library id of a hand-off's asset: the spec's id, and its animation family when it names one. */
export function assetIdOf(spec: AssetSpec): string {
  return spec.animationFamily ? `${spec.assetId}-${spec.animationFamily}` : spec.assetId;
}

export function foundCard(card: Card, dir: string, id: string): FoundCard {
  const data = card.data as {
    title: string;
    media?: { mediaType?: string };
    origin?: LibraryOrigin;
    license?: string;
    description?: string;
    bible?: string;
    resource?: unknown;
    lock?: { bible?: string; sha256?: unknown };
    kind?: unknown;
    subject?: unknown;
    animationFamily?: unknown;
    action?: unknown;
    facing?: unknown;
  };
  const frames = frameLayoutOf(data.lock);
  const provenance = provenanceResource(card);
  return {
    ...(frames && { frames }),
    ...(provenance !== undefined && { provenanceResource: provenance }),
    ...(data.media?.mediaType && { mediaType: data.media.mediaType }),
    ...(data.origin && { origin: data.origin }),
    ...(data.license && { license: data.license }),
    dir,
    id,
    title: data.title,
    ...(typeof data.description === "string" && { description: data.description }),
    ...((data.bible ?? data.lock?.bible) !== undefined && {
      bible: String(data.bible ?? data.lock?.bible),
    }),
    ...(typeof data.resource === "string" && { resource: data.resource }),
    ...(typeof data.lock?.sha256 === "string" && { sha256: data.lock.sha256 }),
    ...(typeof data.kind === "string" && { kind: data.kind }),
    ...(typeof data.subject === "string" && { subject: data.subject }),
    ...(typeof data.animationFamily === "string" && {
      animationFamily: data.animationFamily,
    }),
    ...(typeof data.action === "string" && { action: data.action }),
    ...(typeof data.facing === "string" && { facing: data.facing }),
  };
}

/** A card found in the library. */
export interface FoundCard {
  /** The folder holding it, absolute. */
  dir: string;
  id: string;
  title: string;
  description?: string;
  bible?: string;
  /** The card's `resource`: the media file name beside it. */
  resource?: string;
  provenanceResource?: string;
  mediaType?: string;
  origin?: LibraryOrigin;
  license?: string;
  /** The card's `lock.sha256`. */
  sha256?: string;
  /** The card's `kind`, `subject`, `animationFamily`, and the family's `action` and `facing`. */
  kind?: string;
  subject?: string;
  animationFamily?: string;
  frames?: FrameLayout;
  action?: string;
  facing?: string;
}

const SKIP_DIR = (name: string) =>
  name.startsWith(".") || name === "node_modules" || name.endsWith(".review");

/**
 * Every card under the library root: a Markdown file other than `index.md` and `log.md` whose
 * front matter says `type: Game Asset` and parses. Links are not followed, nor dot folders,
 * `node_modules` or `<id>.review` folders.
 */
export function scanCards(root: string): FoundCard[] {
  return scanLibrary(root).cards;
}

/**
 * A library file that exists but does not parse, with `library check`'s code for it: a card or
 * review record, whose rows the projections keep as they are, or an `index.md` left unwritten
 * because the rows it holds for an unreadable card could not be read.
 */
export interface UnreadableRecord {
  /** The file, absolute. */
  file: string;
  code: "card_invalid" | "review_invalid" | "index_invalid";
}

/** Every card under the library root, and the cards there that do not parse. */
export function scanLibrary(
  root: string,
  onReview?: (id: string, dir: string) => void,
  { strict = false } = {},
): { cards: FoundCard[]; unreadable: UnreadableRecord[] } {
  const found: FoundCard[] = [];
  const unreadable: UnreadableRecord[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (cause) {
      if (strict) throw new InputError(`cannot scan library at ${dir}`, { cause });
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIR(entry.name)) walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".review.json"))
        onReview?.(entry.name.slice(0, -".review.json".length), dir);
      if (!entry.name.endsWith(".md")) continue;
      if (entry.name === "index.md" || entry.name === "log.md") continue;
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (cause) {
        if (strict) throw new InputError(`cannot scan library at ${path}`, { cause });
        continue;
      }
      const id = entry.name.slice(0, -".md".length);
      if (!isCardText(text)) {
        // Not a card, unless a review record beside it says it is one: then it is a card that does
        // not parse (a whole-file conflict puts a marker on line 1), and its rows are kept.
        if (existsSync(join(dir, `${id}.review.json`))) {
          unreadable.push({ file: path, code: "card_invalid" });
        }
        continue;
      }
      try {
        const card = parseCard(text, path);
        found.push(foundCard(card, dir, id));
      } catch {
        // Not a card this build reads; `library check` reports it, and its folder's projections keep
        // its rows as they are.
        unreadable.push({ file: path, code: "card_invalid" });
      }
    }
  };
  walk(root);
  return { cards: found, unreadable };
}

/**
 * The asset ids in `folder` whose rows a projection carries over as they are, because a file of
 * theirs does not parse: the index's for an unreadable card, the log's for either file.
 */
function heldIds(
  unreadable: UnreadableRecord[],
  folder: string,
  projection: "index" | "log",
): Set<string> {
  const ids = new Set<string>();
  for (const { file, code } of unreadable) {
    if (dirname(file) !== folder || code === "index_invalid") continue;
    if (projection === "index" && code !== "card_invalid") continue;
    const name = basename(file);
    ids.add(name.slice(0, -(code === "card_invalid" ? ".md" : ".review.json").length));
  }
  return ids;
}

/** What a hand-off's library write needs, checked before anything is written. */
export interface LibraryPlan {
  config: LibraryConfig;
  assetId: string;
  /** The folder of the media, card and review record. */
  dir: string;
  mediaPath: string;
  cardPath: string;
  reviewPath: string;
  /** The provenance file, or the manifest that embeds it, when inside the library root. */
  provenanceSource?: string;
  /** The cards in the library before this write. */
  cards: FoundCard[];
  /**
   * The `lineage` the version records, from an editable source or a weather set. A pick whose
   * media is already the current version records it there in place of that file's earlier entry.
   */
  lineage?: import("./review.ts").VersionLineage;
  /** What the write was checked against, checked again under the lock (`recheckLibraryWrite`). */
  expects: VersionExpectations;
}

/** What a hand-off expects of the asset's versions when it writes. */
interface VersionExpectations {
  sha256?: string;
  contentSha256?: string;
  replaces?: string | null;
  answers?: { version: string; answers: string[] };
}

/**
 * The version checks of a hand-off: bytes of an older version exit 2 `version_exists`; a current
 * version other than the one the pick confirmed replacing, or than the one a request_change was
 * made on, exits 2 `version_changed`.
 */
function checkVersions(
  versions: ReviewRecord["versions"],
  assetId: string,
  expects: VersionExpectations,
): void {
  const current = versions.at(-1)?.sha256;
  const { sha256 } = expects;
  if (sha256 !== undefined) olderVersionCheck(versions, sha256, assetId, expects.contentSha256);
  if (
    expects.replaces !== undefined &&
    sha256 !== current &&
    (current ?? null) !== expects.replaces
  ) {
    throw new AssetIdError(
      "version_changed",
      `asset "${assetId}" is now at ${current === undefined ? "no version" : `version ${versions.length} (sha256 ${current})`}, not the ${expects.replaces === null ? "empty asset" : `version ${expects.replaces}`} this pick confirmed replacing; pick again`,
    );
  }
  if (expects.answers !== undefined && sha256 !== current && current !== expects.answers.version) {
    throw changeVersionChanged(assetId, versions.length, current, expects.answers.version);
  }
}

/** Uppercasing after lowering also unifies final sigma and the two forms of sharp S. */
export function assetIdKey(id: string): string {
  return id.toLowerCase().toUpperCase();
}

function cardsForWrite(root: string, assetId: string): FoundCard[] {
  const key = assetIdKey(assetId);
  function check(id: string, dir: string) {
    if (id !== assetId && assetIdKey(id) === key)
      throw new AssetIdError(
        "asset_conflict",
        `asset id "${assetId}" differs only by case from "${id}" in ${dir}`,
      );
  }
  const { cards } = scanLibrary(root, check);
  for (const card of cards) check(card.id, card.dir);
  return cards;
}

/**
 * Checks the plan's versions again against the review record as it is now; the caller holds the
 * library write lock, so a pick prepared before another committed cannot replace the same version.
 */
export async function recheckLibraryWrite(plan: LibraryPlan): Promise<void> {
  cardsForWrite(plan.config.root, plan.assetId);
  const review = await readOwnReview(plan.reviewPath, plan.config.root, plan.dir, undefined);
  checkVersions(review?.versions ?? [], plan.assetId, plan.expects);
}

export function libraryDestinations(input: {
  profile: TargetProfile;
  spec: AssetSpec;
  targetDir: string;
  mediaPath: string;
}) {
  const config = libraryConfig(input.profile, input.targetDir);
  const assetId = assetIdOf(input.spec);
  if (assetId === "" || assetId === "." || assetId === ".." || /[/\\\0]/.test(assetId)) {
    throw new InputError(`asset id "${assetId}" is not a plain name`);
  }
  if ((RESERVED_IDS as readonly string[]).includes(assetId.toLowerCase())) {
    throw new AssetIdError(
      "asset_id_reserved",
      `asset id "${assetId}" is reserved by the library (${RESERVED_IDS.join(", ")}); choose another`,
    );
  }
  const dir = dirname(resolve(input.mediaPath));
  if (!within(config.root, dir)) {
    throw new InputError(
      `the media ${input.mediaPath} lies outside the library root ${config.root} (library.root)`,
    );
  }
  const cardPath = join(dir, `${assetId}.md`);
  const reviewPath = join(dir, `${assetId}.review.json`);
  return { config, assetId, dir, cardPath, reviewPath };
}

/**
 * Checks a hand-off's library write before anything is written: the asset id is not reserved
 * (exit 2 `asset_id_reserved`) and not carded at another path (exit 2 `asset_conflict`), the
 * media lies inside the library root, and the asset's own card and review record, when present,
 * parse and name only paths inside the root.
 */
export async function prepareLibraryWrite(input: {
  profile: TargetProfile;
  spec: AssetSpec;
  targetDir: string;
  mediaPath: string;
  provenancePath?: string;
  manifestPath: string;
  /** The media bytes the hand-off writes: bytes of an older version exit 2 `version_exists`. */
  mediaBytes?: Uint8Array;
  /** The sha256 of the media before C2PA credentials were signed in; an older version's too. */
  contentSha256?: string;
  /**
   * The version the pick confirmed replacing (its sha256, or null for a first pick): another
   * current version exits 2 `version_changed`. Left out, nothing is compared.
   */
  replaces?: string | null;
  /**
   * The request_change this candidate answers: made on another current version than
   * `version` exits 2 `version_changed`.
   */
  answers?: { version: string; answers: string[] };
  /**
   * The files the version is derived from (an editable source): each must lie inside the library
   * root, else exit 2 before anything is written.
   */
  sources?: Array<{ relation: "derived-from"; path: string; sha256: string }>;
  variantOf?: { asset: string; sha256: string };
}): Promise<LibraryPlan> {
  const { config, assetId, dir, cardPath, reviewPath } = libraryDestinations(input);
  const cards = cardsForWrite(config.root, assetId);
  const resource = basename(resolve(input.mediaPath));
  const elsewhere = cards.find(
    (card) =>
      card.id === assetId &&
      (card.dir !== dir || (card.resource !== undefined && card.resource !== resource)),
  );
  if (elsewhere) {
    const at = join(elsewhere.dir, elsewhere.resource ?? `${assetId}.md`);
    throw new AssetIdError(
      "asset_conflict",
      `asset id "${assetId}" is already carded for ${at}; asset ids are unique per game`,
    );
  }
  const existingCard = await readOwnCard(cardPath, config.root, dir);
  const vocabulary = checkedVocabulary(input.targetDir);
  if (!existingCard && input.spec.fields?.["tags"] !== undefined)
    editLabels(input.spec.fields["tags"], [], vocabulary);
  const review = await readOwnReview(reviewPath, config.root, dir, undefined);
  const lineage: import("./review.ts").VersionLineage = (input.sources ?? []).map((source) => ({
    relation: source.relation,
    file: libraryRelative(config.root, source.path),
    sha256: source.sha256,
  }));
  if (input.variantOf) lineage.push({ relation: "variant-of", ...input.variantOf });
  const sha256 = input.mediaBytes && sha256Hex(input.mediaBytes);
  const expects: VersionExpectations = {
    ...(sha256 !== undefined && { sha256 }),
    ...(input.contentSha256 !== undefined && { contentSha256: input.contentSha256 }),
    ...(input.replaces !== undefined && { replaces: input.replaces }),
    ...(input.answers !== undefined && { answers: input.answers }),
  };
  checkVersions(review?.versions ?? [], assetId, expects);
  const source = [input.provenancePath, input.manifestPath].find(
    (path) => path !== undefined && within(config.root, resolve(path)),
  );
  return {
    config,
    assetId,
    dir,
    mediaPath: resolve(input.mediaPath),
    cardPath,
    reviewPath,
    ...(source !== undefined && { provenanceSource: resolve(source) }),
    cards,
    ...(lineage.length && { lineage }),
    expects,
  };
}

/** An editable source's `/`-separated path relative to the profile's library root; exit 2 outside it. */
export function libraryFile(profile: TargetProfile, targetDir: string, path: string): string {
  return libraryRelative(libraryConfig(profile, targetDir).root, path);
}

/** The `/`-separated path of an editable source relative to the library root, compared by real path. */
function libraryRelative(root: string, path: string): string {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  const realRoot = real(root);
  const rel = relative(realRoot, real(path)).split(sep).join("/");
  try {
    libraryPath(realRoot, realRoot, rel, "the editable source");
  } catch {
    throw new InputError(
      `the editable source ${path} lies outside the library root ${root} (library.root); keep it inside the library so the version can record where it came from`,
    );
  }
  return rel;
}

/** The error for a candidate made on a version that is no longer the asset's current one. */
export function changeVersionChanged(
  assetId: string,
  count: number,
  current: string | undefined,
  made: string,
): AssetIdError {
  return new AssetIdError(
    "version_changed",
    `asset "${assetId}" is now at ${current === undefined ? "no version" : `version ${count} (sha256 ${current})`}, not version ${made} this candidate was made on by request_change; request the change again on the current version`,
  );
}

/** Bytes identical to a version other than the current one exit 2 `version_exists`. */
function olderVersionCheck(
  versions: ReviewRecord["versions"],
  sha256: string,
  assetId: string,
  contentSha256?: string,
) {
  // An unsigned copy can precede the current signed version of the same pixels.
  if (versions.at(-1)?.sha256 === sha256) return;
  // A signed image is new bytes each time it is signed: its content is what it was signed over.
  const index = versions.findIndex(
    (v) =>
      v.sha256 === sha256 ||
      (contentSha256 !== undefined &&
        (v.sha256 === contentSha256 || v.contentSha256 === contentSha256)),
  );
  if (index !== -1 && index !== versions.length - 1) {
    throw new AssetIdError(
      "version_exists",
      `these bytes are version ${index + 1} of asset "${assetId}" (sha256 ${sha256}), not its current version ${versions.length}; a version is identified by its sha256, so it cannot be picked again as a new one`,
    );
  }
}

/** What a pick into an asset replaces: its current version, and whether its file changed outside Assetgrove. */
export interface CurrentVersion {
  assetId: string;
  /** The head of the asset's review record (its card's folder); absent when it has none. */
  head?: RecordHead;
  /** The current version's sha256 and position; absent before the first pick. */
  sha256?: string;
  version?: number;
  /** The run and candidate the current version was picked from. */
  run?: string;
  candidate?: string;
  /** Whether the working media differs from the card's `lock.sha256`. */
  outsideChange: boolean;
  working?: WorkingMedia;
  /** The absolute path of the card's resource, when the card has one. */
  media?: string;
}

interface WorkingMedia {
  path: string;
  sha256: string;
  uncommitted: boolean;
}

/** Capture the bytes and recovery status together so a confirmation covers both. */
export async function workingMedia(
  targetDir: string,
  media: string,
): Promise<WorkingMedia | undefined> {
  // Nothing to lose where no file is. The hand-off's own checks refuse a folder in the way.
  const stats = await stat(media).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  if (!stats?.isFile()) return undefined;
  const bytes = new Uint8Array(await readFile(media));
  const pointer = parseLfsPointer(bytes);
  const sha256 = pointer?.oid ?? sha256Hex(bytes);
  return {
    path: relative(targetDir, media).split(sep).join("/"),
    sha256,
    uncommitted: !committedMedia(media, bytes, sha256, pointer?.size ?? bytes.length),
  };
}

/** The current version of a spec's asset in a target's library, read without writing. */
export async function currentVersion(
  profile: TargetProfile,
  spec: AssetSpec,
  targetDir: string,
): Promise<CurrentVersion> {
  const config = libraryConfig(profile, targetDir);
  const assetId = assetIdOf(spec);
  const card = cardsForWrite(config.root, assetId).find((c) => c.id === assetId);
  if (!card) return { assetId, outsideChange: false };
  const review = await readOwnReview(
    join(card.dir, `${assetId}.review.json`),
    config.root,
    card.dir,
    undefined,
  );
  const versions = review?.versions ?? [];
  const media = card.resource === undefined ? undefined : resolve(card.dir, card.resource);
  const working =
    media !== undefined && within(config.root, media)
      ? await workingMedia(targetDir, media)
      : undefined;
  const outsideChange = card.sha256 !== undefined && working?.sha256 !== card.sha256;
  const last = versions.at(-1);
  const sha256 = last?.sha256;
  return {
    assetId,
    ...(sha256 !== undefined && { sha256, version: versions.length }),
    ...(last?.run !== undefined && { run: last.run }),
    ...(last?.candidate !== undefined && { candidate: last.candidate }),
    ...(review !== undefined && { head: recordHead(review) }),
    outsideChange,
    ...(working !== undefined && { working }),
    ...(card.resource !== undefined && { media: resolve(card.dir, card.resource) }),
  };
}

export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readOwnCard(
  path: string,
  root: string,
  dir: string,
): Promise<Card | undefined> {
  const text = await readText(path);
  if (text === undefined) return undefined;
  const card = parseCard(text, path);
  checkCardPaths(card, root, dir, path);
  return card;
}

export async function readOwnReview(
  path: string,
  root: string,
  dir: string,
  address: string | undefined,
): Promise<ReviewRecord | undefined> {
  const text = await readText(path);
  if (text === undefined) return address === undefined ? undefined : emptyReview(address);
  const record = parseReview(text, path);
  checkReviewPaths(record, root, dir, path);
  return record;
}

/** Writes `content` to a temporary file in the target's folder, then renames it over the target. */
export async function writeAtomic(path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temporary, content);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes `text` atomically unless the file already holds it, through `journal` when given (so it
 * can be put back); whether it wrote.
 */
export async function writeIfChanged(
  path: string,
  text: string,
  journal?: WriteJournal,
): Promise<boolean> {
  if ((await readText(path)) === text) return false;
  if (journal) await journal.write(path, text);
  else await writeAtomic(path, text);
  return true;
}

function relPosix(from: string, to: string): string {
  return relative(from, to).split(sep).join("/");
}

/** A candidate's review record and the run folder its paths must stay inside. */
export interface CandidateReview {
  path: string;
  root: string;
}

/**
 * The candidate's annotations, retargeted at the asset: an object target's source becomes the
 * media file and its version the new one, a reply or resolution follows the ids it names, and
 * each mask or linked file is copied to `<assetId>.review/<sha256>.<ext>`.
 */
async function carryAnnotations(
  record: ReviewRecord,
  candidate: CandidateReview,
  plan: LibraryPlan,
  resource: string,
  sha256: string,
  copies: Array<[string, Uint8Array]>,
): Promise<ReviewRecord> {
  const text = await readText(candidate.path);
  if (text === undefined) return record;
  const source = parseReview(text, candidate.path);
  const from = dirname(candidate.path);
  const ids = new Map<string, string>();
  const copy = async (rel: string): Promise<string> => {
    const path = libraryPath(candidate.root, from, rel, candidate.path);
    const bytes = new Uint8Array(await readFile(path));
    const name = `${plan.assetId}.review/${sha256Hex(bytes)}${extname(path).toLowerCase()}`;
    copies.push([join(plan.dir, name), bytes]);
    return name;
  };
  let next = record;
  for (const annotation of source.annotations) {
    const { id: oldId, ...content } = annotation as Annotation;
    const target = content.target;
    if (typeof target === "string") {
      content.target = ids.get(target) ?? (target.startsWith("#") ? target : resource);
    } else {
      const retargeted = { ...target, source: resource, "ag:version": sha256 };
      if (target["ag:mask"] !== undefined) retargeted["ag:mask"] = await copy(target["ag:mask"]);
      content.target = retargeted;
    }
    const resolves = content["ag:resolves"];
    if (resolves !== undefined) content["ag:resolves"] = ids.get(resolves) ?? resolves;
    if (content.body !== undefined) {
      const parts = [content.body].flat();
      const copied = [];
      for (const part of parts) {
        copied.push(
          part.type === "SpecificResource" ? { ...part, source: await copy(part.source) } : part,
        );
      }
      content.body = Array.isArray(content.body) ? copied : copied[0];
    }
    ids.set(oldId, annotationId(content as Record<string, unknown>));
    next = appendAnnotation(next, content as AnnotationInput);
  }
  return next;
}

const BIBLE_LINE = /^- (\d{2}:\d{2}:\d{2})Z bible (.*) → (.*)$/;

function unescapeText(text: string): string {
  return text.replace(/\\([\\[\]<>|])/g, "$1");
}

/** The `bible` lines of a log, oldest first. */
export function bibleLines(text: string | undefined): Extract<LogEntry, { action: "bible" }>[] {
  const lines: Extract<LogEntry, { action: "bible" }>[] = [];
  let date: string | undefined;
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    const heading = /^## (\d{4}-\d{2}-\d{2})$/.exec(line);
    if (heading) {
      date = heading[1];
      continue;
    }
    const match = date === undefined ? null : BIBLE_LINE.exec(line);
    if (!match) continue;
    lines.push({
      at: `${date}T${match[1]}Z`,
      action: "bible",
      from: unescapeText(match[2]!),
      to: unescapeText(match[3]!),
    });
  }
  return lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function newer(a: string, b: string): boolean {
  return a.localeCompare(b, "en", { numeric: true }) > 0;
}

export interface LibraryVersionInput {
  frames?: FrameLayout;
  /** The media bytes as written. */
  mediaBytes: Uint8Array;
  provenance: Pick<Provenance, "route" | "bibleVersion" | "license" | "finishedAt"> &
    Partial<Pick<Provenance, "parameters">>;
  /** The provenance file's bytes, when it is a file of its own. */
  provenanceBytes?: Uint8Array | string;
  /** The sha256 of the marked image before any optional signing. */
  contentSha256?: string;
  spec: AssetSpec;
  run: string;
  candidate: string;
  confirmation?: ConfirmationRecord;
  /** The ids of the change requests (editing annotations) the version answers. */
  answers?: string[];
  candidateReview?: CandidateReview;
  now: Date;
  /** The annotation's action for the new version; `pick` or `replace` when absent. */
  action?: "adopt";
  /** The version's digital source type, recorded on an adopted version. */
  digitalSourceType?: string;
  /** The model-written summary of a picked candidate; a person's description or tags win over it. */
  summary?: CandidateSummary;
  /** The Assetgrove version, e.g. "0.2.0". */
  assetgrove: string;
  /** The asset's storage as this hand-off decided it (src/storage.ts). */
  storage?: StorageField;
}

export interface LibraryWriteResult {
  assetId: string;
  /** The current version's position in the stack. */
  version: number;
  sha256: string;
  state: VersionStatus;
  /** Whether this write appended the version (false when the record already had it). */
  appended: boolean;
  /** Every library file this write changed, absolute, in write order. */
  files: string[];
  /**
   * Cards and review records that do not parse; their folders' `index.md` and `log.md` were left as
   * they were. Absent when there are none.
   */
  unreadable?: UnreadableRecord[];
}

async function prepareLibraryVersion(plan: LibraryPlan, input: LibraryVersionInput) {
  const { config, assetId, dir } = plan;
  const sha256 = sha256Hex(input.mediaBytes);
  const resource = basename(plan.mediaPath);
  const address = `asset://${config.game}/${assetId}/review`;

  // Project the next version without writing, so preflight checks the exact card we commit.
  let record = (await readOwnReview(plan.reviewPath, config.root, dir, address))!;
  const copies: Array<[string, Uint8Array]> = [];
  if (input.candidateReview) {
    record = await carryAnnotations(record, input.candidateReview, plan, resource, sha256, copies);
  }
  olderVersionCheck(record.versions, sha256, assetId, input.contentSha256);
  // Read under the lock: what this write appends sorts after everything the record holds.
  const at = nextStamp(record, input.now);
  const appended = !record.versions.some((v) => v.sha256 === sha256);
  if (appended) {
    const first = record.versions.length === 0;
    const confirmation = input.confirmation && {
      method: input.confirmation.method,
      digest: input.confirmation.digest,
      ...(input.confirmation.operator !== undefined && {
        operator: input.confirmation.operator,
      }),
      ...(input.confirmation.delegatedBy !== undefined && {
        delegatedBy: input.confirmation.delegatedBy,
      }),
    };
    const editing = new Set(
      record.annotations.filter((a) => a.motivation === "editing").map((a) => a.id),
    );
    const answers = (input.answers ?? []).filter((id) => editing.has(id));
    record = appendVersion(record, {
      sha256,
      ...(answers.length > 0 && { answers }),
      ...(input.provenanceBytes !== undefined && {
        provenanceSha256: sha256Hex(input.provenanceBytes),
      }),
      ...(input.contentSha256 !== undefined && { contentSha256: input.contentSha256 }),
      ...(plan.lineage !== undefined && { lineage: plan.lineage }),
      run: input.run,
      candidate: input.candidate,
      at,
      ...(confirmation && { confirmation }),
      ...(input.digitalSourceType !== undefined && { digitalSourceType: input.digitalSourceType }),
    });
    record = appendAnnotation(record, {
      type: "Annotation",
      motivation: "moderating",
      created: at,
      target: { source: resource, "ag:version": sha256 },
      "ag:action": answers.length > 0 ? "answer" : (input.action ?? (first ? "pick" : "replace")),
    });
  } else if (plan.lineage !== undefined) {
    // A source edit that renders the same media (another tag, a timing change) appends nothing,
    // but the version now derives from the edited bytes: record them, so the source is not listed
    // as changed against a version it still matches.
    record = updateVersionLineage(record, sha256, plan.lineage);
  }
  // The same media can have a new sidecar, for example when a validator's answer changes.
  if (!appended && input.provenanceBytes !== undefined) {
    // The new record's path can depend on the handoff, even for identical media.
    const current = record.versions.at(-1)!;
    current.run = input.run;
    current.candidate = input.candidate;
    current.provenanceSha256 = sha256Hex(input.provenanceBytes);
  }
  // A change in playback alone has the same strip bytes and updates the current version.
  if (input.frames) record.versions.at(-1)!["frameLayout"] = input.frames;
  // 4. The card: machine fields from the records; person fields set once, then kept.
  const fields = machineFields({
    resource,
    provenance: input.provenance,
    media: measureMediaBytes(input.mediaBytes, sha256),
    ...(plan.provenanceSource !== undefined && {
      provenanceResource: relPosix(dir, plan.provenanceSource),
    }),
    review: record,
    reviewResource: `${assetId}.review.json`,
    kind: input.spec.kind,
    subject: input.spec.subject ?? input.spec.assetId,
    ...(input.spec.animationFamily !== undefined && {
      animationFamily: input.spec.animationFamily,
    }),
    ...(input.spec.action !== undefined && { action: input.spec.action }),
    ...(input.spec.facing !== undefined && { facing: input.spec.facing }),
    ...musicFields(input.spec, input.provenance.parameters),
    assetgrove: input.assetgrove,
    ...(input.storage !== undefined && { storage: input.storage }),
  });
  const existing = await readOwnCard(plan.cardPath, config.root, dir);
  const extra = input.spec.fields ?? {};
  const tags = extra["tags"];
  const base = existing
    ? rewriteMachineFields(existing, fields, plan.cardPath)
    : newCard(
        {
          title: typeof extra["title"] === "string" ? extra["title"] : assetId,
          ...(typeof extra["description"] === "string" && { description: extra["description"] }),
          ...(Array.isArray(tags) &&
            tags.every((tag) => typeof tag === "string") && {
              tags: editLabels(tags, [], checkedVocabulary(dir)),
            }),
        },
        fields,
      );
  const summary = input.summary;
  const card =
    summary !== undefined && summaryState(base.data).state !== "person"
      ? applySummary(
          base,
          { description: summary.description, tags: summary.tags },
          summaryEntry(summary, summary.operation, summary.model, at),
          plan.cardPath,
        )
      : base;
  return { record, copies, at, appended, card };
}

/** A `music` spec's form and requested tempo, and its candidate's edit and reference, for the card. */
function musicFields(
  spec: object,
  parameters?: Record<string, unknown>,
): {
  form?: string;
  tempo?: number;
  edit?: Record<string, unknown>;
  reference?: { sha256: string };
} {
  const music = spec as { kind?: unknown; form?: unknown; bpm?: unknown; loop?: { bpm?: unknown } };
  if (music.kind !== "music") return {};
  const tempo = [music.loop?.bpm, music.bpm].find((v) => typeof v === "number");
  const { edit, reference } = parameters ?? {};
  const sha = (reference as { sha256?: unknown } | undefined)?.sha256;
  return {
    ...(typeof music.form === "string" && { form: music.form }),
    ...(typeof tempo === "number" && { tempo }),
    ...(isRecord(edit) && { edit }),
    ...(typeof sha === "string" && { reference: { sha256: sha } }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function checkLibraryRules(
  plan: LibraryPlan,
  input: LibraryVersionInput,
  rules?: ProjectRule[],
): Promise<RuleFinding[]> {
  if (!rules?.length) return [];
  const { card } = await prepareLibraryVersion(plan, input);
  const findings = evaluateProjectRules({
    rules,
    asset: plan.assetId,
    spec: input.spec as unknown as Record<string, unknown>,
    card: card.data,
    media: measuredRuleMedia(input.mediaBytes),
  });
  enforceProjectRules(findings);
  return findings;
}

/**
 * Appends the version to the review record (the commit point), then writes the card, each
 * `index.md` from the library root down, and the folder's `log.md` unless the profile turns logs
 * off. The caller holds the library write lock and has written the media and provenance.
 */
export async function commitLibraryWrite(
  plan: LibraryPlan,
  input: LibraryVersionInput,
  journal?: WriteJournal,
): Promise<LibraryWriteResult> {
  const { config, assetId, dir } = plan;
  const files: string[] = [];
  const { record, copies, at, appended, card } = await prepareLibraryVersion(plan, input);
  for (const [path, bytes] of copies) {
    if (!existsSync(path)) {
      if (journal) await journal.write(path, bytes);
      else await writeAtomic(path, bytes);
      files.push(path);
    }
  }
  if (await writeIfChanged(plan.reviewPath, writeReview(record), journal))
    files.push(plan.reviewPath);

  if (await writeIfChanged(plan.cardPath, writeCard(card), journal)) files.push(plan.cardPath);
  const title = (card.data as { title: string }).title;

  // 5. Each index.md from the library root down.
  const { cards, unreadable } = scanLibrary(config.root);
  files.push(...(await writeIndexes(config, cards, unreadable, journal)));
  files.push(...(await writeCredits(config, cards, journal)));

  // 6. log.md, projected from the review records, unless logs are off.
  if (config.log) {
    files.push(
      ...(await writeLogs(
        config,
        cards,
        {
          dir,
          assetId,
          title,
          record,
          at,
          bibleVersion: input.provenance.bibleVersion,
          before: plan.cards,
        },
        unreadable,
        journal,
      )),
    );
  }

  return {
    assetId,
    version: versionNumber(record, record.versions.at(-1)!.sha256)!,
    sha256: record.versions.at(-1)!.sha256,
    state: versionStatus(record, record.versions.at(-1)!.sha256),
    appended,
    files,
    ...(unreadable.length > 0 && { unreadable }),
  };
}

/**
 * The existing library files `commitLibraryWrite` may rewrite for `plan`: the review record, the
 * card, each folder's `index.md` from the library root down to every card and to the asset, and
 * the asset folder's and the root's `log.md` when logs are on. An adopt reads each before its
 * first write, so one it cannot read stops it there.
 */
export function libraryWritePaths(plan: LibraryPlan): string[] {
  const { config } = plan;
  const folders = new Set<string>([config.root]);
  for (const dir of [plan.dir, ...plan.cards.map((card) => card.dir)]) {
    for (let folder = dir; within(config.root, folder); folder = dirname(folder)) {
      folders.add(folder);
      if (folder === config.root) break;
    }
  }
  const paths = [plan.reviewPath, plan.cardPath];
  for (const folder of [...folders].sort()) paths.push(join(folder, "index.md"));
  if (config.log) paths.push(join(plan.dir, "log.md"), join(config.root, "log.md"));
  paths.push(join(config.root, CREDITS_JSON), join(config.root, CREDITS_MD));
  return [...new Set(paths)];
}

/** Writes the library's credits report (`credits.report.json`, `credits.report.md`) from its cards; the files it changed. */
export async function writeCredits(
  config: LibraryConfig,
  cards: FoundCard[],
  journal?: WriteJournal,
): Promise<string[]> {
  const report = currentCredits(config, cards);
  const files: string[] = [];
  for (const [name, text] of [
    [CREDITS_JSON, renderCreditsJson(report)],
    [CREDITS_MD, renderCreditsMarkdown(report)],
  ] as const) {
    const path = join(config.root, name);
    if (await writeIfChanged(path, text, journal)) files.push(path);
  }
  return files;
}

/** Writes each `index.md` from the library root down to every card; the files it changed. */
export async function writeIndexes(
  config: LibraryConfig,
  cards: FoundCard[],
  unreadable: UnreadableRecord[] = [],
  journal?: WriteJournal,
): Promise<string[]> {
  const files: string[] = [];
  const folders = new Set<string>([config.root]);
  const held = unreadable.filter((u) => u.code === "card_invalid").map((u) => dirname(u.file));
  for (const dir of [...cards.map((c) => c.dir), ...held]) {
    for (let folder = dir; within(config.root, folder); folder = dirname(folder)) {
      folders.add(folder);
      if (folder === config.root) break;
    }
  }
  for (const folder of [...folders].sort()) {
    const isRoot = folder === config.root;
    const path = join(folder, "index.md");
    // A card that does not parse keeps the row the index has for it.
    const kept = indexAssetsFor(await readText(path), heldIds(unreadable, folder, "index"));
    if (kept === undefined) {
      // The rows of an unreadable card are in an index that does not parse either: rewritten, the
      // index would lose them, so it is left as it is and reported.
      unreadable.push({ file: path, code: "index_invalid" });
      continue;
    }
    const text = renderIndex({
      name: isRoot ? config.game : basename(folder),
      ...(isRoot && { root: { game: config.game } }),
      folders: [...folders]
        .filter((f) => f !== folder && dirname(f) === folder)
        .map((f) => basename(f)),
      assets: cards
        .filter((c) => c.dir === folder)
        .map((c) => ({
          id: c.id,
          title: c.title,
          ...(c.description !== undefined && { description: c.description }),
        }))
        .concat(kept),
    });
    if (await writeIfChanged(path, text, journal)) files.push(path);
  }
  return files;
}

/** The asset a log write is for: its record as just written, and the bible it was made under. */
export interface LogSubject {
  dir: string;
  assetId: string;
  title: string;
  record: ReviewRecord;
  /** The time of a `bible` line this write adds. */
  at: string;
  /** The bible version of this write; a newer one than the log's latest adds a `bible` line. */
  bibleVersion?: string;
  /** The cards before this write, for the bible baseline of a log with no `bible` line. */
  before: FoundCard[];
}

/**
 * Writes the asset folder's `log.md` from the review records of the cards in it, and the root log
 * when a `bible` line is added (it keeps its `bible` lines); the files it changed. A card or review
 * record that does not parse keeps the lines the log has for its asset: each review record found
 * unreadable here is added to `unreadable`.
 */
export async function writeLogs(
  config: LibraryConfig,
  cards: FoundCard[],
  subject: LogSubject,
  unreadable: UnreadableRecord[] = [],
  journal?: WriteJournal,
): Promise<string[]> {
  const files: string[] = [];
  const { dir, assetId, title, record, at } = subject;
  const rootLog = join(config.root, "log.md");
  const bible = bibleLines(await readText(rootLog));
  const baseline =
    bible.at(-1)?.to ??
    subject.before
      .map((c) => c.bible)
      .filter((v): v is string => v !== undefined)
      .reduce<string | undefined>(
        (max, v) => (max === undefined || newer(v, max) ? v : max),
        undefined,
      );
  const current = subject.bibleVersion;
  const bibleChanged = baseline !== undefined && current !== undefined && newer(current, baseline);
  if (bibleChanged) bible.push({ at, action: "bible", from: baseline, to: current });
  const logFolders = new Set([dir]);
  if (bibleChanged) logFolders.add(config.root);
  for (const folder of logFolders) {
    const entries: LogEntry[] = folder === config.root ? [...bible] : [];
    for (const found of cards.filter((c) => c.dir === folder)) {
      const own = found.id === assetId && folder === dir;
      let review: ReviewRecord | undefined = own ? record : undefined;
      if (!review) {
        const reviewPath = join(folder, `${found.id}.review.json`);
        try {
          review = await readOwnReview(reviewPath, config.root, folder, undefined);
        } catch {
          unreadable.push({ file: reviewPath, code: "review_invalid" });
          continue;
        }
      }
      if (review) {
        entries.push(
          ...logEntriesFromReview(review, { id: found.id, title: own ? title : found.title }),
        );
      }
    }
    const path = join(folder, "log.md");
    const kept = logLinesFor(await readText(path), heldIds(unreadable, folder, "log"));
    if (await writeIfChanged(path, renderLog(entries, kept), journal)) files.push(path);
  }
  return files;
}

/** This build's package version, for the card's `generated.by`. */
export function assetgroveVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}
