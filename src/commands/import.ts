import { parseOrigin } from "../origin.ts";
import type { OriginRecord } from "../origin.ts";
import { InputError } from "../errors.ts";
import { checkCommandSpec, checkSpecFields } from "../kind-schemas.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { importMedia } from "../sheet/media-import.ts";
import { readJson } from "../json.ts";
import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadVocabulary, tileKinds, vocabularyPath } from "../library/labels.ts";
import { Budget, runCapParts } from "../budget.ts";
import { Caller } from "../calls.ts";
import {
  declarationOption,
  lockFor,
  sliceOptions,
  loadProfile,
  loadStyleBible,
} from "../inputs.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { checkLikeness, bibleInputPaths, loadBibleInputs, sha256 } from "../request.ts";
import { readSourceImage } from "../image/region.ts";
import {
  CONTACT_FILE,
  GROUPING_FILE,
  importSheet,
  readImport,
  writeImport,
} from "../sheet/import.ts";
import type { ImportOptions, ImportRecord } from "../sheet/import.ts";
import { formatChanges } from "../sheet/transforms.ts";
import { hasTransparency } from "../sheet/slice.ts";
import { matteChecks } from "../sheet/matte.ts";
import type { Grouping } from "../sheet/types.ts";
import { ledgerFor } from "../spend.ts";
import type { AssetSpec, TargetProfile } from "../types.ts";
import { IDENTITY_OPERATION } from "../identity.ts";
import {
  IDENTITY_CAST_OPERATION,
  IDENTITY_CHECK_OPERATION,
  SHEET_BLOB_OPERATION,
} from "../routes.ts";
import { decodeImage } from "../image/raster.ts";
import { checkPixelCount, imageSize } from "../image/size.ts";
import { plannedBlobDecisions } from "../sheet/blobs.ts";
import { groupingSends, planGroupingCall } from "../sheet/group.ts";
import type { Route, Routes } from "../routes.ts";
import type { ProviderSet } from "../providers/set.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  bibleReads,
  buildWorkPlan,
  hashInputs,
  styleBibleReads,
  jobsOf,
  paidBy,
  routesOf,
} from "../runs/plan.ts";
import type { ImageSend } from "../local-use.ts";
import { dryRunOutcome, formatWork, refusal } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { Outcome, RunContext } from "./types.ts";

/** The identity score of an import as text lines. */
export function formatIdentity(record: ImportRecord): string[] {
  const score = record.identity;
  if (!score) return [];
  return [
    `identity ${score.mode} (${score.model}): ${score.reason}`,
    ...(score.filtered ? ["  write-families will refuse this sheet"] : []),
  ];
}

/** An import as text: the frames, their failed checks and the proposed grouping. */
export function formatImport(record: ImportRecord, importDir: string, grouping?: Grouping): string {
  const lines = [
    `import ${record.importId}: ${record.frames.length} frames (${record.slice.mode}) from ${record.sheet.path}`,
    `staged in ${importDir}; contact sheet ${join(importDir, CONTACT_FILE)}`,
    ...formatIdentity(record),
    ...formatChanges("preview", record.previewTransforms),
  ];
  for (const f of record.frames) {
    for (const c of f.checks.filter((c) => !c.passed)) {
      lines.push(`  frame ${f.id} ${c.check}: ${c.reason}`);
    }
  }
  if (!grouping) return lines.join("\n");
  lines.push("", `proposed grouping (${join(importDir, GROUPING_FILE)}):`);
  for (const f of grouping.families) {
    const frames = f.mirrorOf ? `mirror of ${f.mirrorOf}` : (f.frames ?? []).join(" ");
    const facing = f.action && f.facing ? ` facing ${f.facing} (${f.action})` : "";
    lines.push(`  ${f.name}: ${frames}${facing}  (${f.reason})`);
  }
  if (grouping.unassigned.length > 0) lines.push(`  unassigned: ${grouping.unassigned.join(" ")}`);
  if (grouping.notes) lines.push(`  notes: ${grouping.notes}`);
  lines.push(
    "",
    'review it, edit it, set "status": "confirmed", then run:',
    `  assetgrove write-families --import ${importDir} --target <dir>`,
  );
  return lines.join("\n");
}

