/**
 * Whether a provenance file is the record of the media it is named with (docs/decisions/provenance.md#provenance-is-bound-to-its-media). The file cannot vouch for itself, so the evidence outside it
 * is read first: the sha256 of the record's calls in the media's own mark, the library review record
 * beside the media and the run record beside it. Each that speaks must agree, and one that names
 * this exact record accepts it. The record's own `binding` (the sha256 of the exact bytes it
 * describes and of its canonical content) must hold when present.
 *
 * A record that nothing outside the file names is accepted only when it is bound (and its calls
 * name each model the media's mark or content credentials name), or when it records no call and
 * neither names a model:
 * media made outside Assetgrove, which the record says, and, when the mark's digital source type
 * says a model made it, that no licence grant was checked for it. A record of no call is refused,
 * bound or not, on media whose mark records calls or names a model the record does not account
 * for. An unbound record with calls, such as one 0.1.0 wrote, is refused with the one command that
 * hands its media off again.
 */
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { canCarryCredentials, readCredentials } from "./credentials.ts";
import { InputError } from "./errors.ts";
import { callsSha256, canonicalJson, sha256Hex } from "./library/canonical.ts";
import { parseReview } from "./library/review.ts";
import { readRun } from "./loop.ts";
import type { RunRecord } from "./loop.ts";
import {
  DIGITAL_SOURCE_TYPES,
  parseDigitalSourceType,
  readDigitalSourceType,
  readMarkedCallsSha256,
  readMarkedModels,
} from "./metadata.ts";
import type { DigitalSourceType } from "./metadata.ts";
import { UnsupportedGlbExtension } from "./model3d/glb.ts";
import type { Provenance, ProvenanceBinding } from "./types.ts";

/** A provenance file that is not the record of the media it is named with: exit 2. */
export class ProvenanceError extends InputError {
  readonly code = "provenance_mismatch";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProvenanceError";
  }
}

/**
 * A frame fix retains the transform generator but writes a bound generation record.
 * Even a malformed binding must go through generation checks. Callers validate
 * the raw lists they consume and match the selected output.
 */
export function isRawTransformRecord(
  value: unknown,
): value is Record<string, unknown> & { generator: "transform" } {
  return (
    typeof value === "object" &&
    value !== null &&
    "generator" in value &&
    value.generator === "transform" &&
    !("binding" in value)
  );
}

/** The sha256 of a record's canonical JSON without its `binding`. */
export function recordSha256(record: object): string {
  const { binding: _binding, ...rest } = record as { binding?: unknown };
  void _binding;
  // Through JSON first, so the digest is of what the file holds.
  return sha256Hex(canonicalJson(JSON.parse(JSON.stringify(rest))));
}

/** The binding of a record to the media bytes it describes. */
export function bindingOf(record: Provenance, bytes: Uint8Array): ProvenanceBinding {
  return { mediaSha256: sha256Hex(bytes), recordSha256: recordSha256(record) };
}

/** The record bound to `bytes`, with any earlier binding replaced. */
export function bindProvenance<T extends Provenance>(record: T, bytes: Uint8Array): T {
  const { binding: _stale, ...rest } = record;
  void _stale;
  return { ...rest, binding: bindingOf(rest as T, bytes) } as T;
}

export interface ProvenanceOptions {
  /** Also match the run record's rejected candidates (those that kept a model), not only staged ones. */
  rejected?: boolean;
}

export interface NamedProvenance {
  /** The media as given: its path, bytes and media type. */
  media: { path: string; bytes: Uint8Array; mediaType: string };
  /** The provenance file as given: its path, bytes and parsed value. */
  provenance: { path: string; bytes: Uint8Array | string; value: Provenance };
}

// Defined beside canonicalJson so a hand-off preset reads it without this module's imports.
export { callsSha256 };

function checkMarkedCalls(
  media: NamedProvenance["media"],
  record: Provenance,
  callCount: string,
  refuse: (why: string) => ProvenanceError,
) {
  const markedCalls = markRead(() => readMarkedCallsSha256(media.bytes, media.mediaType));
  if (markedCalls !== undefined && markedCalls !== callsSha256(record)) {
    throw refuse(
      `its ${callCount} are not the calls the media's own mark records (its calls sha256 differs)`,
    );
  }
  return markedCalls;
}

