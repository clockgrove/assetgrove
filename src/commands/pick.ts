import { useLimitLines } from "../use-limits.ts";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { digestOf, gateOf, requireConfirmation } from "../confirm/index.ts";
import type { KindRequest } from "../confirm/index.ts";
import { exactMatches } from "../library/exact.ts";
import type { ExactMatch } from "../library/exact.ts";
import { InputError } from "../errors.ts";
import { shownTerms, shownTermsText, termsLines } from "../origin.ts";
import { pick, plannedLicense, plannedMedia, preflightPick } from "../handoff.ts";
import {
  type CurrentProfile,
  ProfileChangedError,
  pickProfile,
  readCurrentProfile,
} from "../handoff/current-profile.ts";
import type { AudioLoudness } from "../audio/profile.ts";
import type { PickResult, UnderLock } from "../handoff.ts";
import type { ConfirmationRecord, SceneFault } from "../types.ts";
import { replacementUsage } from "../handoff/usage.ts";
import type { PresetUsage } from "../handoff/usage.ts";
import type { PresetRegistry, UsageReference } from "../handoff/presets/index.ts";
import {
  AssetIdError,
  changeVersionChanged,
  currentVersion,
  workingMedia,
} from "../library/write.ts";
import type { RecordHead } from "../library/review.ts";
import { notFinalLine } from "../confirm/prompt.ts";
import type { PickFinal } from "../confirm/prompt.ts";
import { readRun } from "../loop.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import type { ExtensionRegistry } from "../extensions/registry.ts";
import { loadVocabulary, tileKinds } from "../library/labels.ts";
import { isPuppetRun, puppetPick } from "../puppet/store.ts";
import { isTurnaroundRun, pickTurnaround, readTurnaround } from "../turnaround.ts";
import {
  skippedPreviews,
  stagedPreviews,
  turnaroundPreviews,
  verifiedCandidates,
} from "../previews.ts";
import { approvedLine, pickApproval } from "./review.ts";
import { errorOutcome } from "./runner.ts";
import type { Outcome, RunContext } from "./types.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";

/** The loaded presets and settings for hand-off checks and the replacement usage scan. */
export interface UsageInput extends Pick<RunContext["settings"], "contentCredentials" | "audio"> {
  registry?: PresetRegistry;
  prompt?: RunContext["prompt"];
  stateDir: string;
  configDir: string;
}

interface PickArgs {
  acceptFault?: string[];
  run: string;
  candidate?: string;
  target?: string;
  /** The target's current profile; `<target>/.assetgrove/profile.json` when absent and present. */
  profile?: string;
  duplicate?: "existing-version" | "keep-separate" | "exit";
  existingVersion?: string;
  /** A JSON file of labels a person confirms for the named candidate (a generated tile sheet's). */
  labels?: string;
}

/** The labels file a pick names, read as JSON. */
/** The labels a pick confirms, in plain words for its form: each field and its value. */
function labelsText(labels: unknown): string {
  const text = (value: unknown): string =>
    value === null || typeof value !== "object"
      ? String(value)
      : Array.isArray(value)
        ? value.map(text).join(", ")
        : Object.entries(value as Record<string, unknown>)
            .map(([k, v]) => `${k} ${text(v)}`)
            .join(", ");
  return text(labels);
}

