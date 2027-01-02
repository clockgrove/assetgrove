import { nativeAlphaRoute } from "../image-output.ts";
import { currentPromptPolicy } from "../runs/journal.ts";
import { resolveStyle } from "../style.ts";
import { requireVideoDecodeApproval } from "../animation/video-decode.ts";
import { loadBible } from "../bible.ts";
import { Budget, runCapParts } from "../budget.ts";
import { Caller } from "../calls.ts";
import { gateOf } from "../confirm/index.ts";
import { InputError } from "../errors.ts";
import { loadProfile, loadStyleBible } from "../inputs.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { ledgerFor } from "../spend.ts";
import {
  CHECK_PHOTOS_ARGUMENT,
  CHECK_PHOTOS_FLAG,
  SHOT_LIST_HELP,
  checkPhotos,
  checkedPhoto,
  frameViewPrompt,
  judgeView,
  photoViewPrompt,
  planPhotoCheck,
  shotList,
} from "../turnaround-photos.ts";
import {
  FRAME_CANDIDATES,
  SAMPLE_RATE,
  VIDEO_FLAG,
  VIDEO_SAMPLE_ARGS,
  chooseFrames,
  loadVideos,
  sampleVideo,
} from "../turnaround-video.ts";
import type { LoadedVideo } from "../turnaround-video.ts";
import {
  DEFAULT_TURNAROUND_CANDIDATES,
  TURNAROUND_OPERATION,
  layoutViews,
  loadPhotos,
  photoRecords,
  planTurnaround,
  turnaroundLayout,
  runTurnaround,
  turnaroundPrompt,
} from "../turnaround.ts";
import { dryRunOutcome, refusal, usd, withPolicyCalls, formatCalls } from "./result.ts";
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
  photo?: string[];
  video?: string[];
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
  const photos = await loadPhotos(args.photo ?? []);
  const videos = await loadVideos(args.video ?? []);
  if (photos.length + videos.length === 0)
    throw new InputError(`a turnaround needs at least one --photo or ${VIDEO_FLAG}`);
  // A video is sampled by the developer's approved FFmpeg: refused now, before any spend.
  if (videos.length > 0)
    await requireVideoDecodeApproval(gateOf(ctx), process.cwd(), VIDEO_SAMPLE_ARGS);
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const entry = bible.value.subjects?.[args.subject];
  const description = entry?.description;
  const layout = turnaroundLayout(
    entry?.bounds,
    args.checkPhotos ? undefined : routes[TURNAROUND_OPERATION],
  );
  // Each video's candidate frames are judged, one decision each, to choose its frames.
  const frameCalls =
    videos.length > 0 ? planPhotoCheck(videos.length * FRAME_CANDIDATES, routes) : [];
  // --check-photos plans the photo check alone: no sheet, so no sheet call is forecast or confirmed.
  const perCall = [
    ...(args.checkPhotos
      ? planPhotoCheck(photos.length, routes)
      : planTurnaround(routes, candidates, layout)),
    ...frameCalls,
  ];
  const jobs = jobsOf(perCall, routes);
  const work = await buildWorkPlan(turnaroundCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["bible", "profile"],
    sends: [
      ...(args.photo ?? []).map((path) => ({ path, option: "--photo" })),
      ...(args.video ?? []).map((path) => ({ path, option: VIDEO_FLAG })),
    ],
    // The photos' and videos' hashes, not their paths: a path in `inputs` would be read as a
    // prompt file.
    hashes: Object.fromEntries([
      ...photos.map((p, i) => [`photo/${i + 1}`, p.sha256]),
      ...videos.map((v, i) => [`video/${i + 1}`, v.sha256]),
    ]),
    reads: styleBibleReads("bible", bible),
    promptText: [
      args.subject,
      ...(videos.length > 0 ? [frameViewPrompt(args.subject, description)] : []),
      args.checkPhotos
        ? photoViewPrompt(args.subject, description, "photo 1", photos.length)
        : turnaroundPrompt(bible.value, args.subject, 1, candidates, photos.length, {
            ...(routes[TURNAROUND_OPERATION]?.size !== undefined && {
              routeSize: routes[TURNAROUND_OPERATION]?.size,
            }),
            // Video frames are chosen later. Every ground has the same byte length.
            ...(!nativeAlphaRoute(routes[TURNAROUND_OPERATION]!) && { ground: "#000000" }),
            layout,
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
    videos,
    frameCalls,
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

/** Samples each video through the approved FFmpeg and chooses its frames, judged by `call` when given. */
async function videoFrames(
  videos: LoadedVideo[],
  ctx: RunContext,
  options: {
    subject: string;
    description: string | undefined;
    layout: ReturnType<typeof turnaroundLayout>;
    call?: Caller;
  },
) {
  const sampled = [];
  for (const video of videos)
    sampled.push(await sampleVideo(video, { gate: gateOf(ctx), projectDir: process.cwd() }));
  const { call } = options;
  const prompt = frameViewPrompt(options.subject, options.description);
  const chosen = await chooseFrames(
    sampled,
    layoutViews(options.layout),
    call && ((photo) => judgeView(call, prompt, photo, photo.path)),
  );
  const shots = shotList(options.layout);
  return {
    ...chosen,
    photos: chosen.frames.map((frame) => frame.photo),
    checked: chosen.frames.map((frame) => checkedPhoto(frame.photo, frame.judgement, shots)),
  };
}

export const turnaroundCommand = defineCommand<TurnaroundArgs>({
  name: "turnaround",
  tool: "turnaround",
  summary:
    "turn a subject's photos or walk-around video into turnaround candidates for a person to pick",
  details: `Asks the turnaround route's model, once per candidate, to redraw the subject alone from its
photos (which may show it in a scene) as one sheet of four views (front, three-quarter, side,
back) in the bible's look within the cost cap in USD; a flat subject, whose side view would be an
edge-on line, gets three (no side). The sheet's cells follow the subject's declared bounds in the
bible. Tiered models default to 2K. The turnaround route can set another tier.
Bounds choose the sheet ratio when present.
Each sheet is cut on its exact grid and each view is matted; a candidate is rejected, with
its reasons kept, when a cell is empty, a figure touches its cell's edge, the painted ground
differs from the requested colour or overlaps figure markings, or a matte leaves a
background edge (--max-halo, default 0.005). One decision per view asks whether it shows the
subject alone (turnaround:not-subject); the check is measured, so it rejects a candidate on the
model it was measured on and stays advisory on any other (docs/decisions/turnaround.md#turnarounds-subject-check-asks-per-view-wide-cells-keep-a-margin-flat-subjects-get-three-views).
One vision read per sheet flags wrong directions and missing held or worn items (turnaround:views).
These findings are advisory. Clean sheets come first and keep their original numbers.
Writes each candidate's sheet and views, turnaround.json and contact.png in the run directory;
exits 5 qa_found_nothing when no candidate passes.
The photos are read where they are and go only to the turnaround route's provider (the
reference-view route's for ${CHECK_PHOTOS_FLAG}); the records name each by a label, sha256, media
type and region when one is given, never its path. A photo is cropped, shown and sent as displayed
(a HEIC's rotation, a JPEG's EXIF orientation) and without its metadata (EXIF, XMP, IPTC: where
and when it was taken, and the device); its record keeps the file's own sha256 and type.
The photos wanted, one per view (the shot list); a flat subject needs no side:
${SHOT_LIST_HELP}
${VIDEO_FLAG} takes a walk-around video instead of, or beside, photos: a slow circle round the
subject. The developer's FFmpeg (audio.ffmpeg, else ffmpeg on PATH; approved once) samples it as displayed,
${SAMPLE_RATE} frames a second. The sharpest frame of each of ${FRAME_CANDIDATES} equal stretches is a
candidate; one reference-view decision per candidate (forecast) says which view it shows, and each
wanted view, either profile for the side, takes its sharpest candidate. A candidate that cuts the
subject off or shows only a part of it is never chosen. A chosen frame is sent and recorded as a
photo, labelled "video <n> at <t> s", with the video's sha256 and its time (frames).
${CHECK_PHOTOS_FLAG} judges which view each photo shows, one reference-view decision per photo, and
reports each wanted view as covered or missing (coverage, missing and each photo's view). It makes
no sheet, so only those decisions are forecast, confirmed and spent: run it before the sheets. A
profile of either side covers side; a close-up, or a subject cut off, hidden or curled up, covers
no view. The judgement is a model's and is not measured against labels, so it never refuses a
run: a view no photo shows is drawn from the others.
--dry-run prints the subject's shot list (plan.shots), the photos as the record names them, each
video's candidate frames by time (plan.frames: FFmpeg samples it; no decision is made, so their
views are said by ${CHECK_PHOTOS_FLAG} or the run), the planned calls, the cost forecast, the photo
check's own forecast (plan.photoCheck) and the spend left under the daily and work-item limits,
writes nothing and needs no key.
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
      video: {
        type: "array",
        items: { type: "string" },
        description:
          "a walk-around video of the subject, a slow circle round it, in any format FFmpeg reads (a phone's HEVC or H.264 QuickTime or MP4); repeat for each video; per view, a sharp frame judged to show the whole subject is chosen and sent as a photo; a #xywh= region or #mask= applies to every frame",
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
    required: ["subject", "bible", "profile"],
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
      videos,
      frameCalls,
      providers,
      routes,
      capUsd,
      candidates,
      description,
      layout,
      perCall,
      work,
    } = await prepare(args, ctx);
    const frameOptions = { subject: args.subject, description, layout };
    if (args.dryRun) {
      const shots = shotList(layout);
      const planned = withPolicyCalls(work, perCall);
      // The photo check's own forecast, beside the sheets': what running it first would cost.
      const views = [...planPhotoCheck(photos.length, routes, false), ...frameCalls];
      const checkCalls = args.checkPhotos ? planned : withPolicyCalls(work, views);
      const photoCheck = {
        flag: CHECK_PHOTOS_FLAG,
        argument: CHECK_PHOTOS_ARGUMENT,
        planned: args.checkPhotos === true,
        ...(views[0] !== undefined && {
          operation: views[0].operation,
          model: views[0].model,
          calls: checkCalls.length,
          estimateUsd: checkCalls.reduce((sum, c) => sum + c.estimatedCostUsd, 0),
          paid: paidBy(providers, jobsOf(checkCalls, routes)),
        }),
      };
      // Each video's candidate frames, sampled now; no decision is made, so no view is known.
      const frames = (await videoFrames(videos, ctx, frameOptions)).choices;
      const plan = {
        kind: args.checkPhotos ? "turnaround-photo-check" : "turnaround",
        shots,
        photos: photoRecords(photos),
        ...(frames.length > 0 && { frames }),
        photoCheck,
        calls: planned.length,
        perCall: planned,
      };
      const from = `${photos.length} photo(s)${videos.length > 0 ? ` and ${videos.length} video(s)` : ""}`;
      const human = [
        args.checkPhotos
          ? `dry run: photo check of ${args.subject}, ${from}, no sheet, nothing spent`
          : `dry run: ${candidates} turnaround sheet(s) of ${args.subject} from ${from}, nothing spent`,
        "photos wanted (plan.shots):",
        ...shots.map((shot) => `  ${shot.view}: ${shot.guidance}`),
        ...frames.map(
          (choice) =>
            `${choice.video}, ${choice.durationS} s, ${choice.sampled} frames sampled: ${choice.candidates.length} candidates to judge (plan.frames), at ${choice.candidates.map((c) => c.timeS.toFixed(2)).join(", ")} s`,
        ),
        "planned calls:",
        ...formatCalls(work, planned),
        ...(!args.checkPhotos && photoCheck.estimateUsd !== undefined
          ? [
              `${CHECK_PHOTOS_FLAG} first says which of those views the photos cover: ${photoCheck.calls} call(s), ~${usd(photoCheck.estimateUsd)}${photoCheck.paid ? "" : " (free provider)"}`,
            ]
          : []),
      ].join("\n");
      return dryRunOutcome(
        work,
        human,
        ledger,
        plan,
        args.checkPhotos ? undefined : resolveStyle(profile.value.style, bible.value.palette).color,
      );
    }
    const runDir = ctx.run?.dir ?? work.runDir;
    // One budget for the whole run: the frames' decisions and the sheets count against one cap.
    const budget = new Budget(capUsd, ledgerFor(ledger, providers, profile.value));
    const call = new Caller({ provider: providers, budget, routes, log: ctx.log });
    if (args.checkPhotos) {
      budget.check(
        perCall.reduce((sum, c) => sum + c.estimatedCostUsd, 0),
        `the photo check of ${photos.length} photo${photos.length === 1 ? "" : "s"}${videos.length > 0 ? ` and ${videos.length} video${videos.length === 1 ? "" : "s"}` : ""}`,
      );
      const video = await videoFrames(videos, ctx, { ...frameOptions, call });
      const check = await checkPhotos(call, {
        subject: args.subject,
        description,
        photos,
        frames: video.checked,
        layout,
      });
      const fields = {
        runDir,
        subject: args.subject,
        ...check,
        ...(video.choices.length > 0 && { frames: video.choices }),
        spentUsd: budget.spentUsd,
        paid: work.paid,
      };
      const human = [
        `photo check of ${args.subject}: ${photos.length} photo(s)${videos.length > 0 ? `, ${video.photos.length} video frame(s)` : ""}, ${usd(budget.spentUsd)} spent, no sheet made`,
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
    budget.check(
      perCall.reduce((sum, c) => sum + c.estimatedCostUsd, 0),
      `${candidates} turnaround sheet${candidates === 1 ? "" : "s"}${videos.length > 0 ? " and the videos' frame decisions" : ""}`,
    );
    const video = await videoFrames(videos, ctx, { ...frameOptions, call });
    if (photos.length + video.photos.length === 0)
      return refusal(
        "qa_found_nothing",
        "no frame of the video shows the whole subject; film it again, the whole subject in frame",
        { runDir, frames: video.choices, spentUsd: budget.spentUsd },
        `no frame of the video shows the whole subject: ${usd(budget.spentUsd)} spent, no sheet made`,
      );
    const promptPolicy = currentPromptPolicy(work.promptPolicy);
    const record = await runTurnaround({
      subject: args.subject,
      photos: [...photos, ...video.photos],
      bible: bible.value,
      biblePath: bibleDoc.path,
      bibleSha256: bibleDoc.hash,
      profile: profile.value,
      routes,
      provider: providers,
      ledger,
      capUsd,
      budget,
      ...(video.choices.length > 0 && { frames: video.choices }),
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
