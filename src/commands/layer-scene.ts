import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { Budget, runCapParts } from "../budget.ts";
import { Caller } from "../calls.ts";
import { InputError } from "../errors.ts";
import { decodeAs } from "../image/decode.ts";
import { buildLayers, liftGroups, lift, type Thing, type Cutout } from "../image/layers.ts";
import { sceneDepth } from "../image/scene-depth.ts";
import { sceneLight } from "../image/scene-light.ts";
import { encodePng, parseHex, type Raster } from "../image/raster.ts";
import { resampleTo } from "../image/resample.ts";
import { imageForecastUsd, languageImageSettings } from "../image-model.ts";
import { sourceRecord } from "../image/region.ts";
import { imagePricingForecastUsd, matchesRatio, requestedOutput } from "../image-output.ts";
import { loadProfile, readJson } from "../inputs.ts";
import { stageLayers, reviewLayers } from "../layer-output.ts";
import { loadAsset, locateAsset } from "../library/actions.ts";
import { sha256Hex } from "../library/canonical.ts";
import { readRecordInput, recordLocation } from "../library/picked.ts";
import { versionStatus } from "../library/review.ts";
import { findProvenance } from "../manifest.ts";
import { provenanceOf } from "../loop.ts";
import { modelEditSourceType, readRasterSourceType } from "../metadata.ts";
import { parseOrigin } from "../origin.ts";
import { checkLayout } from "../paths.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { loadReference, partReference, plainLayout } from "../request.ts";
import { visionForecastUsd } from "../routes.ts";
import { currentPromptPolicy } from "../runs/journal.ts";
import {
  buildWorkPlan,
  DRY_RUN_PROPERTY,
  jobOf,
  forecastOf,
  paidBy,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
} from "../runs/plan.ts";
import { ledgerFor } from "../spend.ts";
import { dryRunOutcome, formatWork, refusal } from "./result.ts";
import { defineCommand, type RunContext } from "./types.ts";

interface Args {
  source: string;
  things?: string;
  profile: string;
  target: string;
  cap?: number;
  workItem?: string;
  providerScript?: string;
  runs?: string;
  round?: number;
  dryRun?: boolean;
}

const maxOutputTokens = 16384;
const coordinate = z.int().nonnegative();
const scaleSchema = z.object({ vanish: z.int(), person: z.int().positive(), foot: coordinate });
const inventory = z.strictObject({
  ...scaleSchema.shape,
  things: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        x: coordinate,
        y: coordinate,
        width: z.int().positive(),
        height: z.int().positive(),
        grounded: z.boolean(),
        groundY: coordinate.optional(),
      }),
    )
    .min(1)
    .max(32),
});

function checked(input: unknown, { width, height }: Raster) {
  const scale = scaleSchema.safeParse(input);
  if (!scale.success || scale.data.foot > height || scale.data.foot <= scale.data.vanish)
    throw new InputError(
      "scene_scale: supply vanish, positive person and a foot line below vanish within the picture",
    );
  const parsed = inventory.safeParse(input);
  if (!parsed.success) throw new InputError(parsed.error.message);
  const { things } = parsed.data;
  if (new Set(things.map((t) => t.name)).size !== things.length)
    throw new InputError("Each thing needs a unique name");
  let area = 0;
  for (const t of things) {
    if (
      t.x + t.width > width ||
      t.y + t.height > height ||
      (t.groundY !== undefined && (t.groundY < t.y || t.groundY > t.y + t.height))
    )
      throw new InputError("Check box and ground line for " + t.name);
    area += t.width * t.height;
  }
  if (area > width * height * 3)
    throw new InputError("Tighten the boxes around the things to lift");
  return { things, scale: scale.data };
}

