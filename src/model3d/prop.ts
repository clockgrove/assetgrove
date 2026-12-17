/**
 * The `prop-3d` generator (#543): a static `.glb` prop or structure (furniture, plants, fences, small
 * buildings) from its approved references, made like a 3D character without the rig and clip
 * stages. One candidate makes a 3D generation call, a facing decision on renders of the raw mesh
 * beside the subject's front reference (which turns the model once qualified, and never rejects it,
 * #649) and an identity call in shadow mode; nothing else. Core's model checks hold it to the spec's
 * tier under its class (`prop` by default) and to its size (`heightM`, or a `bounds` box), and
 * every candidate gets turntable renders and a turning preview (docs/props-3d.md).
 */
import { encodeMp4 } from "../image/mp4.ts";
import { flattenFrame } from "../animation/preview.ts";
import { CORE_PROFILE_SCHEMA, CORE_SPEC_SCHEMA } from "../generators/spec-schema.ts";
import { InputError, ProviderError } from "../errors.ts";
import type {
  Generator,
  GeneratorContext,
  KindCheck,
  PlannedCall,
} from "../generators/generator.ts";
import {
  IDENTITY_CAST_OPERATION,
  IDENTITY_CHECK,
  identityReason,
  identitySettings3d,
  scoreIdentity,
} from "../identity.ts";
import type { IdentityScore } from "../identity.ts";
import { createRaster, decodeImage, encodePng } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { sha256, subjectOf, withNote } from "../request.ts";
import { MODEL3D_FACING_OPERATION, REFERENCE_VIEW_OPERATION } from "../routes.ts";
import type { Routes } from "../routes.ts";
import type { AssetSpec, Reason, StyleBible, TargetProfile } from "../types.ts";
import { coreModelChecks, coreModelSettings } from "./core-checks.ts";
import { judgePropFacing } from "./facing.ts";
import type { PropFacingAnswer } from "./facing.ts";
import { MODEL_OPERATION, identityRecordOf } from "./generator.ts";
import { GLB_MEDIA_TYPE, parseGlb, writeGlb } from "./glb.ts";
import type { Glb } from "./glb.ts";
import { PROP_3D_KIND, model3dSettings } from "./profile.ts";
import { hierarchyCheck, qaPassed, validatorCheck } from "./qa.ts";
import { PROP_FACING_CHECK, filteringState } from "../qa/stability.ts";
import { LOOP_PREVIEW_CHECK, loopFile, loops, renderTurntable, renderView } from "./render.ts";
import { boundsOf, keepClips, measure, normalize, posedPrimitives, yawBetween } from "./scene.ts";
import type { Axis } from "./scene.ts";
import { phonePreview } from "./usdz.ts";
import {
  ReferenceViewCache,
  loadReferenceViews,
  planReferenceViews,
  requireFront,
  requireSubjectReferences,
  viewRecord,
} from "./views.ts";
import type { ViewedReference } from "./views.ts";

/** The preview's frames over one full turn, and its frame rate. */
export const PREVIEW_FRAMES = 24;
export const PREVIEW_FPS = 10;
export const PREVIEW_FILE = loopFile("turntable");

export type PropSize =
  | { heightM: number }
  | { bounds: { widthM: number; heightM: number; depthM: number } };

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/** The spec's prop fields: its size; throws an InputError naming what is wrong. */
export function propSpec(spec: AssetSpec): PropSize {
  for (const field of ["gait", "clips"] as const) {
    if (spec[field] !== undefined) {
      throw new InputError(
        `a ${PROP_3D_KIND} spec takes no ${field}: a prop is static (use character-3d for a rigged, animated model)`,
      );
    }
  }
  const { heightM, bounds } = spec;
  if (heightM !== undefined && bounds !== undefined) {
    throw new InputError(`a ${PROP_3D_KIND} spec gives its size as heightM or bounds, not both`);
  }
  if (heightM !== undefined) {
    if (!positive(heightM)) throw new InputError("heightM must be a positive number of metres");
    return { heightM };
  }
  if (bounds !== undefined) {
    const box = bounds as unknown as Record<string, unknown>;
    if (
      box === null ||
      typeof box !== "object" ||
      Array.isArray(box) ||
      !["widthM", "heightM", "depthM"].every((k) => positive(box[k]))
    ) {
      throw new InputError(
        "bounds must be { widthM, heightM, depthM }, each a positive number of metres",
      );
    }
    return {
      bounds: { widthM: bounds.widthM, heightM: bounds.heightM, depthM: bounds.depthM },
    };
  }
  throw new InputError(
    `a ${PROP_3D_KIND} spec needs a size: heightM, or bounds { widthM, heightM, depthM } in metres`,
  );
}

