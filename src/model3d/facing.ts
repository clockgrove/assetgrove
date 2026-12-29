/**
 * Which way a generated mesh faces. The route declares one facing for every model it
 * returns; a result that faces another way would be turned by the wrong yaw and rigged backwards.
 * Four free local renders of the raw mesh, at yaw 0, 90, 180 and 270, are shown to one typed choice
 * decision: which one shows the front. Its answer is the model's facing; a candidate whose
 * facing differs from the route's, or is unclear, fails with a reason instead of a rig.
 *
 * A prop is asked a prop question instead: which render shows the side its approved front
 * reference shows. Its answer turns the model rather than rejecting it (src/model3d/prop.ts).
 */
import type { Caller } from "../calls.ts";
import { ProviderError } from "../errors.ts";
import { decodePng, encodePng, encodeReferencePng } from "../image/raster.ts";
import { sha256 } from "../request.ts";
import { MODEL3D_FACING_OPERATION } from "../routes.ts";
import type { LoadedReference, Reason } from "../types.ts";
import type { Glb } from "./glb.ts";
import { renderView } from "./render.ts";
import { boundsOf, posedPrimitives } from "./scene.ts";
import type { Axis } from "./scene.ts";

/**
 * The facing each render shows as its front, by the yaw it was rendered at. Yaw 0 views a +z-facing
 * model from its front and yaw 90 a +x-facing one, as `yawBetween` and the turntable do.
 */
export const FACING_YAWS: Record<string, Axis> = {
  "0": "+z",
  "90": "+x",
  "180": "-z",
  "270": "-x",
};

export const FACING_UNCLEAR = "unclear";

export interface FacingRender extends LoadedReference {
  yawDeg: number;
}

export interface FacingJudgement {
  /** The model's facing; absent when the decision found no single front. */
  facing?: Axis;
  choice: string;
  probability?: number;
  reason: Reason;
  renders: FacingRender[];
}

/** The raw mesh from the four sides, framed alike. */
export function renderFacingViews(glb: Glb, sizePx: number): FacingRender[] {
  const framing = boundsOf(posedPrimitives(glb));
  if (!framing) throw new ProviderError("the provider returned a model with no geometry");
  return Object.keys(FACING_YAWS).map((name) => {
    const yawDeg = Number(name);
    const bytes = encodeReferencePng(renderView(glb, { sizePx, yawDeg, framing }));
    return {
      role: `raw mesh, yaw ${yawDeg}`,
      path: `(raw mesh render, yaw ${yawDeg})`,
      mediaType: "image/png",
      bytes,
      sha256: sha256(bytes),
      yawDeg,
    };
  });
}

/** Only persisted views need the separate, compact encoding. */
export function facingArtifact({ yawDeg, bytes }: FacingRender) {
  return { name: `facing-yaw-${yawDeg}.png`, bytes: encodePng(decodePng(bytes)) };
}

function options(): Record<string, string> {
  const out: Record<string, string> = {};
  Object.keys(FACING_YAWS).forEach((name, i) => {
    out[name] =
      `image ${i + 1}, rendered at yaw ${name}°, shows the model's front: its head and face toward the viewer`;
  });
  out[FACING_UNCLEAR] = "no single render clearly shows the model's front";
  return out;
}

const PROMPT = [
  "The four images are renders of one 3D model of a character or creature, turned about its vertical axis: image 1 at yaw 0°, image 2 at yaw 90°, image 3 at yaw 180° and image 4 at yaw 270°.",
  "Which render shows the model's front, with its head and face toward the viewer? Judge by the face, not by the pose or the lighting.",
  "Answer unclear when no single render clearly shows the front.",
].join("\n");

function propOptions(): Record<string, string> {
  const out: Record<string, string> = {};
  Object.keys(FACING_YAWS).forEach((name, i) => {
    out[name] =
      `image ${i + 2}, rendered at yaw ${name}°, shows the side of the prop that the front reference shows`;
  });
  out[FACING_UNCLEAR] =
    "no render clearly shows the side the front reference shows, or the prop looks the same from every side";
  return out;
}