/** `import --spec`: the file taken in by the spec's kind and staged as a run, or what it read. */
async function importBySpec(
  args: ImportArgs,
  image: Awaited<ReturnType<typeof readSourceImage>>,
  spec: { value: AssetSpec; dir: string },
  requestDir: string,
  ctx: RunContext,
  profile: TargetProfile,
  origin: OriginRecord | undefined,
  capUsd: number,
  providers: ProviderSet,
): Promise<Outcome> {
  const declared = declarationOption(args.digitalSourceType);
  const ledger = spendLedger(ctx, args.workItem);
  const budget = new Budget(capUsd, ledgerFor(ledger, providers, profile));
  const propose = args.proposeLabels
    ? new Caller({ provider: providers, budget, routes: providers.routes, log: ctx.log })
    : undefined;
  const result = await importMedia({
    spec: spec.value,
    specDir: spec.dir,
    profile,
    sheet: image.bytes,
    sheetPath: resolve(image.path),
    ...(image.region && { sheetRegion: image.region }),
    ...(image.local && { local: true }),
    tool: args.tool,
    origin,
    ...(declared !== undefined && { digitalSourceType: declared }),
    registry: ctx.extensions ?? CORE_REGISTRY,
    tileKinds: () => projectKinds(args.profile),
    ...(propose !== undefined && { propose }),
    runDir: requestDir,
  });
  if ("failed" in result) {
    const message = `${args.sheet} does not fit the spec: ${result.failed.map((r) => `${r.check}: ${r.reason}`).join("; ")}`;
    return {
      exitCode: 2,
      fields: { failed: result.failed },
      human: message,
      error: { code: "invalid_input", message },
    };
  }
  if ("read" in result && result.proposed === true) {
    return {
      exitCode: 0,
      fields: { read: result.read, spentUsd: budget.spentUsd },
      human: [
        `${args.sheet}: ${result.reason}`,
        `read: ${JSON.stringify(result.read)}`,
        "nothing was staged; confirm it by stating it in the spec, then import again without --propose-labels",
      ].join("\n"),
    };
  }
  if ("read" in result) {
    const message = `${args.sheet}: ${result.reason}`;
    return {
      exitCode: 2,
      fields: { read: result.read },
      human: `${message}\nread: ${JSON.stringify(result.read)}`,
      error: { code: "invalid_input", message },
    };
  }
  const { run, runDir, candidate } = result;
  return {
    exitCode: 0,
    fields: {
      runDir,
      runId: run.runId,
      candidate: candidate.id,
      sha256: candidate.sha256,
      fields: candidate.fields,
      reasons: candidate.reasons,
    },
    human: [
      `staged ${candidate.id} (${spec.value.kind}, the bytes of ${args.sheet} as given) in ${runDir}`,
      ...candidate.reasons.map((r) => `  ${r.check}: ${r.reason}`),
      `pick it with: assetgrove pick --run ${runDir} --candidate ${candidate.id} --target <dir>`,
    ].join("\n"),
  };
}

interface ImportArgs {
  origin?: string;
  spec?: string;
  sheet: string;
  profile: string;
  asset: string;
  tool: string;
  digitalSourceType?: string;
  bible?: string;
  subject?: string;
  hints?: string;
  frames?: number;
  grid?: number;
  components?: boolean;
  maxHalo?: number;
  noPropose?: boolean;
  lockBible?: string;
  identityMode?: string;
  cap?: number;
  imports?: string;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
  proposeLabels?: boolean;
}

/** The contact-sheet options a spec's import, which slices nothing and calls no model, refuses. */
const STRIP_ONLY = [
  "frames",
  "grid",
  "components",
  "hints",
  "maxHalo",
  "noPropose",
  "lockBible",
  "identityMode",
  "subject",
  "bible",
] as const satisfies ReadonlyArray<keyof ImportArgs>;