async function subjectReferences(
  spec: AssetSpec,
  bible: StyleBible,
  bibleDir: string,
  call: GeneratorContext["call"],
  cache: ReferenceViewCache,
): Promise<ViewedReference[]> {
  const viewed = await loadReferenceViews(
    call,
    requireSubjectReferences(spec, bible),
    bibleDir,
    cache,
  );
  requireFront(viewed);
  return [...viewed.filter((r) => r.view === "front"), ...viewed.filter((r) => r.view !== "front")];
}

function prompt(spec: AssetSpec, bible: StyleBible, size: PropSize): string {
  const subject = subjectOf(spec);
  const description = bible.subjects?.[subject]?.description;
  const dimensions =
    "heightM" in size
      ? `${size.heightM} m tall`
      : `${size.bounds.widthM} m wide, ${size.bounds.heightM} m tall and ${size.bounds.depthM} m deep`;
  return [
    `A static real-time 3D game prop for the style bible version ${bible.version}.`,
    description ? `Subject: ${subject}, ${description}.` : `Subject: ${subject}.`,
    `Size: ${dimensions}. Match the approved reference views exactly.`,
    ...(bible.mood?.length ? [`Mood: ${bible.mood.join(", ")}.`] : []),
  ].join("\n");
}

function sideBySide(images: Raster[]): Raster {
  const height = Math.max(...images.map((r) => r.height));
  const width = images.reduce((sum, r) => sum + r.width, 0);
  const out = createRaster(width, height);
  let x0 = 0;
  for (const image of images) {
    for (let y = 0; y < image.height; y++) {
      out.data.set(
        image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4),
        (y * width + x0) * 4,
      );
    }
    x0 += image.width;
  }
  return out;
}

/**
 * The prop's turning preview for the person: an MP4 of one full turn from the turntable camera,
 * starting at its three-quarter view.
 */
export function turntablePreview(
  glb: Glb,
  sizePx: number,
  forwardYawDeg: number,
): Promise<Uint8Array> {
  const framing = boundsOf(posedPrimitives(glb));
  if (!framing) throw new InputError("the model has no triangle geometry");
  const frames: Raster[] = [];
  for (let i = 0; i < PREVIEW_FRAMES; i++) {
    frames.push(
      flattenFrame(
        renderView(glb, {
          sizePx,
          yawDeg: forwardYawDeg + 45 + (360 * i) / PREVIEW_FRAMES,
          framing,
        }),
      ),
    );
  }
  return encodeMp4(frames, PREVIEW_FPS);
}

