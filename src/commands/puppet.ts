import { digestOf } from "../confirm/index.ts";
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
  liftPrompt,
  inspection,
  consensus,
  type Inspect,
  type EditKey,
  pinImage,
  pinPrompt,
  readPins,
  validPins,
} from "../puppet/stage.ts";
import { frame, lift, finish, isolated } from "../puppet/cut.ts";
import { currentPuppet, stagePuppet, reusePaint, readPaint } from "../puppet/store.ts";
import { loadReference, sha256 } from "../request.ts";
import { PUPPET_READERS, imageCallEstimateUsd, visionForecastUsd } from "../routes.ts";
import {
  buildWorkPlan,
  DRY_RUN_PROPERTY,
  DEFAULT_RUNS,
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
  const animal = !!args.quadruped;
  const { edit } = providers.routes;
  const readerLimits = { maxOutputTokens: args.quadruped ? 8000 : 4000 };
  const question = args.quadruped ? animalPrompt : pinPrompt;
  const readers = PUPPET_READERS.map((operation) => {
    const route = providers.routes[operation]!;
    const job = jobOf(operation, route);
    job.estimatedCostUsd =
      visionForecastUsd(route, {
        promptBytes: Buffer.byteLength(question),
        images: 3,
        ...readerLimits,
      }) ?? route.estimatedCostUsd;
    return job;
  });
  if (readers[0]!.model === readers[1]!.model)
    throw new InputError(
      "Choose distinct vision models for routes.puppet-pins-a and routes.puppet-pins-b",
    );
  if (args.quadruped && args.held) throw new InputError("A quadruped cannot hold an object");
  const clean = providers.routes["puppet-clean"]!;
  const family = digestOf({
    subject: args.subject,
    side: side.sha256,
    view: ref.view,
    version: lock.version,
    held: args.held,
    animal,
    style,
    edit: jobOf("edit", edit),
    check: jobOf("puppet-clean", clean),
  });
  const round = args.round ?? 1;
  const prior = await reusePaint(resolve(args.runs ?? DEFAULT_RUNS), family, round);
  const inspect: Inspect[] =
    prior?.state.repaint ??
    (animal ? ["body", "head", "arm", "thigh", "tail"] : ["body", "head", "arm", "thigh"]);
  const keys: EditKey[] = prior
    ? inspect
    : animal
      ? ["body", "group", "open"]
      : ["body", "arm", "group", "open"];
  if (!prior && args.held) keys.push("held");
  const prompts = keys.map((k) => liftPrompt(k, animal, args.held));
  const questions = inspect.map((k) => inspection(k, animal));
  const jobs = [
    ...keys.map((key) => ({
      ...jobOf("edit", edit),
      purpose:
        key === "group"
          ? animal
            ? "head, both near legs and tail"
            : "head and near leg"
          : key === "held"
            ? "held object"
            : key === "open"
              ? "open mouth"
              : key,
      estimatedCostUsd: imageCallEstimateUsd(edit, 1),
    })),
    ...inspect.map((purpose) => ({ ...jobOf("puppet-clean", clean), purpose })),
    ...readers,
  ];
  const work = await buildWorkPlan(puppetCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["bible", "profile"],
    hashes: { side: side.sha256, ...(prior && { previous: digestOf(prior.state) }) },
    sends: [{ path: join(doc.dir, ref.path), option: "--bible" }],
    promptText: [
      ...prompts,
      ...questions.flatMap((q) => [q.prompt, q.question.instructions]),
      question,
    ],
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
    left: ref.view === "left",
    animal,
    keys,
    inspect,
    prior,
    round,
    family,
    prompts,
    questions,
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
    "Lift parts from the approved picture, inspect them and ask two vision models for pins. Inspect review.png before pick. Use puppet-edit to adjust the rig locally.",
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
      left,
      animal,
      keys,
      inspect,
      prior,
      round,
      family,
      prompts,
      questions,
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
      jobs.map(({ operation, model, estimatedCostUsd, purpose }) => ({
        purpose,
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
      "puppet edits, checks and joint readings",
    );
    const calls: CallRecord[] = [];
    const caller = new Caller({
      provider: providers,
      budget,
      routes: providers.routes,
      log: ctx.log,
    });
    const raster = frame(decodeImage(side.bytes), left);
    const reference = pinImage(raster, "approved");
    const reused = prior && (await readPaint(prior));
    const images = await collectCalls(calls, () =>
      concurrentCalls(prompts.map((prompt) => () => caller.image("edit", prompt, [reference]))),
    );
    const editHashes: Record<string, string> = { ...prior?.state.provenance.editHashes };
    const edits = Object.fromEntries(
      keys.map((key, i) => {
        const bytes = images[i]!.bytes;
        editHashes[key] = sha256(bytes);
        return [key, decodeImage(bytes)];
      }),
    );
    const raw = reused ?? lift(raster, edits, style, animal);
    if (prior)
      for (const part of inspect) raw[part] = isolated(edits[part]!, raster, style, animal, part);
    const decisions = await collectCalls(calls, () =>
      concurrentCalls(
        inspect.map((part, i) => async () => {
          const { prompt, question } = questions[i]!;
          const { result } = await caller.decide(
            "puppet-clean",
            prompt,
            [pinImage(raw[part]!, part)],
            question,
          );
          if (result.answer.type !== "boolean")
            throw new InputError("Expected a Boolean puppet decision");
          return result.answer.probability >= 0.5;
        }),
      ),
    );
    const repaint = inspect.filter((_, i) => decisions[i]);
    const inputs = [reference, pinImage(raw.arm, "arm"), pinImage(raw.thigh, "thigh")];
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
                  accept: (text) => validPins(text, animal),
                }),
                raster,
                animal,
              ),
        ),
      ),
    );
    const { joints, warnings, mouth } = consensus(answers[0]!, answers[1]!, raster.height);
    const lifted = finish(raster, raw, mouth, animal);
    const { rig, parts } = measure(lifted, joints);
    const previous = prior?.state.provenance;
    const provenance = {
      ...provenanceOf(
        { kind: "puppet" },
        [...(previous?.calls ?? []), ...calls],
        [previous?.prompt, ...prompts].filter(Boolean).join("\n"),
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
      editHashes,
      answers,
    };
    const staged = await stagePuppet(
      runDir,
      {
        rig,
        warnings,
        repaint,
        family,
        round,
        profile: profile.value,
        profilePath: resolve(args.profile),
        provenance,
      },
      raw,
      lifted,
      parts,
      raster,
    );
    return {
      exitCode: 0,
      fields: { runDir, candidate: "c1", ...staged, spentUsd: budget.spentUsd, paid: work.paid },
      human: summary(staged),
    };
  },
});
