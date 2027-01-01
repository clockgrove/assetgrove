import { recordLocation } from "../library/picked.ts";
import { editStyleReferences } from "../style-references.ts";
import { loadSourceReference } from "../image/region.ts";
import { runCapParts } from "../budget.ts";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_FIX_CAP_USD,
  parseAnchor,
  planFrameFix,
  runFixFrame,
  directStripTarget,
} from "../animation/commands.ts";
import { formatReport } from "../animation/run.ts";
import { checkCommandSpec } from "../kind-schemas.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { InputError } from "../errors.ts";
import { specForQa, loadProfile, loadStyleBible } from "../inputs.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { dryRunOutcome, withPolicyCalls, formatCalls } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  buildWorkPlan,
  jobsOf,
  paidBy,
  routesOf,
} from "../runs/plan.ts";

interface FixFrameArgs {
  strip: string;
  family: string;
  profile: string;
  frame: number;
  from?: number;
  keyPose?: string;
  out: string;
  subject?: string;
  spec?: string;
  note?: string;
  provenance?: string;
  bible?: string;
  anchor?: string;
  cap?: number;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
}

/** The plan step: the strip's inputs, the one edit call and the WorkPlan, with no call made. */
async function prepare(args: FixFrameArgs, ctx: RunContext) {
  if ((args.from === undefined) === (args.keyPose === undefined)) {
    throw new InputError("give exactly one of --from <frame> or --key-pose <image>");
  }
  const keyPoseHash =
    args.keyPose !== undefined
      ? (await loadSourceReference(args.keyPose, "--key-pose", "approved key pose")).sha256
      : undefined;
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings, DEFAULT_FIX_CAP_USD);
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const profile = await loadProfile(args.profile);
  const anchor = parseAnchor(args.anchor);
  const spec = await specForQa(args.spec);
  if (spec.raw) checkCommandSpec(spec.raw, profile.value, ctx.extensions ?? CORE_REGISTRY);
  const subject = args.subject ?? spec.subject;
  const target = await directStripTarget({
    path: args.strip,
    family: args.family,
    profile: profile.value,
    ...(subject !== undefined && { subject }),
    ...(anchor !== undefined && { anchor }),
    ...(spec.gait !== undefined && { gait: spec.gait }),
    // The spec's template is its own family's.
    ...(spec.template !== undefined &&
      (spec.family === undefined || spec.family === args.family) && {
        template: spec.template,
      }),
  });
  const plan = planFrameFix(routes, capUsd, target);
  const jobs = jobsOf(plan.perCall, routes);
  const choice = await editStyleReferences({
    route: routes["edit"],
    spec: {
      ...(spec.raw ?? { kind: "sprite-strip", assetId: target.subject }),
      ...(subject && { subject }),
    },
    stateDir: ctx.settings.stateDir,
    biblePath: args.bible,
    projectFrom: dirname(resolve(args.strip)),
    ownPaths: args.keyPose ? [args.keyPose] : [],
  });
  const work = await buildWorkPlan(fixFrameCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["strip", "profile", "spec", "keyPose", "provenance", "bible"],
    // The key pose goes to the edit call alone.
    ...(choice.plan && { styleReferences: choice.plan }),
    sends: [
      ...(choice.sends ?? []),
      { path: args.strip },
      ...(args.keyPose !== undefined
        ? [
            {
              path: args.keyPose,
              option: "--key-pose",
              routes: routesOf(jobs.filter((j) => j.operation === "edit")),
            },
          ]
        : []),
    ],
    ...(keyPoseHash !== undefined && { hashes: { keyPose: keyPoseHash } }),
    // Without --provenance the fix follows the picked record, then a loose sidecar.
    reads: {
      ...choice.reads,
      ...(target.timingPath && { timing: target.timingPath }),
      ...(target.cardPath && { card: target.cardPath }),
      provenance: recordLocation(args.strip).path,
    },
    // The edit prompt names the family and the subject and carries the note.
    promptText: [args.family, args.subject, args.note].filter((t) => t !== undefined),
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: 1,
  });
  return { capUsd, providers, routes, profile, target, plan, work, choice };
}