async function readLabels(path: string): Promise<{ file: string; labels: unknown }> {
  const file = resolve(path);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    throw new InputError(
      `--labels ${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return { file, labels: JSON.parse(text) as unknown };
  } catch {
    throw new InputError(`--labels ${path} is not JSON`);
  }
}

const finalFacts = (final: PickFinal) => [notFinalLine(final)].filter((l) => l !== undefined);

/** The review-record head a pick request bound (`head`); null when the asset had no record. */
export function confirmedHead(body: Record<string, unknown>): RecordHead | null {
  return (body["head"] as RecordHead | null | undefined) ?? null;
}

/**
 * The pick request (design section 7): its digest covers the run, its candidates' hashes, the
 * target and the named candidate (null when the person chooses), and it shows the run, its contact
 * sheet and the digest. A pick into an asset that already has a version names that version's
 * sha256 in the body, so in the digest (design section 3.2), and warns when the working file
 * differs from the card's `lock.sha256`, since replacing it discards an outside change. It also
 * lists each preset's known usage of the replaced asset (`details.usage`), outside the digest.
 * When the target's current profile differs from the run's snapshot only in hand-off fields, the
 * request uses it and its path and hash enter the digest; any other difference throws a
 * ProfileChangedError (exit 2 `plan_changed`). `loudness` is the developer settings'
 * `audio.loudness`, merged into the current profile only where the run's snapshot carries it.
 * A candidate from third-party media shows its origin's terms, and the digest covers them, so the
 * person who confirms the pick confirms the terms.
 */
export async function pickRequest(
  args: PickArgs,
  usageInput?: UsageInput,
  loudness?: AudioLoudness,
): Promise<KindRequest> {
  const { request, preflight } = await planPick(args, usageInput, loudness);
  usageInput?.prompt?.checkDigest?.(request);
  await preflight?.();
  return request;
}

/** An edit between the digest recheck and taking the write lock needs fresh consent too. */
export function pickGuard(request: KindRequest, approval?: UnderLock): UnderLock {
  return {
    ...approval,
    async before(plan) {
      const current = await workingMedia(request.body["target"] as string, plan.mediaPath);
      const expected = request.body["working"];
      // A retry can find its own identical media before a card was written.
      const completing =
        expected === undefined && current !== undefined && current.sha256 === plan.expects.sha256;
      if (
        !completing &&
        digestOf({ working: current ?? null }) !== digestOf({ working: expected ?? null })
      )
        throw new AssetIdError(
          "version_changed",
          `the working media at ${plan.mediaPath} changed since confirmation; pick again`,
        );
      await approval?.before?.(plan);
    },
  };
}

export function acceptedFaults(pick: KindRequest) {
  return (pick.body["acceptedFaults"] ?? []) as SceneFault[];
}

/** A batch must compare its whole sealed digest before checking any entry's staged bytes. */
export async function planPick(
  args: PickArgs,
  usageInput?: UsageInput,
  loudness?: AudioLoudness,
  batchFaults?: readonly string[],
): Promise<{
  request: KindRequest;
  currentProfile?: CurrentProfile;
  preflight?: () => Promise<string[]>;
}> {
  if (
    args.duplicate !== undefined &&
    !["existing-version", "keep-separate", "exit"].includes(args.duplicate)
  )
    throw new InputError("--duplicate must be existing-version, keep-separate or exit");
  const runDir = resolve(args.run);
  if (isPuppetRun(runDir)) {
    if (args.labels || args.profile || args.duplicate || args.existingVersion)
      throw new InputError("A puppet pick takes only run, target, candidate and fault names");
    return { request: (await puppetPick(args)).request };
  }
  if (args.acceptFault && args.duplicate !== "keep-separate")
    throw new InputError(
      "--accept-fault requires a puppet run, a scene batch or a separate duplicate scene",
    );
  if (isTurnaroundRun(runDir)) return { request: await turnaroundPickRequest(args, runDir) };
  if (args.labels !== undefined && args.candidate === undefined)
    throw new InputError("--labels confirms one candidate's labels: name it with --candidate");
  const labels = args.labels === undefined ? undefined : await readLabels(args.labels);
  if (args.target === undefined)
    throw new InputError("--target is required: the directory to write into");
  const target = args.target;
  const run = await readRun(runDir);
  const ids = run.candidates.map((c) => c.id);
  if (args.candidate !== undefined && !ids.includes(args.candidate))
    throw new InputError(
      `"${args.candidate}" is not a QA-passing candidate of run ${run.runId} (passing: ${ids.join(", ") || "none"})`,
    );
  const currentProfile = await readCurrentProfile(args.profile, resolve(target), loudness);
  const chosen = pickProfile(run.profile, currentProfile, run.runId);
  const profile = chosen.profile;
  const current = await currentVersion(profile, run.spec, resolve(target));
  const change = run.changeRequest;
  // Re-running an interrupted pick completes it: when the current version is this run's own
  // candidate (the one named, or any when none is), the pick already appended it.
  const picked =
    current.run === run.runId &&
    (args.candidate === undefined || current.candidate === args.candidate);
  if (change !== undefined && current.sha256 !== change.version && !picked) {
    throw changeVersionChanged(
      current.assetId,
      current.version ?? 0,
      current.sha256,
      change.version,
    );
  }
  const candidates = run.candidates.filter(
    (c) => args.candidate === undefined || c.id === args.candidate,
  );
  // On MCP re-entry the sealed digest must be checked before refusing a changed file.
  // Only verified bytes are shown or compared. The write checks the chosen bytes again.
  const verified = await verifiedCandidates(runDir, candidates);
  // A form holds no image, audio or model. It names the run's previews.
  const previews = stagedPreviews(runDir, run.spec.assetId, candidates, verified, run.kind);
  const previewsSkipped = skippedPreviews(candidates, verified);
  const hashes = candidates.filter((c) => verified.has(c.id)).map((c) => c.sha256);
  const matches = (await exactMatches(profile, resolve(target), hashes)).filter(
    (m) => m.assetId !== current.assetId || m.sha256 !== current.sha256,
  );
  const duplicates = candidates.flatMap((c) =>
    !verified.has(c.id) || (current.run === run.runId && current.candidate === c.id)
      ? []
      : matches
          .filter((m) => m.sha256 === c.sha256 || m.contentSha256 === c.sha256)
          .map((m) => ({ candidate: c.id, ...m })),
  );
  if (args.existingVersion !== undefined && args.duplicate !== "existing-version")
    throw new InputError("--existing-version requires --duplicate existing-version");
  if (
    args.duplicate !== undefined &&
    duplicates.length === 0 &&
    !(picked && args.candidate !== undefined && args.duplicate !== "existing-version")
  )
    throw new InputError("this candidate has no exact duplicate decision to make");
  if (args.duplicate !== undefined && args.candidate === undefined)
    throw new InputError("name --candidate when selecting a duplicate outcome");
  const olderOwnVersion = duplicates.find((m) => m.assetId === current.assetId);
  if (args.duplicate === "keep-separate" && olderOwnVersion !== undefined)
    throw new AssetIdError(
      "version_exists",
      `these bytes are already version ${olderOwnVersion.version} of asset "${current.assetId}"; select existing-version or exit instead`,
    );
  const selected =
    args.duplicate === "existing-version"
      ? duplicates.find((m) => `${m.assetId}@${m.version}` === args.existingVersion)
      : undefined;
  if (args.duplicate === "existing-version" && selected === undefined)
    throw new InputError("choose a reported match with --existing-version <assetId>@<version>");
  // A single pick can report matches, exit or return a reference without taking the scene.
  const writes =
    selected === undefined &&
    args.duplicate !== "exit" &&
    (duplicates.length === 0 || args.duplicate === "keep-separate");
  const faults =
    writes || batchFaults !== undefined ? candidates.flatMap((c) => c.sceneFaults ?? []) : [];
  const kinds = new Set<string>(faults.map((f) => f.name));
  for (const name of args.acceptFault ?? [])
    if (!kinds.has(name)) throw new InputError("Unknown scene fault: " + name);
  const missing = [...kinds].filter(
    (name) => !(batchFaults ?? args.acceptFault ?? []).includes(name),
  );
  if (missing.length)
    throw new InputError(
      (args.duplicate === "keep-separate"
        ? "Review the scene and repeat --duplicate keep-separate with "
        : "Review the scene and use pick --batch with ") +
        missing.map((name) => "--accept-fault " + name).join(" "),
    );
  const limits = useLimitLines(candidates.flatMap((c) => c.provenance?.calls ?? []));
  const terms = run.candidates
    .filter((c) => args.candidate === undefined || c.id === args.candidate)
    .flatMap((c) => {
      const shown = shownTerms(c.provenance?.origin);
      return shown === undefined ? [] : [{ candidate: c.id, ...shown }];
    });
  // The file this pick replaces is the one at its destination, which may have no card yet. The write
  // compares the same path.
  const licenses =
    selected === undefined && profile.license !== run.profile.license
      ? candidates.map((c) => ({ candidate: c.id, license: plannedLicense(profile, c) }))
      : [];
  const destinations = new Set(
    candidates.map((c) => plannedMedia(profile, run, c, resolve(target))),
  );
  const [destination] = destinations;
  const working =
    selected !== undefined
      ? undefined
      : destinations.size === 1 && destination !== undefined
        ? await workingMedia(resolve(target), destination)
        : current.working;
  const body = {
    command: "pick",
    ...(faults.length && { acceptedFaults: faults }),
    ...(args.acceptFault && { acceptFault: [...kinds] }),
    run: runDir,
    runId: run.runId,
    inputs: { candidates: digestOf(run.candidates.map((c) => ({ id: c.id, sha256: c.sha256 }))) },
    target: resolve(target),
    candidate: args.candidate ?? null,
    // The labels as the person confirms them, so changed labels are a new request.
    ...(labels !== undefined && { labels }),
    ...(licenses.length > 0 && { licenses }),
    ...(terms.length > 0 && { terms }),
    ...(limits.length && { useLimits: limits }),
    ...(duplicates.length > 0 && { duplicates, duplicate: args.duplicate ?? null }),
    ...(selected !== undefined && { existingVersion: args.existingVersion }),
    ...(current.sha256 !== undefined && { replaces: current.sha256 }),
    ...(working !== undefined && { working }),
    // The record's head, so a review action after the confirmation is a new request.
    ...(selected === undefined && { head: current.head ?? null }),
    // The profile named or used, so confirm rebuilds the same request from the body.
    ...(currentProfile !== undefined &&
      (chosen.record !== undefined || args.profile !== undefined) && {
        profile: { path: currentProfile.path, sha256: currentProfile.sha256 },
      }),
  };
  const id = digestOf(body);
  const usage =
    current.sha256 !== undefined &&
    current.media !== undefined &&
    usageInput?.registry !== undefined
      ? await replacementUsage({
          profile,
          assetId: current.assetId,
          media: current.media,
          targetDir: resolve(target),
          registry: usageInput.registry,
          stateDir: usageInput.stateDir,
          configDir: usageInput.configDir,
        })
      : [];
  const replacing =
    current.sha256 === undefined
      ? ""
      : `, replacing version ${current.version} of ${current.assetId} (sha256 ${current.sha256})` +
        usage.map(usageSummary).join("");
  const outsideChange = current.outsideChange
    ? `the working file of ${current.assetId} differs from its card's lock.sha256: replacing it discards an outside change`
    : undefined;
  // Media another tool marked as model-made, brought in with a record of no calls: the person sees
  // that no licence grant was checked for it before confirming (docs/decisions/provenance.md#media-made-outside-assetgrove-hands-off-with-any-unchecked-licence-stated).
  const unchecked = run.candidates
    .filter((c) => args.candidate === undefined || c.id === args.candidate)
    .filter((c) => c.provenance?.modelMadeOutsideAssetgrove !== undefined)
    .map((c) => c.id);
  const licence =
    unchecked.length === 0
      ? undefined
      : `${args.candidate === undefined ? `candidate${unchecked.length === 1 ? "" : "s"} ${unchecked.join(", ")}: ` : ""}` +
        "the media is marked as model-made by another tool, and Assetgrove checked no licence grant for it";
  const uncommittedMedia = working?.uncommitted ? working.path : undefined;
  const loss =
    uncommittedMedia === undefined
      ? undefined
      : `Replacing ${uncommittedMedia} discards its current bytes. No Git commit was found containing them`;
  const warning =
    [outsideChange, loss, licence].filter((w) => w !== undefined).join(". Warning: ") || undefined;
  const final: PickFinal = selected === undefined ? "offered" : "existing-version";
  const request: KindRequest = {
    kind: "pick",
    id,
    final,
    question:
      selected !== undefined
        ? `Use ${selected.assetId} version ${selected.version} for candidate ${args.candidate}, writing nothing?`
        : args.candidate === undefined
          ? `Pick a candidate for ${current.assetId}?`
          : `Pick candidate ${args.candidate} as ${current.assetId}?`,
    // What tells the choices apart never folds on a form: the choices, what the pick replaces and
    // the labels it confirms.
    facts: [
      ...(kinds.size ? ["Accept faults: " + [...kinds].join(", ")] : []),
      `Choices: ${[...(args.candidate !== undefined ? [args.candidate] : ids), "none"].join(", ")}`,
      ...(selected !== undefined
        ? [`Leaves the library unchanged: ${current.assetId} is not replaced`]
        : [
            ...(current.sha256 !== undefined
              ? [`Replaces ${current.assetId} version ${current.version}`]
              : []),
            ...(args.duplicate === "keep-separate"
              ? [`Keeps candidate ${args.candidate} as a separate copy of the same file`]
              : []),
          ]),
      ...licenses.map((l) => `Output license for ${l.candidate}: ${l.license}`),
      ...(loss !== undefined ? [loss] : []),
      ...(outsideChange !== undefined && selected === undefined
        ? [`Discards a change made outside Assetgrove to the working file of ${current.assetId}`]
        : []),
      ...(labels !== undefined ? [`Labels: ${labelsText(labels.labels)}`] : []),
      ...finalFacts(final),
    ],
    terms: [...termsLines(terms.map((t) => ({ candidate: t.candidate, shown: t }))), ...limits],
    points: [
      ...(unchecked.length > 0
        ? ["The media is marked as model-made by another tool; no licence grant was checked"]
        : []),
      ...duplicates.map(
        (m) => `Candidate ${m.candidate} is the same file as ${m.assetId} version ${m.version}`,
      ),
    ],
    summary:
      // The target is a detail line of its own: the first line stays short.
      (args.candidate === undefined
        ? `pick a candidate of run ${run.runId}`
        : `pick candidate ${args.candidate} of run ${run.runId}`) +
      replacing +
      (labels === undefined ? "" : `, with the labels in ${labels.file}`) +
      (duplicates.length === 0
        ? ""
        : `; exact matches: ${duplicates.map((m) => `${m.candidate}: ${m.assetId} version ${m.version}`).join(", ")}; outcome ${args.duplicate ?? "decision-required"}`) +
      licenses.map((l) => `; output license for ${l.candidate}: ${l.license}`).join("") +
      terms.map((t) => `; candidate ${t.candidate}: ${shownTermsText(t)}`).join("") +
      (warning === undefined ? "" : `. Warning: ${warning}`),
    details: {
      ...(faults.length && { acceptedFaults: faults }),
      run: runDir,
      contactSheet: run.contactSheet ? join(runDir, run.contactSheet) : null,
      candidates: ids,
      ...(previews.length > 0 && { previews }),
      ...(previewsSkipped.length > 0 && { previewsSkipped }),
      ...(args.candidate !== undefined && { candidate: args.candidate }),
      ...(labels !== undefined && { labels }),
      target: body.target,
      ...(current.sha256 !== undefined && {
        replaces: { assetId: current.assetId, version: current.version, sha256: current.sha256 },
      }),
      ...(usage.length > 0 && { usage }),
      ...(uncommittedMedia !== undefined && { uncommittedMedia }),
      ...(outsideChange !== undefined && { outsideChange: true }),
      ...(unchecked.length > 0 && { licenceGrantUnchecked: unchecked }),
      ...(licenses.length > 0 && { licenses }),
      ...(terms.length > 0 && { terms }),
      ...(limits.length && { useLimits: limits }),
      ...(warning !== undefined && { warning }),
      ...(change !== undefined && { answers: change.answers }),
      ...(duplicates.length > 0 && {
        duplicates,
        outcome: args.duplicate ?? "decision-required",
        outcomes: ["existing-version", "keep-separate", "exit"],
      }),
      ...(selected !== undefined && {
        existingVersion: selected,
      }),
      ...(chosen.record !== undefined && { currentProfile: chosen.record }),
      digest: id,
    },
    body,
    choices: ids,
  };
  async function preflight(): Promise<string[]> {
    if (usageInput && writes) {
      if (!candidates.length) throw new InputError(`run ${run.runId} has no QA-passing candidates`);
      return preflightPick(
        profile,
        run,
        resolve(target),
        usageInput,
        usageInput.registry,
        candidates,
        verified,
        runDir,
      );
    }
    return [];
  }
  return { request, currentProfile, preflight };
}

/** The pick request of a turnaround run: its candidates' sheets, the bible it rewrites and the subject. */
async function turnaroundPickRequest(args: PickArgs, runDir: string): Promise<KindRequest> {
  if (args.duplicate !== undefined || args.existingVersion !== undefined)
    throw new InputError("--duplicate and --existing-version do not apply to a turnaround run");
  if (args.profile !== undefined)
    throw new InputError("--profile does not apply to a turnaround run: it has no target profile");
  if (args.labels !== undefined)
    throw new InputError("--labels does not apply to a turnaround run");
  const record = await readTurnaround(runDir);
  const passing = record.candidates.filter((c) => c.passed);
  const ids = passing.map((c) => c.id);
  if (args.candidate !== undefined && !ids.includes(args.candidate))
    throw new InputError(
      `"${args.candidate}" is not a passing candidate of run ${record.runId} (passing: ${ids.join(", ") || "none"})`,
    );
  const body = {
    command: "pick",
    run: runDir,
    runId: record.runId,
    inputs: {
      candidates: digestOf(record.candidates.map((c) => ({ id: c.id, sha256: c.sheet.sha256 }))),
    },
    bible: record.bible.path,
    subject: record.subject,
    candidate: args.candidate ?? null,
  };
  const id = digestOf(body);
  const previews = await turnaroundPreviews(runDir, args.candidate);
  return {
    kind: "pick",
    id,
    final: "turnaround",
    question:
      args.candidate === undefined
        ? `Pick a turnaround for ${record.subject}?`
        : `Pick turnaround candidate ${args.candidate} for ${record.subject}?`,
    // The choices and the style bible the pick rewrites tell the picks apart: they never fold.
    facts: [
      // The choices the form offers: the named candidate or every passing one, then none.
      `Choices: ${[...(args.candidate !== undefined ? [args.candidate] : ids), "none"].join(", ")}`,
      `Rewrites the style bible ${basename(record.bible.path)}`,
      ...finalFacts("turnaround"),
    ],
    // The rejection count folds first.
    points: [
      ...(passing.length < record.candidates.length
        ? [`${record.candidates.length - passing.length} rejected by the checks`]
        : []),
    ],
    summary: `pick turnaround ${args.candidate === undefined ? "a candidate" : `candidate ${args.candidate}`} of run ${record.runId} for subject ${record.subject} into ${record.bible.path}`,
    details: {
      run: runDir,
      contactSheet: record.contactSheet ? join(runDir, record.contactSheet) : null,
      candidates: ids,
      ...(previews.length > 0 && { previews }),
      rejected: record.candidates
        .filter((c) => !c.passed)
        .map((c) => ({
          id: c.id,
          reasons: c.reasons.filter((r) => !r.passed).map((r) => r.reason),
        })),
      subject: record.subject,
      bible: record.bible.path,
      digest: id,
    },
    body,
    choices: ids,
  };
}

function referenceText(ref: UsageReference): string {
  const where = [ref.line === undefined ? ref.file : `${ref.file}:${ref.line}`, ref.path, ref.uid]
    .filter((part) => part !== undefined)
    .join(" ");
  const locations = ref.locations.length > 0 ? ` (${ref.locations.join(", ")})` : "";
  const reason = ref.reason === undefined ? "" : ` (${ref.reason})`;
  if (ref.status === "resolved") return `${where}${locations}`;
  return `${ref.status === "unresolved" ? "UNRESOLVED" : "UNREADABLE"} ${where}${locations}${reason}`;
}

/** One preset's usage as a summary clause: the known references, then the unresolved and unreadable. */
function usageSummary({ preset, report, error }: PresetUsage): string {
  if (report === undefined) return `; usage unknown (${preset}): ${error ?? "no report"}`;
  if (report.references.length === 0) return `; no known usage (${preset})`;
  const known = report.references.filter((r) => r.status === "resolved");
  const rest = report.references.filter((r) => r.status !== "resolved");
  const head =
    known.length > 0 ? `; known usage (${preset}): ${known.map(referenceText).join(", ")}` : "";
  return `${head}${rest.map((r) => `; ${referenceText(r)}`).join("")}`;
}

/** A recorded answer is reusable only for the same request digest. */
export async function afterPickConfirmation(
  confirmation: ConfirmationRecord,
  finish: () => Promise<Outcome>,
): Promise<Outcome> {
  const outcome = await finish().catch(errorOutcome);
  if (outcome.error && confirmation.method !== "headless" && confirmation.method !== "delegated") {
    outcome.error.message +=
      " Your choice was saved. Run the same command again to reuse it without asking if the request is unchanged.";
  }
  return outcome;
}

export const pickCommand = defineCommand<PickArgs>({
  name: "pick",
  tool: "pick",
  summary:
    "send the run's previews to the person first, then write a chosen candidate and its manifest into the target, review pending; an agent may call pick, but only a person may answer the confirmation prompt",
  details: `A person confirms the pick (design section 7): headless settings record it unattended and
must name --candidate (exit 2 without one); otherwise a record at <configDir>/confirmations/<hex>.json
for the pick's digest, an MCP client's form, the TTY (which asks for the candidate when none is named), or exit 8
confirmation_required and \`assetgrove confirm <hex>\`. The record goes into the pick's provenance.
Before writing, exact whole-byte matches to other cards or older versions are reported with their
asset and version. Select --candidate and --duplicate existing-version with --existing-version
<assetId>@<version> to return that reference without writing, --duplicate keep-separate to admit
separately, or --duplicate exit to leave unchanged. The first two require a person even in headless
mode, bound to the candidate, outcome and complete match set. Declining writes no library data.
Intake provides the same read-only check for an incoming file. Repeated picks of this run complete normally.
A candidate marked as model-made by another tool, with a record of no calls, is named in the
confirmation: Assetgrove checked no licence grant for it.
--labels <file> confirms labels for the named candidate (a generated tile sheet's proposal,
c<n>-<kind>/labels.json, as is or corrected): its kind checks them, the confirmation shows them and
its digest covers them, they need a person even in headless mode, and the hand-off gets them as
output fields. A pick without --labels carries none.
Then writes the chosen candidate and its manifest into the target with review pending, and the
library under one lock (docs/library.md): the version into <assetId>.review.json with the candidate's
annotations, the card <assetId>.md, index.md from the library root down and a log.md line (unless
library.log is false). A reserved asset id exits 2 asset_id_reserved and one carded at another path
exits 2 asset_conflict, before any write. A pick into an asset that has a version names that
version's sha256 in its form and digest and warns when the working file differs from the card's
lock.sha256; if the current version is another by the time it writes, it exits 2 version_changed,
and media identical to an older version exits 2 version_exists, both before any write. A target outside a Git work tree exits 2 git_required, and media whose Git check-attr filter is neither lfs nor unset (-filter) exits 2 lfs_required naming it (run init --git-only), both before any write. A candidate of a
request_change run appends its version with answers naming the requests; one made on another version
than the current one exits 2 version_changed. Re-running an interrupted pick completes it. Then runs
the target profile's validator when it declares one. The validator runs only with an approval tied
to its exact command (settings.commands.approved or <configDir>/approvals/<hash>.json); otherwise
pick asks in an MCP client's form or on a TTY, or exits 8 confirmation_required before writing, and \`assetgrove confirm <hash>\`
approves it. A turnaround run needs no --target: pick writes the candidate's views beside the bible
and sets the subject's identity lock (docs/turnaround.md); a rejected candidate cannot be picked.
Its pick approves that lock, so it needs a person even in headless mode.
The run hands off with the profile snapshot taken at stage time, unless the target's current
profile (--profile, else <target>/.assetgrove/profile.json when it exists) differs from it: when it
differs only in hand-off fields (the license, manifest and layout templates, a kind's layout override,
styleRecipe and validator), pick uses the current profile, whose path and sha256 enter the digest; the pick's
provenance records currentProfile: the fields taken, the sha256 and the path relative to the target
when it is inside it. Any other difference exits 2 plan_changed naming every differing field
(fields). The QA verdict stays the staged one. A template value that is undefined and not marked
optional exits 2 invalid_input before any write, naming the template, the field and its
"{{field?}}" form (error.template).
In an MCP form, final (on by default) approves the written version in the same confirmation, as
approve would, appending its annotation with the pick's confirmation; off leaves review pending.
For a duplicate layered scene, --duplicate keep-separate requires --accept-fault for each flagged kind after review.
A puppet takes a new target directory. Inspect review.png and correct the rig or accept each fault by name.
A human runs pick; agents never do.`,
  input: {
    type: "object",
    properties: {
      acceptFault: {
        type: "array",
        items: { type: "string" },
        description:
          "accept one named puppet or duplicate scene fault, repeat for each fault; requires a person",
      },
      duplicate: {
        type: "string",
        description: "exact duplicate outcome: existing-version, keep-separate or exit",
      },
      existingVersion: {
        type: "string",
        description: "the matching assetId@version for --duplicate existing-version",
        placeholder: "<assetId>@<version>",
      },
      run: { type: "string", description: "the run directory", placeholder: "<run directory>" },
      candidate: {
        type: "string",
        description: "the candidate to pick; required under headless settings",
        placeholder: "<id>",
      },
      target: {
        type: "string",
        description: "the directory to write into",
        placeholder: "<target directory>",
      },
      labels: {
        type: "string",
        description:
          "a JSON file of labels to confirm for the candidate (a generated tile sheet's c<n>-<kind>/labels.json, corrected as needed); needs a person",
        placeholder: "<labels.json>",
      },
      profile: {
        type: "string",
        description:
          "the target's current profile (default <target>/.assetgrove/profile.json); used for hand-off fields that changed since staging",
        placeholder: "<profile.json>",
      },
    },
    required: ["run"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "target" },
  confirm: "pick",
  async run(args, ctx) {
    if (isPuppetRun(resolve(args.run))) {
      const request = await pickRequest(args);
      const confirmation = await requireConfirmation(request, gateOf(ctx), {
        person: !!args.acceptFault?.length,
        undelegated: !!args.acceptFault?.length,
      });
      return afterPickConfirmation(confirmation, async () => {
        const current = await puppetPick(args);
        if (current.request.id !== request.id)
          return refusal("plan_changed", "the puppet changed; pick again", {}, "");
        const fields = await current.write(confirmation);
        return { exitCode: 0, fields, human: "Wrote puppet to " + fields.target };
      });
    }
    if (isTurnaroundRun(resolve(args.run))) {
      const request = await pickRequest(args);
      // The pick approves the identity lock, and approval is a person's: headless settings
      // never answer it (AGENTS.md), so it needs a record, a form, the TTY or `confirm`.
      const confirmation = await requireConfirmation(request, gateOf(ctx), { person: true });
      return afterPickConfirmation(confirmation, async () => {
        const recheck = await pickRequest(args).then(
          (rebuilt) => rebuilt.id,
          () => undefined,
        );
        if (recheck !== request.id)
          return refusal("plan_changed", "the run's candidates changed; pick again", {}, "");
        const result = await pickTurnaround({
          runDir: resolve(args.run),
          candidate: confirmation.choice ?? args.candidate ?? "",
          confirmation,
        });
        const { fields, lines } = turnaroundPicked(result, confirmation);
        return { exitCode: 0, fields, human: lines.join("\n") };
      });
    }
    const loudness = ctx.settings.audio?.loudness;
    let request: KindRequest;
    try {
      request = await pickRequest(
        args,
        {
          ...(ctx.extensions && { registry: ctx.extensions }),
          prompt: ctx.prompt,
          ...(ctx.settings.audio && { audio: ctx.settings.audio }),
          ...(ctx.settings.contentCredentials && {
            contentCredentials: ctx.settings.contentCredentials,
          }),
          stateDir: ctx.settings.stateDir,
          configDir: ctx.settings.configDir,
        },
        loudness,
      );
    } catch (error) {
      if (error instanceof ProfileChangedError)
        return refusal("plan_changed", error.message, { fields: error.fields }, "");
      throw error;
    }
    const duplicates = request.details["duplicates"] as
      | (ExactMatch & { candidate: string })[]
      | undefined;
    if (duplicates !== undefined && args.duplicate === undefined)
      return refusal(
        "invalid_input",
        "exact bytes already tracked: name --candidate and choose --duplicate existing-version, keep-separate or exit",
        {
          duplicates,
          outcome: "decision-required",
          outcomes: ["existing-version", "keep-separate", "exit"],
        },
        request.summary,
      );
    const labelled = await confirmedLabels(args, request, ctx.extensions ?? CORE_REGISTRY);
    if (args.duplicate === "exit")
      return {
        exitCode: 0,
        fields: { outcome: "exit", duplicates },
        human: "exited without changing the library",
      };
    // A separate copy needs the same personal waiver as a scene picked in a batch.
    const personal = labelled !== undefined || acceptedFaults(request).length > 0;
    const confirmation = await requireConfirmation(request, gateOf(ctx), {
      person: duplicates !== undefined || personal,
      undelegated: personal,
    });
    return afterPickConfirmation(confirmation, async () => {
      const recheck = await planPick(args, undefined, loudness).catch(() => undefined);
      if (recheck?.request.id !== request.id)
        return refusal(
          "plan_changed",
          "the candidate, the target profile or matching library versions changed; pick again",
          {},
          "",
        );
      if (args.duplicate === "existing-version")
        return {
          exitCode: 0,
          fields: {
            outcome: "existing-version",
            existingVersion: request.details["existingVersion"],
            duplicates,
            confirmation,
          },
          human: `selected existing version ${args.existingVersion}; library unchanged`,
        };
      // Final on: the approval is appended under the pick's own write lock, on the asset it wrote.
      const approving =
        confirmation.approved === true && request.final === "offered"
          ? pickApproval(confirmation, confirmedHead(request.body))
          : undefined;
      const result = await pick({
        runDir: args.run,
        acceptedFaults: acceptedFaults(request),
        candidateId: confirmation.choice ?? args.candidate ?? "",
        targetDir: args.target as string,
        currentProfile: recheck.currentProfile,
        gate: gateOf(ctx),
        validatorContext: ctx,
        ...(ctx.extensions && { registry: ctx.extensions }),
        confirmation,
        requireLfs: true,
        replaces: typeof request.body["replaces"] === "string" ? request.body["replaces"] : null,
        ...(labelled !== undefined && { fields: labelled }),
        underLock: pickGuard(request, approving?.underLock),
      });
      const picked = targetPicked(result, confirmation);
      const approval = approving?.approval();
      const human = [
        ...picked.lines,
        ...(approval === undefined ? [] : [approvedLine(approval, confirmation)]),
      ].join("\n");
      const fields = {
        ...picked.fields,
        ...(approval !== undefined && { approval }),
        ...((duplicates !== undefined || args.duplicate === "keep-separate") && {
          outcome: "keep-separate",
          ...(duplicates !== undefined && { duplicates }),
        }),
      };
      if (result.validator?.accepted === false) {
        return refusal(
          "validator_rejected",
          "the target's validator rejected the pick",
          fields,
          human,
        );
      }
      return { exitCode: 0, fields, human };
    });
  },
});

/**
 * The output fields the labels a pick request holds become, as the picked candidate's kind checks them
 * (`confirmLabels`) against the candidate and the tile kinds that hold for the target; undefined
 * when the pick names none.
 */
async function confirmedLabels(
  args: PickArgs,
  request: KindRequest,
  registry: ExtensionRegistry,
): Promise<Record<string, unknown> | undefined> {
  const named = request.body["labels"] as { labels: unknown } | undefined;
  if (named === undefined) return undefined;
  const run = await readRun(resolve(args.run));
  const candidate = run.candidates.find((c) => c.id === args.candidate);
  const kind = registry.kinds.find((k) => k.kind === run.spec.kind);
  if (candidate === undefined)
    throw new InputError(`"${args.candidate}" is not a QA-passing candidate of run ${run.runId}`);
  if (kind?.confirmLabels === undefined)
    throw new InputError(`kind ${run.spec.kind} takes no labels at pick`);
  // The labels as the request holds them, so the hand-off gets exactly what the person confirms.
  const { labels } = named;
  return kind.confirmLabels({
    fields: candidate.fields ?? {},
    labels,
    tileKinds: () => tileKinds(loadVocabulary(resolve(args.target as string))),
  });
}

/** A turnaround pick's result fields and summary lines, as `pick` returns them. */
export function turnaroundPicked(
  result: Awaited<ReturnType<typeof pickTurnaround>>,
  confirmation: ConfirmationRecord,
): { fields: Record<string, unknown>; lines: string[] } {
  const lines = [
    ...result.views.flatMap((v) => [`wrote ${v.file}`, `wrote ${v.provenance}`]),
    `updated ${result.bible}: identity lock ${result.subject} → ${result.lock.turnaround}`,
  ];
  return { fields: { ...result, confirmation }, lines };
}

/** A pick into a target: its result fields and summary lines, as `pick` returns them. */
export function targetPicked(
  result: PickResult,
  confirmation: ConfirmationRecord,
): { fields: Record<string, unknown>; lines: string[] } {
  const lines = [`wrote ${result.mediaPath}`, `wrote ${result.manifestPath}`];
  if (result.provenancePath) lines.push(`wrote ${result.provenancePath}`);
  if (result.library) {
    const { assetId, version, state, files } = result.library;
    lines.push(`library: ${assetId} version ${version} (${state})`);
    for (const file of files) lines.push(`wrote ${file}`);
    for (const { file, code } of result.library.unreadable ?? []) {
      lines.push(
        code === "index_invalid"
          ? `warning: ${file} does not parse (${code}) and holds the rows of a card that does not parse either; it was left as it was until both are fixed and library rebuild runs`
          : `warning: ${file} does not parse (${code}); its rows in its folder's index.md and log.md were kept as they were until it is fixed and library rebuild runs`,
      );
    }
  }
  if (result.contentCredentials) {
    const { subject, files, warning } = result.contentCredentials;
    lines.push(`C2PA content credentials on ${files.join(", ")}, signed by ${subject}`);
    if (warning) lines.push(`warning: ${warning}`);
  }
  if (result.validator) {
    lines.push(
      `target validator ${result.validator.accepted ? "accepted" : "REJECTED"} the pick` +
        (result.validator.output ? `:\n${result.validator.output}` : ""),
    );
  }
  for (const f of result.ruleFindings ?? [])
    if (f.status === "failed" && f.severity === "warning")
      lines.push(`warning: project rule ${f.rule}: ${f.asset} (${f.evidence})`);
  for (const { preset, warnings } of result.handoff ?? [])
    for (const warning of warnings ?? []) lines.push(`warning: ${preset}: ${warning}`);
  for (const warning of result.handoffWarnings ?? []) lines.push(`warning: ${warning}`);
  for (const warning of result.audioWarnings ?? []) lines.push(`warning: ${warning}`);
  // The candidate by its id and file only: its provenance and QA reasons hold the bible's text,
  // which a tool result carries only under sharedText (design section 10).
  const { id, file, mediaType, extension, sha256 } = result.candidate;
  const fields = { ...result, candidate: { id, file, mediaType, extension, sha256 }, confirmation };
  return { fields, lines };
}