function modelNames(
  media: NamedProvenance["media"],
  credentials?: Awaited<ReturnType<typeof credentialsOf>>,
) {
  const marked = markRead(() => readMarkedModels(media.bytes, media.mediaType));
  return [
    ...new Set(
      [marked ?? "", ...(credentials?.actions ?? []).map((a) => a.softwareAgent ?? "")]
        .flatMap((text) => text.split(";"))
        .map((m) => m.trim())
        .filter((m) => m !== ""),
    ),
  ];
}

/** A supplied GLB has no accompanying record. Its new empty call list must account for the mark. */
export function checkSourceModel(media: NamedProvenance["media"], record: Provenance): Provenance {
  const refuse = (why: string) =>
    new ProvenanceError(
      `refused: stage-source cannot record ${media.path} as a supplied model: ${why}`,
    );
  checkMarkedCalls(media, record, "0 model calls", refuse);
  const names = modelNames(media);
  if (names.length > 0) {
    throw refuse(`its mark names ${names.join(", ")} but the source record has no model calls`);
  }
  return madeOutside(record, media, undefined);
}

/**
 * The record, checked as the record of the media against the evidence outside the file (the
 * media's mark and content credentials, and the library review record and run record beside the
 * media) and against its own binding. Returns the record (for a staged candidate given by its `--json` view, the run
 * record's own copy), with `madeOutsideAssetgrove: true` when it records no call and nothing outside
 * the file records calls or names a model (and `modelMadeOutsideAssetgrove` when the media's mark
 * or credentials say a model made it, derived from the media, not the file). Throws a ProvenanceError naming both files otherwise.
 * The run record's rejected candidates vouch for their model only when `options.rejected` is set
 * (a command that accepts a rejected candidate's model, such as rig); otherwise a rejected
 * candidate's model is an unbound file like any other.
 */
export async function checkProvenance(
  named: NamedProvenance,
  options: ProvenanceOptions = {},
): Promise<Provenance> {
  const { media, provenance } = named;
  const record = provenance.value;
  const refuse = (why: string, next?: string) =>
    new ProvenanceError(
      `refused: ${provenance.path} is not the provenance of ${media.path}: ${why}. ` +
        (next ??
          "Give the media with the provenance file Assetgrove wrote beside it; for a staged " +
            "candidate, its record in the run.json beside it (or the stage --json document's)"),
    );
  const calls = Array.isArray(record.calls) ? record.calls : [];
  const callCount = `${calls.length} model call${calls.length === 1 ? "" : "s"}`;

  // The media's own mark: the calls sha256 a hand-off or fix-frame wrote.
  const markedCalls = checkMarkedCalls(media, record, callCount, refuse);

  // The library review record beside the media, when it lists these bytes with a provenance.
  const library = await libraryListing(media.path, media.bytes, provenance.bytes);
  if (library === "other") {
    throw refuse(
      "the library review record beside the media lists these bytes with another provenance file",
    );
  }
  // The run record beside the media, when it stages these bytes.
  const run = await runListing(media.path, media.bytes, record, options.rejected === true);
  if (run === "other") {
    throw refuse("the run record beside the media stages these bytes with another record");
  }

  const binding = record.binding as Partial<ProvenanceBinding> | undefined;
  if (binding !== undefined) {
    if (
      typeof binding !== "object" ||
      binding === null ||
      typeof binding.mediaSha256 !== "string" ||
      typeof binding.recordSha256 !== "string"
    ) {
      throw refuse("its binding is not a media and a record sha256");
    }
    if (binding.recordSha256 !== recordSha256(record)) {
      throw refuse("the record was changed after it was written (its recordSha256 does not hold)");
    }
    if (binding.mediaSha256 !== sha256Hex(media.bytes)) {
      throw refuse("it records other bytes (its mediaSha256 is not the media's sha256)");
    }
  }
  const own = run === undefined || run === "same" ? record : run.record;

  const credentials = await credentialsOf(media.bytes, media.mediaType);

  // The model names the mark (all a 0.1.0 mark carries) and the content credentials' actions
  // name are each a call's model, or the tool of the sheet an imported strip came from
  // (src/sheet/import.ts).
  const allowed = new Set<unknown>(calls.map((c) => (c as { model?: unknown })?.model));
  const tool = (record.sheet as { tool?: unknown } | undefined)?.tool;
  if (typeof tool === "string") allowed.add(tool);
  const names = modelNames(media, credentials);
  const missing = names.filter((m) => !allowed.has(m));
  const plural = (n: string[]) => (n.length === 1 ? "" : "s");
  // A record of no call whose media's mark names its own sheet tool is a strip Assetgrove imported
  // from a sheet, not media made outside Assetgrove, whichever evidence answers for it.
  const imported = typeof tool === "string" && names.includes(tool);
  const outside = calls.length === 0 && !imported;

  // Evidence outside the file that names this exact record: it answers first. A record of no call
  // it vouches for is media made outside Assetgrove handed off before (unless it is an imported
  // strip), and the statement of that is derived again from the media's own mark, not taken from
  // the file.
  if (markedCalls !== undefined || library === "same" || run !== undefined) {
    return outside ? madeOutside(own, media, credentials) : own;
  }

  // A record of no call on media whose mark or credentials name a model it does not account for, bound or not:
  // a binding is two digests anyone can recompute, so an emptied record re-bound by hand is refused
  // the same way. Unbound, a sheet tool the mark names is no call either (0.1.0 marked imported
  // strips with it). Bound, a mark that names only the sheet tool of an imported strip says which
  // model made it.
  const unnamed = binding === undefined ? names : missing;
  if (calls.length === 0 && unnamed.length > 0) {
    throw refuse(
      `it records no model call, but the media's own mark (or its content credentials) names the model${plural(unnamed)} ${unnamed.join(", ")}`,
      `If Assetgrove made the media, hand it off again so its record is written and bound: ${upToDateCommand(record)}`,
    );
  }
  // No call, and nothing outside the file names a model or records calls: media made outside
  // Assetgrove.
  if (outside && names.length === 0) return madeOutside(own, media, credentials);
  if (binding === undefined) {
    // Unbound, and nothing outside the file vouches for it: a record 0.1.0 wrote, or a staged
    // record moved out of its run. Its contents are not taken as written.
    throw refuse(
      `it records ${callCount} but is not bound to the media, and nothing beside the media (its mark's calls sha256, a library review record or a run record) vouches for it`,
      `Hand the media off again so its record is written and bound: ${upToDateCommand(record)}`,
    );
  }
  if (missing.length > 0) {
    throw refuse(
      `its calls do not name the model${plural(missing)} ${missing.join(", ")} that the media's own mark (or its content credentials) names`,
    );
  }
  return own;
}

