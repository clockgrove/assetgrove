/**
 * The fields of a `character-3d` and a `prop-3d` spec, declared once. `characterSpec` and
 * `propSpec` parse through these schemas, the generators declare them as `specSchema`, and
 * `specFieldsMarkdown` renders the field tables of skills/assetgrove/references/specs-3d.md.
 * Loose schemas preserve profile fields for the generation preflight.
 */
import { z } from "zod";

export const GAITS = ["quadruped", "biped"] as const;

const ASSET_ID = "The asset's id. It names the candidates and the handed-off files.";
const SUBJECT =
  "The bible subject whose approved references are sent. Defaults to `assetId`. A subject with no possible `front` reference exits 2: run `turnaround`.";
const TIER = "A tier of the profile's `model3d.tiers`. Its budgets replace the keys it declares.";
const LOOK =
  "A bible look. Generation sends the subject's references of every look; only `look-dev` narrows them to this look's and untagged ones.";
const FIELDS = "Values the profile's manifest template reads as `spec.fields.*`.";

const HEIGHT_ERROR = "heightM must be a positive number of metres";
const BOUNDS_ERROR = "bounds must be { widthM, heightM, depthM }, each a positive number of metres";
const CLIPS_ERROR = "clips must be a list of distinct family names (lower case, for example idle)";
const TIER_ERROR = "the spec's tier must name a tier of model3d.tiers";
const TIER_CLASS_ERROR = "the spec's tierClass must be a string";

const metres = (error: string) => z.number({ error }).positive({ error }).finite({ error });
const box = z.object(
  { widthM: metres(BOUNDS_ERROR), heightM: metres(BOUNDS_ERROR), depthM: metres(BOUNDS_ERROR) },
  { error: BOUNDS_ERROR },
);
const optionalString = (error: string) => z.string({ error }).min(1, { error }).optional();

export const CHARACTER_3D_SPEC_SCHEMA = z
  .looseObject({
    kind: z.literal("character-3d").meta({ description: '`"character-3d"`.' }),
    assetId: z.string().meta({ description: ASSET_ID }),
    subject: z.string().optional().meta({ description: SUBJECT }),
    gait: z
      .enum(GAITS, { error: `a character-3d spec needs gait ${GAITS.join(" or ")}` })
      .meta({ description: "`biped` or `quadruped`. It chooses the rig." }),
    clips: z
      .array(z.string({ error: CLIPS_ERROR }).regex(/^[a-z][a-z0-9-]*$/, { error: CLIPS_ERROR }), {
        error: CLIPS_ERROR,
      })
      .refine((clips) => new Set(clips).size === clips.length, { error: CLIPS_ERROR })
      .optional()
      .meta({
        description:
          "Distinct lower-case animation families, such as `idle`. Default none. Read `plan.clips` of `stage --dry-run`.",
      }),
    heightM: metres(HEIGHT_ERROR).optional().meta({
      description:
        "Positive metres the model is scaled to and checked against. Unset keeps the provider's units as metres.",
    }),
    bounds: box.optional().meta({
      description:
        "A box in metres, as for a prop. Sizes only the phone preview (`.usdz`) when `heightM` is unset, never the model.",
    }),
    tier: optionalString(TIER_ERROR).meta({ description: TIER }),
    tierClass: z.string({ error: TIER_CLASS_ERROR }).optional().meta({
      description:
        "A class the profile declares (`character`, `prop`, `vehicle` or any other): the class class-nested budgets and tiers are read under. Unset, budgets are read under `character`, and a class-nested tier needs it set.",
    }),
    look: z.string().optional().meta({ description: LOOK }),
    fields: z.record(z.string(), z.unknown()).optional().meta({ description: FIELDS }),
  })
  .meta({ examples: [{ kind: "character-3d", assetId: "fern", gait: "biped" }] });

const refused = (field: string) =>
  `a prop-3d spec takes no ${field}: a prop is static (use character-3d for a rigged, animated model)`;
const SIZE = { required: "one of `heightM`, `bounds`" };

export const PROP_3D_SPEC_SCHEMA = z
  .looseObject({
    gait: z
      .never({ error: refused("gait") })
      .optional()
      .meta({
        required: "refused",
        description: "Exits 2: a prop is static. Use `character-3d` for a rigged, animated model.",
      }),
    clips: z
      .never({ error: refused("clips") })
      .optional()
      .meta({
        required: "refused",
        description: "Exits 2: a prop is static. Use `character-3d` for a rigged, animated model.",
      }),
    kind: z.literal("prop-3d").meta({ description: '`"prop-3d"`.' }),
    assetId: z.string().meta({ description: ASSET_ID }),
    subject: z.string().optional().meta({ description: SUBJECT }),
    heightM: metres(HEIGHT_ERROR)
      .optional()
      .meta({
        ...SIZE,
        description: "Positive metres tall. The model is scaled uniformly to fit.",
      }),
    bounds: box.optional().meta({
      ...SIZE,
      description:
        '`{ "widthM": 1, "heightM": 1, "depthM": 1 }`, positive metres. Width is across the profile\'s `forward` axis, depth along it. Scaled uniformly to the largest size that fits.',
    }),
    tier: optionalString(TIER_ERROR).meta({ description: TIER }),
    tierClass: z.string({ error: TIER_CLASS_ERROR }).optional().meta({
      description:
        'A class the profile declares (`character`, `prop`, `vehicle` or any other), as for a character. Defaults to `prop`, so a tier `"phone": { "character": { ... }, "prop": { ... } }` gives a prop its `prop` budgets.',
    }),
    look: z.string().optional().meta({ description: LOOK }),
    fields: z.record(z.string(), z.unknown()).optional().meta({ description: FIELDS }),
  })
  .superRefine((spec, ctx) => {
    if (spec.heightM !== undefined && spec.bounds !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "a prop-3d spec gives its size as heightM or bounds, not both",
      });
    } else if (spec.heightM === undefined && spec.bounds === undefined) {
      ctx.addIssue({
        code: "custom",
        message:
          "a prop-3d spec needs a size: heightM, or bounds { widthM, heightM, depthM } in metres",
      });
    }
  })
  .meta({ examples: [{ kind: "prop-3d", assetId: "bench", heightM: 0.8 }] });

export const SPEC_SCHEMAS = {
  "character-3d": CHARACTER_3D_SPEC_SCHEMA,
  "prop-3d": PROP_3D_SPEC_SCHEMA,
} as const;

/**
 * A kind's field table (`| Field | Required | What it is |`, a row per field in declared order,
 * refused fields last) and, after a blank line, its first example as a `json` block written
 * with `": "` and `", "` separators.
 */
export function specFieldsMarkdown(schema: z.ZodObject): string {
  const rows = Object.entries(schema.shape).map(([name, field]) => {
    const meta = (field as z.ZodType).meta() ?? {};
    const required =
      typeof meta.required === "string"
        ? meta.required
        : (field as z.ZodType).safeParse(undefined).success
          ? "no"
          : "yes";
    return {
      refused: required === "refused",
      row: `| \`${name}\` | ${required} | ${String(meta.description ?? "")} |`,
    };
  });
  const [example] = (schema.meta()?.examples ?? []) as Array<Record<string, unknown>>;
  const json = `{${Object.entries(example ?? {})
    .map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    .join(", ")}}`;
  return [
    "| Field | Required | What it is |",
    "| --- | --- | --- |",
    ...rows.filter((r) => !r.refused).map((r) => r.row),
    ...rows.filter((r) => r.refused).map((r) => r.row),
    "",
    "```json",
    json,
    "```",
  ].join("\n");
}
