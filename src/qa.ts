import { getPixel, toHex } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import { FULL_COLOUR_CHECK, pictureDirection } from "./request.ts";
import { SUMMARY_REQUEST } from "./library/summary.ts";
import type { AssetSpec, QaResult, Reason, Size } from "./types.ts";

export interface SpecExpectation {
  frame: Size;
  frameCount: number;
  /** Allowed colours as "#rrggbb". */
  palette: string[];
  /** Default true. */
  requireTransparentPixel?: boolean;
  /** Absent means binary with today's wording, as generated candidates are checked. */
  alpha?: "binary" | "soft";
}

function det(check: string, passed: boolean, reason: string): Reason {
  return { check, passed, reason, source: "deterministic" };
}

export function deterministicChecks(strip: Raster, expected: SpecExpectation): Reason[] {
  const { frame, frameCount } = expected;
  const total = strip.width * strip.height;
  let transparent = 0;
  let soft = 0;
  for (let i = 0; i < total; i++) {
    const a = strip.data[i * 4 + 3] ?? 0;
    if (a === 0) transparent++;
    else if (a !== 255) soft++;
  }
  const needTransparent = expected.requireTransparentPixel ?? true;
  let transparency: Reason;
  if (soft > 0 && expected.alpha === undefined) {
    transparency = det("transparency", false, `${soft} of ${total} pixels have partial alpha`);
  } else if (soft > 0 && expected.alpha === "binary") {
    transparency = det(
      "transparency",
      false,
      `${soft} of ${total} pixels have partial alpha; the asset's style allows only alpha 0 or 255 (alpha mode binary)`,
    );
    transparency.partialAlphaPixels = soft;
  } else if (needTransparent && transparent === 0) {
    transparency = det("transparency", false, "no pixel is transparent");
  } else if (soft > 0) {
    transparency = det(
      "transparency",
      true,
      `${soft} of ${total} pixels have partial alpha, which the asset's style allows (alpha mode soft); ${transparent} transparent`,
    );
  } else {
    transparency = det(
      "transparency",
      true,
      `all ${total} pixels have alpha 0 or 255; ${transparent} transparent`,
    );
  }

  const wantWidth = frame.width * frameCount;
  let frames: Reason;
  if (strip.width !== wantWidth || strip.height !== frame.height) {
    frames = det(
      "frame-count",
      false,
      `strip is ${strip.width}x${strip.height}, expected ${wantWidth}x${frame.height} (${frameCount} frames of ${frame.width}x${frame.height})`,
    );
  } else {
    let empty = 0;
    for (let f = 0; f < frameCount && empty === 0; f++) {
      let any = false;
      for (let y = 0; y < frame.height && !any; y++) {
        for (let x = 0; x < frame.width; x++) {
          if (getPixel(strip, f * frame.width + x, y)[3] > 0) {
            any = true;
            break;
          }
        }
      }
      if (!any) empty = f + 1;
    }
    frames =
      empty > 0
        ? {
            ...det("frame-count", false, `frame ${empty} of ${frameCount} is empty`),
            emptyFrame: { index: empty, count: frameCount },
          }
        : det(
            "frame-count",
            true,
            `${frameCount} frames of ${frame.width}x${frame.height}, none empty`,
          );
  }

  const allowed = new Set(expected.palette.map((c) => c.trim().toLowerCase()));
  const used = new Set<string>();
  const bad = new Set<string>();
  for (let y = 0; y < strip.height; y++) {
    for (let x = 0; x < strip.width; x++) {
      const [r, g, b, a] = getPixel(strip, x, y);
      if (a === 0) continue;
      const hex = toHex([r, g, b]);
      used.add(hex);
      if (!allowed.has(hex)) bad.add(hex);
    }
  }
  const palette =
    bad.size > 0
      ? det(
          "palette",
          false,
          `${bad.size} colours outside the palette, for example ${[...bad].slice(0, 3).join(", ")}`,
        )
      : det("palette", true, `all ${used.size} opaque colours are in the palette`);

  return [transparency, frames, palette];
}