/**
 * The record of media made outside Assetgrove, saying so; when the media's mark or content
 * credentials say a model made it (another tool's digital source type), also that no licence grant
 * was checked for it (docs/decisions/provenance.md#media-made-outside-assetgrove-hands-off-with-any-unchecked-licence-stated). Derived from the media each time, not from the file.
 */
function madeOutside(
  record: Provenance,
  media: NamedProvenance["media"],
  credentials: Awaited<ReturnType<typeof credentialsOf>>,
): Provenance {
  const { modelMadeOutsideAssetgrove: _stated, ...rest } = record;
  void _stated;
  const sources = [
    markRead(() => readDigitalSourceType(media.bytes, media.mediaType)),
    ...(credentials?.actions ?? []).map((a) => a.digitalSourceType),
  ];
  const source = sources.find((s): s is string => s !== undefined && MODEL_MADE.has(s));
  return {
    ...rest,
    madeOutsideAssetgrove: true,
    ...(source !== undefined && {
      modelMadeOutsideAssetgrove: {
        digitalSourceType: source,
        licenceGrantChecked: false,
      },
    }),
  };
}

/** The media's content credentials, when its type carries them and they can be read. */
async function credentialsOf(bytes: Uint8Array, mediaType: string) {
  if (!canCarryCredentials(mediaType)) return undefined;
  try {
    return await readCredentials(bytes, mediaType);
  } catch {
    return undefined;
  }
}

/** The digital source types Assetgrove marks on media a model made, in whole or in part. */
const MODEL_MADE = new Set<string>([
  DIGITAL_SOURCE_TYPES.generated,
  DIGITAL_SOURCE_TYPES.composite,
]);

/**
 * The one command that hands the media of an unbound record off again, so its record is written
 * and bound (docs/decisions/provenance.md#provenance-is-bound-to-its-media).
 */
