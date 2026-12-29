import { originOf } from "../origin.ts";
import { storageField, storageFieldSchema } from "../storage.ts";
import type { StorageField } from "../storage.ts";
/**
 * Cards: `<assetId>.md` beside the media, YAML front matter plus a Markdown body. Assetgrove owns
 * the machine fields and rewrites them from the provenance and review records; the person fields,
 * unknown fields, comments and the body are kept. A parsed card holds the front matter as raw
 * top-level entries, so writing it again is byte-identical and a rewrite touches only the entries
 * it replaces.
 */
import { dirname, isAbsolute } from "node:path";
import { canonicalLabels, checkedVocabulary } from "./labels.ts";
import { SUMMARY_BY, summaryDigest } from "./summary.ts";
import { canonicalJson, sha256Hex } from "./canonical.ts";
import { Document, isMap, isSeq, parse as parseYaml, parseDocument, type Node } from "yaml";
import { z } from "zod";
import { splitFrontMatter } from "../bible.ts";
import { InputError } from "../errors.ts";
import { readFormat } from "../formats.ts";
import type { Provenance } from "../types.ts";
import { LIBRARY_FORMATS, currentVersion, versionNumber, versionStatus } from "./review.ts";
import type { ReviewRecord } from "./review.ts";
import { libraryPath } from "./paths.ts";
import { isSummaryEntry, matchingSummaryEntry } from "./summary.ts";
import { frameLayoutOf } from "../frames.ts";
import type { CardSummary, SummaryEntry } from "./summary.ts";
import type { MediaEvidence } from "./media-metadata.ts";

/**
 * The fields Assetgrove writes, in the order a card lists them. `form`, `tempo`, `edit` and `reference` are owned on a
 * `music` card only (`machineFieldsOf`); on any other card they are person fields.
 */
export const MACHINE_FIELDS = [
  "type",
  "format",
  "resource",
  "generated",
  "verified",
  "sources",
  "kind",
  "subject",
  "animationFamily",
  "action",
  "facing",
  "form",
  "tempo",
  "edit",
  "reference",
  "state",
  "version",
  "bible",
  "license",
  "origin",
  "storage",
  "lock",
  "media",
] as const;

/** The fields Assetgrove owns on a `music` card only. */
export const MUSIC_MACHINE_FIELDS: readonly string[] = ["form", "tempo", "edit", "reference"];

/** The fields Assetgrove owns on every card, whatever its kind. */
export const OWNED_FIELDS: readonly string[] = MACHINE_FIELDS.filter(
  (key) => !MUSIC_MACHINE_FIELDS.includes(key),
);

/** The machine fields a card of `kind` holds, in card order. */
export function machineFieldsOf(kind: unknown): readonly string[] {
  return kind === "music" ? MACHINE_FIELDS : OWNED_FIELDS;
}

export interface CardEntry {
  key: string;
  /** The entry's raw lines; every entry but the last ends with the newline. */
  text: string;
}

export interface Card {
  /** Comment and blank lines before the first key. */
  preamble: string;
  entries: CardEntry[];
  body: string;
  /** The parsed front matter. */
  data: Record<string, unknown>;
  newline: string;
  /** The opening `---` line, with its newline. */
  open: string;
  /** The closing `---` line, with the newline before it and any after it. */
  close: string;
}

const hex64 = z.string().regex(/^[0-9a-f]{64}$/, "must be a 64-hex sha256");
const nonEmpty = z.string().min(1);

/** A `music` card's own fields: on any other kind `edit` and `reference` are person fields. */
const musicCardSchema = z.looseObject({
  edit: z.looseObject({ parent: hex64 }).optional(),
  reference: z.looseObject({ sha256: hex64 }).optional(),
});