// A proposal is a draft. Preserve even an unusable answer for correction
// without another paid call. Only --things must pass checked().
function proposalFrom(text: string, { width, height }: Raster) {
  const fraction = z.number();
  const box = z.looseObject({
    x: fraction,
    y: fraction,
    width: fraction,
    height: fraction,
    groundY: fraction.nullish(),
  });
  function pixels(value: unknown) {
    const parsed = box.safeParse(value);
    if (!parsed.success) return undefined;
    const { groundY, ...t } = parsed.data;
    const x = Math.min(width - 1, Math.max(0, Math.round(t.x * width))),
      y = Math.min(height - 1, Math.max(0, Math.round(t.y * height)));
    const w = Math.max(1, Math.min(width - x, Math.round(t.width * width)));
    const h = Math.max(1, Math.min(height - y, Math.round(t.height * height)));
    return {
      ...t,
      x,
      y,
      width: w,
      height: h,
      ...(groundY != null && {
        groundY: Math.max(y, Math.min(y + h, Math.round(groundY * height))),
      }),
    };
  }
  function draft(entries: unknown[]) {
    const things = entries.map(pixels).filter((t) => t !== undefined);
    return things.length === entries.length ? { things } : { things, rawAnswer: text };
  }
  for (const [open, close] of [
    ["{", "}"],
    ["[", "]"],
  ] as const) {
    const start = text.indexOf(open),
      end = text.lastIndexOf(close);
    if (start < 0 || end <= start) continue;
    try {
      const value: unknown = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(value)) return draft(value);
      if (value && typeof value === "object" && "things" in value && Array.isArray(value.things)) {
        const scale = z
          .object({ vanish: z.number(), person: z.number(), foot: z.number() })
          .safeParse(value);
        return {
          ...draft(value.things),
          ...(scale.success
            ? {
                vanish: Math.round(scale.data.vanish * height),
                person: Math.round(scale.data.person * height),
                foot: Math.round(scale.data.foot * height),
              }
            : { rawAnswer: text }),
        };
      }
    } catch {
      // Try a bare array before falling back to the raw reply.
    }
  }
  return { things: [], rawAnswer: text };
}

// Pick a saturated key least represented inside the requested boxes.
function keyFor(frame: Raster, things: Thing[]) {
  const choices = ["#ff00ff", "#00ff00", "#00ffff", "#ff0000"];
  return choices
    .map((key) => {
      const [r, g, b] = parseHex(key);
      let count = 0;
      const d = frame.data;
      for (const box of things)
        for (let y = box.y; y < box.y + box.height; y++)
          for (let x = box.x; x < box.x + box.width; x++) {
            const i = (y * frame.width + x) * 4;
            if (
              Math.max(Math.abs(d[i]! - r), Math.abs(d[i + 1]! - g), Math.abs(d[i + 2]! - b)) < 65
            )
              count++;
          }
      return { key, count };
    })
    .sort((a, b) => a.count - b.count)[0]!.key;
}