export function upToDateCommand(record: Pick<Provenance, "generator">): string {
  if (record.generator === "sheet-import") {
    return "assetgrove write-families --import <import> --target <target>, from the import that made the strip";
  }
  if (record.generator === "frame-fix") {
    return "assetgrove fix-frame on the strip it fixed, with that strip's own provenance";
  }
  return "assetgrove pick --run <run> --candidate <id> --target <target>, from the run that made it";
}

function markRead(read: () => string | undefined): string | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof UnsupportedGlbExtension) throw error;
    return undefined;
  }
}

/**
 * What the library review records in the media's folder say of these bytes: "same" when a version
 * lists them with this provenance file's sha256, "other" when versions list them only with other
 * provenance, undefined when none lists them with a provenance.
 */
async function libraryListing(
  mediaPath: string,
  mediaBytes: Uint8Array,
  provenanceBytes: Uint8Array | string,
): Promise<"same" | "other" | undefined> {
  const dir = dirname(mediaPath);
  const names = await readdir(dir).catch(() => [] as string[]);
  const media = sha256Hex(mediaBytes);
  const own = sha256Hex(provenanceBytes);
  let listed: "same" | "other" | undefined;
  for (const name of names.filter((n) => n.endsWith(".review.json"))) {
    const source = join(dir, name);
    try {
      const review = parseReview(await readFile(source, "utf8"), source);
      for (const v of review.versions) {
        if (v.sha256 !== media || v.provenanceSha256 === undefined) continue;
        if (v.provenanceSha256 === own) return "same";
        listed = "other";
      }
    } catch {
      // Not a review record this check can read: it says nothing.
    }
  }
  return listed;
}

/**
 * What the run record of the media's folder says of these bytes: "same" when a candidate stages
 * them with exactly this record, the candidate's own record when this is that record's `--json`
 * view (shared text masked as `[sharedText:<n>]`), "other" when candidates stage them only with
 * other records, undefined when none stages them. With `rejected`, the run's rejected candidates
 * that kept a model and its record are matched the same way.
 */
async function runListing(
  mediaPath: string,
  mediaBytes: Uint8Array,
  record: Provenance,
  rejected: boolean,
): Promise<"same" | "other" | { record: Provenance } | undefined> {
  let run: RunRecord;
  try {
    run = await readRun(dirname(mediaPath));
  } catch {
    return undefined;
  }
  const media = sha256Hex(mediaBytes);
  const given = plain(record);
  let listed: "other" | { record: Provenance } | undefined;
  const kept = rejected && Array.isArray(run.rejections) ? run.rejections : [];
  for (const c of [...(Array.isArray(run.candidates) ? run.candidates : []), ...kept]) {
    if (c?.sha256 !== media || c.provenance === undefined) continue;
    const staged = plain(c.provenance);
    if (canonicalJson(staged) === canonicalJson(given)) return "same";
    if (maskedView(given, staged, new Map())) listed = { record: c.provenance };
    else listed ??= "other";
  }
  return listed;
}

/** The record as its file holds it, without its binding. */
function plain(record: Provenance): unknown {
  const { binding: _binding, ...rest } = record;
  void _binding;
  return JSON.parse(JSON.stringify(rest));
}

const SHARED_SLOT = /\[sharedText:(\d+)\]/g;

/**
 * Whether `view` is `actual` with shared text masked (src/request.ts, withSharedText): equal but
 * that a string may hold `[sharedText:<n>]` where `actual` holds a text, the same text for each n.
 */
function maskedView(view: unknown, actual: unknown, slots: Map<string, string>): boolean {
  if (typeof view === "string" && typeof actual === "string") {
    if (view === actual) return true;
    const names: string[] = [];
    const pattern = view
      .split(SHARED_SLOT)
      .map((part, i) => {
        if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        names.push(part);
        return "([\\s\\S]+?)";
      })
      .join("");
    if (names.length === 0) return false;
    const match = new RegExp(`^${pattern}$`).exec(actual);
    if (!match) return false;
    return names.every((n, i) => {
      const text = match[i + 1]!;
      const known = slots.get(n);
      if (known !== undefined) return known === text;
      slots.set(n, text);
      return true;
    });
  }
  if (Array.isArray(view) && Array.isArray(actual)) {
    return view.length === actual.length && view.every((v, i) => maskedView(v, actual[i], slots));
  }
  if (view && actual && typeof view === "object" && typeof actual === "object") {
    if (Array.isArray(view) || Array.isArray(actual)) return false;
    const a = view as Record<string, unknown>;
    const b = actual as Record<string, unknown>;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((k) => Object.hasOwn(b, k) && maskedView(a[k], b[k], slots));
  }
  return view === actual;
}

