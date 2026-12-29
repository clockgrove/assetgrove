/**
 * Consistency across the directions of one action: the frame size, figure height, ground
 * line and footprint centre measured the way a strip's own QA measures them, then identity
 * between neighbouring directions and against the identity lock, judged by models and advisory
 * until measured stable (src/qa/stability.ts).
 */
import { concurrentCalls } from "../calls.ts";
import type { Caller } from "../calls.ts";
import { ProviderError } from "../errors.ts";
import type { DecisionQuestion } from "../gateway/provider.ts";
import { DEFAULT_IDENTITY_THRESHOLD, scoreIdentity } from "../identity.ts";
import type { IdentityRecord } from "../identity.ts";
import type { Raster } from "../image/raster.ts";
import { applyStability } from "../qa/stability.ts";
import type { FilteringState } from "../qa/stability.ts";
import { defaultRoutes } from "../routes.ts";
import type { Routes } from "../routes.ts";
import type { LoadedReference, Point, Reason, Size } from "../types.ts";
import type { Facing } from "./facing.ts";
import { frameReference } from "./flicker.ts";
import { measureStrip } from "./qa.ts";
import type { AnimationThresholds } from "./types.ts";
import type { LocalImage } from "../local-use.ts";

export interface DirectionStrip {
  facing: Facing;
  family: string;
  assetId: string;
  frames: Raster[];
  frame: Size;
  anchor: Point;
  /** The strip's mark, when it is `use: local`: its frames are then refused. */
  local?: LocalImage;
}

/** Fixed cross-direction tolerances as a fraction of the set's median figure height (plan assumption 19). */
export const DIRECTION_TOLERANCE = { height: 0.1, footprint: 0.1 } as const;

const COMPASS: readonly Facing[] = [
  "north",
  "northeast",
  "east",
  "southeast",
  "south",
  "southwest",
  "west",
  "northwest",
];

/** Compass order: north, northeast, east, southeast, south, southwest, west, northwest. */
export function compassOrder(dirs: readonly DirectionStrip[]): DirectionStrip[] {
  return [...dirs].sort((a, b) => COMPASS.indexOf(a.facing) - COMPASS.indexOf(b.facing));
}

/** Neighbouring pairs around the compass among the directions present: none for 1, one for 2, a closed ring for 3+. */
export function neighbourPairs(facings: Facing[]): Array<[Facing, Facing]> {
  const ordered = COMPASS.filter((f) => facings.includes(f));
  if (ordered.length < 2) return [];
  const pairs = ordered.map((f, i): [Facing, Facing] => [f, ordered[(i + 1) % ordered.length]!]);
  return ordered.length === 2 ? pairs.slice(0, 1) : pairs;
}

export interface DirectionMeasure {
  facing: Facing;
  family: string;
  assetId: string;
  frame: Size;
  frameCount: number;
  figureHeightPx: number;
  groundLine?: number;
  footprintCentre?: number;
}

export interface DirectionReason extends Reason {
  facings?: Facing[];
}

export interface DirectionFlickerDecision {
  facings: [Facing, Facing];
  model: string;
  requestId: string;
  probability: number;
  cutoff: number;
  flagged: boolean;
  costUsd: number;
  at: string;
}

export interface DirectionIdentity {
  facing: Facing;
  score?: number;
  passed: boolean;
  reason: string;
  model: string;
  lockVersion: string;
  error?: string;
}

