import { assetFiles, isRestricted, readStorageField, storageField } from "../storage.ts";
import type { StorageField } from "../storage.ts";
import { libraryOriginSchema, originOf, originSchema, originSourceType } from "../origin.ts";
import { evaluateProjectRules, measuredRuleMedia, type RuleFinding } from "../project-rules.ts";
/**
 * Library maintenance (design sections 1.2, 1.4 and 4): `library check` compares the records
 * (provenance and review records) with their projections (card machine fields, `index.md`,
 * `log.md`, the canonical layout of review records); `library rebuild` rewrites the projections;
 * `library stats` and `library drift` are reports computed from the cards. The expected state is
 * built once, so what rebuild writes is what check compares.
 */
import { readFileSync, readdirSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { layoutFor, layoutValues } from "../paths.ts";
import { renderPartial } from "../template.ts";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Provenance, TargetProfile } from "../types.ts";
import { sha256Hex } from "./canonical.ts";
import {
  machineFieldsOf,
  isCardText,
  machineFields,
  parseCard,
  rewriteMachineFields,
  writeCard,
} from "./card.ts";
import type { Card } from "./card.ts";
import {
  checkIndexPaths,
  checkLogPaths,
  indexAssetsFor,
  logEntriesFromReview,
  logLinesFor,
  normalizeLog,
  parseIndex,
  renderIndex,
  renderLog,
} from "./folder.ts";
import type { LogEntry } from "./folder.ts";
import { describesUnrecordedEdit } from "./adopt.ts";
import { holdsMachineIdentity, leavingPaths, machineIdentity } from "../machine-identity.ts";
import {
  CREDITS_JSON,
  CREDITS_MD,
  creditsAsset,
  creditsReport,
  renderCreditsJson,
  renderCreditsMarkdown,
  sameText,
  staleCreditsAssets,
  staleCreditsRows,
  onlyLicenseCountsDiffer,
} from "./credits.ts";
import type { CreditsAsset } from "./credits.ts";
import { lfsAccepted, lfsFilters } from "../gitlfs.ts";
import { MediaMissingError, parseLfsPointer, readMedia } from "./lfs.ts";
import { type MediaEvidence, measureMedia } from "./media-metadata.ts";
import { bibleVersionOfText, judgementOf, madeUnderOtherVersion, withoutBible } from "./stale.ts";
import type { Judgement, StaleSubject, StalenessCache } from "./stale.ts";
import { facingRequirement, missingFacings } from "../animation/facing.ts";
import { libraryPath } from "./paths.ts";
import { InputError } from "../errors.ts";
import { relationshipGraph } from "./relations.ts";
import { layerFrames, layerSets, stemEditOf } from "../audio/layer-set.ts";
import type { LayerCard } from "../audio/layer-set.ts";
import {
  checkReviewPaths,
  currentVersion,
  parseReview,
  versionNumber,
  versionStatus,
  writeReview,
} from "./review.ts";
import type { ReviewRecord, VersionStatus } from "./review.ts";
import {
  assetgroveVersion,
  bibleLines,
  libraryConfig,
  readText,
  within,
  writeAtomic,
} from "./write.ts";
import type { LibraryConfig } from "./write.ts";

/** A file the check found wrong, relative to the library root with `/`, and why. */
export interface LibraryProblem {
  file: string;
  code: string;
  reference?: string;
  message?: string;
  /** For `layer_set_length`: each measured member of the set and its frame count. */
  members?: { assetId: string; frames: number }[];
}

interface Asset {
  dir: string;
  id: string;
  cardPath: string;
  reviewPath: string;
  card?: { parsed: Card; text: string };
  review?: { record: ReviewRecord; text: string };
  /** Which of its files exists but does not parse. */
  unreadable?: "card" | "review";
}

/** One library file whose text should be what `text` says. */
interface Expected {
  path: string;
  kind: "review" | "card" | "index" | "log";
  text: string;
  /** Whether the file with this text differing only in layout is fine (it is compared normalised). */
  normalise?: (actual: string) => string;
}

export interface LibraryState {
  config: LibraryConfig;
  ruleFindings: RuleFinding[];
  assets: Asset[];
  problems: LibraryProblem[];
  /** Files that hold the records' content in another layout (a union merge, a hand edit of layout). */
  needsRebuild: string[];
  /** Media that is a Git LFS pointer (evicted or not yet fetched); not a problem. */
  pointers: Array<{ file: string; code: "lfs_pointer" }>;
  /** Every file whose text is not what rebuild would write, in write order. */
  writes: Array<{ path: string; text: string }>;
}

const SKIP_DIR = (name: string) =>
  name.startsWith(".") || name === "node_modules" || name.endsWith(".review");

const rel = (config: LibraryConfig, path: string) =>
  relative(config.root, path).split(sep).join("/");

function walk(root: string): Map<string, string[]> {
  const folders = new Map<string, string[]>();
  const visit = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const names: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIR(entry.name)) visit(join(dir, entry.name));
      } else if (entry.isFile()) names.push(entry.name);
    }
    folders.set(dir, names);
  };
  visit(root);
  return folders;
}

function cardData(card: Card): Record<string, unknown> {
  return card.data;
}

type ProvenanceFields = Pick<
  Provenance,
  | "route"
  | "bibleVersion"
  | "license"
  | "finishedAt"
  | "origin"
  | "digitalSourceType"
  | "sourceDeclaration"
> & { parameters?: Record<string, unknown> };

/**
 * The provenance the current version's records name, and the fields read from it. A version picked
 * with a provenance file of its own records that file's sha256 (`provenanceSha256`): the source is
 * the card's named one, or else the file beside the media, whichever holds those bytes. Without
 * that hash (a manifest that embeds the provenance) the source is the one the card names. A file
 * that only has a provenance file's name beside the media is never read in its place.
 */
