import { resolveStyle } from "../style.ts";
import {
  chooseStyleReferences,
  fileHashes,
  subjectReferencePaths,
  routesFor,
  stillSends,
} from "../style-references.ts";
import type { ImageSend } from "../local-use.ts";
import { resolve } from "node:path";
import { readJson, lockFor, loadProfile, loadStyleBible } from "../inputs.ts";
import { runCapParts } from "../budget.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { IDENTITY_CAST_OPERATION, IDENTITY_CHECK_OPERATION, VIDEO_OPERATION } from "../routes.ts";
import type { Route } from "../routes.ts";
import { generateSheet, motionLines, planSheet, sheetBrief } from "../sheet/generate.ts";
import { groupingSends } from "../sheet/group.ts";
import { ClipError, generateVideoCycle, planVideoCycle } from "../sheet/video.ts";
import { gateOf } from "../confirm/index.ts";
import { templatesFor } from "../animation/templates.ts";
import { InputError } from "../errors.ts";
import { knownTemplate } from "../animation/template-choice.ts";
import { SliceError } from "../sheet/slice.ts";
import { familyHandoffStandIn } from "../sheet/import.ts";
import { checkSpecValues } from "../paths.ts";
import type { AssetSpec } from "../types.ts";
import { loadBible } from "../bible.ts";
import { loadIdentity } from "../identity.ts";
import { loadSourceReference } from "../image/region.ts";
import { bibleInputPaths, sharedTexts, subjectOf, withSharedText } from "../request.ts";
import { formatImport } from "./import.ts";
import { dryRunOutcome, formatStyleReferences, refusal, usd } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";
import {
  DRY_RUN_PROPERTY,
  NOTE_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  bibleReads,
  buildWorkPlan,
  specReads,
  styleBibleReads,
  jobsOf,
  paidBy,
} from "../runs/plan.ts";

interface GenerateSheetArgs {
  spec: string;
  bible: string;
  profile: string;
  brief?: string;
  cap?: number;
  imports?: string;
  lockBible?: string;
  identityMode?: string;
  maxHalo?: number;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
  note?: string;
  technique?: "sheet" | "video";
  firstFrame?: string;
  lastFrame?: string;
}