/**
 * Reads a provenance file named with media and checks it is that media's record
 * (`checkProvenance`, with its `options`). Throws an InputError when it is not JSON.
 *
 * The record returned is whole: it states the media's digital source type (`declaredSourceType`),
 * and a record of no call states what it left unsaid (`withoutCalls`), so the run a command stages
 * from it hands off. A record's `costUsd` is the sum of its calls'
 * costs (src/loop.ts), so that record cost nothing: 0. Any other cost that is not a number is not
 * a record Assetgrove wrote, and is refused.
 */
export async function readNamedProvenance(
  provenancePath: string,
  media: NamedProvenance["media"],
  options: ProvenanceOptions = {},
): Promise<Provenance> {
  let bytes: Buffer;
  let value: unknown;
  try {
    bytes = await readFile(provenancePath);
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new InputError(`the provenance file ${provenancePath} cannot be read as JSON`);
  }
  if (!value || typeof value !== "object" || !Array.isArray((value as Provenance).calls)) {
    throw new InputError(
      `the provenance file ${provenancePath} is not an Assetgrove provenance record`,
    );
  }
  const checked = await checkProvenance(
    {
      media,
      provenance: { path: provenancePath, bytes, value: value as Provenance },
    },
    options,
  );
  const record = checked.calls.length === 0 ? withoutCalls(checked, basename(media.path)) : checked;
  const digitalSourceType = declaredSourceType(record, media);
  const cost: unknown = record.costUsd;
  if (
    cost === null &&
    record.calls.length &&
    record.calls.every((c) => c.costSource === "plan" && c.costUsd === null)
  )
    return { ...record, digitalSourceType };
  if (typeof cost === "number" && Number.isFinite(cost)) return { ...record, digitalSourceType };
  throw new InputError(
    `the provenance file ${provenancePath} is not an Assetgrove provenance record: its costUsd is not a number`,
  );
}

/**
 * The digital source type media named with its record declares: the record's, else the media's
 * own mark. Media neither declares is refused, naming where to state it: hand-off would refuse it
 * (`prepareOne`, src/handoff.ts), and a guess would put on its card a source nobody stated.
 */
export function declaredSourceType(
  record: Pick<Provenance, "digitalSourceType">,
  media: Pick<NamedProvenance["media"], "path" | "bytes" | "mediaType">,
): DigitalSourceType {
  const stated = record.digitalSourceType;
  if (stated !== undefined && stated !== "undeclared") {
    const parsed = parseDigitalSourceType(stated);
    if (parsed) return parsed;
    throw new InputError(
      `unknown digitalSourceType in the provenance record for ${basename(media.path)}`,
    );
  }
  const declared = readDigitalSourceType(media.bytes, media.mediaType);
  if (declared && declared !== "undeclared") return declared;
  throw new InputError(
    `neither the provenance record nor ${basename(media.path)} declares a digital source type; state it in the record, for example "digitalSourceType": "${DIGITAL_SOURCE_TYPES.human}" for media made by hand`,
  );
}

/**
 * A record of no call with what it leaves unsaid stated: one written by hand for a model made
 * outside Assetgrove may be `{ "calls": [] }` alone. No model, prompt or provider made the media,
 * so each is stated as `stage-source` states it of a file the developer already has (src/source/):
 * the route `source:file`, no bible, no cost, and the time it was taken in. What the record does
 * state is kept. Its licence is not stated here: hand-off declares every output under the licence
 * the target takes (`requireLicensable`, src/license.ts), and refuses a third-party `origin` whose
 * terms do not allow it.
 */
function withoutCalls(record: Provenance, file: string): Provenance {
  const at = new Date().toISOString();
  const unsaid = Object.entries({
    generator: "file",
    route: "source:file",
    models: [],
    prompt: `Taken from ${file} as made; no model call.`,
    parameters: {},
    requestIds: [],
    referenceHashes: [],
    bibleVersion: "none",
    providerTerms: [],
    startedAt: at,
    finishedAt: at,
    costUsd: 0,
  }).filter(([key]) => (record as unknown as Record<string, unknown>)[key] == null);
  return { ...record, ...Object.fromEntries(unsaid) };
}
