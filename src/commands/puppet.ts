import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { styleBibleOf } from "../bible-view.ts";
import { provenanceOf } from "../loop.ts";
import { DIGITAL_SOURCE_TYPES } from "../metadata.ts";
import { loadBible } from "../bible.ts";
import { Budget, runCapParts } from "../budget.ts";
import { Caller, collectCalls, concurrentCalls } from "../calls.ts";
import { InputError } from "../errors.ts";
import { decodeImage } from "../image/raster.ts";
import { loadProfile } from "../inputs.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { faultLabels } from "../puppet/labels.ts";
import { measure } from "../puppet/measure.ts";
import {
  animalPrompt,
  cut,
  pinImage,
  pinPrompt,
  readPins,
  validPins,
  sheetPrompt,
} from "../puppet/stage.ts";
import { currentPuppet, stagePuppet } from "../puppet/store.ts";
import { loadReference, sha256 } from "../request.ts";
import { PUPPET_READERS, imageCallEstimateUsd, visionForecastUsd } from "../routes.ts";
import {
  buildWorkPlan,
  DRY_RUN_PROPERTY,
  jobOf,
  paidBy,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
} from "../runs/plan.ts";
import { ledgerFor } from "../spend.ts";
import { resolveStyle } from "../style.ts";
import type { CallRecord } from "../types.ts";
import { dryRunOutcome, formatCalls, withPolicyCalls } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";

interface Args {
  subject: string;
  bible: string;
  profile: string;
  held?: string;
  quadruped?: boolean;
  cap?: number;
  workItem?: string;
  providerScript?: string;
  runs?: string;
  round?: number;
  dryRun?: boolean;
}

async function prepare(args: Args, ctx: RunContext) {
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const [doc, profile, providers] = await Promise.all([
    loadBible(args.bible),
    loadProfile(args.profile),
    providerSet(args.providerScript, ctx),
  ]);
  const bible = styleBibleOf(doc);
  const style = resolveStyle(profile.value.style, bible.palette);
  const lock = doc.data.identities[args.subject];
  const approved = [lock?.turnaround, ...(lock?.references ?? [])];
  const ref = doc.data.anchors.positive.find(
    (a) =>
      a.subject === args.subject &&
      approved.includes(a.path) &&
      (a.view === "left" || a.view === "right"),
  );
  if (!lock?.approved || !ref)
    throw new InputError("puppet needs an approved identity with a side view from turnaround");
  if (lock.use === "local" || ref.use === "local")
    throw new InputError("the approved side view is local only");
  const side = await loadReference(ref.path, "approved side", doc.dir);
  const raster = decodeImage(side.bytes);
  const { sheet } = providers.routes;
  const readerLimits = { maxOutputTokens: args.quadruped ? 8000 : 4000 };
  const question = args.quadruped ? animalPrompt : pinPrompt;
  const readers = PUPPET_READERS.map((operation) => {
    const route = providers.routes[operation]!;
    const job = jobOf(operation, route);
    job.estimatedCostUsd =
      visionForecastUsd(route, {
        promptBytes: Buffer.byteLength(question),
        images: args.quadruped ? 8 : 3,
        ...readerLimits,
      }) ?? route.estimatedCostUsd;
    return job;
  });
  if (readers[0]!.model === readers[1]!.model)
    throw new InputError(
      "Choose distinct vision models for routes.puppet-pins-a and routes.puppet-pins-b",
    );
  if (args.quadruped && args.held) throw new InputError("A quadruped cannot hold an object");
  const prompt = sheetPrompt(args.held, args.quadruped);
  const jobs = [
    jobOf("sheet", { ...sheet, estimatedCostUsd: imageCallEstimateUsd(sheet, 1) }),
    ...readers,
  ];
  const work = await buildWorkPlan(puppetCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["bible", "profile"],
    hashes: { side: side.sha256 },
    sends: [{ path: join(doc.dir, ref.path), option: "--bible" }],
    promptText: [prompt, question],
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: 1,
  });
  return {
    doc,
    bible,
    style,
    profile,
    providers,
    side,
    raster,
    prompt,
    question,
    readerLimits,
    readers,
    work,
    jobs,
    capUsd,
    version: lock.version,
  };
}

function summary(staged: Awaited<ReturnType<typeof currentPuppet>>) {
  return [
    `puppet c1, review ${staged.review}, play ${staged.animation}`,
    ...staged.warnings,
    ...faultLabels(staged.rig, staged.faults),
  ].join("\n");
}