/** Generate-sheet's plan step: its inputs, providers, planned calls and WorkPlan, with no call. */
async function prepare(args: GenerateSheetArgs, ctx: RunContext) {
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  // Checked before the sheet is paid for; the import checks it again.
  if (args.maxHalo !== undefined && !(args.maxHalo >= 0 && args.maxHalo <= 1))
    throw new InputError(
      `the matte limit --max-halo must be a fraction from 0 to 1, not ${args.maxHalo}`,
    );
  if (args.technique !== undefined && args.technique !== "sheet" && args.technique !== "video")
    throw new InputError(`--technique is sheet or video, not ${args.technique}`);
  const video = args.technique === "video";
  if (!video && (args.firstFrame !== undefined || args.lastFrame !== undefined))
    throw new InputError("--first-frame and --last-frame belong to --technique video");
  const frameHashes: Record<string, string> = {};
  for (const [name, option, role] of [
    ["firstFrame", "--first-frame", "first frame"],
    ["lastFrame", "--last-frame", "last frame"],
  ] as const) {
    const given = args[name];
    if (given !== undefined)
      frameHashes[name] = (await loadSourceReference(resolve(given), option, role)).sha256;
  }
  const spec = await readJson<AssetSpec>(args.spec);
  const bible = await loadStyleBible(args.bible);
  // A BIBLE.md holds the identity locks too: it is the lock bible unless --lock-bible names another.
  const lockBible = args.lockBible ?? args.bible;
  const profile = await loadProfile(args.profile);
  // Before the sheet is paid for: every spec value the layout names is one its families hand off with.
  checkSpecValues(profile.value, familyHandoffStandIn(spec.value, profile.value));
  const brief =
    args.brief === undefined
      ? undefined
      : sheetBrief((await readJson<unknown>(args.brief)).value, ctx.settings.promptPolicy.allow);
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const inputs = bibleInputPaths(spec.value, bible.value);
  const subject = spec.value.subject ?? spec.value.assetId;
  const lock = await lockFor(lockBible, args.identityMode, subject, profile.value, routes);
  // The video route starts from the subject's identity lock when the spec gives no first frame,
  // whatever the scoring mode: an `off` mode turns off the scoring, not the lock.
  const startLock =
    video &&
    spec.value.keyPose === undefined &&
    args.firstFrame === undefined &&
    lockBible !== undefined
      ? (lock ?? (await loadIdentity(await loadBible(lockBible), subject)))
      : undefined;
  const perCall = [
    ...(video ? planVideoCycle : planSheet)(spec.value, profile.value, routes),
    ...(lock
      ? [
          lock.settings.question === "cast" ? IDENTITY_CAST_OPERATION : "identity",
          ...(lock.settings.mode === "enforce" ? [IDENTITY_CHECK_OPERATION] : []),
        ].map((operation) => ({
          operation,
          model: (routes[operation] as Route).model,
          estimatedCostUsd: (routes[operation] as Route).estimatedCostUsd,
        }))
      : []),
  ];
  const jobs = jobsOf(perCall, routes);
  // The sheet prompt states the family's motion template, which the profile can declare. A family
  // nothing declares or names is decided at run time, so every template's lines are checked.
  const family = spec.value.animationFamily;
  const templates = templatesFor(profile.value);
  const known =
    typeof family === "string"
      ? knownTemplate(family, templates, spec.value.template)
      : { source: "undecided" as const };
  const motionTemplates = known ? [known.template] : templates;
  const bibleFiles = styleBibleReads("bible", bible);
  const subjectPaths = await subjectReferencePaths(spec, lockBible, bible);
  // Style references steer a new image; the video route animates from given frames and sends none.
  const choice = await chooseStyleReferences({
    bible: bible.value,
    bibleDir: bible.dir,
    spec: spec.value,
    operations: video ? [] : ["sheet"],
    routes: routes as unknown as Record<string, Route>,
    stateDir: ctx.settings.stateDir,
    own: await fileHashes(subjectPaths),
  });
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
  // The subject's own references: the reads of a cast's lock start with the bible's anchors.
  const startFrom =
    startLock && lockBible !== undefined ? await bibleReads("lockBible", lockBible, [subject]) : {};
  const startReads = lock ? {} : startFrom;
  const baseDir = spec.dir;
  const toVideo = routesFor(jobs, [VIDEO_OPERATION]);
  // These paths are the caller's, not the spec folder's: no baseDir.
  const frame = (path: string | undefined, option: string) =>
    path === undefined ? [] : [{ path, option, ...toVideo }];
  const identityOperations = [IDENTITY_CAST_OPERATION, "identity", IDENTITY_CHECK_OPERATION];
  const sends: ImageSend[] = [
    ...(video
      ? [
          ...(spec.value.keyPose !== undefined
            ? [{ path: spec.value.keyPose, baseDir, ...toVideo }]
            : frame(args.firstFrame, "--first-frame")),
          ...frame(args.lastFrame, "--last-frame"),
          // With neither a key pose nor a first frame, the clip starts from the lock's first reference.
          ...Object.values(startFrom)
            .slice(0, 1)
            .map((path) => ({ path, ...toVideo })),
        ]
      : stillSends({ spec, bible, jobs, operations: ["sheet"], choice })),
    ...groupingSends(inputs.subject, bible.dir, jobs),
    ...Object.values(lockSends).map((path) => ({
      path,
      ...routesFor(jobs, identityOperations),
    })),
  ];
  const work = await buildWorkPlan(generateSheetCommand, args, {
    ...(choice.plan !== undefined && { styleReferences: choice.plan }),
    sends,
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["spec", "bible", "profile", "brief", "lockBible", "firstFrame", "lastFrame"],
    hashes: frameHashes,
    reads: {
      ...bibleFiles,
      ...choice.reads,
      ...specReads("spec", spec),
      ...lockReads,
      ...startReads,
      // The recorded threshold decides which candidates enforce mode drops.
      ...(lock?.recordPath !== undefined && { "lockBible/identity-thresholds": lock.recordPath }),
    },
    // The sheet prompt names the subject (the asset id when the spec has no subject), so the plan
    // step checks it, free, before the spend is confirmed.
    promptText: [
      subjectOf(spec.value),
      ...motionTemplates.flatMap((t) => motionLines(t, undefined)),
      ...(args.note !== undefined ? [args.note] : []),
    ],
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: 1,
  });
  return {
    spec,
    bible,
    profile,
    brief,
    providers,
    routes,
    capUsd,
    lock,
    startLock,
    perCall,
    work,
    video,
    choice,
  };
}

