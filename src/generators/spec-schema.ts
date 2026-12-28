/**
 * The schemas core's own kinds declare, through the same `specSchema` and `profileSchema`
 * fields a pack's kind uses. They are permissive on purpose: every spec and profile block core's
 * kinds accepted before still passes, and each kind keeps its own checks where it reads a field.
 */
import { z } from "zod";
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
  fullFrame: z.boolean().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});

/** Core's kinds declare no profile block fields: `kinds.<kind>` also accepts core-owned `values` and `layout`. */
export const CORE_PROFILE_SCHEMA = z.strictObject({});
