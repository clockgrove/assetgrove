import { z } from "zod";
import { InputError } from "./errors.ts";
import { DIGITAL_SOURCE_TYPES, parseDigitalSourceType } from "./metadata.ts";
import type { DigitalSourceType, SourceDeclaration } from "./metadata.ts";

const nonEmpty = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const answer = z.enum(["yes", "no", "not-stated"]);

/** What a supplier's licence allows, as a person read it from the supplier's own wording. */
export const termsSchema = z.strictObject({
  commercial: answer,
  modification: answer,
  redistribution: answer,
  reference: answer,
  /** The supplier's own wording, verbatim. */
  wording: nonEmpty,
  /** The person who read the wording and recorded the answers. */
  confirmedBy: nonEmpty,
});
export type OriginTerms = z.infer<typeof termsSchema>;
export type TermsAnswer = z.infer<typeof answer>;
/** The terms' permissions, in the order they are checked and reported. */
export const TERMS = ["commercial", "modification", "redistribution", "reference"] as const;
export type TermsPermission = (typeof TERMS)[number];

export const originSchema = z
  .strictObject({
    kind: z.enum(["human-made", "third-party"]),
    evidence: nonEmpty,
    source: z.string().min(1).optional(),
    license: z.string().min(1).optional(),
    terms: termsSchema.optional(),
  })
  .superRefine((record, ctx) => {
    if (record.kind === "third-party" && !record.source)
      ctx.addIssue({
        code: "custom",
        path: ["source"],
        message: "third-party origin needs its source",
      });
    if (record.kind !== "third-party" && record.terms !== undefined)
      ctx.addIssue({
        code: "custom",
        path: ["terms"],
        message: "only a third-party origin has a supplier's terms",
      });
  });
export type OriginRecord = z.infer<typeof originSchema>;

/**
 * Why the terms of a third-party origin do not allow `needed`, one reason per permission; empty when
 * they allow all of it or the origin is not third-party. A third-party origin without terms states
 * nothing. Not stated is no for redistribution and reference use, and a question for the developer
 * for commercial use and modification (issue #683).
 */
export function termsProblems(
  origin: Pick<LibraryOrigin, "declaredKind" | "kind" | "terms"> | undefined,
  needed: readonly TermsPermission[],
): string[] {
  if (origin === undefined || (origin.declaredKind ?? origin.kind) !== "third-party") return [];
  const terms = origin.terms;
  const what: Record<TermsPermission, string> = {
    commercial: "commercial use",
    modification: "modification",
    redistribution: "redistribution of the files",
    reference: "use as a reference for generation",
  };
  return needed.flatMap((permission) => {
    const value = terms?.[permission] ?? "not-stated";
    if (value === "yes") return [];
    if (value === "no") return [`the supplier's terms forbid ${what[permission]}`];
    return permission === "redistribution" || permission === "reference"
      ? [`the supplier's terms do not state ${what[permission]}, which counts as no`]
      : [
          `the supplier's terms do not state whether they allow ${what[permission]}: read the supplier's wording and record "yes" or "no" as terms.${permission} in the origin file, then import again`,
        ];
  });
}
export interface LibraryOrigin {
  kind: "unknown" | "ai-generated" | "human-made" | "third-party";
  declaredKind?: OriginRecord["kind"];
  evidence?: string;
  source?: string;
  license?: string;
  terms?: OriginTerms;
  digitalSourceType?: DigitalSourceType;
}
export const libraryOriginSchema = z.object({
  kind: z.enum(["unknown", "ai-generated", "human-made", "third-party"]),
  declaredKind: z.enum(["human-made", "third-party"]).optional(),
  evidence: z.string().optional(),
  source: z.string().optional(),
  license: z.string().optional(),
  terms: termsSchema.optional(),
  digitalSourceType: z
    .custom<DigitalSourceType>((value) => originSourceType(value) !== undefined)
    .optional(),
});
export function parseOrigin(value: unknown, label = "origin"): OriginRecord {
  const result = originSchema.safeParse(value);
  if (!result.success) throw new InputError(`invalid ${label}: ${result.error.message}`);
  return result.data;
}
export function originOf(provenance: {
  origin?: OriginRecord;
  digitalSourceType?: DigitalSourceType;
  sourceDeclaration?: SourceDeclaration;
}): LibraryOrigin {
  const digitalSourceType = provenance.digitalSourceType;
  const ai =
    digitalSourceType === DIGITAL_SOURCE_TYPES.generated ||
    digitalSourceType === DIGITAL_SOURCE_TYPES.composite;
  const humanDeclaration = provenance.sourceDeclaration?.value === DIGITAL_SOURCE_TYPES.human;
  return {
    ...provenance.origin,
    ...(provenance.origin !== undefined && { declaredKind: provenance.origin.kind }),
    kind: ai
      ? "ai-generated"
      : (provenance.origin?.kind ?? (humanDeclaration ? "human-made" : "unknown")),
    ...(provenance.origin === undefined &&
      humanDeclaration && {
        evidence: `Declared ${provenance.sourceDeclaration!.value} by ${provenance.sourceDeclaration!.declaredBy}`,
      }),
    ...(digitalSourceType !== undefined && { digitalSourceType }),
  };
}
export function originSourceType(value: unknown): DigitalSourceType | undefined {
  return value === "undeclared"
    ? value
    : typeof value === "string"
      ? parseDigitalSourceType(value)
      : undefined;
}