const PROP_PROMPT = [
  "Image 1 is the approved front reference view of a static prop: the side of the prop that is its front.",
  "Images 2 to 5 are renders of a 3D model of the same prop, turned about its vertical axis: image 2 at yaw 0°, image 3 at yaw 90°, image 4 at yaw 180° and image 5 at yaw 270°. The renders may be plainer than the reference.",
  "Which render shows the side of the prop that the front reference shows? Judge by the prop's shape and the parts on that side (a door, a seat, an opening, a face, a sign), not by the lighting.",
  "Answer unclear when no render clearly shows that side, or when the prop looks the same from every side, as a round bowl or planter does.",
].join("\n");

/** The prop question's answer: the facing the front reference picks out, when one render shows it. */
export interface PropFacingAnswer {
  /** The model's facing: the axis whose render shows the reference's side; absent when unclear. */
  facing?: Axis;
  choice: string;
  probability?: number;
  renders: FacingRender[];
}

/**
 * The prop question: one decision shown the subject's approved front reference and the four
 * renders of the raw mesh, asking which render shows the side the reference shows, or unclear.
 * It never fails a candidate: the caller turns the model by the answer once the question qualifies.
 */
export async function judgePropFacing(
  call: Caller,
  glb: Glb,
  front: LoadedReference,
  sizePx: number,
): Promise<PropFacingAnswer> {
  const renders = renderFacingViews(glb, sizePx);
  const reference: LoadedReference = {
    role: "approved front reference",
    path: front.path,
    mediaType: front.mediaType,
    bytes: front.bytes,
    sha256: front.sha256,
    ...(front.local && { local: front.local }),
  };
  const { result, record } = await call.decide(
    MODEL3D_FACING_OPERATION,
    PROP_PROMPT,
    [reference, ...renders],
    {
      type: "choice",
      instructions:
        "Choose the render that shows the side of the prop the front reference shows, or unclear.",
      options: propOptions(),
    },
  );
  const choice = result.answer.type === "choice" ? result.answer.choice : undefined;
  if (choice === undefined || (!Object.hasOwn(FACING_YAWS, choice) && choice !== FACING_UNCLEAR)) {
    throw new ProviderError(`the ${MODEL3D_FACING_OPERATION} decision gave no facing`);
  }
  const probability = record.decision?.value;
  return {
    ...(Object.hasOwn(FACING_YAWS, choice) && { facing: FACING_YAWS[choice] }),
    choice,
    ...(probability !== undefined && { probability }),
    renders,
  };
}

/** One decision on the four renders; passes only when the answer is the route's facing. */
export async function judgeFacing(
  call: Caller,
  glb: Glb,
  routeForward: Axis,
  sizePx: number,
): Promise<FacingJudgement> {
  const renders = renderFacingViews(glb, sizePx);
  const { result, record } = await call.decide(MODEL3D_FACING_OPERATION, PROMPT, renders, {
    type: "choice",
    instructions: "Choose the render that shows the model's front, or unclear.",
    options: options(),
  });
  const choice = result.answer.type === "choice" ? result.answer.choice : undefined;
  if (choice === undefined || (!Object.hasOwn(FACING_YAWS, choice) && choice !== FACING_UNCLEAR)) {
    throw new ProviderError(`the ${MODEL3D_FACING_OPERATION} decision gave no facing`);
  }
  const probability = record.decision?.value;
  const facing = Object.hasOwn(FACING_YAWS, choice) ? FACING_YAWS[choice] : undefined;
  const passed = facing === routeForward;
  const said =
    facing === undefined
      ? "the facing decision finds no render that clearly shows the front"
      : `the facing decision answers ${facing} (yaw ${choice}${
          probability !== undefined ? `, probability ${probability.toFixed(2)}` : ""
        })`;
  const reason = passed
    ? `${said}; the model3d route faces ${routeForward}`
    : `${said}; the model3d route faces ${routeForward}, so the model was not rigged: a rig fitted to the route's facing would be backwards or sideways`;
  return {
    ...(facing !== undefined && { facing }),
    choice,
    ...(probability !== undefined && { probability }),
    reason: { check: "facing", passed, reason, source: "decision" },
    renders,
  };
}