export const generateSheetCommand = defineCommand<GenerateSheetArgs>({
  name: "generate-sheet",
  tool: "generate_sheet",
  summary: "have the model draw a whole cycle as one sheet within a cost cap, then import it",
  details: `Asks the model for a whole animation cycle as one sheet within the cost cap in USD, then
imports it as the import command does, with a proposed grouping for a human to confirm.
A sheet that does not slice into exactly the spec's frames.count figures fails QA (exit 5),
naming the cells or figures behind the difference; the sheet and its generation record are
kept in the import directory.
--dry-run prints the planned calls, the cost forecast and the spend left under the daily and
work-item limits, writes nothing and needs no key.
--lock-bible (by default --bible, when it is a BIBLE.md) and --identity-mode score the generated
sheet against the subject's identity lock as the import command does; the scoring call is part of the forecast and the cap.
The prompt states the family's motion template (its beats, a held pose, the loop). --brief adds
the author's brief (purpose, setting, what happens), checked as plan checks it.
--technique video asks an image-to-video model (the video route) for the cycle instead, starting from
the spec's keyPose (else --first-frame, else the subject's identity lock), optionally ending on
--last-frame; the approved FFmpeg (audio.ffmpeg, else on PATH) decodes the clip, one loop of frames.count frames
is chosen and imported as a generated sheet is. The plan prices the video call.
--note adds the author's note to the sheet prompt (policy-checked, part of the request's digest); with
--round it asks for another round.`,
  input: {
    type: "object",
    properties: {
      spec: { type: "string", description: "the asset spec", placeholder: "<spec.json>" },
      bible: {
        type: "string",
        description: "the style bible (BIBLE.md)",
        placeholder: "<BIBLE.md>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      brief: {
        type: "string",
        description: "the author's brief: purpose, setting, what happens",
        placeholder: "<brief.json>",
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
      maxHalo: {
        type: "number",
        minimum: 0,
        description:
          "the matte checks' limit, 0 to 1: the share of a frame's edge pixels that may keep the background colour (default 0.005)",
        placeholder: "<fraction>",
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
      technique: {
        type: "string",
        default: "sheet",
        description:
          "how the cycle is made: one generated sheet, or frames of an image-to-video clip",
        placeholder: "<sheet|video>",
      },
      firstFrame: {
        type: "string",
        description:
          "with --technique video: the clip's first frame when the spec has no keyPose; <file>#xywh=<x>,<y>,<w>,<h> or <file>#xywh=percent:<x>,<y>,<w>,<h> uses only that region; #mask=<mask.png>, or &mask=<mask.png> after the box, keeps only the pixels the mask includes and sends the rest as the flat background, since video models take no transparency",
        placeholder: "<image>",
      },
      lastFrame: {
        type: "string",
        description:
          "with --technique video: the frame the clip ends on (in-betweening); <file>#xywh=<x>,<y>,<w>,<h> or <file>#xywh=percent:<x>,<y>,<w>,<h> uses only that region; #mask=<mask.png>, or &mask=<mask.png> after the box, keeps only the pixels the mask includes and sends the rest as the flat background, since video models take no transparency",
        placeholder: "<image>",
      },
      runs: RUNS_PROPERTY,
      note: NOTE_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["spec", "bible", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const ledger = spendLedger(ctx, args.workItem);
    const {
      spec,
      bible,
      profile,
      brief,
      providers,
      routes,
      capUsd,
      lock,
      startLock,
      perCall,
      work,
      video,
      choice,
    } = await prepare(args, ctx);
    if (args.dryRun) {
      const estimateUsd = perCall.reduce((sum, c) => sum + c.estimatedCostUsd, 0);
      const plan = {
        kind: video ? "video" : "sheet",
        calls: perCall.length,
        perCall,
        estimateUsd,
        capUsd,
        withinCap: estimateUsd <= capUsd + 1e-9,
      };
      const human = [
        `dry run: one generated ${video ? "video cycle" : "sheet"}, ${perCall.length} planned call(s), nothing spent`,
        ...perCall.map((c) => `  ${c.operation}  ${c.model}  ~${usd(c.estimatedCostUsd)}`),
        `forecast ${usd(estimateUsd)} against a $${capUsd.toFixed(2)} cap` +
          (plan.withinCap ? "" : " (over the cap)"),
        ...formatStyleReferences(work),
      ].join("\n");
      return dryRunOutcome(
        work,
        human,
        ledger.forProfile(profile.value),
        plan,
        resolveStyle(profile.value.style, bible.value.palette).color,
      );
    }
    let generated: Awaited<ReturnType<typeof generateSheet>>;
    try {
      const options = {
        spec: spec.value,
        ...(brief !== undefined && { brief }),
        specDir: spec.dir,
        bible: bible.value,
        bibleDir: bible.dir,
        profile: profile.value,
        routes,
        ...(choice.references.length > 0 && {
          styleReferences: { operations: ["sheet"], references: choice.references },
        }),
        provider: providers,
        importsDir: resolve(args.imports ?? ".assetgrove/imports"),
        ...(ctx.run && { runDir: ctx.run.dir }),
        ...(args.maxHalo !== undefined && { matte: { maxHaloFraction: args.maxHalo } }),
        capUsd,
        ledger,
        log: ctx.log,
        ...(args.note !== undefined && { note: args.note }),
        ...(lock && {
          identity: {
            record: lock.record,
            references: lock.references,
            settings: lock.settings,
            ...(lock.cast && { cast: lock.cast }),
          },
        }),
      };
      generated = video
        ? await generateVideoCycle({
            ...options,
            // Paths on the command line are the caller's, not the spec folder's.
            ...(args.firstFrame !== undefined && { firstFrame: resolve(args.firstFrame) }),
            ...(args.lastFrame !== undefined && { lastFrame: resolve(args.lastFrame) }),
            ...(startLock && { lockReferences: startLock.references }),
            decode: { gate: gateOf(ctx), projectDir: process.cwd() },
          })
        : await generateSheet(options);
    } catch (error) {
      // A paid clip gave no frames (undecodable, too short): it failed QA, and is kept.
      if (error instanceof ClipError)
        return refusal(
          "qa_found_nothing",
          error.message,
          { spentUsd: error.spentUsd, kept: error.kept },
          "",
        );
      // The model drew another number of figures than the spec asks for: the sheet failed QA.
      if (!(error instanceof SliceError)) throw error;
      const fields = {
        spentUsd: error.spentUsd,
        found: error.found,
        expected: error.expected,
        problems: error.problems,
        ...(error.kept !== undefined && { kept: error.kept }),
      };
      return refusal("qa_found_nothing", error.message, fields, "");
    }
    const { record, importDir, grouping, spentUsd, contactSheet } = generated;
    return {
      exitCode: 0,
      fields: withSharedText(
        {
          importDir,
          spentUsd,
          ...(ctx.run && { runDir: ctx.run.dir }),
          ...(contactSheet && { contactSheet }),
          ...record,
          grouping,
        },
        sharedTexts(bible.value),
      ),
      human: `$${spentUsd.toFixed(4)} spent\n${formatImport(record, importDir, grouping)}`,
    };
  },
});