async function prepare(args: Args, ctx: RunContext) {
  const asset = await loadAsset(locateAsset(args.source));
  const current = asset.record.versions.at(-1)!;
  if (versionStatus(asset.record, current.sha256) !== "approved")
    throw new InputError("The current picture needs human approval");
  const input = readRecordInput(recordLocation(asset.mediaPath, asset.assetId));
  const source = findProvenance(input.record);
  if (input.record && (!source || !Array.isArray(source.calls)))
    throw new InputError("Invalid approved picture provenance");
  const origin = source?.origin && parseOrigin(source.origin);
  const reference = await loadReference(asset.mediaPath, "approved scene", ".");
  if (sourceRecord(reference).sha256 !== current.sha256)
    throw new InputError("The approved picture has changed");
  const frame = await decodeAs(reference.bytes, reference.mediaType, reference.path);
  const { width, height } = frame;
  for (let i = 3; i < frame.data.length; i += 4)
    if (frame.data[i] !== 255) throw new InputError("Supply an opaque full-frame picture");
  const profile = await loadProfile(args.profile);
  const spec = {
    kind: "still",
    assetId: asset.assetId + "-layers",
    subject: asset.assetId,
    fullFrame: true,
  };
  const providers = await providerSet(args.providerScript, ctx);
  const { edit, vision } = providers.routes;
  const list =
    args.things === undefined
      ? undefined
      : checked((await readJson<unknown>(args.things)).value, frame);
  const things = list?.things;
  const size = width + "x" + height;
  const key = things ? keyFor(frame, things) : "";
  const groups = things ? liftGroups(things) : [];
  const shared = (list: Thing[]) =>
    `Keep the entire ${size} canvas, camera, exact pixel positions, edges, colours and scale. No text or labels. Listed objects with pixel boxes from top left: ${JSON.stringify(list)}`;
  const prompts = things
    ? [
        "Remove only the listed objects and their cast shadows. Fill behind them naturally. Leave all other pixels untouched. " +
          shared(things),
        ...groups.map(
          (group) =>
            `Keep only the listed objects whole. Paint in parts hidden by other objects, preserving visible details and clipping at the frame. Replace everything else, including cast shadows, with solid flat ${key}. No outline. ${shared(group)}`,
        ),
        `Turn the approved picture into its depth map. Smooth greyscale, white nearest, black farthest. Ground gets steadily nearer down the picture. Preserve every outline and position, one even grey per upright object matching the ground at its foot. No texture, lines, light or shadow. Keep the entire ${size} canvas.`,
        `Make a binary mirror mask of the cleared background. White only on reflective ground such as puddles. Everything else solid black including sky, windows and water inside containers. Keep the entire ${size} canvas and exact positions.`,
      ]
    : [
        `Identify up to 32 whole things a person could walk behind or in front of in this scene, such as a lamp including its post and foot, a well or a cart. Exclude small goods on shelves or in windows. Estimate perspective from doors, lamps and other familiar objects. Give the line where size vanishes (vanish, possibly negative above the picture), and a grown person’s height (person) at a given foot line (foot), all as fractions of picture height from top left. Return only JSON {"vanish":0.25,"person":0.35,"foot":0.8,"things":[{"name":"left lamp","x":0.1,"y":0.2,"width":0.05,"height":0.4,"grounded":true,"groundY":0.59}]}. Give unique descriptive names, back to front. Use decimals from 0 to 1 measured from top left: x and width as fractions of picture width, y, height and groundY as fractions of picture height. Box the whole object including hidden parts with a small margin inside the frame, excluding shadows. grounded means standing on the ground. groundY is the absolute foot line. Omit it if unsure.`,
      ];
  if (things) checkLayout(profile.value, spec, "ai-generated");
  const jobs = prompts.map((prompt, index) => {
    const bytes = Buffer.byteLength(prompt);
    if (!things)
      return {
        ...jobOf("vision", vision),
        estimatedCostUsd:
          visionForecastUsd(vision, { promptBytes: bytes, images: 1, maxOutputTokens }) ??
          vision.estimatedCostUsd,
      };
    const job = jobOf("edit", edit);
    if (index === groups.length + 1) job.purpose = "depth";
    if (index === groups.length + 2) job.purpose = "mirror";
    if (edit.imageModel) {
      const sent = languageImageSettings(
        edit.model,
        edit.imageModel,
        edit.size,
        edit.providerOptions,
        edit.inputShaped ? frame : undefined,
      );
      if ("refused" in sent) throw new InputError(sent.refused);
      job.estimatedCostUsd = imageForecastUsd(edit.imageModel, {
        promptBytes: Buffer.byteLength(
          [
            ...plainLayout(prompt, [
              job.purpose === "mirror" ? { ...reference, role: "cleared background" } : reference,
            ]).labels,
            prompt,
          ].join("\n"),
        ),
        references: 1,
        ...(sent.settings.imageSize && { imageSize: sent.settings.imageSize }),
      });
    } else if (edit.imagePricing)
      job.estimatedCostUsd = Math.min(
        edit.estimatedCostUsd,
        imagePricingForecastUsd(edit.imagePricing, {
          ...requestedOutput(edit),
          promptBytes: bytes,
          references: 1,
        }),
      );
    return job;
  });
  const work = await buildWorkPlan(layerSceneCommand, args, {
    inputs: ["source", "profile", "things"],
    reads: { picture: asset.mediaPath, approval: asset.reviewPath, card: asset.cardPath },
    hashes: { picture: current.sha256, ...(input.bytes && { provenance: sha256Hex(input.bytes) }) },
    promptText: things?.map((t) => t.name) ?? [],
    promptAllow: ctx.settings.promptPolicy.allow,
    jobs,
    ...runCapParts(args.cap, ctx.settings),
    providers,
    paid: paidBy(providers, jobs),
    candidates: 1,
  });
  return {
    work,
    estimate: forecastOf(jobs),
    providers,
    profile,
    reference,
    source,
    origin,
    frame,
    spec,
    groups,
    scale: list?.scale,
    prompts,
    things,
    key,
    version: String(asset.card.data["bible"] ?? "unknown"),
  };
}