async function currentProvenance(
  asset: Asset,
  config: LibraryConfig,
  resourceName: string,
  named: string | undefined,
): Promise<{ resource?: string; fields?: ProvenanceFields }> {
  const recorded = currentVersion(asset.review!.record)?.provenanceSha256;
  const read = async (resource: string) => {
    try {
      const path = libraryPath(config.root, asset.dir, resource, asset.cardPath);
      return await readFile(path);
    } catch {
      return undefined;
    }
  };
  let resource = named;
  let bytes = named === undefined ? undefined : await read(named);
  if (recorded !== undefined && (bytes === undefined || sha256Hex(bytes) !== recorded)) {
    const beside = `${resourceName}.provenance.json`;
    const besideBytes = await read(beside);
    if (besideBytes !== undefined && sha256Hex(besideBytes) === recorded) {
      resource = beside;
      bytes = besideBytes;
    }
  }
  let fields: ProvenanceFields | undefined;
  try {
    fields = bytes && findProvenance(JSON.parse(bytes.toString("utf8")), 0);
  } catch {
    fields = undefined;
  }
  return { ...(resource !== undefined && { resource }), ...(fields && { fields }) };
}

function findProvenance(value: unknown, depth: number): ProvenanceFields | undefined {
  if (value === null || typeof value !== "object" || depth > 4) return undefined;
  const o = value as Record<string, unknown>;
  const { route, bibleVersion, license, finishedAt } = o;
  if (
    typeof route === "string" &&
    typeof bibleVersion === "string" &&
    typeof license === "string" &&
    typeof finishedAt === "string"
  ) {
    const origin = originSchema.safeParse(o["origin"]);
    const digitalSourceType = originSourceType(o["digitalSourceType"]);
    const declaration = o["sourceDeclaration"] as Record<string, unknown> | undefined;
    const declarationType = originSourceType(declaration?.["value"]);
    return {
      route,
      bibleVersion,
      license,
      finishedAt,
      ...(origin.success && { origin: origin.data }),
      ...(digitalSourceType !== undefined && { digitalSourceType }),
      ...(declarationType !== undefined &&
        declarationType !== "undeclared" &&
        typeof declaration?.["declaredBy"] === "string" && {
          sourceDeclaration: { value: declarationType, declaredBy: declaration["declaredBy"] },
        }),
      ...(isRecord(o["parameters"]) && { parameters: o["parameters"] }),
    };
  }
  for (const child of Object.values(o)) {
    const found = findProvenance(child, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** The machine fields the records say this asset's card has; undefined when they cannot say. */
async function expectedFields(
  asset: Asset,
  config: LibraryConfig,
): Promise<Record<string, unknown> | undefined> {
  const { card, review } = asset;
  if (!card || !review || !currentVersion(review.record)) return undefined;
  const data = cardData(card.parsed);
  // The media the records name: the pick annotation's target source, else what the card says.
  const recorded = review.record.annotations
    .filter((a) => a["ag:action"] === "pick" || a["ag:action"] === "replace")
    .map((a) => (typeof a.target === "string" ? undefined : a.target.source))
    .filter((s): s is string => s !== undefined)
    .at(-1);
  const resourceName = recorded ?? String(data["resource"]);
  const generated = data["generated"] as { by?: string; at?: string } | undefined;
  const byMatch = /^assetgrove\/(\S+) via (.*)$/.exec(generated?.by ?? "");
  const lock = data["lock"] as { bible?: string } | undefined;
  const sources = (data["sources"] ?? []) as { id: string; resource: string }[];
  const resource = (id: string) => sources.find((s) => s.id === id)?.resource;
  const current = await currentProvenance(asset, config, resourceName, resource("provenance"));
  const provenance = current.fields ?? {
    route: byMatch?.[2] ?? "",
    bibleVersion: String(data["bible"] ?? lock?.bible ?? ""),
    license: String(data["license"] ?? ""),
    finishedAt: generated?.at ?? "",
  };
  const provenanceResource = current.resource;
  const recordedMedia = data["media"] as { sha256?: string } | undefined;
  const sha256 = currentVersion(review.record)!.sha256;
  let media = await measureMedia(
    libraryPath(config.root, asset.dir, resourceName, asset.cardPath),
    sha256,
  );
  // An evicted file's measurements cannot be redone here: the card keeps the ones it has.
  if (
    media.status === "unavailable" &&
    media.reason === "lfs_pointer" &&
    recordedMedia?.sha256 === sha256
  )
    media = recordedMedia as MediaEvidence;
  const bibleResource = resource("bible");
  const fields = machineFields({
    resource: resourceName,
    media,
    provenance,
    ...(provenanceResource !== undefined && { provenanceResource }),
    review: review.record,
    reviewResource: `${asset.id}.review.json`,
    ...(bibleResource !== undefined && { bibleResource }),
    kind: typeof data["kind"] === "string" ? data["kind"] : "",
    subject: typeof data["subject"] === "string" ? data["subject"] : "",
    ...(typeof data["animationFamily"] === "string" && {
      animationFamily: data["animationFamily"],
    }),
    ...(typeof data["action"] === "string" && { action: data["action"] }),
    ...(typeof data["facing"] === "string" && { facing: data["facing"] }),
    // A music card's form and requested tempo come from its spec, which only the card keeps.
    ...(data["kind"] === "music" && typeof data["form"] === "string" && { form: data["form"] }),
    ...(data["kind"] === "music" && typeof data["tempo"] === "number" && { tempo: data["tempo"] }),
    // An edit's parent and a reference: the provenance's parameters record them; a card
    // whose provenance cannot be read is their only record, and keeps them.
    ...(data["kind"] === "music" && musicInputs(current.fields?.parameters, data)),
    assetgrove: byMatch?.[1] ?? assetgroveVersion(),
    ...storageInput(data["storage"], originOf(provenance), () =>
      assetFiles(asset.cardPath, resourceName, currentVersion(review.record)!.sha256),
    ),
  });
  // A manifest outside the library root is not readable here; its card is the only projection.
  if (current.fields === undefined) {
    const retained = libraryOriginSchema.safeParse(data["origin"]);
    if (retained.success) fields["origin"] = retained.data;
  }
  // These have no record besides the card: they stay as it has them.
  for (const key of ["kind", "subject", "animationFamily", "action", "facing"])
    if (typeof data[key] !== "string") delete fields[key];
  return fields;
}

/**
 * A music card's `edit` and `reference`: from the provenance's parameters when it is read,
 * else as the card has them, for then the card is their only record.
 */
function musicInputs(
  parameters: Record<string, unknown> | undefined,
  data: Record<string, unknown>,
): { edit?: Record<string, unknown>; reference?: { sha256: string } } {
  const from = parameters ?? data;
  const { edit, reference } = from;
  const sha = isRecord(reference) ? reference["sha256"] : undefined;
  return {
    ...(isRecord(edit) && { edit }),
    ...(typeof sha === "string" && { reference: { sha256: sha } }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The card's storage: its recorded level, kept when stricter than its origin's default, and for a
 * restricted asset its recorded files, else its media and the binary files beside it (src/storage.ts).
 */
function storageInput(
  value: unknown,
  origin: ReturnType<typeof originOf>,
  files: () => ReturnType<typeof assetFiles>,
): { storage?: StorageField } {
  const storage = storageField(origin, readStorageField(value), files);
  return isRestricted(storage.level) ? { storage } : {};
}

/** Reads every card and review record under the library root, with what is wrong with each. */
async function gather(config: LibraryConfig, problems: LibraryProblem[]): Promise<Asset[]> {
  const folders = walk(config.root);
  const assets: Asset[] = [];
  const problem = (path: string, code: string) => problems.push({ file: rel(config, path), code });
  for (const [dir, names] of [...folders].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const ids = new Map<string, Asset>();
    const asset = (id: string): Asset => {
      let found = ids.get(id);
      if (!found) {
        found = {
          dir,
          id,
          cardPath: join(dir, `${id}.md`),
          reviewPath: join(dir, `${id}.review.json`),
        };
        ids.set(id, found);
      }
      return found;
    };
    for (const name of [...names].sort()) {
      if (name.endsWith(".review.json")) asset(name.slice(0, -".review.json".length));
      else if (name.endsWith(".md") && name !== "index.md" && name !== "log.md") {
        let text: string;
        try {
          text = readFileSync(join(dir, name), "utf8");
        } catch {
          continue;
        }
        if (isCardText(text)) asset(name.slice(0, -3));
      }
    }
    for (const found of [...ids.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const reviewText = await readText(found.reviewPath);
      if (reviewText === undefined) problem(found.reviewPath, "review_missing");
      else {
        try {
          const record = parseReview(reviewText, found.reviewPath);
          checkReviewPaths(record, config.root, dir, found.reviewPath);
          found.review = { record, text: reviewText };
        } catch {
          problem(found.reviewPath, "review_invalid");
          found.unreadable = "review";
        }
      }
      const cardText = await readText(found.cardPath);
      if (cardText === undefined) problem(found.cardPath, "card_missing");
      else {
        try {
          const parsed = parseCard(cardText, found.cardPath);
          const paths = [
            String(parsed.data["resource"]),
            ...((parsed.data["sources"] ?? []) as { id: string; resource: string }[])
              .filter((s) => s.id !== "bible")
              .map((s) => s.resource),
          ];
          for (const path of paths) libraryPath(config.root, dir, path, found.cardPath);
          found.card = { parsed, text: cardText };
        } catch {
          problem(found.cardPath, "card_invalid");
          found.unreadable = "card";
        }
      }
      assets.push(found);
    }
  }
  return assets;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A layer set whose measured members differ in frame count. */
async function layerSetProblems(config: LibraryConfig, assets: Asset[]): Promise<LibraryProblem[]> {
  const cards: LayerCard[] = [];
  for (const asset of assets) {
    const data = asset.card?.parsed.data;
    if (data === undefined || data["kind"] !== "music") continue;
    const edit = stemEditOf(data);
    const lock = data["lock"] as { sha256?: unknown } | undefined;
    cards.push({
      id: asset.id,
      dir: asset.dir,
      ...(typeof data["resource"] === "string" && { resource: data["resource"] }),
      ...(typeof lock?.sha256 === "string" && { sha256: lock.sha256 }),
      ...(edit !== undefined && { edit }),
    });
  }
  const problems: LibraryProblem[] = [];
  for (const set of layerSets(cards).values()) {
    const members: { assetId: string; frames: number }[] = [];
    for (const card of [set.root, ...set.members]) {
      // A resource outside the library root is never read (docs/library.md): the member is not measured.
      const measured = await layerFrames(card, config.root).catch((error: unknown) => {
        if (error instanceof InputError) return { unmeasured: error.message };
        throw error;
      });
      if ("frames" in measured) members.push({ assetId: card.id, frames: measured.frames });
    }
    if (new Set(members.map((m) => m.frames)).size < 2) continue;
    problems.push({
      file: rel(config, join(set.root.dir, `${set.root.id}.md`)),
      code: "layer_set_length",
      reference: set.root.id,
      message: `layer set "${set.root.id}": ${members.map((m) => `${m.assetId} ${m.frames} frames`).join(", ")}`,
      members,
    });
  }
  return problems;
}

type NestedValues = Map<string, Set<string>>;

function layoutLiteral(text: string) {
  return text.replaceAll("\\", "/").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match the same template fields across folders, even when a record omits the extension. */
function layoutPattern(
  template: string,
  context: ReturnType<typeof layoutValues>,
  nested: NestedValues | "discover",
) {
  const normalized = template.replaceAll("\\", "/").replace(/^\.\//, "");
  function compile(assetId?: string, bound?: Map<string, string>) {
    const captures: string[] = [];
    const pattern = renderPartial(
      normalized,
      context,
      (field) => {
        const value = bound?.get(field);
        if (value !== undefined) return layoutLiteral(value);
        const prior = captures.indexOf(field);
        if (prior !== -1) return `(?:\\${prior + 1})`;
        captures.push(field);
        if (field === "spec.assetId" && assetId) return `(${layoutLiteral(assetId)})`;
        if (field === "output.extension") return "([^./]+)";
        if (field.startsWith("spec.") && field !== "spec.assetId") {
          if (nested === "discover") return "(.+)";
          const values = nested.get(field);
          if (values) return `(${[...values].map(layoutLiteral).join("|")}|[^/]+)`;
        }
        return "([^/]+)";
      },
      layoutLiteral,
    );
    return { matcher: new RegExp(`^${pattern}$`), fields: captures };
  }
  const { matcher, fields } = compile();
  const idIndex = fields.indexOf("spec.assetId");
  return {
    fields,
    // Keep record-only fields as captures, including backreferences for repeated fields.
    bind(values: Map<string, string>) {
      return compile(undefined, values).matcher;
    },
    // Pair fully shared layouts by rendered path. A joined record such as
    // lamp-walk-north.json has no card to tell us which hyphen separates fields.
    render(values: Map<string, string>) {
      return renderPartial(
        normalized,
        context,
        (field) => values.get(field)!,
        (text) => text.replaceAll("\\", "/"),
      );
    },
    match(path: string, owner?: Asset) {
      let match = matcher.exec(path);
      if (match && owner?.card && idIndex !== -1) {
        const family = owner.card.parsed.data["animationFamily"];
        const suffix = typeof family === "string" && family ? `-${family}` : "";
        const id =
          suffix && owner.id.endsWith(suffix) ? owner.id.slice(0, -suffix.length) : owner.id;
        // Keep the fast path for unambiguous captures. A changed kind override
        // cannot tell us which layout wrote this card.
        if (match[idIndex + 1] !== id)
          match = path.includes(id) ? compile(id).matcher.exec(path) : null;
      }
      return match && new Map(fields.map((field, i) => [field, match[i + 1]!]));
    },
  };
}

// With a variable extension the media template can also match arbitrary notes in the project.
// Check a bounded prefix for binary content when Git does not mark the file as media.
async function binaryFile(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096));
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.includes(0)) return true;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
      return false;
    } catch {
      return true;
    }
  } finally {
    await file.close();
  }
}

/** Resolve primary and auxiliary output references using the fields the profile rendered. */
async function recordReferences(path: string, template: unknown, auxiliary: Set<string>) {
  const fields = new Map<string, string>();
  const sidecar = (entry: unknown) => {
    if (!isRecord(entry) || typeof entry["sha256"] !== "string") return;
    for (const key of ["path", "contentCredentials"]) {
      const name = entry[key];
      if (typeof name === "string") auxiliary.add(name);
    }
  };
  function visit(source: unknown, value: unknown) {
    if (typeof source === "string") {
      const field = /^\{\{\s*([\w.-]+)\??\s*\}\}$/.exec(source)?.[1];
      if (field === "provenance" && isRecord(value)) {
        const binding = value["binding"];
        if (isRecord(binding) && typeof binding["mediaSha256"] === "string")
          fields.set("output.sha256", binding["mediaSha256"]);
        if (Array.isArray(value["renditions"])) value["renditions"].forEach(sidecar);
      } else if (field?.startsWith("output.") && isRecord(value)) sidecar(value);
      else if (field && typeof value === "string") fields.set(field, value);
    } else if (isRecord(source) && isRecord(value)) {
      for (const [key, child] of Object.entries(source)) visit(child, value[key]);
    } else if (Array.isArray(source) && Array.isArray(value)) {
      source.forEach((child, i) => visit(child, value[i]));
    }
  }
  try {
    visit(template, JSON.parse((await readText(path)) ?? ""));
  } catch {
    // A record we cannot read can still be paired by its layout.
  }
  return fields;
}

/** Only check scans beyond the card tree. A profile can keep its manifests in another folder. */
export async function checkOrphans(state: LibraryState, profile: TargetProfile, target: string) {
  const files = new Map<string, string>();
  for (const [dir, names] of walk(target)) {
    for (const name of names) {
      if (
        name.startsWith(".") ||
        name.endsWith(".md") ||
        name.endsWith(".review.json") ||
        name === CREDITS_JSON
      )
        continue;
      const path = join(dir, name);
      files.set(relative(target, path).split(sep).join("/"), path);
    }
  }
  const known = new Map<string, Asset>();
  for (const asset of state.assets) {
    const resource = asset.card?.parsed.data["resource"];
    if (typeof resource === "string") known.set(join(asset.dir, resource), asset);
    for (const annotation of asset.review?.record.annotations ?? []) {
      if (
        (annotation["ag:action"] === "pick" || annotation["ag:action"] === "replace") &&
        typeof annotation.target !== "string"
      )
        known.set(join(asset.dir, annotation.target.source), asset);
    }
  }
  const missing = new Map<string, string>();
  const paired = new Set<string>();
  const layouts = [
    profile.layout,
    ...Object.keys(profile.kinds ?? {})
      .filter((kind) => profile.kinds?.[kind]?.layout)
      .map((kind) => layoutFor(profile, kind)),
  ];
  const auxiliary = new Set<string>();
  const hashes = new Map<string, string>();
  const context = layoutValues(profile);
  const discovery = new Map(
    layouts.map(({ media }) => [media, layoutPattern(media, context, "discover")]),
  );
  // Prefer the current kind only when learning folders. An override added after
  // pick can match the same picture but move its manifest to a different path.
  const preferred = new Map<string, string>();
  for (const [path, owner] of known) {
    const kind = owner.card?.parsed.data["kind"];
    if (typeof kind !== "string") continue;
    const { media } = layoutFor(profile, kind);
    const name = relative(target, path).split(sep).join("/");
    if (discovery.get(media)?.match(name, owner)) preferred.set(path, media);
  }
  for (const layout of layouts) {
    // Only recorded paths establish multi-folder values, even after the picture is deleted.
    // A loose file under an unrelated subdirectory must not widen the layout by itself.
    const discover = discovery.get(layout.media)!;
    const nested: NestedValues = new Map();
    for (const [path, owner] of known) {
      if (preferred.has(path) && preferred.get(path) !== layout.media) continue;
      const values = discover.match(relative(target, path).split(sep).join("/"), owner);
      if (!values) continue;
      for (const [field, value] of values) {
        if (!value.includes("/")) continue;
        const folders = nested.get(field) ?? new Set<string>();
        folders.add(value);
        nested.set(field, folders);
      }
    }
    const media = layoutPattern(layout.media, context, nested);
    const records = [
      { pattern: layoutPattern(layout.manifest, context, nested), code: "manifest_without_media" },
      {
        pattern: layoutPattern(
          layout.provenance ?? `${layout.media}.provenance.json`,
          context,
          nested,
        ),
        code: "provenance_without_media",
      },
    ];
    const metadata = [];
    let needHash = false;
    for (const [name, path] of files) {
      for (const record of records) {
        const values = record.pattern.match(name);
        if (!values) continue;
        const fields = await recordReferences(
          path,
          record.code === "manifest_without_media" ? profile.manifest : "{{provenance}}",
          auxiliary,
        );
        const shared = media.fields.filter((field) => values.has(field));
        // A layout keyed by content may share no placeholders with its media.
        if (values.has("output.sha256") && !shared.includes("output.sha256"))
          shared.push("output.sha256");
        if (!shared.some((field) => field !== "output.extension")) {
          for (const field of ["output.path", "spec.assetId", "output.sha256"]) {
            const value = fields.get(field);
            if (value !== undefined && (field !== "spec.assetId" || media.fields.includes(field))) {
              values.set(field, value);
              shared.push(field);
              break;
            }
          }
        }
        if (shared.includes("output.sha256")) needHash = true;
        const hasId = record.pattern.fields.includes("spec.assetId");
        const exact = hasId && record.pattern.fields.every((field) => shared.includes(field));
        metadata.push({
          path,
          code: record.code,
          values,
          shared,
          name,
          exact: exact ? record.pattern : undefined,
          partial: hasId && !exact && shared.includes("spec.assetId") ? record.pattern : undefined,
        });
      }
    }
    const candidates = new Map<string, Map<string, string>>();
    for (const [name, path] of files) {
      if (
        !within(state.config.root, path) ||
        auxiliary.has(name) ||
        records.some((r) => r.pattern.match(name))
      )
        continue;
      const values = media.match(name, known.get(path));
      if (values) candidates.set(path, values);
    }
    const filters = lfsFilters(
      target,
      [...candidates.keys()].filter((path) => !known.has(path)),
    );
    const present = [];
    for (const [path, values] of candidates) {
      if (!known.has(path)) {
        if (
          values.has("output.extension") &&
          !lfsAccepted(filters?.get(path) ?? "unspecified") &&
          !(await binaryFile(path))
        )
          continue;
        missing.set(path, "media_without_card");
      }
      values.set("output.path", relative(target, path).split(sep).join("/"));
      if (needHash && !values.has("output.sha256")) {
        let sha = hashes.get(path);
        if (!sha) {
          const bytes = await readFile(path);
          sha = parseLfsPointer(bytes)?.oid ?? sha256Hex(bytes);
          hashes.set(path, sha);
        }
        values.set("output.sha256", sha);
      }
      present.push(values);
    }
    const indexes = new Map<string, Set<string>>();
    // Only an owner-corrected split can need a second comparison. Keep the
    // original captures alongside the corrected ones for those pictures.
    const ambiguous = [];
    if (metadata.some((record) => record.partial)) {
      for (const fields of present) {
        const plain = media.match(fields.get("output.path")!)!;
        if (plain.get("spec.assetId") === fields.get("spec.assetId")) continue;
        ambiguous.push({ plain, fields });
      }
    }
    const boundRecords = new Map<string, Map<string, RegExp[]>>();
    for (const { path, code, values, shared, exact, partial, name } of metadata) {
      const key = (fields: Map<string, string>) =>
        exact ? exact.render(fields) : JSON.stringify(shared.map((field) => fields.get(field)));
      const index = JSON.stringify([shared, exact && code]);
      let keys = indexes.get(index);
      if (!keys) {
        keys = new Set(present.map(key));
        indexes.set(index, keys);
      }
      if (keys.has(key(values))) {
        paired.add(path);
        continue;
      }
      // A record-only folder prevents exact rendering. Require both the same
      // plain split on shared fields and a match with the owner's values fixed.
      // Otherwise a free suffix can swallow part of another asset's id.
      if (partial && ambiguous.length) {
        const group = JSON.stringify([code, shared]);
        let patterns = boundRecords.get(group);
        if (!patterns) {
          patterns = new Map();
          for (const { plain, fields } of ambiguous) {
            const identity = key(plain);
            const matches = patterns.get(identity) ?? [];
            matches.push(partial.bind(fields));
            patterns.set(identity, matches);
          }
          boundRecords.set(group, patterns);
        }
        if (patterns.get(key(values))?.some((pattern) => pattern.test(name))) {
          paired.add(path);
          continue;
        }
      }
      missing.set(path, code);
    }
  }
  for (const [path, code] of missing) {
    if (!paired.has(path)) state.problems.push({ file: rel(state.config, path), code });
  }
}

/** Compares the records with their projections; collects the problems, layout-only differences and writes. */
export async function readLibrary(
  profile: TargetProfile,
  targetDir: string,
): Promise<LibraryState> {
  const config = libraryConfig(profile, targetDir);
  const problems: LibraryProblem[] = [];
  const ruleFindings: RuleFinding[] = [];
  const needsRebuild: string[] = [];
  const pointers: LibraryState["pointers"] = [];
  const writes: LibraryState["writes"] = [];
  const assets = await gather(config, problems);
  problems.push(...relationshipGraph(config.root, assets).problems);
  // A card or record that cannot be read leaves its folders' projections underivable: that problem
  // is reported once, not again as a mismatch of the index and log it would have fed.
  const broken = new Set(problems.map((p) => dirname(join(config.root, p.file))));
  // A layer set's lengths leave every projection derivable (docs/audio.md).
  problems.push(...(await layerSetProblems(config, assets)));
  const problem = (path: string, code: string) => problems.push({ file: rel(config, path), code });

  // Records: review records in canonical layout; cards' machine fields; media in LFS.
  const expected: Expected[] = [];
  const credits: CreditsAsset[] = [];
  const identity = machineIdentity();
  const mediaOf = (asset: (typeof assets)[number]) =>
    asset.card ? join(asset.dir, String(asset.card.parsed.data["resource"])) : undefined;
  const lfsOf = lfsFilters(
    config.root,
    assets.flatMap((asset) => {
      const media = mediaOf(asset);
      return media !== undefined && within(config.root, media) ? [media] : [];
    }),
  );
  for (const asset of assets) {
    const findingStart = ruleFindings.length;
    // A record that names this machine's account, home or host is flagged for a rewrite.
    if (asset.review && holdsMachineIdentity(asset.review.record, identity))
      problem(asset.reviewPath, "machine_identity");
    if (asset.card && holdsMachineIdentity(asset.card.parsed.data, identity))
      problem(asset.cardPath, "machine_identity");
    if (asset.review) {
      expected.push({
        path: asset.reviewPath,
        kind: "review",
        text: writeReview(asset.review.record),
      });
    }
    if (asset.card) {
      const fields = await expectedFields(asset, config);
      // The credits report is projected from the card as rebuild writes it.
      let cardData = asset.card.parsed.data;
      if (fields) {
        const next = rewriteMachineFields(asset.card.parsed, fields, asset.cardPath);
        cardData = next.data;
        expected.push({ path: asset.cardPath, kind: "card", text: writeCard(next) });
        const differs = machineFieldsOf(asset.card.parsed.data["kind"]).some((key) => {
          return !isDeepStrictEqual(asset.card!.parsed.data[key], next.data[key]);
        });
        if (differs) problem(asset.cardPath, "machine_field_mismatch");
      }
      credits.push(creditsAsset(config.root, asset.dir, asset.id, cardData));
      // A provenance (a file of its own, or a manifest that embeds it) left by an adopt that
      // recorded no version describes bytes no version records.
      const named = (
        (asset.card.parsed.data["sources"] ?? []) as { id: string; resource: string }[]
      ).find((source) => source.id === "provenance");
      if (named !== undefined && asset.review) {
        const path = join(asset.dir, named.resource);
        const json = await readText(path);
        let value: unknown;
        try {
          value = json === undefined ? undefined : JSON.parse(json);
        } catch {
          value = undefined;
        }
        if (describesUnrecordedEdit(value, currentVersion(asset.review.record)?.sha256)) {
          problem(path, "provenance_unrecorded");
        }
        if (holdsMachineIdentity(value, identity)) problem(path, "machine_identity");
        // A source path that climbs out of the target spells the machine's folders.
        if (leavingPaths(value, dirname(path), resolve(targetDir)).length > 0)
          problem(path, "path_leaves_target");
      }
      const resource = String(asset.card.parsed.data["resource"]);
      const media = join(asset.dir, resource);
      let measured: ReturnType<typeof measuredRuleMedia> | undefined;
      if (within(config.root, media)) {
        try {
          const read = await readMedia(media);
          // A pointer is listed whether or not the clone's LFS store still holds its object
          // (eviction keeps it there); the object's bytes, when here, are still measured.
          if (read.kind === "lfs-pointer" || read.kind === "lfs-object")
            pointers.push({ file: rel(config, media), code: "lfs_pointer" });
          if (read.kind !== "lfs-pointer") measured = measuredRuleMedia(read.bytes);
          const filter = lfsOf?.get(media);
          if (filter !== undefined && !lfsAccepted(filter)) problem(media, "media_not_lfs");
        } catch (error) {
          if (error instanceof MediaMissingError) {
            problem(media, "media_missing");
          } else problem(media, "media_invalid");
        }
      }
      ruleFindings.push(
        ...evaluateProjectRules({
          rules: profile.rules,
          asset: asset.id,
          card: asset.card.parsed.data,
          ...(measured && { media: measured }),
        }),
      );
    }
    for (const finding of ruleFindings.slice(findingStart))
      if (finding.status === "failed" && finding.severity === "error")
        problem(asset.cardPath, `project_rule:${finding.rule}`);
  }

  const requirement = facingRequirement(profile);
  if (requirement) {
    const families: { subject: string; action?: string; facing?: string }[] = [];
    const firstCard = new Map<string, string>();
    for (const asset of [...assets].sort((x, y) => (x.id < y.id ? -1 : 1))) {
      const data = asset.card && cardData(asset.card.parsed);
      if (!data || typeof data["animationFamily"] !== "string") continue;
      const subject = typeof data["subject"] === "string" ? data["subject"] : asset.id;
      if (!firstCard.has(subject)) firstCard.set(subject, asset.cardPath);
      families.push({
        subject,
        ...(typeof data["action"] === "string" && { action: data["action"] }),
        ...(typeof data["facing"] === "string" && { facing: data["facing"] }),
      });
    }
    for (const { subject, action, facing } of missingFacings(families, requirement))
      problems.push({
        file: rel(config, firstCard.get(subject)!),
        code: "facing_missing",
        message: `${subject} has no "${action}" facing ${facing}`,
      });
  }

  // Projections: every folder from the root to each card, from the cards found.
  const cards = assets.filter((a) => a.card);
  // A card that does not parse keeps its asset's rows in its folder's index and log as they are,
  // and a review record that does not parse keeps its asset's log lines: rebuilt without them, the
  // projections would say less than the records do. The file is reported by name above.
  const held = (folder: string, which: (a: Asset) => boolean) =>
    new Set(assets.filter((a) => a.dir === folder && which(a)).map((a) => a.id));
  const listed = assets.filter((a) => a.card || a.unreadable === "card");
  // An empty library has no projections to keep: no cards, no index.
  const folderSet = new Set<string>(listed.length > 0 ? [config.root] : []);
  for (const found of listed) {
    for (let folder = found.dir; within(config.root, folder); folder = dirname(folder)) {
      folderSet.add(folder);
      if (folder === config.root) break;
    }
  }
  const folderList = [...folderSet].sort();
  const rootLogText = await readText(join(config.root, "log.md"));
  const bible = bibleLines(rootLogText);
  for (const folder of folderList) {
    const isRoot = folder === config.root;
    const here = cards.filter((c) => c.dir === folder);
    const name = isRoot ? config.game : basename(folder);
    const children = folderList
      .filter((f) => f !== folder && dirname(f) === folder)
      .map((f) => basename(f));
    const indexPath = join(folder, "index.md");
    const keptIndex = indexAssetsFor(
      await readText(indexPath),
      held(folder, (a) => a.unreadable === "card"),
    );
    if (keptIndex === undefined) {
      // The rows of an unreadable card are in an index that does not parse either: rewritten, the
      // index would lose them, so it is left as it is and reported.
      problem(indexPath, "index_invalid");
    } else {
      const index = renderIndex({
        name,
        ...(isRoot && { root: { game: config.game } }),
        folders: children,
        assets: here
          .map((c) => {
            const data = c.card!.parsed.data as { title: string; description?: string };
            return {
              id: c.id,
              title: data.title,
              ...(data.description !== undefined && { description: data.description }),
            };
          })
          .concat(keptIndex),
      });
      expected.push({
        path: indexPath,
        kind: "index",
        text: index,
        normalise: (actual) => {
          const parsed = parseIndex(actual, indexPath);
          checkIndexPaths(parsed, config.root, folder, indexPath);
          if (parsed.root && parsed.root.okfVersion !== "0.2") return "";
          return renderIndex({
            name,
            ...(parsed.root && { root: { game: parsed.root.game } }),
            folders: parsed.folders,
            assets: parsed.assets.map((a) => ({
              id: a.id,
              title: a.title,
              ...(a.description !== undefined && { description: a.description }),
            })),
          });
        },
      });
    }
    const logPath = join(folder, "log.md");
    const keptLog = logLinesFor(
      await readText(logPath),
      held(folder, (a) => a.unreadable !== undefined),
    );
    if (config.log && (here.length > 0 || keptLog.length > 0 || (isRoot && bible.length > 0))) {
      const entries: LogEntry[] = isRoot ? [...bible] : [];
      for (const c of here) {
        if (c.review) {
          entries.push(
            ...logEntriesFromReview(c.review.record, {
              id: c.id,
              title: (c.card!.parsed.data as { title: string }).title,
            }),
          );
        }
      }
      expected.push({
        path: logPath,
        kind: "log",
        text: renderLog(entries, keptLog),
        normalise: (actual) => {
          checkLogPaths(actual, config.root, folder, logPath);
          return normalizeLog(actual);
        },
      });
    }
  }

  const order = { review: 0, card: 1, index: 2, log: 3 } as const;
  expected.sort((a, b) => order[a.kind] - order[b.kind] || compare(a.path, b.path));
  for (const file of expected) {
    const actual = await readText(file.path);
    if (actual === undefined) {
      if (file.kind === "index" || file.kind === "log") problem(file.path, `${file.kind}_missing`);
      writes.push({ path: file.path, text: file.text });
      continue;
    }
    if (actual === file.text) continue;
    writes.push({ path: file.path, text: file.text });
    if (file.kind === "card") {
      // A machine-field mismatch was reported above; otherwise only the layout differs.
      if (!problems.some((p) => p.file === rel(config, file.path)))
        needsRebuild.push(rel(config, file.path));
      continue;
    }
    if (file.kind === "review") {
      needsRebuild.push(rel(config, file.path));
      continue;
    }
    let normalised: string;
    try {
      normalised = file.normalise!(actual);
    } catch {
      problem(file.path, `${file.kind}_invalid`);
      continue;
    }
    if (normalised === file.text) needsRebuild.push(rel(config, file.path));
    else if (![...broken].some((b) => within(dirname(file.path), b))) {
      problem(file.path, `${file.kind}_mismatch`);
    }
  }
  // An asset whose card is missing or does not parse is reported as such, not again as stale.
  const cardless = new Set(assets.filter((a) => !a.card).map((a) => a.id));
  await checkCredits(config, creditsReport(config.game, credits), listed.length > 0, cardless, {
    problems,
    needsRebuild,
    writes,
  });
  return { config, assets, problems, needsRebuild, pointers, writes, ruleFindings };
}

/**
 * Compares the committed credits report with the current one. A missing report is to be written
 * (`needsRebuild`); one that differs only in layout and one
 * whose counts per licence alone differ too.
 * Otherwise each asset whose entry or row differs is a `credits_stale` problem naming it, and a
 * `credits.report.json` that is not a report is `credits_invalid`. Line endings are not compared.
 */
async function checkCredits(
  config: LibraryConfig,
  report: ReturnType<typeof creditsReport>,
  hasCards: boolean,
  broken: Set<string>,
  out: Pick<LibraryState, "problems" | "needsRebuild" | "writes">,
): Promise<void> {
  const jsonPath = join(config.root, CREDITS_JSON);
  const mdPath = join(config.root, CREDITS_MD);
  const committed = { json: await readText(jsonPath), md: await readText(mdPath) };
  if (!hasCards && committed.json === undefined && committed.md === undefined) return;
  const files = [
    { path: jsonPath, text: renderCreditsJson(report), actual: committed.json },
    { path: mdPath, text: renderCreditsMarkdown(report), actual: committed.md },
  ];
  for (const file of files) {
    if (file.actual !== undefined && sameText(file.actual, file.text)) continue;
    out.writes.push({ path: file.path, text: file.text });
    const name = rel(config, file.path);
    if (
      file.actual === undefined ||
      onlyLicenseCountsDiffer(file.actual, report, file.path === jsonPath)
    ) {
      // Missing, or with counts a merge left short.
      out.needsRebuild.push(name);
      continue;
    }
    let stale: string[];
    try {
      stale =
        file.path === jsonPath
          ? staleCreditsAssets(file.actual, report)
          : staleCreditsRows(file.actual, file.text);
    } catch {
      out.problems.push({ file: name, code: "credits_invalid" });
      continue;
    }
    const named = stale.filter((asset) => !broken.has(asset));
    if (named.length === 0 && stale.length > 0) continue;
    stale = named;
    if (
      stale.length === 0 &&
      file.path === jsonPath &&
      isDeepStrictEqual(JSON.parse(file.actual), report)
    ) {
      // The file holds the report in another layout.
      out.needsRebuild.push(name);
      continue;
    }
    if (stale.length === 0) out.problems.push({ file: name, code: "credits_stale" });
    for (const asset of stale)
      out.problems.push({ file: name, code: "credits_stale", reference: asset });
  }
}

/** Rewrites every projection that differs from what the records say; the caller holds the library lock. */
export async function rebuildLibrary(state: LibraryState): Promise<string[]> {
  const written: string[] = [];
  for (const { path, text } of state.writes) {
    await writeAtomic(path, text);
    written.push(rel(state.config, path));
  }
  return written;
}

export interface LibraryStats {
  assets: number;
  byKind: Record<string, number>;
  byState: Record<string, number>;
  changeRequests: { total: number; approvedWithinTwoVersions: number; share: number | null };
}

/** Counts by kind and state, and the share of change requests approved within two new versions. */
export function libraryStats(state: LibraryState): LibraryStats {
  const byKind: Record<string, number> = {};
  const byState: Record<string, number> = {};
  let total = 0;
  let approved = 0;
  let assets = 0;
  for (const asset of state.assets) {
    if (!asset.review) continue;
    const { record } = asset.review;
    const current = currentVersion(record);
    if (!current) continue;
    assets += 1;
    const kind = String(asset.card?.parsed.data["kind"] ?? "unknown");
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    const status: VersionStatus = versionStatus(record, current.sha256);
    byState[status] = (byState[status] ?? 0) + 1;
    for (const annotation of record.annotations) {
      if (annotation.motivation !== "editing") continue;
      const target = annotation.target;
      let position =
        typeof target === "string" ? undefined : versionNumber(record, target["ag:version"] ?? "");
      if (position === undefined) {
        const before = record.versions.filter((v) => v.at <= annotation.created).length;
        position = Math.max(before, 1);
      }
      total += 1;
      const later = record.versions.slice(position, position + 2);
      if (later.some((v) => versionStatus(record, v.sha256) === "approved")) approved += 1;
    }
  }
  return {
    assets,
    byKind: sorted(byKind),
    byState: sorted(byState),
    changeRequests: {
      total,
      approvedWithinTwoVersions: approved,
      share: total === 0 ? null : approved / total,
    },
  };
}

function sorted(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => compare(a, b)));
}

export interface DriftEntry {
  asset: string;
  file: string;
  reason: string;
}

/** An asset made under another bible version than the current one, with its cached judgement. */
export interface OtherVersionEntry {
  asset: string;
  file: string;
  /** The bible version the card names. */
  bible: string;
  /** The card's `lock.sha256`, which the judgement is cached by; null when the card has none. */
  sha256: string | null;
  /** The cached answer: `redo`, `keep`, or `unjudged` while `library judge-stale` has not judged it. */
  judgement: Judgement;
}

export interface LibraryDrift {
  bibleVersion: string | null;
  imported: Pick<DriftEntry, "asset" | "file">[];
  /** Every asset whose card's bible differs from the current version (equality, not order). */
  otherVersion: OtherVersionEntry[];
  /** The assets of `otherVersion` judged to need redoing (cached yes answers). */
  stale: (DriftEntry & { bible: string; probability?: number })[];
  modified: DriftEntry[];
}

/** The version of a JSON or Markdown style bible. */
export function bibleVersionOf(path: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  return bibleVersionOfText(text, path.endsWith(".json"));
}

interface CardData {
  generated?: unknown;
  resource: string;
  bible?: string;
  kind?: unknown;
  subject?: unknown;
  tags?: unknown;
  lock?: { sha256?: string; bible?: string };
}

/**
 * The assets made under another bible version than `bibleVersion` (the card's `bible` differs,
 * compared for equality), each as the staleness judgement needs it; a card with no
 * `lock.sha256` cannot be judged and is left out.
 */
export function staleSubjects(state: LibraryState, bibleVersion: string): StaleSubject[] {
  const out: StaleSubject[] = [];
  for (const asset of state.assets) {
    if (!asset.card) continue;
    const data = asset.card.parsed.data as unknown as CardData;
    const cardBible = data.bible ?? data.lock?.bible;
    const sha256 = data.lock?.sha256;
    if (!madeUnderOtherVersion(cardBible, bibleVersion, data.generated) || sha256 === undefined)
      continue;
    const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
    const kind = text(data.kind);
    const subject = text(data.subject);
    const sources = (asset.card.parsed.data["sources"] ?? []) as { id: string; resource: string }[];
    const provenance = sources.find((s) => s.id === "provenance")?.resource;
    out.push({
      asset: asset.id,
      media: libraryPath(state.config.root, asset.dir, data.resource, asset.cardPath),
      ...(provenance !== undefined && {
        provenance: libraryPath(state.config.root, asset.dir, provenance, asset.cardPath),
      }),
      sha256,
      from: String(cardBible),
      ...(kind && { kind }),
      ...(subject && { subject }),
      tags: Array.isArray(data.tags)
        ? [...new Set(data.tags.filter((t): t is string => typeof t === "string" && t !== ""))]
        : [],
    });
  }
  return out;
}

/**
 * Assets made under another bible version (an exact count), the stale ones among them (the
 * cached answers of `library judge-stale`; no model is called here) and modified ones, computed
 * from each card.
 */
export async function libraryDrift(
  state: LibraryState,
  bibleVersion: string | undefined,
  cache?: StalenessCache,
): Promise<LibraryDrift> {
  const imported: LibraryDrift["imported"] = [];
  const otherVersion: OtherVersionEntry[] = [];
  const stale: LibraryDrift["stale"] = [];
  const modified: DriftEntry[] = [];
  for (const asset of state.assets) {
    if (!asset.card) continue;
    const data = asset.card.parsed.data as unknown as CardData;
    const file = rel(state.config, join(asset.dir, data.resource));
    const cardBible = data.bible ?? data.lock?.bible;
    const lock = data.lock?.sha256;
    if (withoutBible(cardBible, data.generated)) imported.push({ asset: asset.id, file });
    if (
      bibleVersion !== undefined &&
      madeUnderOtherVersion(cardBible, bibleVersion, data.generated)
    ) {
      const from = String(cardBible);
      const judgement =
        cache === undefined ? "unjudged" : judgementOf(cache, lock, from, bibleVersion);
      otherVersion.push({ asset: asset.id, file, bible: from, sha256: lock ?? null, judgement });
      if (judgement === "redo") {
        const probability = cache?.get(lock!, from, bibleVersion)?.probability;
        stale.push({
          asset: asset.id,
          file,
          reason: `made under bible ${from}; judged to need redoing under ${bibleVersion}`,
          bible: from,
          ...(probability !== undefined && { probability }),
        });
      }
    }
    if (lock === undefined) continue;
    try {
      const media = libraryPath(state.config.root, asset.dir, data.resource, asset.cardPath);
      const read = await readMedia(media, { sha256: lock });
      if (read.matches === false) {
        modified.push({
          asset: asset.id,
          file,
          reason:
            read.kind === "lfs-pointer"
              ? `pointer oid ${read.sha256} differs from lock.sha256`
              : `sha256 ${read.sha256} differs from lock.sha256`,
        });
      }
    } catch {
      modified.push({ asset: asset.id, file, reason: "missing" });
    }
  }
  return { bibleVersion: bibleVersion ?? null, imported, otherVersion, stale, modified };
}