const cardSchema = z.looseObject({
  type: z.literal("Game Asset"),
  format: z.string(),
  title: z.string(),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  resource: nonEmpty,
  generated: z.looseObject({ by: z.string(), at: z.string() }).optional(),
  verified: z
    .array(z.looseObject({ by: z.string(), at: z.string(), method: z.string().optional() }))
    .optional(),
  sources: z.array(z.looseObject({ id: z.string(), resource: nonEmpty })).optional(),
  kind: z.string().optional(),
  subject: z.string().optional(),
  animationFamily: z.string().optional(),
  action: z.string().optional(),
  facing: z.string().optional(),
  state: z.enum(["approved", "rejected", "changes-requested", "pending"]).optional(),
  version: z.number().int().positive().optional(),
  bible: z.string().optional(),
  license: z.string().optional(),
  storage: storageFieldSchema.optional(),
  lock: z.looseObject({ sha256: hex64, bible: z.string().optional() }).optional(),
  media: z
    .discriminatedUnion("status", [
      z.object({
        format: z.literal("assetgrove-media/1"),
        sha256: hex64,
        status: z.literal("available"),
        mediaType: nonEmpty,
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
      }),
      z.object({
        format: z.literal("assetgrove-media/1"),
        sha256: hex64,
        status: z.literal("unavailable"),
        reason: nonEmpty,
      }),
    ])
    .optional(),
});

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

function splitEntries(
  front: string,
  source: string,
): { preamble: string; entries: CardEntry[]; data: Record<string, unknown> } {
  const doc = parseDocument(front);
  if (doc.errors.length > 0) {
    throw new InputError(`${source}: invalid front matter YAML: ${doc.errors[0]?.message}`);
  }
  if (!isMap(doc.contents)) throw new InputError(`${source}: front matter must be a YAML mapping.`);
  const starts: { key: string; at: number }[] = [];
  for (const pair of doc.contents.items) {
    const key = pair.key as { value?: unknown; range?: [number, number, number] | null };
    if (typeof key.value !== "string" || !key.range) {
      throw new InputError(`${source}: front matter keys must be plain strings.`);
    }
    starts.push({ key: key.value, at: lineStart(front, key.range[0]) });
  }
  const first = starts[0];
  if (!first) throw new InputError(`${source}: front matter has no fields.`);
  const entries = starts.map((start, index) => ({
    key: start.key,
    text: front.slice(start.at, starts[index + 1]?.at ?? front.length),
  }));
  return {
    preamble: front.slice(0, first.at),
    entries,
    data: doc.toJS() as Record<string, unknown>,
  };
}

/** Whether `text` is an asset card: parseable front matter whose `type` is "Game Asset". */
export function isCardText(text: string): boolean {
  try {
    const data: unknown = parseYaml(splitFrontMatter(text).front);
    return (
      typeof data === "object" &&
      data !== null &&
      (data as { type?: unknown }).type === "Game Asset"
    );
  } catch {
    return false;
  }
}