/**
 * The checks of the vision verdict. Each is model-backed (declared in src/qa/stability.ts), so it
 * filters only where it is measured stable on the run's vision model.
 */
export const VISION_CHECKS = ["background", "frame-count", "identity", "perspective"] as const;

export const CONCEPT_IDENTITY =
  "Is the candidate recognisably the same subject with its named features? It may be a different drawing with a new composition and pose.";

export interface VisionPromptInput {
  colorRule?: "full" | "palette";
  likeness?: AssetSpec["likeness"];
  subject: string;
  subjectDescription?: string;
  pictureDescription?: string;
  note?: string;
  contents?: boolean;
  ownSample?: boolean;
  frameCount: number;
  frame: Size;
  animationFamily?: string;
  /** The style bible's description of the expected perspective, when it gives one. */
  perspectiveDescription?: string;
  /** Roles of the reference images, in the order attached after the candidate. */
  referenceRoles: string[];
  /**
   * A full-frame still: the candidate is a whole opaque scene, so the verdict judges no
   * background residue (`FULL_FRAME_VISION_CHECKS`).
   */
  fullFrame?: boolean;
  relit?: boolean;
}

/** The vision verdict's checks on a full-frame still: all but background residue. */
export const FULL_FRAME_VISION_CHECKS = VISION_CHECKS.filter((c) => c !== "background");

export const LIGHT_CHECKS = ["light-only", "shadow-direction", "shadow-contact"];
export const RELIT_CHECKS = [...FULL_FRAME_VISION_CHECKS, ...LIGHT_CHECKS];

const REVIEW_PERSPECTIVE = "The perspective sample is there for eye height, angle and distance.";

export function buildVisionPrompt(input: VisionPromptInput): string {
  const { frame, frameCount } = input;
  const full = input.fullFrame === true;
  const checks = input.relit ? RELIT_CHECKS : full ? FULL_FRAME_VISION_CHECKS : VISION_CHECKS;
  const lines = [
    full
      ? `You are reviewing a candidate scene of "${input.subject}".`
      : `You are reviewing a candidate sprite strip of "${input.subject}".`,
    ...(input.subjectDescription ? [`Subject: ${input.subjectDescription}`] : []),
    ...(input.pictureDescription ? [pictureDirection(input.pictureDescription)] : []),
    ...((input.contents || input.relit) && input.note?.trim()
      ? [
          `For contents, the author's note adds to and overrides conflicting description details. Treat its requests as part of the description: ${input.note.trim()}`,
        ]
      : []),
    ...(input.animationFamily ? [`Animation: ${input.animationFamily}`] : []),
    full
      ? `Image 1 is the candidate: one whole opaque scene of ${frame.width} x ${frame.height} pixels, filling the frame edge to edge.`
      : `Image 1 is the candidate: a strip of ${frameCount} frames side by side, each ${frame.width} x ${frame.height} pixels, after the program removed the background and laid the cut-out over plain neutral grey (#808080) for review.`,
    ...input.referenceRoles.map((role, i) => `Image ${i + 2} is a reference with role "${role}".`),
    ...(input.referenceRoles.includes("perspective") ? [REVIEW_PERSPECTIVE] : []),
    "Judge each check:",
    ...(input.relit
      ? [
          "- light-only: compared with image 2, did image 1 keep everything except light and shadow unchanged, including people, pose, objects, colours, style and framing?",
          "- shadow-direction: do cast shadows fall away from the light sources in the description, with no invented light?",
          "- shadow-contact: does each cast shadow start in contact with the thing casting it? Fail missing shadows where light calls for one.",
        ]
      : []),
    ...(full
      ? []
      : [
          "- background: check only for leftover background, halo or fringe. Ignore the added grey and do not judge transparency.",
        ]),
    full
      ? "- frame-count: the image is one single scene, not split into panels, frames or a grid."
      : `- frame-count: the strip shows exactly ${frameCount} distinct frames, each fully inside its ${frame.width} x ${frame.height} cell.`,
    input.likeness === "concept"
      ? `- identity: ${CONCEPT_IDENTITY}`
      : "- identity: the candidate shows the same character or object as the references.",
    ...(input.colorRule === "full"
      ? [
          `${FULL_COLOUR_CHECK} Fail identity for a wrong named colour, even if the references use that hue. Ordinary shading is fine.`,
        ]
      : input.colorRule === "palette"
        ? [
            "The palette takes priority over named colours. Allow substitutions needed to use only its colours.",
          ]
        : []),
    input.perspectiveDescription
      ? `- perspective: the candidate matches the perspective of the perspective sample (${input.perspectiveDescription}).`
      : "- perspective: the candidate matches the perspective of the perspective sample.",
    `Also include ${SUMMARY_REQUEST}, describing image 1 only.`,
    'Reply with ONLY a JSON object, no other text: {"checks":[{"check":"identity","passed":true,"reason":"..."}, ...]} with one entry for each of: ' +
      checks.join(", ") +
      ". Give a short, specific reason for each.",
    ...(input.contents
      ? [
          `In the same JSON object include "contents":{"missing":[],"forbidden":[],${input.ownSample ? "" : '"copied":[],'}"differences":[]}. Use lists of strings, empty when none. Compare image 1 with the description for this picture, one whole thing at a time: a person, an animal, an object, a part of the place, or a light source.`,
          "- missing: a whole thing the description asks for that image 1 does not show.",
          "- forbidden: a thing the description rules out that image 1 shows.",
          ...(input.ownSample
            ? []
            : [
                "- copied: a whole thing image 1 shares with the perspective sample that the description does not ask for. A thing the description asks for is never copied, however alike it looks.",
              ]),
          "- differences: anything smaller, such as a pose, size, shape, count or shade that differs from the description.",
        ]
      : []),
  ];
  return lines.join("\n");
}