/** The project's tile kinds, from the vocabulary that holds for the profile's directory. */
function projectKinds(profilePath: string): string[] {
  return tileKinds(loadVocabulary(dirname(resolve(profilePath))));
}

/** The calls the spec's kind makes to propose from the file, refused when it proposes nothing. */
function proposalCalls(ctx: RunContext, spec: AssetSpec, profile: TargetProfile, routes: Routes) {
  const registry = ctx.extensions ?? CORE_REGISTRY;
  registry.requireKind(spec.kind);
  const kind = registry.kinds.find((k) => k.kind === spec.kind);
  if (kind?.planProposal === undefined || kind.proposeImport === undefined)
    throw new InputError(`kind ${spec.kind} proposes nothing from an imported file`);
  return kind.planProposal(spec, profile, routes);
}

/** Import's plan step: its inputs, the calls it can make and its WorkPlan, with no call. */
async function prepare(args: ImportArgs, ctx: RunContext) {
  if (args.proposeLabels && args.spec === undefined)
    throw new InputError(
      "--propose-labels applies to --spec: it proposes what the kind reads from the file",
    );
  const read = args.spec === undefined ? undefined : await readJson<AssetSpec>(args.spec);
  // A strip kind's spec (sprite-strip) imports a contact sheet; only its target fields are
  // carried. The kind's frames trait says so, not its name.
  const registry = ctx.extensions ?? CORE_REGISTRY;
  const specKind = read && registry.kinds.find((k) => k.kind === read.value.kind);
  const stripSpec = specKind?.frames === "strip";
  const spec = stripSpec ? undefined : read;
  let stripFields: Record<string, unknown> | undefined;
  if (read !== undefined && stripSpec) {
    checkLikeness(read.value, false);
    if (args.proposeLabels)
      throw new InputError(
        "--propose-labels applies to a spec whose kind imports a file; a sprite-strip spec imports a contact sheet",
      );
    const fields: unknown = read.value.fields;
    if (fields !== undefined) {
      if (fields === null || typeof fields !== "object" || Array.isArray(fields))
        throw new InputError(`${args.spec}: the spec's fields must be an object`);
      stripFields = fields as Record<string, unknown>;
    }
  }
  if (spec !== undefined) {
    const strip = STRIP_ONLY.filter((name) => args[name] !== undefined);
    if (strip.length > 0)
      throw new InputError(
        `--spec imports a file as its kind's asset, with no slicing and no model call; ${strip.map((n) => `--${n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`).join(", ")} apply to a contact sheet's import only`,
      );
  }
  if (read !== undefined && read.value.assetId !== args.asset)
    throw new InputError(
      `--asset ${args.asset} is not the spec's assetId ${String(read.value.assetId)}: the imported file is that asset`,
    );
  const origin =
    args.origin === undefined
      ? undefined
      : parseOrigin((await readJson<unknown>(args.origin)).value, args.origin);
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const slice = sliceOptions(args.grid, args.components, args.frames);
  const profile = await loadProfile(args.profile);
  if (read) {
    if (stripSpec) checkSpecFields(read.value, profile.value, specKind.specSchema, "family");
    else checkCommandSpec(read.value, profile.value, registry);
  }
  const bible = args.bible ? await loadStyleBible(args.bible) : undefined;
  // A BIBLE.md holds the identity locks too: it is the lock bible unless --lock-bible names another.
  const lockBible = args.lockBible ?? args.bible;
  const subject = args.subject ?? args.asset;
  const image = await readSourceImage(args.sheet, "--sheet");
  const sheet = image.bytes;
  // A spec bypasses slicing, and the blob forecast tolerates undecodable sheets.
  checkPixelCount(imageSize(sheet), "--sheet");
  const digitalSourceType = declarationOption(args.digitalSourceType);
  const providers = await providerSet(args.providerScript, ctx);
  const lock = await lockFor(
    lockBible,
    args.identityMode,
    subject,
    profile.value,
    providers.routes,
  );
  // The blobs slicing cannot tell by area are each judged by one decision; a clean sheet has none.
  // A sheet that does not decode is refused by the import itself, naming why.
  let blobCalls: number;
  try {
    blobCalls = spec !== undefined ? 0 : plannedBlobDecisions(decodeImage(sheet), slice);
  } catch {
    blobCalls = 0;
  }
  // A spec's import makes no call: its kind takes the file in as given.
  const operations = [
    ...Array<string>(blobCalls).fill(SHEET_BLOB_OPERATION),
    ...(args.noPropose || spec !== undefined ? [] : ["vision"]),
    ...(lock && lock.settings.mode !== "off"
      ? [
          lock.settings.question === "cast" ? IDENTITY_CAST_OPERATION : IDENTITY_OPERATION,
          ...(lock.settings.mode === "enforce" ? [IDENTITY_CHECK_OPERATION] : []),
        ]
      : []),
  ];
  // Always made: the prompt policy's model check runs on the bible's prompt text (makes no call).
  const proposal =
    args.proposeLabels && spec !== undefined
      ? proposalCalls(ctx, spec.value, profile.value, providers.routes)
      : [];
  const jobs =
    proposal.length > 0
      ? jobsOf(proposal, providers.routes)
      : operations.length > 0
        ? jobsOf(
            operations.map((operation) =>
              operation === "vision"
                ? planGroupingCall(providers.routes)
                : {
                    operation,
                    model: (providers.routes[operation] as Route).model,
                    estimatedCostUsd: (providers.routes[operation] as Route).estimatedCostUsd,
                  },
            ),
            providers.routes,
          )
        : [];
  const lockReads =
    lock && lockBible !== undefined
      ? await bibleReads("lockBible", lockBible, lock.cast ? undefined : [lock.record.subject])
      : {};
  // A cast's reads hold every image of the bible; its calls send only the locks'.
  const lockSends =
    lock?.cast && lockBible !== undefined
      ? await bibleReads(
          "lockBible",
          lockBible,
          lock.cast.map((m) => m.record.subject),
        )
      : lockReads;
  const routesFor = (operations: readonly string[]) =>
    routesOf(jobs.filter((j) => operations.includes(j.operation)));
  // The sheet goes to a provider only when a call is made; the grouping call also sends the
  // subject's bible references (not the perspective sample), and each identity call the lock's.
  const sends: ImageSend[] = [
    ...(jobs.length > 0 ? [{ path: args.sheet, option: "--sheet" }] : []),
    ...(bible && !args.noPropose && spec === undefined
      ? groupingSends(
          bibleInputPaths({ kind: "sprite-sheet", assetId: args.asset, subject }, bible.value)
            .subject,
          bible.dir,
          jobs,
        )
      : []),
    ...Object.values(lockSends).map((path) => ({
      path,
      routes: routesFor([IDENTITY_OPERATION, IDENTITY_CAST_OPERATION, IDENTITY_CHECK_OPERATION]),
    })),
  ];
  const work = await buildWorkPlan(importCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["sheet", "profile", "bible", "lockBible", "origin"],
    sends,
    hashes: {
      sheet: sha256(sheet),
      // The spec and the label vocabulary its kind checks labels against are in the digest.
      ...(args.spec !== undefined &&
        (await hashInputs({
          spec: args.spec,
          labels: vocabularyPath(dirname(resolve(args.profile))),
        }))),
    },
    reads: {
      ...(bible ? styleBibleReads("bible", bible) : {}),
      ...lockReads,
      // The recorded threshold decides which candidates enforce mode drops.
      ...(lock?.recordPath !== undefined && { "lockBible/identity-thresholds": lock.recordPath }),
    },
    // The grouping proposal's prompt names the subject and carries the hints; a spec's label
    // proposal carries the project's tile kinds; a spec's plain import makes no call.
    promptText:
      spec !== undefined
        ? proposal.length > 0
          ? projectKinds(args.profile)
          : []
        : args.noPropose
          ? []
          : [args.subject, args.hints].filter((t) => t !== undefined),
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: 1,
  });
  return {
    capUsd,
    spec,
    stripFields,
    origin,
    slice,
    blobCalls,
    profile,
    bible,
    subject,
    sheet,
    image,
    digitalSourceType,
    lock,
    providers,
    work,
  };
}