/** Reads a card; refuses (InputError) malformed front matter, a bad field or an unsupported format. */
export function parseCard(text: string, source: string): Card {
  let split: { front: string; prose: string };
  try {
    split = splitFrontMatter(text);
  } catch {
    throw new InputError(`${source}: a card is Markdown with YAML front matter.`);
  }
  const { preamble, entries, data } = splitEntries(split.front, source);
  readFormat("card", data, source, LIBRARY_FORMATS.card);
  const checked = cardSchema.safeParse(data);
  const music = data["kind"] === "music" ? musicCardSchema.safeParse(data) : undefined;
  const issues = [...(checked.error?.issues ?? []), ...(music?.error?.issues ?? [])];
  if (issues.length > 0) {
    const detail = issues
      .map((issue) => `${issue.path.length ? issue.path.join(".") : "(root)"}: ${issue.message}`)
      .join("; ");
    throw new InputError(`${source}: ${detail}`);
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const openEnd = text.indexOf("\n") + 1;
  return {
    preamble,
    entries,
    body: split.prose,
    data,
    newline,
    open: text.slice(0, openEnd),
    close: text.slice(openEnd + split.front.length, text.length - split.prose.length),
  };
}

/** The card's text, its parts verbatim. */
export function writeCard(card: Card): string {
  return `${card.open}${card.preamble}${card.entries.map((e) => e.text).join("")}${card.close}${card.body}`;
}

export interface MachineInput {
  /** The media file name. */
  resource: string;
  provenance: Pick<
    Provenance,
    | "route"
    | "bibleVersion"
    | "license"
    | "finishedAt"
    | "origin"
    | "digitalSourceType"
    | "sourceDeclaration"
  >;
  /** The provenance record's path from the card; left out of `sources` when absent. */
  provenanceResource?: string;
  review: ReviewRecord;
  reviewResource: string;
  bibleResource?: string;
  kind: string;
  subject: string;
  /** The spec's animation family, for a strip of one; the card id is `<assetId>-<family>`. */
  animationFamily?: string;
  /** The family's action and facing, from the spec. */
  action?: string;
  facing?: string;
  /** A `music` spec's form: `track` or `cue`. */
  form?: string;
  /** A `music` spec's requested tempo, in beats per minute. */
  tempo?: number;
  /** A `music` candidate's edit of a parent master: the parent's sha256 and the operation. */
  edit?: Record<string, unknown>;
  /** A `music` candidate's reference master, by sha256. */
  reference?: { sha256: string };
  /** The Assetgrove version, e.g. "0.2.0". */
  assetgrove: string;
  media?: MediaEvidence;
  /**
   * The asset's recorded storage (src/storage.ts): a stricter level than its origin's default is
   * kept, and a restricted asset's files are carried; absent, the default applies.
   */
  storage?: StorageField;
}

function reviewerOf(method: string | undefined): string {
  return method === "self-reported" ? "process:confirmation-file" : "human:developer";
}

/**
 * The card's `verified` entries for the record's current version: Assetgrove's QA at `qaAt`, the
 * pick (a person with its confirmation method, the headless operator, or the person who delegated
 * it), and each approval.
 */
export function verifiedOf(
  review: ReviewRecord,
  qaAt: string,
  source: string,
): Record<string, string>[] {
  const current = currentVersion(review);
  if (!current) throw new InputError(`${source}: no version has been picked.`);
  const verified: Record<string, string>[] = [{ by: "process:assetgrove-qa", at: qaAt }];
  const confirmation = current.confirmation;
  if (confirmation) {
    if (confirmation.method === "headless") {
      if (!confirmation.operator) {
        throw new InputError(`${source}: a headless pick names its operator.`);
      }
      verified.push({ by: `process:headless:${confirmation.operator}`, at: current.at });
    } else if (confirmation.method === "delegated") {
      // An agent confirmed under the person's delegation: never shown as the person's own answer.
      if (!confirmation.delegatedBy) {
        throw new InputError(`${source}: a delegated pick names who delegated it.`);
      }
      verified.push({
        by: `process:delegated:${confirmation.delegatedBy}`,
        at: current.at,
        method: "delegated",
      });
    } else {
      verified.push({
        by: reviewerOf(confirmation.method),
        at: current.at,
        method: confirmation.method,
      });
    }
  }
  for (const annotation of review.annotations) {
    const target = annotation.target;
    const version = typeof target === "string" ? undefined : target["ag:version"];
    if (
      annotation.motivation !== "assessing" ||
      annotation["ag:action"] !== "approve" ||
      version !== current.sha256
    ) {
      continue;
    }
    const method = annotation["ag:confirmation"]?.method;
    verified.push({
      by: reviewerOf(method),
      at: annotation.created,
      ...(method === undefined ? {} : { method }),
    });
  }
  return verified;
}

/** A card records `storage` for a restricted asset only: a card without it is public. */
function storageEntry(field: StorageField): { storage?: StorageField } {
  return field.level === "public" ? {} : { storage: field };
}

function playbackLock(version: Record<string, unknown>) {
  const frames = frameLayoutOf({ frames: version["frameLayout"] });
  return frames ? { frames } : {};
}

/** The machine fields a card carries for these records, in card order. */
export function machineFields(input: MachineInput): Record<string, unknown> {
  const { provenance, review } = input;
  const current = currentVersion(review);
  if (!current) throw new InputError(`${input.reviewResource}: no version has been picked.`);
  const verified = verifiedOf(review, provenance.finishedAt, input.reviewResource);
  const sources = [
    ...(input.provenanceResource === undefined
      ? []
      : [{ id: "provenance", resource: input.provenanceResource }]),
    { id: "review", resource: input.reviewResource },
    ...(input.bibleResource === undefined ? [] : [{ id: "bible", resource: input.bibleResource }]),
  ];
  return {
    type: "Game Asset",
    format: `assetgrove-card/${LIBRARY_FORMATS.card}`,
    resource: input.resource,
    generated: {
      by: `assetgrove/${input.assetgrove} via ${provenance.route}`,
      at: provenance.finishedAt,
    },
    verified,
    sources,
    kind: input.kind,
    subject: input.subject,
    ...(input.animationFamily !== undefined && { animationFamily: input.animationFamily }),
    ...(input.action !== undefined && { action: input.action }),
    ...(input.facing !== undefined && { facing: input.facing }),
    ...(input.form !== undefined && { form: input.form }),
    ...(input.tempo !== undefined && { tempo: input.tempo }),
    ...(input.edit !== undefined && { edit: input.edit }),
    ...(input.reference !== undefined && { reference: input.reference }),
    state: versionStatus(review, current.sha256),
    version: versionNumber(review, current.sha256),
    bible: provenance.bibleVersion,
    license: provenance.license,
    origin: originOf(provenance),
    ...storageEntry(
      storageField(originOf(provenance), input.storage, () => [
        { path: input.resource, sha256: current.sha256 },
      ]),
    ),
    lock: { sha256: current.sha256, bible: provenance.bibleVersion, ...playbackLock(current) },
    ...(input.media !== undefined && { media: input.media }),
  };
}

function flowMaps(node: unknown): void {
  if (isMap(node)) {
    node.flow = true;
    for (const pair of node.items) flowMaps(pair.value);
  } else if (isSeq(node)) {
    for (const item of node.items) flowMaps(item);
  }
}

function renderEntry(key: string, value: unknown, newline: string): string {
  // YAML has no way to write a field without a value: it would leave `{}` in the front matter.
  if (value === undefined) throw new InputError(`the card's ${key} field has no value`);
  const doc = new Document({ [key]: value });
  const top = doc.contents as Node & { items: { value: unknown }[] };
  for (const pair of top.items) flowMaps(pair.value);
  return doc.toString({ lineWidth: 0 }).replace(/\n/g, newline);
}

function fromEntries(card: Card, entries: CardEntry[], source: string): Card {
  const last = entries.length - 1;
  const normal = entries.map((entry, index) => ({
    key: entry.key,
    text: index === last ? entry.text.replace(/\r?\n$/, "") : entry.text,
  }));
  return parseCard(writeCard({ ...card, entries: normal }), source);
}

/**
 * The card with its machine fields rewritten from `fields`; everything else is kept byte for byte.
 * A model-written summary's `verified` entry has no record besides the card: when `fields`
 * rewrites `verified` with no summary entry of its own, the card's entry is kept while it still
 * matches the card's description and tags, and dropped once a person changed them.
 */
export function rewriteMachineFields(
  card: Card,
  fields: Record<string, unknown>,
  source: string,
): Card {
  const verified = fields["verified"];
  if (Array.isArray(verified)) {
    const kept = matchingSummaryEntry(card.data);
    const suggestions = matchingSuggestedFields(card).filter(
      (entry) => !verified.some((v) => canonicalJson(v) === canonicalJson(entry)),
    );
    return rewrite(
      card,
      {
        ...fields,
        verified: [
          ...verified,
          ...(kept && !verified.some(isSummaryEntry) ? [kept] : []),
          ...suggestions,
        ],
      },
      source,
    );
  }
  return rewrite(card, fields, source);
}

function rewrite(card: Card, fields: Record<string, unknown>, source: string): Card {
  const withNewline = card.entries.map((entry, index) => ({
    key: entry.key,
    text: index === card.entries.length - 1 ? entry.text + card.newline : entry.text,
  }));
  const owned = machineFieldsOf("kind" in fields ? fields["kind"] : card.data["kind"]);
  const entries: CardEntry[] = [];
  for (const entry of withNewline) {
    if (!owned.includes(entry.key)) entries.push(entry);
    else if (entry.key in fields) {
      const text = renderEntry(entry.key, fields[entry.key], card.newline);
      entries.push(text === entry.text ? entry : { key: entry.key, text });
    }
  }
  const present = new Set(entries.map((entry) => entry.key));
  for (const key of owned) {
    if (key in fields && !present.has(key)) {
      entries.push({ key, text: renderEntry(key, fields[key], card.newline) });
    }
  }
  return fromEntries(card, entries, source);
}

export interface Person {
  title: string;
  description?: string;
  tags?: string[];
  body?: string;
}

/** A card for the first pick: the machine fields with the person's fields after `format`. */
export function newCard(person: Person, fields: Record<string, unknown>): Card {
  const newline = "\n";
  const values: Record<string, unknown> = {};
  for (const key of machineFieldsOf(fields["kind"])) {
    if (key in fields) values[key] = fields[key];
    if (key === "format") {
      values["title"] = person.title;
      if (person.description !== undefined) values["description"] = person.description;
    }
    if (key === "resource" && person.tags !== undefined) values["tags"] = person.tags;
  }
  const entries = Object.entries(values).map(([key, value]) => ({
    key,
    text: renderEntry(key, value, newline),
  }));
  const card: Card = {
    preamble: "",
    entries: [],
    body: person.body ?? "",
    data: {},
    newline,
    open: "---\n",
    close: "\n---\n",
  };
  return fromEntries(card, entries, "new card");
}

/** The current record or containing manifest, relative to the card. */
export function provenanceResource(card: Card): string | undefined {
  const sources = card.data["sources"] as { id: string; resource: string }[] | undefined;
  return sources?.find((source) => source.id === "provenance")?.resource;
}

/** The paths a card names that are read: its resource and each source but the bible. */
export function cardPaths(card: Card): string[] {
  const data = card.data as { resource: string; sources?: { id: string; resource: string }[] };
  return [
    data.resource,
    ...(data.sources ?? []).filter((s) => s.id !== "bible").map((s) => s.resource),
  ];
}

/** Refuses (InputError) any path the card names that leaves the library root. */
export function checkCardPaths(
  card: Card,
  libraryRoot: string,
  cardDir: string,
  source: string,
): void {
  for (const path of cardPaths(card)) libraryPath(libraryRoot, cardDir, path, source);
}

/**
 * The card with the machine fields its review record decides (`verified`, `state`, `version` and
 * `lock`) rewritten from `review`; the other machine fields keep their values. `qaAt` is the time of
 * Assetgrove's QA, by default the one the card already records.
 */
export function refreshFromReview(
  card: Card,
  review: ReviewRecord,
  source: string,
  options: { qaAt?: string } = {},
): Card {
  const current = currentVersion(review);
  if (!current) throw new InputError(`${source}: the review record holds no version.`);
  const data = card.data as {
    verified?: { by: string; at: string }[];
    generated?: { at?: string };
    bible?: string;
    lock?: { bible?: string };
  };
  const qaAt =
    options.qaAt ??
    data.verified?.find((v) => v.by === "process:assetgrove-qa")?.at ??
    data.generated?.at ??
    current.at;
  const fields: Record<string, unknown> = {};
  for (const key of machineFieldsOf(card.data["kind"]))
    if (key in card.data) fields[key] = card.data[key];
  const bible = data.lock?.bible ?? data.bible;
  fields["verified"] = verifiedOf(review, qaAt, source);
  fields["state"] = versionStatus(review, current.sha256);
  fields["version"] = versionNumber(review, current.sha256);
  fields["lock"] = {
    sha256: current.sha256,
    ...(bible !== undefined && { bible }),
    ...playbackLock(current),
  };
  const media = fields["media"] as MediaEvidence | undefined;
  if (media && media.sha256 !== current.sha256) {
    fields["media"] = {
      format: "assetgrove-media/1",
      sha256: current.sha256,
      status: "unavailable",
      reason: "version_changed",
    };
  }
  return rewriteMachineFields(card, fields, source);
}

/** A card edit naming a field Assetgrove owns: exit 2 `card_field_owned`. */
export class CardFieldOwnedError extends InputError {
  readonly code = "card_field_owned";
  constructor(field: string, owned: readonly string[] = OWNED_FIELDS) {
    super(
      `"${field}" is a machine field Assetgrove rebuilds from the records (${owned.join(", ")}); a card edit changes person fields only`,
    );
    this.name = "CardFieldOwnedError";
  }
}

/**
 * The card with person fields set and, when given, its body replaced. An existing entry is
 * replaced in place; a new `description` goes after `title`, other new fields at the end. Naming a
 * machine field throws `CardFieldOwnedError` (exit 2 `card_field_owned`).
 */
export function setPersonFields(
  card: Card,
  values: Record<string, unknown>,
  body: string | undefined,
  source: string,
): Card {
  const owned = machineFieldsOf(card.data["kind"]);
  for (const key of Object.keys(values))
    if (owned.includes(key)) throw new CardFieldOwnedError(key, owned);
  const entries = card.entries.map((entry, index) => ({
    key: entry.key,
    text: index === card.entries.length - 1 ? entry.text + card.newline : entry.text,
  }));
  for (const [key, value] of Object.entries(values)) {
    const text = renderEntry(key, value, card.newline);
    const at = entries.findIndex((entry) => entry.key === key);
    if (at >= 0) {
      entries[at] = { key, text };
      continue;
    }
    const after = key === "description" ? entries.findIndex((e) => e.key === "title") : -1;
    entries.splice(after >= 0 ? after + 1 : entries.length, 0, { key, text });
  }
  const next =
    body === undefined ? card : { ...card, body: body.endsWith("\n") ? body : `${body}\n` };
  return fromEntries(next, entries, source);
}

/** The machine fields a card holds now, with `verified` replaced. */
function withVerified(card: Card, verified: unknown[], source: string): Card {
  const fields: Record<string, unknown> = {};
  for (const key of machineFieldsOf(card.data["kind"]))
    if (key in card.data) fields[key] = card.data[key];
  fields["verified"] = verified;
  return rewrite(card, fields, source);
}

function verifiedOfCard(card: Card): unknown[] {
  const verified = card.data["verified"];
  return Array.isArray(verified) ? (verified as unknown[]) : [];
}

/**
 * The card with a model-written summary: its `description` and `tags` set and `entry` in
 * `verified` in place of any earlier summary entry. The caller checks first that the card's text
 * is not a person's (`summaryState`).
 */
export function applySummary(
  card: Card,
  summary: CardSummary,
  entry: SummaryEntry,
  source: string,
): Card {
  const values: Record<string, unknown> = { description: summary.description };
  const vocabulary = isAbsolute(source) ? checkedVocabulary(dirname(source)) : undefined;
  values["tags"] = canonicalLabels(summary.tags, vocabulary, "omit");
  entry = { ...entry, summary: summaryDigest(summary.description, values["tags"]) };
  const text = setPersonFields(card, values, undefined, source);
  const verified = verifiedOfCard(text).filter((v) => !isSummaryEntry(v));
  return withVerified(text, [...verified, entry], source);
}

/** The card without its summary entry: a person changed its description or tags. */
export function dropSummary(card: Card, source: string): Card {
  const verified = verifiedOfCard(card);
  if (!verified.some(isSummaryEntry)) return card;
  return withVerified(
    card,
    verified.filter((v) => !isSummaryEntry(v)),
    source,
  );
}

export const SUGGESTION_BY = "process:assetgrove-suggestion:";

export interface SuggestedFieldEntry {
  by: string;
  at: string;
  field: "description" | "tags";
  value: string;
  sourceVersion: string;
  proposal?: string;
}

export function matchingSuggestedFields(card: Card): SuggestedFieldEntry[] {
  return verifiedOfCard(card).filter((entry): entry is SuggestedFieldEntry => {
    if (typeof entry !== "object" || entry === null) return false;
    const value = entry as Partial<SuggestedFieldEntry>;
    return (
      typeof value.by === "string" &&
      value.by.startsWith(SUGGESTION_BY) &&
      (value.field === "description" || value.field === "tags") &&
      value.value === sha256Hex(canonicalJson(card.data[value.field]))
    );
  });
}

export function dropSuggestedFields(card: Card, fields: string[], source: string): Card {
  const verified = verifiedOfCard(card).filter((entry) => {
    const value = entry as Partial<SuggestedFieldEntry> | null;
    return !(
      typeof value?.by === "string" &&
      value.by.startsWith(SUGGESTION_BY) &&
      value.field !== undefined &&
      fields.includes(value.field)
    );
  });
  return withVerified(card, verified, source);
}

export function applySuggestedFields(
  card: Card,
  values: Record<string, unknown>,
  entries: SuggestedFieldEntry[],
  source: string,
): Card {
  const clean = dropSuggestedFields(dropSummary(card, source), Object.keys(values), source);
  const next = setPersonFields(clean, values, undefined, source);
  return withVerified(
    next,
    [...verifiedOfCard(next), ...summaryFieldsKept(card, values), ...entries],
    source,
  );
}

/**
 * A summary entry attributes both `description` and `tags`; accepting a suggestion drops it. Each
 * field that acceptance leaves alone keeps the summary's attribution as a per-field entry.
 */
function summaryFieldsKept(card: Card, values: Record<string, unknown>): SuggestedFieldEntry[] {
  const summary = matchingSummaryEntry(card.data);
  if (!summary) return [];
  return (["description", "tags"] as const)
    .filter((field) => !(field in values))
    .map((field) => ({
      by: `${SUGGESTION_BY}${summary.by.slice(SUMMARY_BY.length)}`,
      at: summary.at,
      field,
      value: sha256Hex(canonicalJson(card.data[field])),
      sourceVersion: String((card.data["lock"] as { sha256?: string } | undefined)?.sha256 ?? ""),
    }));
}