export interface AcrossReport {
  subject: string;
  action: string;
  directions: DirectionMeasure[];
  reasons: DirectionReason[];
  decisions: DirectionFlickerDecision[];
  identity: DirectionIdentity[];
  filtering: FilteringState[];
  passed: boolean;
  /** Library families of a facing already checked through another family: not checked, named. */
  skipped?: Array<{ facing: Facing; assetId: string; strip: string; reason: string }>;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

const fix = (n: number) => Number(n.toFixed(2));

function measureDirection(
  d: DirectionStrip,
  groundTolerance: number,
  threshold: number,
): DirectionMeasure {
  const measures = measureStrip(d.frames, d.anchor, threshold).filter((m) => m.baseline >= 0);
  const figureHeightPx = median(measures.map((m) => m.baseline - m.top + 1));
  const limit = groundTolerance * figureHeightPx;
  const planted = measures.filter((m) => m.footprint && Math.abs(m.baseline - d.anchor.y) <= limit);
  const out: DirectionMeasure = {
    facing: d.facing,
    family: d.family,
    assetId: d.assetId,
    frame: d.frame,
    frameCount: d.frames.length,
    figureHeightPx,
  };
  if (measures.length > 0) out.groundLine = median(measures.map((m) => m.baseline));
  if (planted.length > 0) {
    const centres = planted.map((m) => (m.footprint![0] + m.footprint![1] + 1) / 2);
    out.footprintCentre = centres.reduce((a, b) => a + b, 0) / centres.length;
  }
  return out;
}

/** Deterministic checks across directions. */
export function checkAcrossDirections(
  dirs: DirectionStrip[],
  options: { thresholds: AnimationThresholds; threshold: number },
): { directions: DirectionMeasure[]; reasons: DirectionReason[] } {
  const directions = compassOrder(dirs).map((d) =>
    measureDirection(d, options.thresholds.groundTolerance, options.threshold),
  );
  const reasons: DirectionReason[] = [];
  const add = (check: string, passed: boolean, reason: string, facings?: Facing[]) =>
    reasons.push({
      check,
      passed,
      reason,
      source: "deterministic",
      ...(facings && { facings }),
    });
  if (directions.length < 2) {
    for (const check of ["direction-frame-size", "direction-figure-height", "direction-footprint"])
      add(check, true, "not applicable: fewer than two directions");
    return { directions, reasons };
  }

  const shape = (d: DirectionMeasure) => `${d.frame.width}x${d.frame.height} x ${d.frameCount}`;
  const counts = new Map<string, number>();
  for (const d of directions) counts.set(shape(d), (counts.get(shape(d)) ?? 0) + 1);
  const most = Math.max(...counts.values());
  const expected = shape(directions.find((d) => counts.get(shape(d)) === most) as DirectionMeasure);
  const odd = directions.filter((d) => shape(d) !== expected);
  if (odd.length === 0) add("direction-frame-size", true, `every direction is ${expected} frames`);
  for (const d of odd)
    add("direction-frame-size", false, `${d.facing}: ${shape(d)} frames, the set is ${expected}`, [
      d.facing,
    ]);

  const H = median(directions.map((d) => d.figureHeightPx).filter((h) => h > 0));
  const heightLimit = DIRECTION_TOLERANCE.height * H;
  const tall = directions.filter((d) => Math.abs(d.figureHeightPx - H) > heightLimit);
  if (tall.length === 0)
    add(
      "direction-figure-height",
      true,
      `every figure is within ${fix(heightLimit)} px of ${fix(H)} px`,
    );
  for (const d of tall)
    add(
      "direction-figure-height",
      false,
      `${d.facing}: figure ${fix(d.figureHeightPx)} px, the median is ${fix(H)} px (limit ${fix(heightLimit)} px)`,
      [d.facing],
    );

  const grounds = directions.flatMap((d) => (d.groundLine === undefined ? [] : [d.groundLine]));
  const centres = directions.flatMap((d) =>
    d.footprintCentre === undefined ? [] : [d.footprintCentre],
  );
  const groundMid = median(grounds);
  const centreMid = median(centres);
  const groundLimit = options.thresholds.groundTolerance * H;
  const centreLimit = DIRECTION_TOLERANCE.footprint * H;
  let offenders = 0;
  for (const d of directions) {
    const faults: string[] = [];
    if (d.groundLine !== undefined && Math.abs(d.groundLine - groundMid) > groundLimit)
      faults.push(
        `ground line ${fix(d.groundLine)}, the median is ${fix(groundMid)} (limit ${fix(groundLimit)} px)`,
      );
    if (d.footprintCentre !== undefined && Math.abs(d.footprintCentre - centreMid) > centreLimit)
      faults.push(
        `footprint centre ${fix(d.footprintCentre)}, the median is ${fix(centreMid)} (limit ${fix(centreLimit)} px)`,
      );
    if (faults.length === 0) continue;
    offenders++;
    add("direction-footprint", false, `${d.facing}: ${faults.join("; ")}`, [d.facing]);
  }
  if (offenders === 0)
    add("direction-footprint", true, "every direction's ground line and footprint centre agree");
  return { directions, reasons };
}

/** The model calls the cross-direction pass makes: flicker per neighbour pair (with vision), identity per direction (with a lock). */
export function planAcrossDirections(
  facings: Facing[],
  routes: Routes,
  options: { vision: boolean; identity: boolean },
): { flickerCalls: number; identityCalls: number; estimatedCostUsd: number } {
  const flickerCalls = options.vision ? neighbourPairs(facings).length : 0;
  const identityCalls = options.identity ? facings.length : 0;
  return {
    flickerCalls,
    identityCalls,
    estimatedCostUsd:
      flickerCalls * routes.flicker.estimatedCostUsd +
      identityCalls * routes.identity.estimatedCostUsd,
  };
}

function directionPrompt(subject: string, a: DirectionStrip, b: DirectionStrip): string {
  return [
    `Image 1 is the first frame of the "${a.family}" animation of ${subject} facing ${a.facing}, and image 2 is the first frame of the same action facing ${b.facing}.`,
    "Both frames are shown over the same plain light grey backdrop. The view direction and the pose are expected to differ between them. Ignore both.",
    "Each frame may be painted on its own, so brush strokes, fur strands, texture grain, single small strokes or specks, and the fine, ragged edges of markings can differ. That is texture, not identity.",
    "The character's identity is which markings it has, where they sit and their overall shape; its colours; its proportions; its accessories.",
  ].join("\n");
}

function directionQuestion(a: Facing, b: Facing): DecisionQuestion {
  return {
    type: "boolean",
    instructions: `Does the character's identity change between the ${a} and the ${b} facing, setting aside the view direction, pose and brush texture?`,
    whenTrue:
      "a marking appears, disappears, moves or takes a clearly different overall shape, a colour changes, the proportions change, or an accessory changes",
    whenFalse:
      "the identity is the same; at most the view, pose, painterly texture or the fine edges of markings differ",
  };
}

function firstFrame(d: DirectionStrip): LoadedReference {
  const ref = frameReference(d.frames[0] as Raster, 1, d.local);
  return { ...ref, role: `${d.facing} frame 1`, path: `${d.facing}-frame-1.png` };
}

/**
 * Full pass: deterministic checks, then (when `call` given) direction-flicker and (when `identity`
 * given) direction-identity; model reasons go through applyStability, so they are `shadow` until
 * qualified.
 */
export async function runAcrossDirections(options: {
  subject: string;
  action: string;
  directions: DirectionStrip[];
  thresholds: AnimationThresholds;
  threshold: number;
  call?: Caller;
  identity?: { record: IdentityRecord; references: LoadedReference[] };
  routes?: Parameters<typeof applyStability>[1];
  now?: () => Date;
}): Promise<AcrossReport> {
  const now = options.now ?? (() => new Date());
  const { call } = options;
  const ordered = compassOrder(options.directions);
  const checked = checkAcrossDirections(ordered, options);
  const asked: DirectionReason[] = [];
  const decisions: DirectionFlickerDecision[] = [];
  const identity: DirectionIdentity[] = [];

  if (call) {
    const byFacing = new Map(ordered.map((d) => [d.facing, d]));
    const pairs = neighbourPairs(ordered.map((d) => d.facing));
    const judged = await concurrentCalls(
      pairs.map(([fa, fb]) => async () => {
        const a = byFacing.get(fa) as DirectionStrip;
        const b = byFacing.get(fb) as DirectionStrip;
        const { result, record } = await call.decide(
          "flicker",
          directionPrompt(options.subject, a, b),
          [firstFrame(a), firstFrame(b)],
          directionQuestion(fa, fb),
        );
        if (result.answer.type !== "boolean")
          throw new ProviderError("the direction flicker decision gave no true or false");
        const probability = Math.min(1, Math.max(0, result.answer.probability));
        const cutoff = options.thresholds.flickerCutoff;
        const flagged = probability >= cutoff;
        const decision: DirectionFlickerDecision = {
          facings: [fa, fb],
          model: record.model,
          requestId: record.requestId,
          probability,
          cutoff,
          flagged,
          costUsd: record.costUsd ?? 0,
          at: now().toISOString(),
        };
        const reason: DirectionReason = {
          check: "direction-flicker",
          passed: !flagged,
          source: "decision",
          facings: [fa, fb],
          reason: `${fa} → ${fb}: ${flagged ? "the identity changes" : "the identity holds"} (probability ${probability.toFixed(2)} ${flagged ? "≥" : "<"} cutoff ${cutoff}), setting aside view direction and pose`,
        };
        return { decision, reason };
      }),
    );
    for (const { decision, reason } of judged) {
      decisions.push(decision);
      asked.push(reason);
    }
    const { identity: given } = options;
    if (given) {
      const scored = await concurrentCalls(
        ordered.map((d) => async () => {
          const score = await scoreIdentity({
            caller: call,
            record: given.record,
            references: given.references,
            candidate: firstFrame(d),
            describe: "the first frame of one direction of an animation",
            settings: { mode: "shadow", threshold: DEFAULT_IDENTITY_THRESHOLD, question: "score" },
          });
          const unscored = score.score === undefined;
          const entry: DirectionIdentity = {
            facing: d.facing,
            ...(score.score !== undefined && { score: score.score }),
            passed: score.passed,
            reason: score.reason,
            model: score.model,
            lockVersion: score.lockVersion,
            ...(score.error !== undefined && { error: score.error }),
          };
          const reason: DirectionReason = {
            check: "direction-identity",
            passed: unscored ? false : score.passed,
            source: "decision",
            facings: [d.facing],
            reason: `${d.facing}: ${unscored ? `unscored (${score.error ?? score.reason})` : score.reason}`,
          };
          return { entry, reason };
        }),
      );
      for (const { entry, reason } of scored) {
        identity.push(entry);
        asked.push(reason);
      }
    }
  }

  const stable = applyStability(asked, options.routes ?? defaultRoutes);
  const reasons = [...checked.reasons, ...stable.reasons];
  return {
    subject: options.subject,
    action: options.action,
    directions: checked.directions,
    reasons,
    decisions,
    identity,
    filtering: stable.filtering,
    passed: reasons.every((r) => r.passed || r.shadow === true),
  };
}
