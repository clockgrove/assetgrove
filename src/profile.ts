/**
 * The target profile's top-level validator. A profile is a shared file: it travels between
 * developers, so an unknown or mistyped top-level field is refused (exit 2 `invalid_input`)
 * instead of being silently ignored. Nested sections keep their own validators where they are read.
 */
import { z } from "zod";
import { InputError } from "./errors.ts";
import { checkKindLayoutPaths } from "./paths.ts";
import { refuseSettingsBlocks } from "./shared-settings.ts";
import { texturesSchema } from "./image/ktx2.ts";
import type { TargetProfile } from "./types.ts";

import { projectRulesSchema } from "./project-rules.ts";
import { releasePolicySchema } from "./release-policy.ts";

const section = z.record(z.string(), z.unknown());

const finite = z.number().finite();

/** The camera `render-sprite` draws a 3D model at (docs/rendered-sprites.md). */
const cameraSchema = z.strictObject({
  projection: z.literal("parallel"),
  yawDeg: finite,
  elevationDeg: finite.min(0).max(90),
  pixelsPerUnit: finite.positive(),
  light: z
    .strictObject({
      direction: z
        .tuple([finite, finite, finite])
        .refine((d) => d.some((c) => c !== 0), "the light direction must not be all zero"),
      ambient: finite.min(0).max(1),
    })
    .optional(),
});

const profileSchema = z.strictObject({
  format: z.string(),
  name: z.string().optional(),
  rules: projectRulesSchema.optional(),
  release: releasePolicySchema.optional(),
  license: z.string().optional(),
  acceptedLicenses: z.array(z.string()).optional(),
  style: section.optional(),
  styleRecipe: z
    .strictObject({
      name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
      style: z
        .string()
        .trim()
        .min(1)
        .regex(/^[^/\\]+$/),
    })
    .optional(),
  values: section.optional(),
  frames: section.optional(),
  pieceDisplay: z
    .strictObject({
      minEdge: z.number().int().min(1).max(64),
      grounds: z
        .array(
          z.strictObject({
            name: z
              .string()
              .min(1)
              .max(64)
              .regex(/^[a-zA-Z0-9]+(?:[ -][a-zA-Z0-9]+)*$/),
            color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
          }),
        )
        .min(1)
        .max(8)
        .refine(
          (grounds) => new Set(grounds.map((g) => g.name)).size === grounds.length,
          "ground names must be unique",
        ),
    })
    .optional(),
  camera: cameraSchema.optional(),
  layout: section.optional(),
  manifest: z.unknown().optional(),
  review: section.optional(),
  validator: section.optional(),
  identity: section.optional(),
  spend: section.optional(),
  model3d: section.optional(),
  animation: section.optional(),
  // Checked by its own schema where an audio kind reads it (src/audio/profile.ts).
  audio: section.optional(),
  kinds: z.record(z.string(), section).optional(),
  textures: texturesSchema.optional(),
  // Each preset's options are checked against its own schema at hand-off (src/handoff/presets).
  library: z
    .strictObject({
      root: z.string().optional(),
      game: z.string().optional(),
      log: z.boolean().optional(),
    })
    .optional(),
  handoff: z
    .array(
      z.strictObject({
        preset: z.string(),
        options: section.optional(),
        kinds: z.array(z.string().min(1)).min(1).optional(),
      }),
    )
    .optional(),
});

/** The top-level fields a target profile may carry. */
export const PROFILE_FIELDS = Object.keys(profileSchema.shape);

/** Checks a target profile's top-level fields; `source` names the file in the message. */
export function validateProfile(value: Record<string, unknown>, source: string): TargetProfile {
  refuseSettingsBlocks(value, `target profile ${source}`);
  const parsed = profileSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      if (issue.code === "unrecognized_keys")
        return `unknown top-level field${issue.keys.length > 1 ? "s" : ""} ${issue.keys
          .map((key) => `"${key}"`)
          .join(", ")} (known: ${PROFILE_FIELDS.join(", ")})`;
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    throw new InputError(`target profile ${source} is invalid: ${issues.join("; ")}`, {
      cause: parsed.error,
    });
  }
  const profile = parsed.data as unknown as TargetProfile;
  for (const [kind, block] of Object.entries(profile.kinds ?? {})) {
    if (block.layout === undefined) continue;
    const layout = z
      .strictObject({ media: z.string(), manifest: z.string().optional() })
      .safeParse(block.layout);
    if (!layout.success) {
      const issues = layout.error.issues.map(
        (issue) =>
          `kinds.${kind}.layout${issue.path.length ? `.${issue.path.join(".")}` : ""}: ${issue.message}`,
      );
      throw new InputError(`target profile ${source} is invalid: ${issues.join("; ")}`, {
        cause: layout.error,
      });
    }
    checkKindLayoutPaths(profile, kind);
  }
  return profile;
}
