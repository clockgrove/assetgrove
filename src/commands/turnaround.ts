import { loadBible } from "../bible.ts";
import { Budget, runCapParts } from "../budget.ts";
import { Caller } from "../calls.ts";
import { InputError } from "../errors.ts";
import { loadProfile, loadStyleBible } from "../inputs.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { ledgerFor } from "../spend.ts";
import {
  CHECK_PHOTOS_ARGUMENT,
  CHECK_PHOTOS_FLAG,
  SHOT_LIST_HELP,
  checkPhotos,
  photoViewPrompt,
  planPhotoCheck,
  shotList,
} from "../turnaround-photos.ts";
import {
  DEFAULT_TURNAROUND_CANDIDATES,
  TURNAROUND_OPERATION,
  loadPhotos,
  photoRecords,
  planTurnaround,
  turnaroundLayout,
  runTurnaround,
  turnaroundPrompt,
} from "../turnaround.ts";
import { dryRunOutcome, refusal, usd } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  buildWorkPlan,
  jobsOf,
  paidBy,
  styleBibleReads,
} from "../runs/plan.ts";

interface TurnaroundArgs {
  subject: string;
  photo: string[];
  bible: string;
  profile: string;
  candidates?: number;
  cap?: number;
  maxHalo?: number;
  checkPhotos?: boolean;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
}

/** Turnaround's plan step: its inputs, providers, planned calls and WorkPlan, with no call. */
async function prepare(args: TurnaroundArgs, ctx: RunContext) {
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  if (args.maxHalo !== undefined && !(args.maxHalo >= 0 && args.maxHalo <= 1))
    throw new InputError(
      `the matte limit --max-halo must be a fraction from 0 to 1, not ${args.maxHalo}`,
    );
  const candidates = args.candidates ?? DEFAULT_TURNAROUND_CANDIDATES;
  const bible = await loadStyleBible(args.bible);
  const bibleDoc = await loadBible(args.bible);
  const profile = await loadProfile(args.profile);
  const photos = await loadPhotos(args.photo);
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const entry = bible.value.subjects?.[args.subject];
  const description = entry?.description;
  const layout = turnaroundLayout(entry?.bounds);
  // --check-photos plans the photo check alone: no sheet, so no sheet call is forecast or confirmed.
  const perCall = args.checkPhotos
    ? planPhotoCheck(photos.length, routes)
    : planTurnaround(routes, candidates, layout);
  const jobs = jobsOf(perCall, routes);
  const work = await buildWorkPlan(turnaroundCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["bible", "profile"],
    sends: args.photo.map((path) => ({ path, option: "--photo" })),
    // The photos' hashes, not their paths: a path in `inputs` would be read as a prompt file.
    hashes: Object.fromEntries(photos.map((p, i) => [`photo/${i + 1}`, p.sha256])),
    reads: styleBibleReads("bible", bible),
    promptText: [
      args.subject,
      args.checkPhotos
        ? photoViewPrompt(args.subject, description, "photo 1", photos.length)
        : turnaroundPrompt(bible.value, args.subject, 1, candidates, photos.length, {
            ...(routes[TURNAROUND_OPERATION]?.size !== undefined && {
              routeSize: routes[TURNAROUND_OPERATION]?.size,
            }),
            tiered: routes[TURNAROUND_OPERATION]?.imageModel !== undefined,
          }),
    ],
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: args.checkPhotos ? 0 : candidates,
  });
  return {
    bible,
    bibleDoc,
    profile,
    photos,
    providers,
    routes,
    capUsd,
    candidates,
    description,
    layout,
    perCall,
    work,
  };
}

