/**
 * Deterministic pixel animation QA of one strip: frame count, timing and beats against the
 * family's motion template, ground contact, footprint drift, silhouette change
 * between frames, the loop seam and a colour halo at the figure's edge. Every check adds a reason whether it passes or not, and each
 * failing reason names the frame(s) in 1-based numbers.
 */
import { frameDurationMs } from "../frames.ts";
import type { Raster } from "../image/raster.ts";
import type { ResolvedStyle } from "../style.ts";
import type { Point, TargetProfile } from "../types.ts";
import { edgeHaloReasons } from "./halo.ts";
import {
  beatFrameIndex,
  nearestStart,
  gaitFor,
  templatesFor,
  thresholdsFor,
  withGait,
} from "./templates.ts";
import { describeChoice, templateWithoutCall, UNDECIDED } from "./template-choice.ts";
import type { TemplateChoice } from "./template-choice.ts";
import { measureThreshold } from "./strip.ts";
import type {
  AnimationFrameMeasure,
  AnimationReason,
  AnimationReport,
  AnimationThresholds,
  MotionTemplate,
  StripInput,
} from "./types.ts";

/**
 * Animation QA's model-backed checks, identity flicker and holes (src/qa/stability.ts): they
 * filter only where measured stable on the run's model, otherwise their reasons are advisory.
 */
export { ANIMATION_VISION_CHECKS } from "../qa/stability.ts";

const alphaAt = (r: Raster, i: number): number => r.data[i * 4 + 3] as number;

/** Baseline, top row, alpha-weighted centre of mass, area and footprint of every frame. */
export function measureStrip(
  frames: Raster[],
  anchor: Point,
  threshold: number,
): AnimationFrameMeasure[] {
  void anchor;
  return frames.map((r, k) => {
    let baseline = -1;
    let top = -1;
    let sum = 0;
    let sx = 0;
    let sy = 0;
    let area = 0;
    for (let y = 0; y < r.height; y++) {
      for (let x = 0; x < r.width; x++) {
        const a = alphaAt(r, y * r.width + x);
        if (a === 0) continue;
        sum += a;
        sx += a * (x + 0.5);
        sy += a * (y + 0.5);
        if (a >= threshold) {
          if (top < 0) top = y;
          baseline = y;
          area++;
        }
      }
    }
    const measure: AnimationFrameMeasure = {
      frame: k + 1,
      baseline,
      top,
      centerX: sum > 0 ? sx / sum : 0,
      centerY: sum > 0 ? sy / sum : 0,
      area,
    };
    if (baseline >= 0) {
      let left = Number.POSITIVE_INFINITY;
      let right = -1;
      for (let y = Math.max(0, baseline - 1); y <= baseline; y++) {
        for (let x = 0; x < r.width; x++) {
          if (alphaAt(r, y * r.width + x) >= threshold) {
            left = Math.min(left, x);
            right = Math.max(right, x);
          }
        }
      }
      if (right >= 0) measure.footprint = [left, right];
    }
    return measure;
  });
}

/**
 * The centre x of the pixels at or above the threshold in the bottom `band` (0..1) of the figure's
 * height, up from its baseline: where the feet near the ground are, taken together.
 */
export function bandCentre(r: Raster, baseline: number, band: number, threshold: number): number {
  let top = -1;
  for (let y = 0; y <= baseline && top < 0; y++) {
    for (let x = 0; x < r.width; x++) {
      if (alphaAt(r, y * r.width + x) >= threshold) {
        top = y;
        break;
      }
    }
  }
  const rows = Math.max(1, Math.round(band * (baseline - top + 1)));
  let n = 0;
  let sx = 0;
  for (let y = baseline - rows + 1; y <= baseline; y++) {
    for (let x = 0; x < r.width; x++) {
      if (alphaAt(r, y * r.width + x) >= threshold) {
        n++;
        sx += x + 0.5;
      }
    }
  }
  return n > 0 ? sx / n : 0;
}

/** 1 − IoU of the two alpha masks; 0 when both are empty. */
export function silhouetteChange(a: Raster, b: Raster, threshold: number): number {
  let both = 0;
  let either = 0;
  const n = Math.min(a.width * a.height, b.width * b.height);
  for (let i = 0; i < n; i++) {
    const ina = alphaAt(a, i) >= threshold;
    const inb = alphaAt(b, i) >= threshold;
    if (ina || inb) either++;
    if (ina && inb) both++;
  }
  return either === 0 ? 0 : 1 - both / either;
}