export const puppetCommand = defineCommand<Args>({
  name: "puppet",
  tool: "puppet",
  summary: "stage a jointed side-view puppet from a picked turnaround",
  details:
    "Paint one sheet, measure the limbs and ask two vision models for pins. Inspect review.png before pick. Use puppet-edit to adjust the rig locally.",
  input: {
    type: "object",
    properties: {
      subject: { type: "string", description: "approved subject id" },
      bible: { type: "string", description: "style bible with the picked side view" },
      profile: { type: "string", description: "target profile" },
      quadruped: { type: "boolean", description: "four-legged animal with a tail" },
      held: { type: "string", description: "optional object for the near hand" },
      cap: { type: "number", description: "run cost limit in USD" },
      workItem: { type: "string", description: "spend ledger work item" },
      providerScript: { type: "string", description: "scripted provider module" },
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
  async replayFinished(_args, stored, plan) {
    if (stored.exitCode !== 0) return stored;
    const staged = await currentPuppet(plan.runDir);
    return { ...stored, fields: { ...stored.fields, ...staged }, human: summary(staged) };
  },
  async run(args, ctx) {
    const {
      doc,
      bible,
      style,
      profile,
      providers,
      side,
      raster,
      prompt,
      question,
      readerLimits,
      readers,
      work,
      jobs,
      capUsd,
      version,
    } = await prepare(args, ctx);
    const ledger = spendLedger(ctx, args.workItem);
    const perCall = withPolicyCalls(
      work,
      jobs.map(({ operation, model, estimatedCostUsd }) => ({
        operation,
        model,
        estimatedCostUsd,
      })),
    );
    if (args.dryRun)
      return dryRunOutcome(work, formatCalls(work, perCall).join("\n"), ledger, {
        kind: "puppet",
        calls: perCall.length,
        perCall,
      });
    const runDir = ctx.run?.dir ?? work.runDir;
    const budget = new Budget(capUsd, ledgerFor(ledger, providers, profile.value));
    budget.check(
      jobs.reduce((sum, j) => sum + j.estimatedCostUsd, 0),
      "puppet sheet and pin readings",
    );
    const calls: CallRecord[] = [];
    const caller = new Caller({
      provider: providers,
      budget,
      routes: providers.routes,
      log: ctx.log,
    });
    const image = await collectCalls(calls, () => caller.image("sheet", prompt, [side]));
    await writeFile(join(runDir, "sheet.png"), image.bytes);
    const parts = cut(decodeImage(image.bytes), style, !!args.held, args.quadruped);
    const inputs = [side, pinImage(parts.body, "body"), pinImage(parts.head, "head")];
    if (parts.tail)
      inputs.push(
        pinImage(parts.tail, "tail"),
        ...(["arm", "forearm", "thigh", "shin"] as const).map((key) => pinImage(parts[key], key)),
      );
    const answers = await collectCalls(calls, () =>
      concurrentCalls(
        readers.map(
          ({ operation }) =>
            async () =>
              readPins(
                await caller.vision(operation, question, inputs, {
                  ...readerLimits,
                  json: true,
                  requireComplete: true,
                  accept: (text) => validPins(text, !!parts.tail),
                }),
                parts,
              ),
        ),
      ),
    );
    const [a, b] = [answers[0]!, answers[1]!];
    const approved = a.build &&
      b.build && {
        head: (a.build.head + b.build.head) / 2,
        legs: (a.build.legs + b.build.legs) / 2,
        bodyWidth: (a.build.bodyWidth + b.build.bodyWidth) / 2,
        legWidth: (a.build.legWidth + b.build.legWidth) / 2,
      };
    const legs = (a.sideLegFraction + b.sideLegFraction) / 2;
    function average(x?: number, y?: number) {
      return x !== undefined && y !== undefined ? (x + y) / 2 : (x ?? y);
    }
    const { rig, warnings } = measure(
      parts,
      a.joints,
      b.joints,
      a.pins && b.pins ? [a.pins, b.pins] : undefined,
      approved,
      a.neckMask?.length ? a.neckMask : b.neckMask,
      parts.tail
        ? {
            legs,
            body: average(a.sideBodyFraction, b.sideBodyFraction),
            length: average(a.bodyWidth, b.bodyWidth),
          }
        : undefined,
    );
    const staged = await stagePuppet(
      runDir,
      rig,
      parts,
      raster,
      legs,
      warnings,
      profile.value,
      resolve(args.profile),
      {
        ...provenanceOf(
          { kind: "puppet" },
          calls,
          prompt,
          { subject: args.subject, held: args.held },
          bible,
          profile.value,
          undefined,
          doc.dir,
        ),
        digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
        subject: args.subject,
        version,
        side: side.sha256,
        sheetSha256: sha256(image.bytes),
        answers,
      },
    );
    return {
      exitCode: 0,
      fields: { runDir, candidate: "c1", ...staged, spentUsd: budget.spentUsd, paid: work.paid },
      human: summary(staged),
    };
  },
});