export const layerSceneCommand = defineCommand<Args>({
  name: "layer-scene",
  tool: "layer_scene",
  summary:
    "Propose objects in an approved scene or lift a reviewed list into one pickable set of layers",
  details:
    "Omit --things for one vision proposal. Supply the edited JSON for background, depth and mirror edits and one lift per non-overlapping group. Review the reconstruction before pick --batch.",
  input: {
    type: "object",
    properties: {
      source: { type: "string", description: "approved library picture, card or review record" },
      things: {
        type: "string",
        description: "edited JSON scale and object list with pixel boxes, back to front",
      },
      profile: { type: "string", description: "target profile" },
      target: { type: "string", description: "destination for the later batch pick" },
      cap: { type: "number", description: "run cost cap in USD" },
      workItem: { type: "string", description: "work item for the spend ledger" },
      providerScript: { type: "string", description: "answer calls from this provider module" },
      runs: RUNS_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["source", "profile", "target"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const {
      work,
      estimate,
      providers,
      profile,
      reference,
      source,
      origin,
      frame,
      spec,
      groups,
      scale,
      prompts,
      things,
      key,
      version,
    } = await prepare(args, ctx);
    if (ctx.run && ctx.run.plan.digest !== work.digest)
      return refusal("plan_changed", "Scene inputs changed after confirmation", {}, "");
    const ledger = spendLedger(ctx, args.workItem);
    const action = things
      ? prompts.length + " edits to separate scene layers"
      : "One vision call to propose objects";
    if (args.dryRun) return dryRunOutcome(work, formatWork(action, work), ledger, { action });
    const budget = new Budget(work.capUsd, ledgerFor(ledger, providers, profile.value));
    budget.check(estimate, action);
    const caller = new Caller({
      provider: providers,
      routes: providers.routes,
      budget,
      log: ctx.log,
    });
    const { runDir } = work;
    await mkdir(runDir, { recursive: true });
    const provenance = () => {
      const policy = currentPromptPolicy(ctx.run?.promptPolicy);
      return {
        digitalSourceType: modelEditSourceType(
          readRasterSourceType(reference.bytes, reference.mediaType),
        ),
        ...provenanceOf(
          { kind: "layer-scene" },
          [...(source?.calls ?? []), ...caller.records],
          prompts.join("\n"),
          { source: sourceRecord(reference), things, scale, key },
          { version, palette: [], references: [] },
          profile.value,
          caller.records[0]?.seed,
          profile.dir,
        ),
        ...(origin && { origin }),
        ...(source?.referenceLicenses && { referenceLicenses: source.referenceLicenses }),
        ...(policy && { promptPolicy: policy }),
      };
    };
    if (!things) {
      const text = await caller.vision("vision", prompts[0]!, [reference], {
        json: true,
        requireComplete: true,
        maxOutputTokens,
      });
      const proposal = join(runDir, "things.json");
      await writeFile(proposal + ".provenance.json", JSON.stringify(provenance(), null, 2));
      const list = proposalFrom(text, frame);
      await writeFile(proposal, JSON.stringify(list, null, 2) + "\n");
      return {
        exitCode: 0,
        fields: { runDir, proposal, ...list, spentUsd: budget.spentUsd },
        human: "Edit " + proposal + " and supply it with --things",
      };
    }
    async function edit(index: number, input = reference) {
      const image = await caller.image(
        "edit",
        prompts[index]!,
        [input],
        Number.parseInt(sha256Hex(work.digest + ":" + index).slice(0, 8), 16),
        { opaque: true },
      );
      const result = await decodeAs(image.bytes, image.mediaType, "scene edit");
      if (!matchesRatio(result.width, result.height, frame.width / frame.height))
        throw new InputError(
          `scene_ratio: Scene edit ${index + 1} changed aspect ratio from ${frame.width}x${frame.height} to ${result.width}x${result.height}`,
        );
      if (index === 0)
        for (let i = 3; i < result.data.length; i += 4)
          if (result.data[i] !== 255) throw new InputError("Background edit must be opaque");
      if (result.width === frame.width && result.height === frame.height) return result;
      const scale = Math.max(frame.width / result.width, frame.height / result.height);
      const scaled = resampleTo(
        result,
        scale,
        {
          x: (frame.width - result.width * scale) / 2,
          y: (frame.height - result.height * scale) / 2,
        },
        frame,
        "antialiased",
      );
      // The resampler treats taps beyond the canvas as transparent.
      if (index === 0) for (let i = 3; i < scaled.data.length; i += 4) scaled.data[i] = 255;
      return scaled;
    }
    const plate = await edit(0);
    const cuts = new Map<Thing, Cutout>();
    for (const [index, group] of groups.entries()) lift(await edit(index + 1), group, key, cuts);
    const result = buildLayers(frame, plate, cuts, things);
    const { background, pieces, visible } = result;
    const depth = await edit(groups.length + 1);
    const mirror = await edit(
      groups.length + 2,
      partReference(
        {
          role: "cleared background",
          path: "background.png",
          bytes: encodePng(plate),
        },
        reference,
      ),
    );
    const maps = sceneDepth(depth, mirror, pieces, visible);
    result.faults.push(...maps.faults);
    const lighting = sceneLight(frame, plate, maps.ground, pieces, things, visible);
    const scene = { ...scale!, ...maps, ...lighting };
    const record = provenance();
    const review = await reviewLayers(runDir, frame, background, result, scene, record);
    const fields = { runDir, review, metrics: result.metrics, spentUsd: budget.spentUsd };
    if (result.faults.length)
      return refusal(
        "qa_found_nothing",
        result.faults.join("\n"),
        { ...fields, faults: result.faults },
        review,
      );
    const staged = await stageLayers(
      work,
      profile,
      spec,
      resolve(args.target),
      background,
      pieces,
      scene,
      record,
      budget.spentUsd,
    );
    return {
      exitCode: 0,
      fields: { ...fields, ...staged },
      human: `Review ${review}\nThen pick --batch "${staged.batch}"`,
    };
  },
});