export const turnaroundCommand = defineCommand<TurnaroundArgs>({
  name: "turnaround",
  tool: "turnaround",
  summary: "turn a subject's photos into turnaround candidates for a person to pick",
  details: `Asks the turnaround route's model, once per candidate, to redraw the subject alone from its
photos (which may show it in a scene) as one sheet of four views (front, three-quarter, side,
back) in the bible's look within the cost cap in USD; a flat subject, whose side view would be an
edge-on line, gets three (no side). The sheet's cells follow the subject's declared bounds in the
bible. Each sheet is cut on its exact grid and each view is matted; a candidate is rejected, with
its reasons kept, when a cell is empty, a figure touches its cell's edge, or a matte leaves a
background edge (--max-halo, default 0.005). One decision per view asks whether it shows the
subject alone (turnaround:not-subject); the check is measured, so it rejects a candidate on the
model it was measured on and stays advisory on any other (docs/decisions.md).
Writes each candidate's sheet and views, turnaround.json and contact.png in the run directory;
exits 5 qa_found_nothing when no candidate passes.
The photos are read where they are and go only to the turnaround route's provider (the
reference-view route's for ${CHECK_PHOTOS_FLAG}); the records name each by a label, sha256, media
type and region when one is given, never its path. A photo is cropped, shown and sent as displayed
(a HEIC's rotation, a JPEG's EXIF orientation) and without its metadata (EXIF, XMP, IPTC: where
and when it was taken, and the device); its record keeps the file's own sha256 and type.
The photos wanted, one per view (the shot list); a flat subject needs no side:
${SHOT_LIST_HELP}
${CHECK_PHOTOS_FLAG} judges which view each photo shows, one reference-view decision per photo, and
reports each wanted view as covered or missing (coverage, missing and each photo's view). It makes
no sheet, so only those decisions are forecast, confirmed and spent: run it before the sheets. A
profile of either side covers side; a close-up, or a subject cut off, hidden or curled up, covers
no view. The judgement is a model's and is not measured against labels, so it never refuses a
run: a view no photo shows is drawn from the others.
--dry-run prints the subject's shot list (plan.shots), the photos as the record names them, the
planned calls, the cost forecast, the photo check's own forecast (plan.photoCheck) and the spend
left under the daily and work-item limits, writes nothing and needs no key.
A person then picks one candidate with pick --run (no --target), which writes its views beside
the bible and sets the subject's identity lock (docs/turnaround.md).`,
  input: {
    type: "object",
    properties: {
      subject: { type: "string", description: "the subject's id", placeholder: "<id>" },
      photo: {
        type: "array",
        items: { type: "string" },
        description:
          "a photo of the subject, as a PNG, JPEG, HEIC or HEIF; repeat for each photo; <file>#xywh=<x>,<y>,<w>,<h> or <file>#xywh=percent:<x>,<y>,<w>,<h> uses only that region; #mask=<mask.png>, or &mask=<mask.png> after the box, keeps only the pixels the mask includes",
        placeholder: "<file>",
      },
      bible: {
        type: "string",
        description: "the style bible (BIBLE.md); pick writes the picked views beside it",
        placeholder: "<BIBLE.md>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      candidates: {
        type: "number",
        description: "how many candidate sheets to ask for",
        default: DEFAULT_TURNAROUND_CANDIDATES,
      },
      cap: {
        type: "number",
        description:
          "the run's cost cap in USD; at most, and by default, the settings' caps.runUsd",
        placeholder: "<usd>",
      },
      maxHalo: {
        type: "number",
        minimum: 0,
        description:
          "the matte checks' limit, 0 to 1: the share of a view's edge pixels that may keep the background colour (default 0.005)",
        placeholder: "<fraction>",
      },
      checkPhotos: {
        type: "boolean",
        description:
          "judge which view each photo shows and report each wanted view as covered or missing; makes no sheet",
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
      runs: RUNS_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["subject", "photo", "bible", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const ledger = spendLedger(ctx, args.workItem);
    const {
      bible,
      bibleDoc,
      profile,
      photos,
      providers,
      routes,
      capUsd,
      candidates,
      description,
      layout,
      perCall,
      work,
    } = await prepare(args, ctx);
    if (args.dryRun) {
      const shots = shotList(layout);
      const estimateUsd = perCall.reduce((sum, c) => sum + c.estimatedCostUsd, 0);
      // The photo check's own forecast, beside the sheets': what running it first would cost.
      const checkCalls = planPhotoCheck(photos.length, routes, false);
      const photoCheck = {
        flag: CHECK_PHOTOS_FLAG,
        argument: CHECK_PHOTOS_ARGUMENT,
        planned: args.checkPhotos === true,
        ...(checkCalls[0] !== undefined && {
          operation: checkCalls[0].operation,
          model: checkCalls[0].model,
          calls: checkCalls.length,
          estimateUsd: checkCalls.reduce((sum, c) => sum + c.estimatedCostUsd, 0),
          paid: paidBy(providers, jobsOf(checkCalls, routes)),
        }),
      };
      const plan = {
        kind: args.checkPhotos ? "turnaround-photo-check" : "turnaround",
        shots,
        photos: photoRecords(photos),
        photoCheck,
        calls: perCall.length,
        perCall,
        estimateUsd,
        capUsd,
        withinCap: estimateUsd <= capUsd + 1e-9,
      };
      const human = [
        args.checkPhotos
          ? `dry run: photo check of ${args.subject}, ${photos.length} photo(s), no sheet, nothing spent`
          : `dry run: ${candidates} turnaround sheet(s) of ${args.subject} from ${photos.length} photo(s), nothing spent`,
        "photos wanted (plan.shots):",
        ...shots.map((shot) => `  ${shot.view}: ${shot.guidance}`),
        "planned calls:",
        ...perCall.map(
          (c) =>
            `  ${c.operation}  ${c.model}${c.thinkingLevel ? ` (thinking ${c.thinkingLevel})` : ""}  ~${usd(c.estimatedCostUsd)}`,
        ),
        `forecast ${usd(estimateUsd)} against a $${capUsd.toFixed(2)} cap` +
          (plan.withinCap ? "" : " (over the cap)"),
        ...(!args.checkPhotos && photoCheck.estimateUsd !== undefined
          ? [
              `${CHECK_PHOTOS_FLAG} first says which of those views the photos cover: ${photoCheck.calls} call(s), ~${usd(photoCheck.estimateUsd)}${photoCheck.paid ? "" : " (free provider)"}`,
            ]
          : []),
      ].join("\n");
      return dryRunOutcome(work, human, ledger.forProfile(profile.value), plan);
    }
    const runDir = ctx.run?.dir ?? work.runDir;
    if (args.checkPhotos) {
      const budget = new Budget(capUsd, ledgerFor(ledger, providers, profile.value));
      budget.check(
        perCall.reduce((sum, c) => sum + c.estimatedCostUsd, 0),
        `the photo check of ${photos.length} photo${photos.length === 1 ? "" : "s"}`,
      );
      const call = new Caller({ provider: providers, budget, routes, log: ctx.log });
      const check = await checkPhotos(call, { subject: args.subject, description, photos, layout });
      const fields = {
        runDir,
        subject: args.subject,
        ...check,
        spentUsd: budget.spentUsd,
        paid: work.paid,
      };
      const human = [
        `photo check of ${args.subject}: ${photos.length} photo(s), ${usd(budget.spentUsd)} spent, no sheet made`,
        ...check.photos.map(
          (p) =>
            `  ${p.label}  ${p.view}${p.probability !== undefined ? ` (p ${p.probability.toFixed(2)})` : ""}`,
        ),
        ...check.coverage.map((shot) =>
          shot.covered
            ? `  ${shot.view}  covered by ${shot.photos.join(", ")}`
            : `  ${shot.view}  missing: ${shot.guidance}`,
        ),
      ].join("\n");
      return { exitCode: 0, fields, human };
    }
    const promptPolicy = ctx.run?.promptPolicy ?? work.promptPolicy;
    const record = await runTurnaround({
      subject: args.subject,
      photos,
      bible: bible.value,
      biblePath: bibleDoc.path,
      bibleSha256: bibleDoc.hash,
      profile: profile.value,
      routes,
      provider: providers,
      ledger,
      capUsd,
      runDir,
      candidates,
      ...(args.maxHalo !== undefined && { maxHaloFraction: args.maxHalo }),
      ...(promptPolicy !== undefined && { promptPolicy }),
      log: ctx.log,
    });
    const fields = { runDir, ...record };
    const human = [
      `turnaround of ${record.subject}: $${record.spentUsd.toFixed(4)} spent`,
      ...record.candidates.map((c) => {
        const failed = c.reasons.filter((r) => !r.passed).map((r) => r.reason);
        return (
          `  ${c.id}  ${c.passed ? "passed" : "rejected"}  ${usd(c.costUsd)}` +
          (failed.length > 0 ? `  ${failed.join("; ")}` : "")
        );
      }),
      ...(record.contactSheet ? [`contact sheet: ${runDir}/${record.contactSheet}`] : []),
    ].join("\n");
    if (record.candidates.some((c) => c.passed)) return { exitCode: 0, fields, human };
    return refusal("qa_found_nothing", "no turnaround candidate passed its checks", fields, human);
  },
});