function importOutcome(record: ImportRecord, importDir: string, grouping: Grouping): Outcome {
  const fields = { importDir, ...record, grouping };
  const failed = record.frames.flatMap(({ id, checks }) => {
    const failures = checks.filter((c) => !c.passed);
    return failures.length ? [{ frame: id, checks: failures }] : [];
  });
  if (failed.length) {
    return refusal(
      "qa_found_nothing",
      `Frame checks failed for ${failed.map((f) => f.frame).join(", ")}. write-families will refuse these frames.`,
      { ...fields, failed },
      formatImport(record, importDir),
    );
  }
  return {
    exitCode: 0,
    fields,
    human: formatImport(record, importDir, grouping),
  };
}

export const importCommand = defineCommand<ImportArgs>({
  name: "import",
  tool: "import",
  summary: "slice a contact sheet into frames and propose animation families",
  details: `Slices a contact sheet (from any tool; --tool names it, for example "image
generator"), removes the background to the profile's style, and has a vision model propose
families in <import>/grouping.json with status "proposed" (--no-propose skips the grouping
model; it needs no key unless --lock-bible names a locked subject, whose identity score is a
model call in shadow and enforce modes: add --identity-mode off to skip it, or the sheet holds
blobs slicing cannot tell by area, such as number labels or a detached part, each judged by one
sheet-blob decision; a clean sheet makes none). A failed frame check exits 5 (qa_found_nothing)
and lists the failed checks by frame in fields.failed. On success a human reviews the proposal against contact.png, edits it and sets its status
to "confirmed" before write-families. See docs/sheet-import.md.

With --frames, the sheet must hold exactly that many figures: slicing another number is refused
(exit 2) before any model call but the sheet-blob decisions, whose answers it counts after,
naming the cells or figures behind the difference.

With --lock-bible, or a --bible that is a BIBLE.md (the lock bible unless --lock-bible names
another), a subject with an identity lock in that art bible has its contact sheet scored
against the lock by the identity decision model. --identity-mode overrides the profile's
identity.mode: shadow (default) records the score, enforce makes write-families refuse a sheet
below the threshold, off skips scoring.

With --spec, the file is taken in as the asset of the spec's kind, which must be one that imports
(the tiles pack's tiles:sheet, a bought or hand-drawn tile sheet), with its bytes as given: no
slicing, no background removal, no model call. --origin is required. For human-made work give
evidence of authorship. For third-party work give the supplier (source), evidence of purchase
(evidence) and licence terms. --asset must be the spec's assetId. The kind's exact checks run on it and a failing one refuses it (exit 2, the failed reasons
in fields.failed); otherwise it is staged as candidate c1 of the request's
run under --runs, which pick takes. When the spec leaves out what the kind can read from the file (a tile
sheet's grid), nothing is staged: exit 2 with what was read in fields.read, for a person to confirm
by stating it in the spec.

With --spec --propose-labels, once the file imports cleanly by the spec, the kind has a model
propose what it reads from the file (a tile sheet's cell labels, from the project's tile kinds in
.assetgrove/labels.json or the default set): the proposal is a model call, so it is planned and
capped like one. Nothing is staged: exit 0 with the proposal in fields.read and the spend in
fields.spentUsd, for a person to confirm by stating it in the spec; then import again without
--propose-labels.

With --spec of kind sprite-strip, the file is instead imported as a contact sheet, exactly as
without --spec (slicing, the contact-sheet options, the grouping proposal; --origin is optional
and --propose-labels is refused), and the spec's fields are recorded to go to the spec of every
family write-families writes, so the target's manifest templates read them as for a generated
strip. --asset must be the spec's assetId.`,
  input: {
    type: "object",
    properties: {
      origin: {
        type: "string",
        description: "JSON file recording declared origin evidence, source and licence",
        placeholder: "<origin.json>",
      },
      sheet: {
        type: "string",
        description:
          "the contact sheet image, or with --spec the file to import; <file>#xywh=<x>,<y>,<w>,<h> or <file>#xywh=percent:<x>,<y>,<w>,<h> uses only that region; #mask=<mask.png>, or &mask=<mask.png> after the box, keeps only the pixels the mask includes",
        placeholder: "<sheet.png>",
      },
      spec: {
        type: "string",
        description:
          "import the file as this spec's asset (a kind that imports, such as tiles:sheet), bytes as given",
        placeholder: "<spec.json>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      asset: { type: "string", description: "the asset id", placeholder: "<id>" },
      tool: { type: "string", description: "the tool that made the sheet", placeholder: "<name>" },
      digitalSourceType: {
        type: "string",
        description: "the IPTC digital source type to declare",
        placeholder: "<IPTC code or URI>",
      },
      bible: {
        type: "string",
        description: "the style bible (BIBLE.md)",
        placeholder: "<BIBLE.md>",
      },
      subject: {
        type: "string",
        description: "the subject, when not the asset id",
        placeholder: "<name>",
      },
      hints: {
        type: "string",
        description: "family names to propose, comma separated",
        placeholder: "idle,walk-right,...",
      },
      frames: {
        type: "integer",
        minimum: 1,
        description: "how many figures the sheet must hold",
        placeholder: "<count>",
      },
      grid: {
        type: "integer",
        minimum: 1,
        description: "slice a grid of this many columns",
        placeholder: "<columns>",
      },
      components: { type: "boolean", description: "slice by connected components" },
      maxHalo: {
        type: "number",
        minimum: 0,
        description:
          "the matte checks' limit, 0 to 1: the share of a frame's edge pixels that may keep the background colour (default 0.005)",
        placeholder: "<fraction>",
      },
      noPropose: { type: "boolean", description: "skip the grouping model" },
      lockBible: {
        type: "string",
        description:
          "score the sheet against the subject's identity lock in this art bible (default: --bible)",
        placeholder: "<BIBLE.md>",
      },
      identityMode: {
        type: "string",
        description: "override the profile's identity mode",
        placeholder: "<off|shadow|enforce>",
      },
      cap: {
        type: "number",
        description:
          "the run's cost cap in USD; at most, and by default, the settings' caps.runUsd",
        placeholder: "<usd>",
      },
      imports: {
        type: "string",
        description: "where imports are staged",
        default: ".assetgrove/imports",
      },
      workItem: {
        type: "string",
        description: "the work item the spend ledger counts against",
        placeholder: "<label>",
      },
      providerScript: {
        type: "string",
        description: "answer every model call from this module instead of a provider",
        placeholder: "<module>",
      },
      proposeLabels: {
        type: "boolean",
        description:
          "with --spec, have a model propose the labels the kind reads from the file (a tile sheet's cell labels) for a person to confirm in the spec; stages nothing",
      },
      runs: RUNS_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["sheet", "profile", "asset", "tool"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async replayFinished(args, stored, plan) {
    const importDir = stored.fields["importDir"];
    if (typeof importDir !== "string") return stored;
    if (!statSync(importDir, { throwIfNoEntry: false })?.isDirectory()) return undefined;
    // Older imports could finish successfully even when their frames failed QA.
    const frames = stored.fields["frames"] as ImportRecord["frames"];
    if (!frames.some((frame) => frame.checks.some((check) => !check.passed))) return stored;
    const record = await readImport(importDir);
    if (record.importId !== stored.fields["importId"]) return undefined;
    const { bytes } = await readSourceImage(args.sheet, "--sheet");
    if (sha256(bytes) !== plan.inputs["sheet"]) throw new InputError("sheet changed during import");
    if (
      hasTransparency(decodeImage(bytes)) &&
      record.frames.some((f) => f.quality.haloPixels || f.quality.backgroundPixels)
    ) {
      for (const frame of record.frames) {
        const quality = { ...frame.quality, haloPixels: 0, haloFraction: 0, backgroundPixels: 0 };
        const checks = matteChecks(
          quality,
          args.maxHalo === undefined ? {} : { maxHaloFraction: args.maxHalo },
        );
        frame.quality = quality;
        frame.checks = frame.checks.map((c) => checks.find((next) => next.check === c.check) ?? c);
      }
      await writeImport(importDir, record);
    }
    const grouping = await readJson<Grouping>(join(importDir, GROUPING_FILE));
    const result = importOutcome(record, importDir, grouping.value);
    return { ...result, fields: { ...stored.fields, ...result.fields } };
  },
  async run(args, ctx) {
    const ledger = spendLedger(ctx, args.workItem);
    const {
      capUsd,
      spec,
      stripFields,
      origin,
      slice,
      blobCalls,
      profile,
      bible,
      subject,
      sheet,
      image,
      digitalSourceType,
      lock,
      providers,
      work,
    } = await prepare(args, ctx);
    if (args.dryRun) {
      const human = formatWork("import", work);
      return dryRunOutcome(work, human, ledger);
    }
    if (spec !== undefined)
      return importBySpec(
        args,
        image,
        spec,
        ctx.run?.dir ?? work.runDir,
        ctx,
        profile.value,
        origin,
        capUsd,
        providers,
      );
    let shared: Caller | undefined;
    const caller = async (): Promise<Caller> => {
      if (!shared) {
        const provider = providers ?? (await providerSet(args.providerScript, ctx));
        const routes = provider.routes;
        shared = new Caller({
          provider,
          budget: new Budget(
            capUsd,
            ledgerFor(spendLedger(ctx, args.workItem), provider, profile.value),
          ),
          routes,
          log: ctx.log,
        });
      }
      return shared;
    };
    let propose: ImportOptions["propose"];
    if (!args.noPropose) {
      const call = await caller();
      const description = bible?.value.subjects?.[subject]?.description;
      const spec: AssetSpec = { kind: "sprite-sheet", assetId: args.asset, subject };
      const references = bible ? (await loadBibleInputs(spec, bible.value, bible.dir)).subject : [];
      propose = {
        call,
        references,
        ...(args.hints !== undefined && { hints: args.hints.split(",").map((h) => h.trim()) }),
        ...(description !== undefined && { subjectDescription: description }),
      };
    }
    const { record, importDir, grouping } = await importSheet({
      sheet,
      sheetPath: resolve(image.path),
      ...(image.local && { local: image.local }),
      ...(image.region && { sheetRegion: image.region }),
      ...(origin && { origin }),
      tool: args.tool,
      ...(digitalSourceType !== undefined && { digitalSourceType }),
      assetId: args.asset,
      ...(stripFields !== undefined && { fields: stripFields }),
      ...(args.subject !== undefined && { subject: args.subject }),
      profile: profile.value,
      ...(bible && { bible: { version: bible.value.version, palette: bible.value.palette } }),
      importsDir: resolve(args.imports ?? ".assetgrove/imports"),
      slice,
      ...(blobCalls > 0 && { blobs: await caller() }),
      ...(propose !== undefined && { propose }),
      ...(args.maxHalo !== undefined && { matte: { maxHaloFraction: args.maxHalo } }),
      ...(lock && {
        identity: {
          caller: await caller(),
          record: lock.record,
          references: lock.references,
          settings: lock.settings,
          ...(lock.cast && { cast: lock.cast }),
        },
      }),
    });
    return importOutcome(record, importDir, grouping);
  },
});