export const fixFrameCommand = defineCommand<FixFrameArgs>({
  name: "fix-frame",
  tool: "fix_frame",
  summary: "regenerate one bad frame of a strip by a reference-guided edit within a cost cap",
  details: `Edits frame <n> (1-based) with one reference-guided edit call, from an approved neighbour
frame (--from) or the approved key pose (--key-pose), within the cost cap in USD. When the edited
figure's candidate scales (area, height, head box) register to different pixels and the strip has
another frame to draw beside it, one fix-scale decision call then picks the scale at which the
character matches the surrounding frames; the edit and that decision are reserved against the cap
together before the first call. Only that frame changes. Writes the fixed strip, its provenance
(the strip's own, with the calls and a fixes entry added) and its QA report and previews into
--out. --provenance (default the picked record or <strip>.provenance.json) is the strip's own provenance
or the record recipe or op wrote for it; any other file is refused (exit 2) before the call. Never
writes into a target and never sets a review value. --spec reads the asset spec's gait, template
(and subject) for that QA. A family whose spec declares no template and that no template is named
for first costs one motion-template decision, which picks the registration pin and the QA's
template.
Give exactly one of --from and --key-pose.
--dry-run prints the planned calls (the edit, the fix-scale decision and any motion-template
decision), the forecast and the spend left under the daily and work-item
limits, and needs no key.`,
  input: {
    type: "object",
    properties: {
      strip: {
        type: "string",
        description: "the sprite strip holding the bad frame",
        placeholder: "<strip.png>",
      },
      family: {
        type: "string",
        description: "the animation family of the strip",
        placeholder: "<name>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      frame: {
        type: "integer",
        minimum: 1,
        description: "the frame to regenerate, counted from 1",
        placeholder: "<n>",
      },
      from: {
        type: "integer",
        minimum: 1,
        description: "the approved neighbour frame to edit from",
        placeholder: "<n>",
      },
      keyPose: {
        type: "string",
        description:
          "the approved key pose to edit from; <file>#xywh=<x>,<y>,<w>,<h> or <file>#xywh=percent:<x>,<y>,<w>,<h> uses only that region; #mask=<mask.png>, or &mask=<mask.png> after the box, keeps only the pixels the mask includes",
        placeholder: "<image>",
      },
      out: {
        type: "string",
        description: "where the fixed strip and reports are written",
        placeholder: "<directory>",
      },
      subject: {
        type: "string",
        description: "the subject the strip shows",
        placeholder: "<name>",
      },
      spec: {
        type: "string",
        description: "the asset spec; supplies the gait, template and subject",
        placeholder: "<spec.json>",
      },
      note: { type: "string", description: "a note for the edit call", placeholder: "<text>" },
      provenance: {
        type: "string",
        description: "the strip's own provenance record",
        placeholder: "<strip>.provenance.json",
      },
      bible: {
        type: "string",
        description: "the style bible (BIBLE.md)",
        placeholder: "<BIBLE.md>",
      },
      anchor: { type: "string", description: "the anchor point of the frames", placeholder: "x,y" },
      cap: {
        type: "number",
        description: "the run's cost cap in USD",
        default: DEFAULT_FIX_CAP_USD,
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
      round: ROUND_PROPERTY,
      runs: RUNS_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["strip", "family", "profile", "frame", "out"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "out" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const index = args.frame;
    const neighbour = args.from;
    const keyPose = args.keyPose;
    const { capUsd, providers, routes, target, plan, work, choice } = await prepare(args, ctx);
    if (args.dryRun) {
      const perCall = withPolicyCalls(work, plan.perCall);
      const human = [
        `dry run: fix frame ${index}, ${perCall.length} planned call(s), nothing spent`,
        ...formatCalls(work, perCall),
      ].join("\n");
      return dryRunOutcome(work, human, spendLedger(ctx, args.workItem), {
        ...plan,
        perCall,
        calls: perCall.length,
      });
    }
    const bible = args.bible !== undefined ? (await loadStyleBible(args.bible)).value : undefined;
    const result = await runFixFrame({
      inputFiles: [
        args.profile,
        args.spec,
        args.bible,
        args.providerScript,
        target.cardPath,
        target.timingPath,
        ...Object.values(choice.reads ?? {}),
      ].filter((x) => x !== undefined),
      styleReferences: choice.references,
      target,
      index,
      from: keyPose !== undefined ? { keyPose } : { neighbour: neighbour as number },
      ...(args.note !== undefined && { note: args.note }),
      ...(args.provenance !== undefined && { provenancePath: args.provenance }),
      ...(bible !== undefined && { bible: { version: bible.version, palette: bible.palette } }),
      outDir: resolve(args.out),
      routes,
      capUsd,
      ledger: spendLedger(ctx, args.workItem),
      provider: { provider: providers, name: providers.billing.providerId },
    });
    const human = [
      `fixed frame ${index} of ${target.family} with ${result.fix.model} (request ${result.fix.requestId}), $${result.spentUsd.toFixed(4)} spent`,
      `wrote ${result.stripPath}`,
      `wrote ${result.provenancePath}`,
      ...formatReport(result.qa.report),
      `  onion skin ${result.qa.files.onion}`,
      `  preview ${result.qa.files.preview}`,
    ].join("\n");
    return {
      exitCode: 0,
      fields: {
        stripPath: result.stripPath,
        provenancePath: result.provenancePath,
        fix: result.fix,
        spentUsd: result.spentUsd,
        qa: { ...result.qa.report, files: result.qa.files },
      },
      human,
    };
  },
});
