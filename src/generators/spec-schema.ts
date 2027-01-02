/**
 * The schemas core's own kinds declare, through the same `specSchema` and `profileSchema`
 * fields a pack's kind uses. Loose objects retain profile template values. The generation
 * preflight checks unread keys once it knows the profile.
 */
import { z } from "zod";
import { ASPECT_RATIO } from "../frames.ts";
import { FACINGS } from "../animation/facing.ts";

/** The spec fields every core kind reads, typed; any other field is kept. */
export const CORE_SPEC_SCHEMA = z.looseObject({
  kind: z.string(),
  assetId: z.string().optional(),
  subject: z.string().optional(),
  likeness: z.enum(["exact", "concept"]).optional(),
  look: z.string().optional(),
  animationFamily: z.string().optional(),
  action: z.string().optional(),
  facing: z.enum(FACINGS).optional(),
  keyPose: z.string().optional(),
  composition: z
    .strictObject({
      image: z.string().min(1),
      landmarks: z
        .array(
          z.strictObject({
            name: z.string().trim().min(1),
            x: z.number().min(0),
            y: z.number().min(0),
            tolerance: z.number().positive(),
          }),
        )
        .min(1),
    })
    .optional(),
  paintedWords: z.array(z.string().regex(/^\S+$/u)).min(1).optional(),
  aspectRatio: ASPECT_RATIO.optional(),
  fullFrame: z.boolean().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});

export const IMAGE_SPEC_SCHEMA = CORE_SPEC_SCHEMA.extend({
  relight: z.boolean().optional(),
  description: z.string().trim().min(1).optional(),
});

/** Core's kinds declare no profile block fields: `kinds.<kind>` also accepts core-owned `values` and `layout`. */
export const CORE_PROFILE_SCHEMA = z.strictObject({});