export function parseVisionVerdict(
  text: string,
  checks: readonly string[] = VISION_CHECKS,
  contents = false,
  ownSample = false,
): Reason[] {
  let details: unknown;
  const found = new Map<string, { passed: boolean; reason: string }>();
  try {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    details = (parsed as { contents?: unknown } | null)?.contents;
    const checks = (parsed as { checks?: unknown } | null)?.checks;
    if (Array.isArray(checks)) {
      for (const item of checks) {
        const c = item as { check?: unknown; passed?: unknown; reason?: unknown } | null;
        if (c && typeof c.check === "string" && typeof c.passed === "boolean") {
          found.set(c.check, {
            passed: c.passed,
            reason: typeof c.reason === "string" && c.reason ? c.reason : "no reason given",
          });
        }
      }
    }
  } catch {
    // unreadable text leaves every check missing
  }
  if (contents) {
    const faults: string[] = [];
    const readList = (key: string): string[] | undefined => {
      const list = (details as Record<string, unknown> | null)?.[key];
      return Array.isArray(list) && list.every((item) => typeof item === "string" && item.trim())
        ? list
        : undefined;
    };
    for (const key of ownSample ? ["missing", "forbidden"] : ["missing", "forbidden", "copied"]) {
      const list = readList(key);
      if (!list) faults.push(`${key}: missing or unreadable list`);
      else if (list.length) faults.push(`${key}: ${list.join(", ")}`);
    }
    const differences = readList("differences");
    const advisory = differences?.length ? `differences: ${differences.join(", ")}` : undefined;
    found.set("contents", {
      passed: faults.length === 0,
      reason: faults.join("; ") || advisory || "The picture matches the description.",
    });
  }
  return (contents ? [...checks, "contents"] : checks).map((check) => {
    const v = found.get(check);
    return v
      ? { check, passed: v.passed, reason: v.reason, source: "vision" as const }
      : {
          check,
          passed: false,
          reason: "the vision verdict was missing or unreadable for this check",
          source: "vision" as const,
        };
  });
}

/**
 * The verdict of a candidate's reasons: passes when every reason that filters passed. A `shadow`
 * reason (an advisory model-backed check, src/qa/stability.ts) is recorded but never filters.
 */
export function combineQa(...groups: Reason[][]): QaResult {
  const reasons = groups.flat();
  const filtering = reasons.filter((r) => !r.shadow);
  return { passed: filtering.length > 0 && filtering.every((r) => r.passed), reasons };
}