/** The yaw in degrees, in (-180, 180], that turns a model facing `from` to face `to`. */
function turnDeg(from: Axis, to: Axis): number {
  const deg = Math.round((yawBetween(from, to) * 180) / Math.PI);
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

function propFacingReason(
  facing: PropFacingAnswer,
  routeForward: Axis,
  qualified: boolean,
  rotationDeg: number,
): string {
  const p =
    facing.probability !== undefined ? `, probability ${facing.probability.toFixed(2)}` : "";
  const said =
    facing.facing === undefined
      ? `the facing decision finds no render that clearly shows the front reference's side${p}`
      : `the facing decision answers ${facing.facing} (yaw ${facing.choice}${p})`;
  if (facing.facing === undefined)
    return `${said}; the model keeps the route's facing, ${routeForward}`;
  if (!qualified) {
    return `${said}; not yet measured to turn a prop, so the model keeps the route's facing, ${routeForward}`;
  }
  return `${said}; the model was turned ${rotationDeg}° from the route's facing, ${routeForward}, so that side faces forward`;
}

/**
 * The checks a prop's reasons name: core's model checks, the validator, the hierarchy and the
 * turntable, all deterministic, and the facing and identity decisions core gates by its rules.
 */
export const PROP_3D_CHECKS: KindCheck[] = [
  ...[
    "gltf-validator",
    "glb-container",
    "bounds",
    "mesh-hierarchy",
    "turntable",
    LOOP_PREVIEW_CHECK,
    "budget-*",
  ].map((name): KindCheck => ({ name, mode: "exact", source: "deterministic" })),
  { name: "facing", mode: "gated", source: "decision" },
  { name: IDENTITY_CHECK, mode: "gated", source: "decision" },
];

export const prop3dGenerator: Generator = {
  kind: PROP_3D_KIND,
  media: "model",
  checks: PROP_3D_CHECKS,
  specSchema: CORE_SPEC_SCHEMA,
  profileSchema: CORE_PROFILE_SCHEMA,
  operations: {
    [MODEL_OPERATION]: "model3d",
    [MODEL3D_FACING_OPERATION]: "decisions",
    identity: "decisions",
    [IDENTITY_CAST_OPERATION]: "vision",
    [REFERENCE_VIEW_OPERATION]: "decisions",
  },

  planCandidate(spec: AssetSpec, profile: TargetProfile, routes: Routes): PlannedCall[] {
    propSpec(spec);
    // The budgets of the spec's tier under its class, refused before any spend when undeclared.
    coreModelSettings(profile, spec);
    const calls: PlannedCall[] = [];
    const add = (operation: string) => {
      const route = routes[operation];
      if (!route) throw new InputError(`no model route for operation "${operation}"`);
      calls.push({ operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd });
    };
    add(MODEL_OPERATION);
    add(MODEL3D_FACING_OPERATION);
    // Identity never filters a 3D model, so no record check is forecast.
    const identity = identitySettings3d(profile);
    if (identity.mode !== "off") {
      add(identity.question === "cast" ? IDENTITY_CAST_OPERATION : "identity");
    }
    return calls;
  },

  planRequest(spec: AssetSpec, _profile: TargetProfile, routes: Routes, bible: StyleBible) {
    // One view call per reference that declares no view, once per request; a subject the bible
    // shows to have no front view is refused here, before any spend.
    return planReferenceViews(requireSubjectReferences(spec, bible), routes);
  },

  async generate(context: GeneratorContext) {
    const { spec, bible, profile, call } = context;
    const size = propSpec(spec);
    const settings = model3dSettings(profile);
    const core = coreModelSettings(profile, spec);
    const text = withNote(prompt(spec, bible, size), context.note);
    const references = await subjectReferences(
      spec,
      bible,
      context.bibleDir,
      call,
      context.referenceViews ?? new ReferenceViewCache(),
    );
    // The triangle budget the model is checked against goes with the call.
    const made = await call.model3d(
      MODEL_OPERATION,
      text,
      references,
      context.seed,
      core.budgets.triangles,
    );
    let source: Glb;
    try {
      source = parseGlb(made.glb);
    } catch (error) {
      throw new ProviderError(`the provider returned no usable glTF: ${(error as Error).message}`);
    }
    const routeForward = call.route(MODEL_OPERATION).forward ?? "+z";
    // The prop question: which render shows the side the approved front reference shows (#649).
    const front = references.find((r) => r.view === "front") as ViewedReference;
    const facing = await judgePropFacing(call, source, front, settings.turntablePx);
    // Its answer turns the model only once the question is measured and qualifies on the run's
    // model; unclear, or a question not yet qualified, keeps the route's facing.
    const qualified =
      filteringState(
        PROP_FACING_CHECK,
        call.route(MODEL3D_FACING_OPERATION).model,
        context.stability,
      ).state === "filtering";
    const sourceForward = qualified && facing.facing !== undefined ? facing.facing : routeForward;
    const rotationDeg = turnDeg(sourceForward, routeForward);
    const facingParameters = {
      answer: facing.facing ?? facing.choice,
      ...(facing.probability !== undefined && {
        probability: Math.round(facing.probability * 1e4) / 1e4,
      }),
      routeForward,
      qualified,
      sourceForward,
      rotationDeg,
    };
    const parameters = {
      forward: settings.forward,
      ...size,
      ...(core.tier !== undefined && { tier: core.tier }),
      ...(core.tierClass !== undefined && { tierClass: core.tierClass }),
      references: viewRecord(references),
      facing: facingParameters,
    };
    const facingReason: Reason = {
      check: "facing",
      passed: true,
      reason: propFacingReason(facing, routeForward, qualified, rotationDeg),
      source: "decision",
    };

    // A prop is static: whatever animation the provider returned is dropped.
    keepClips(source, []);
    const bounds = normalize(source, {
      sourceForward,
      forward: settings.forward,
      ...("heightM" in size ? { heightM: size.heightM } : { box: size.bounds }),
    });
    const bytes = writeGlb(source);
    const written = parseGlb(bytes);
    const measures = measure(written);
    const reasons: Reason[] = [
      facingReason,
      await validatorCheck(bytes),
      hierarchyCheck(written, measures),
      ...(await coreModelChecks({ bytes, profile, spec })),
    ];
    const forwardYawDeg = (yawBetween("+z", settings.forward) * 180) / Math.PI;
    const renders = renderTurntable(written, {
      sizePx: settings.turntablePx,
      framesPerClip: 0,
      forwardYawDeg,
    });
    const preview = await loops(async () => [
      {
        name: PREVIEW_FILE,
        bytes: await turntablePreview(
          written,
          Math.max(64, Math.round(settings.turntablePx / 2)),
          forwardYawDeg,
        ),
      },
    ]);
    const phone = await phonePreview(written, {
      candidate: `c${context.index + 1}`,
      spec,
      bible,
      forward: settings.forward,
    });
    reasons.push({
      check: "turntable",
      passed: renders.length >= 4,
      reason:
        `${renders.length} render(s) from a fixed camera and light: ${renders.map((r) => r.name).join(", ")}` +
        (preview.skipped ? "" : `; preview: ${PREVIEW_FILE}, one turn in ${PREVIEW_FRAMES} frames`),
      source: "deterministic",
    });
    if (preview.skipped) reasons.push(preview.skipped);

    let identity: IdentityScore | undefined;
    const identityMode = identitySettings3d(profile);
    if (identityMode.mode !== "off") {
      const views = ["front", "three-quarter"].map((name) => {
        const render = renders.find((r) => r.view === name);
        if (!render) throw new Error(`no ${name} render`);
        return decodeImage(render.png);
      });
      const composite = encodePng(sideBySide(views));
      identity = await scoreIdentity({
        caller: call,
        record: identityRecordOf(spec, bible, references),
        references,
        candidate: {
          role: "candidate turntable",
          path: "(front and three-quarter renders)",
          mediaType: "image/png",
          bytes: composite,
          sha256: sha256(composite),
        },
        describe:
          "turntable renders of a static 3D prop model, front view on the left and three-quarter view on the right",
        settings: identityMode,
      });
      reasons.push(identityReason(identity));
    }

    const round = (v: number) => Math.round(v * 1e6) / 1e6;
    return {
      output: {
        mediaType: GLB_MEDIA_TYPE,
        extension: "glb",
        bytes,
        fields: {
          triangles: measures.triangles,
          textureMaxPx: measures.textureMaxPx,
          materials: measures.materials,
          bones: measures.bones,
          lods: measures.lods,
          bounds: { min: bounds.min.map(round), max: bounds.max.map(round) },
          facing: facingParameters,
          ...(identity && { identity }),
        },
      },
      qa: { passed: qaPassed(reasons), reasons },
      prompt: text,
      parameters,
      artifacts: [
        ...renders.map((r) => ({ name: r.name, bytes: r.png })),
        ...preview.files,
        phone,
        // The renders the facing decision saw, so a person can check its answer.
        ...facing.renders.map((r) => ({ name: `facing-yaw-${r.yawDeg}.png`, bytes: r.bytes })),
      ],
    };
  },
};