/** Mean of the silhouette change and the mean RGB difference over the union of the masks. */
export function frameDistance(a: Raster, b: Raster, threshold: number): number {
  let diff = 0;
  let union = 0;
  const n = Math.min(a.width * a.height, b.width * b.height);
  for (let i = 0; i < n; i++) {
    if (alphaAt(a, i) < threshold && alphaAt(b, i) < threshold) continue;
    union++;
    for (let c = 0; c < 3; c++) {
      diff += Math.abs((a.data[i * 4 + c] as number) - (b.data[i * 4 + c] as number)) / 255;
    }
  }
  const colour = union === 0 ? 0 : diff / (union * 3);
  return (silhouetteChange(a, b, threshold) + colour) / 2;
}

/** A looping strip's seam: the last → first frame distance and the bound it is held to. */
export interface LoopSeam {
  seam: number;
  /** `loopSeamRatio` × the largest consecutive step, never below `loopSeamRatio` × `loopSeamFloor`. */
  bound: number;
  /** Whether the loop closes without a visible jump: the seam is within the bound. */
  closes: boolean;
}

/** The loop seam of two or more frames, as the `loop-seam` check measures it. */
export function loopSeam(
  frames: Raster[],
  threshold: number,
  thresholds: Pick<AnimationThresholds, "loopSeamRatio" | "loopSeamFloor">,
): LoopSeam {
  const steps: number[] = [];
  for (let i = 0; i + 1 < frames.length; i++)
    steps.push(frameDistance(frames[i] as Raster, frames[i + 1] as Raster, threshold));
  const seam = frameDistance(frames[frames.length - 1] as Raster, frames[0] as Raster, threshold);
  const bound = thresholds.loopSeamRatio * Math.max(thresholds.loopSeamFloor, ...steps);
  return { seam, bound, closes: seam <= bound };
}

const DEFAULT_SILHOUETTE = { min: 0, max: 0.5 };
const fix = (n: number) => Number(n.toFixed(2));

export function checkAnimation(
  input: StripInput,
  options: {
    /** The template to judge by; shorthand for a `choice` of a template named like the family. */
    template?: MotionTemplate;
    /**
     * How the family's template was chosen (src/animation/template-choice.ts). With no template,
     * the contact, footprint and loop-seam checks are not applicable.
     */
    choice?: TemplateChoice;
    thresholds: AnimationThresholds;
    threshold: number;
    /** The declared gait; picks the template's rule under `gaits`. */
    gait?: string;
  },
): AnimationReport {
  const { thresholds, threshold, gait } = options;
  const choice: TemplateChoice =
    options.choice ??
    (options.template ? { template: options.template, source: "named" } : UNDECIDED);
  const gaited = choice.template ? withGait(choice.template, gait) : undefined;
  const template = gaited?.template;
  const { frames, anchor, family } = input;
  const count = frames.length;
  const measures = measureStrip(frames, anchor, threshold);
  const reasons: AnimationReason[] = [];
  const add = (check: string, passed: boolean, reason: string, at?: number[]) =>
    reasons.push({
      check,
      passed,
      reason,
      source: "deterministic",
      ...(at !== undefined && { frames: at }),
    });

  // With no template nothing says the cycle loops or where the feet are. Decided as none, the seam,
  // contact and footprint checks are not applicable; undecided, they are not run but pending (left
  // for animation-qa, which decides the template), so the strip is never read as checked.
  const loop = template ? template.loop : false;
  const undecided = !template && choice.source === "undecided";
  const pending: Array<{ check: string; reason: string }> = [];
  const notRun = `not run: template undecided (${describeChoice(family, choice)})`;
  const notApplicable = template
    ? ""
    : `${describeChoice(family, choice)}; not applicable without a motion template`;
  /** A template check with no template: pending while undecided, else not applicable. */
  const withoutTemplate = (check: string) =>
    undecided ? pending.push({ check, reason: notRun }) : add(check, true, notApplicable);
  const silhouette = template?.silhouette ?? DEFAULT_SILHOUETTE;

  const times = input.durationsMs;
  const uniform = frameDurationMs(input);
  // Keep the exact uniform calculation, including fractional milliseconds.
  const starts = times?.some((ms) => ms !== uniform) ? [0] : undefined;
  if (starts && times) {
    for (const ms of times) starts.push(starts.at(-1)! + ms);
  }
  const cycle = starts?.[count] ?? (uniform === undefined ? undefined : count * uniform);
  const beatFrames = template
    ? template.beats.map((beat) => ({
        beat,
        frame: beatFrameIndex(template, beat, count, starts) + 1,
      }))
    : [];
  if (!template) {
    // Undecided, there is no template reason: what was not run is listed under pending.
    if (!undecided) {
      add(
        "template",
        true,
        `${describeChoice(family, choice)}; ground contact, footprint drift and the loop seam are not applicable`,
      );
    }
  } else {
    const { min, max } = template.frames;
    const ok = count >= min && count <= max;
    add(
      "template",
      ok,
      ok
        ? `${count} frames is within the ${template.name} template's ${min}..${max}`
        : `${count} frames is outside the ${template.name} template's ${min}..${max}`,
    );
    if (cycle !== undefined && template.cycleMs) {
      const timing = starts ? `${count} frames` : `${count} frames × ${uniform} ms`;
      const { min: lo, max: hi } = template.cycleMs;
      const inRange = cycle >= lo && cycle <= hi;
      add(
        "timing",
        inRange,
        `${timing} = ${cycle} ms cycle ${inRange ? "is within" : "is outside"} the ${template.name} template's ${lo}..${hi} ms`,
      );
    }
    const beats = template.beats;
    if (count < beats.length) {
      add("beats", false, `${count} frames cannot hold ${beats.length} beats of ${template.name}`);
    } else {
      add(
        "beats",
        true,
        `beats fall on ${beatFrames.map(({ beat, frame }) => `${beat.name} → frame ${frame}`).join(", ")}`,
        beatFrames.map(({ frame }) => frame),
      );
    }
  }

  const mustTouch = new Set<number>();
  if (template?.contact === "all") {
    for (let f = 1; f <= count; f++) mustTouch.add(f);
  } else if (template?.contact === "beats") {
    for (const { beat, frame } of beatFrames)
      if (beat.contact && frame <= count) mustTouch.add(frame);
  }

  const heights = measures
    .filter((m) => m.baseline >= 0)
    .map((m) => m.baseline - m.top + 1)
    .sort((a, b) => a - b);
  const mid = Math.floor(heights.length / 2);
  const figureHeightPx =
    heights.length === 0
      ? 0
      : heights.length % 2
        ? (heights[mid] as number)
        : ((heights[mid - 1] as number) + (heights[mid] as number)) / 2;
  const groundLimit = thresholds.groundTolerance * figureHeightPx;

  // ground-contact
  const groundFails = [...mustTouch]
    .sort((a, b) => a - b)
    .flatMap((f) => {
      const m = measures[f - 1] as AnimationFrameMeasure;
      if (m.baseline < 0)
        return [{ f, text: `frame ${f}: empty, no pixel to rest on the ground line ${anchor.y}` }];
      const off = Math.abs(m.baseline - anchor.y);
      if (off <= groundLimit) return [];
      const dir = m.baseline < anchor.y ? "above" : "below";
      return [
        {
          f,
          text: `frame ${f}: baseline at row ${m.baseline}, ${off} px ${dir} the ground line ${anchor.y} (limit ${fix(thresholds.groundTolerance * 100)}% of the ${fix(figureHeightPx)} px figure = ${fix(groundLimit)} px)`,
        },
      ];
    });
  if (!template) {
    withoutTemplate("ground-contact");
  } else if (groundFails.length === 0) {
    add(
      "ground-contact",
      true,
      mustTouch.size === 0
        ? `${template.name} has no contact frames to check`
        : `frames ${[...mustTouch].join(", ")} rest on the ground line ${anchor.y}`,
    );
  }
  for (const g of groundFails) add("ground-contact", false, g.text, [g.f]);

  // footprint-drift
  const driftFraction = template?.footprintDrift ?? thresholds.footprintDrift;
  const limit = driftFraction * figureHeightPx;
  const driftBound = `limit ${fix(driftFraction * 100)}% of the ${fix(figureHeightPx)} px figure = ${fix(limit)} px`;
  const planted = measures.filter(
    (m) => m.footprint && Math.abs(m.baseline - anchor.y) <= groundLimit,
  );
  const band = template?.footprintBand;
  const bandCentres = new Map(
    band === undefined
      ? []
      : planted.map((m) => [
          m.frame,
          bandCentre(frames[m.frame - 1] as Raster, m.baseline, band, threshold),
        ]),
  );
  const centre = (m: AnimationFrameMeasure) =>
    bandCentres.get(m.frame) ??
    ((m.footprint as [number, number])[0] + (m.footprint as [number, number])[1] + 1) / 2;
  // Which rule measured the footprint, for the reason: the gait's (or why the template's own
  // applies to a declared gait it does not list), and the band when one is set.
  const ruleNote = [
    gait === undefined || !template?.gaits
      ? ""
      : gaited?.applied
        ? `gait ${gait}`
        : `the ${template.name} template has no rule for gait ${gait}, so its own applies`,
    band === undefined ? "" : `footprint over the bottom ${fix(band * 100)}% of the figure`,
  ]
    .filter((x) => x !== "")
    .join("; ");
  const noted = (text: string) => (ruleNote ? `${text} (${ruleNote})` : text);
  if (!template) {
    withoutTemplate("footprint-drift");
  } else if (template.footprint === "moving") {
    // The contacts move by design, so a frame is held to its own phase: with two or more strides
    // per cycle, the matching phase in the first stride, and with one,
    // the loop's mean footprint. Each frame that strays fails on its own, so the author can see
    // which frame slid.
    const strides = template.strides ?? 1;
    const byFrame = new Map(planted.map((m) => [m.frame, m]));
    const stride = count / strides;
    const fails: Array<{ f: number; text: string }> = [];
    let basis: string;
    if (strides >= 2 && stride >= 1) {
      const strideMs = starts && starts[count]! / strides;
      const span = strideMs ?? stride;
      basis = `its phase one stride (${strideMs ? fix(strideMs) + " ms" : fix(stride) + " frames"}) earlier`;
      let compared = 0;
      for (const m of planted) {
        const start = starts?.[m.frame - 1] ?? m.frame - 1;
        const s = Math.floor(start / span);
        if (s === 0) continue;
        const ref = byFrame.get(
          starts ? nearestStart(starts, start - s * span) + 1 : m.frame - Math.round(s * stride),
        );
        if (!ref) continue;
        compared++;
        const d = Math.abs(centre(m) - centre(ref));
        if (d > limit) {
          fails.push({
            f: m.frame,
            text: `frame ${m.frame}: footprint centre ${fix(centre(m))} is ${fix(d)} px from frame ${ref.frame}'s ${fix(centre(ref))}, the same phase one stride earlier (${driftBound})`,
          });
        }
      }
      if (compared === 0) basis = "";
    } else {
      const weight = (m: AnimationFrameMeasure) => (starts ? times![m.frame - 1]! : 1);
      const total = planted.reduce((t, m) => t + weight(m), 0);
      const mean = planted.reduce((t, m) => t + centre(m) * weight(m), 0) / (total || 1);
      basis = planted.length < 2 ? "" : `the loop's mean footprint centre ${fix(mean)}`;
      if (basis) {
        for (const m of planted) {
          const d = Math.abs(centre(m) - mean);
          if (d > limit) {
            fails.push({
              f: m.frame,
              text: `frame ${m.frame}: footprint centre ${fix(centre(m))} is ${fix(d)} px from the loop's mean footprint centre ${fix(mean)} (${driftBound})`,
            });
          }
        }
      }
    }
    if (fails.length === 0) {
      add(
        "footprint-drift",
        true,
        noted(
          basis
            ? `the ${template.name} template's contacts move; every planted frame's footprint is within ${fix(limit)} px of ${basis}`
            : `the ${template.name} template's contacts move; no two planted frames share a phase, footprint drift not applicable`,
        ),
      );
    }
    for (const x of fails) add("footprint-drift", false, noted(x.text), [x.f]);
  } else {
    // Planted feet stay put, so each planted frame is held to the one before it; on a loop the
    // last is also held to the first.
    const pairs: Array<[AnimationFrameMeasure, AnimationFrameMeasure]> = [];
    for (let i = 1; i < planted.length; i++) {
      pairs.push([planted[i] as AnimationFrameMeasure, planted[i - 1] as AnimationFrameMeasure]);
    }
    if (loop && planted.length > 2) {
      pairs.push([
        planted[0] as AnimationFrameMeasure,
        planted[planted.length - 1] as AnimationFrameMeasure,
      ]);
    }
    const footFails = pairs.filter(([m, ref]) => Math.abs(centre(m) - centre(ref)) > limit);
    if (footFails.length === 0) {
      add(
        "footprint-drift",
        true,
        noted(
          planted.length >= 2
            ? `each planted footprint is within ${fix(limit)} px of the previous planted frame's`
            : "fewer than two frames rest on the ground line; footprint drift not applicable",
        ),
      );
    }
    for (const [m, ref] of footFails) {
      add(
        "footprint-drift",
        false,
        noted(
          `frame ${m.frame}: footprint centre ${fix(centre(m))} is ${fix(Math.abs(centre(m) - centre(ref)))} px from frame ${ref.frame}'s ${fix(centre(ref))}, the previous planted frame (${driftBound})`,
        ),
        [m.frame],
      );
    }
  }

  // silhouette and loop seam
  const changes: number[] = [];
  for (let i = 0; i + 1 < count; i++) {
    changes.push(silhouetteChange(frames[i] as Raster, frames[i + 1] as Raster, threshold));
  }
  let seamChange: number | undefined;
  if (count > 1 && loop) {
    seamChange = silhouetteChange(frames[count - 1] as Raster, frames[0] as Raster, threshold);
  }
  if (count < 2) {
    add("silhouette", true, "a single frame has no silhouette change to check (not applicable)");
    add("loop-seam", true, "a single frame has no loop seam (not applicable)");
  } else {
    const pairs = changes.map((c, i) => ({ c, a: i + 1, b: i + 2 }));
    if (seamChange !== undefined) pairs.push({ c: seamChange, a: count, b: 1 });
    const bad = pairs.filter((p) => p.c < silhouette.min || p.c > silhouette.max);
    if (bad.length === 0) {
      add(
        "silhouette",
        true,
        `silhouette change stays within ${silhouette.min}..${silhouette.max} between every pair of frames`,
      );
    }
    for (const p of bad) {
      add(
        "silhouette",
        false,
        `frame ${p.a} → frame ${p.b}: silhouette change ${fix(p.c)} is outside ${silhouette.min}..${silhouette.max}`,
        [p.a, p.b],
      );
    }
    if (!template) {
      withoutTemplate("loop-seam");
    } else if (!loop) {
      add("loop-seam", true, `the ${template.name} template does not loop; no seam to check`);
    } else {
      const { seam, bound, closes: ok } = loopSeam(frames, threshold, thresholds);
      add(
        "loop-seam",
        ok,
        ok
          ? `frame ${count} → frame 1 distance ${fix(seam)} is within ${thresholds.loopSeamRatio} × the largest step, floor ${thresholds.loopSeamFloor} (${fix(bound)})`
          : `frame ${count} → frame 1: distance ${fix(seam)} exceeds ${thresholds.loopSeamRatio} × the largest consecutive step, floor ${thresholds.loopSeamFloor} (limit ${fix(bound)})`,
        [count, 1],
      );
    }
  }

  reasons.push(...edgeHaloReasons(frames, thresholds, input.backgrounds));

  return {
    family,
    ...(template && { template: template.name }),
    templateSource: choice.source,
    ...(gait !== undefined && { gait }),
    frameCount: count,
    figureHeightPx,
    passed: pending.length === 0 && reasons.every((r) => r.passed),
    reasons,
    ...(pending.length > 0 && { pending }),
    measures,
    silhouetteChange: seamChange === undefined ? changes : [...changes, seamChange],
    thresholds,
  };
}

/**
 * The strip checked against the profile's templates and thresholds and the style's alpha cut,
 * under the input's gait (from the asset spec), else the profile's `animation.gait`.
 */
export function animationQa(
  input: StripInput,
  profile: Pick<TargetProfile, "animation">,
  style: ResolvedStyle,
  /** The family's template as chosen for this run; without it, the declared or named one only. */
  choice?: TemplateChoice,
): AnimationReport {
  const gait = gaitFor(profile, input.gait);
  // Under binary alpha the fringe is measured on the matted frames, where `stage` and `apply` have
  // them; on a styled strip, as `qa` and `fix-frame` read it, every edge pixel is the
  // drawing's outline, so the matte's background is not passed and no fringe is measured here.
  if (style.alpha.mode === "binary" && input.backgrounds !== undefined) {
    const { backgrounds: _, ...rest } = input;
    input = rest;
  }
  return checkAnimation(input, {
    choice: choice ?? templateWithoutCall(input.family, templatesFor(profile), input.template),
    thresholds: thresholdsFor(profile),
    threshold: measureThreshold(style),
    ...(gait !== undefined && { gait }),
  });
}
