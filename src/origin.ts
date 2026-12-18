import { z } from "zod";
import { InputError } from "./errors.ts";
import { DIGITAL_SOURCE_TYPES, parseDigitalSourceType } from "./metadata.ts";
import type { DigitalSourceType, SourceDeclaration } from "./metadata.ts";

const nonEmpty = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const answer = z.enum(["yes", "no", "not-stated"]);

/**
 * What a supplier's licence allows, as a person read it from the supplier's own wording. The person
 * confirms them in the confirmation of every hand-off of the media, which shows them and whose digest
 * covers them.
 */
export const termsSchema = z.strictObject({
  commercial: answer,
  modification: answer,
  redistribution: answer,
  reference: answer,
  /** The supplier's own wording, verbatim. */
  wording: nonEmpty,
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
    /** The credit line the supplier or artist asks for, as the credits report lists it. */
    attribution: nonEmpty.optional(),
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
 * How a permission the terms do not give is refused: the supplier forbids it (`forbidden`), the
 * terms do not state it and that counts as no (`unstated-no`), or they do not state it and the
 * developer must record yes or no (`question`).
 */
export type TermsOutcome = "forbidden" | "unstated-no" | "question";
export interface TermsProblem {
  permission: TermsPermission;
  answer: TermsAnswer;
  outcome: TermsOutcome;
  reason: string;
}

const PERMISSION_TEXT: Record<TermsPermission, string> = {
  commercial: "commercial use",
  modification: "modification",
  redistribution: "redistribution of the files",
  reference: "use as a reference for generation",
};

/**
 * The permissions in `needed` the terms of a third-party origin do not give, each with its outcome
 * and reason; empty when they give all of it or the origin is not third-party. A third-party origin
 * without terms states nothing. Not stated is no for redistribution and reference use, and a
 * question for the developer for commercial use and modification (issue #683).
 */
export function termsProblems(
  origin: Pick<LibraryOrigin, "declaredKind" | "kind" | "terms"> | undefined,
  needed: readonly TermsPermission[],
): TermsProblem[] {
  if (origin === undefined || (origin.declaredKind ?? origin.kind) !== "third-party") return [];
  return needed.flatMap((permission): TermsProblem[] => {
    const value = origin.terms?.[permission] ?? "not-stated";
    const what = PERMISSION_TEXT[permission];
    if (value === "yes") return [];
    const problem = (outcome: TermsOutcome, reason: string): TermsProblem[] => [
      { permission, answer: value, outcome, reason },
    ];
    if (value === "no") return problem("forbidden", `the supplier's terms forbid ${what}`);
    return permission === "redistribution" || permission === "reference"
      ? problem("unstated-no", `the supplier's terms do not state ${what}, which counts as no`)
      : problem(
          "question",
          `the supplier's terms do not state whether they allow ${what}: read the supplier's wording and record "yes" or "no" as terms.${permission} in the origin file, then import again`,
        );
  });
}

/** A third-party origin's terms as a hand-off's confirmation shows them and its digest covers them. */
export interface ShownTerms {
  source: string;
  license: string | null;
  /** The terms, or null when the origin records none (every answer not stated). */
  terms: OriginTerms | null;
}

/** The terms a person confirms with a hand-off of media from `origin`; undefined unless third-party. */
export function shownTerms(
  origin: Pick<LibraryOrigin, "declaredKind" | "kind" | "source" | "license" | "terms"> | undefined,
): ShownTerms | undefined {
  if (origin === undefined || (origin.declaredKind ?? origin.kind) !== "third-party")
    return undefined;
  return {
    source: origin.source ?? "a third party",
    license: origin.license ?? null,
    terms: origin.terms ?? null,
  };
}

/** The shown terms as one clause of a confirmation's summary. */
export function shownTermsText(shown: ShownTerms): string {
  const answers =
    shown.terms === null
      ? "none recorded"
      : TERMS.map((p) => `${PERMISSION_TEXT[p]} ${shown.terms![p]}`).join(", ");
  return `supplier terms of ${shown.source}${shown.license === null ? "" : ` (${shown.license})`}: ${answers}`;
}
/**
 * The supplier as a form names it, from the typed `source`: a link reads as its host (the source
 * `https://example.test/art/fern` reads `example.test`), any other source as written. The digest
 * and the summary keep the source whole.
 */
export function supplierName(source: string): string {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(source) || /\s/.test(source)) return source;
  try {
    const host = new URL(source).hostname;
    return host === "" ? "a linked supplier" : host;
  } catch {
    return "a linked supplier";
  }
}

/** The shown terms as a form's line: as `shownTermsText`, the supplier named by `supplierName`. */
export function formTermsText(shown: ShownTerms): string {
  return shownTermsText({ ...shown, source: supplierName(shown.source) });
}

/**
 * Supplier terms for a form, one line per supplier's terms: the candidates sharing the same terms
 * (four from one supplier, say) are named on one line, so the terms show once.
 */
export function termsLines(items: Array<{ candidate: string; shown: ShownTerms }>): string[] {
  const groups = new Map<string, string[]>();
  for (const { candidate, shown } of items) {
    const text = formTermsText(shown);
    groups.set(text, [...(groups.get(text) ?? []), candidate]);
  }
  return [...groups].map(
    ([text, ids]) => `Candidate${ids.length === 1 ? "" : "s"} ${ids.join(", ")}: ${text}`,
  );
}
export interface LibraryOrigin {
  kind: "unknown" | "ai-generated" | "human-made" | "third-party";
  declaredKind?: OriginRecord["kind"];
  evidence?: string;
  source?: string;
  license?: string;
  terms?: OriginTerms;
  attribution?: string;
  digitalSourceType?: DigitalSourceType;
}
export const libraryOriginSchema = z.object({
  kind: z.enum(["unknown", "ai-generated", "human-made", "third-party"]),
  declaredKind: z.enum(["human-made", "third-party"]).optional(),
  evidence: z.string().optional(),
  source: z.string().optional(),
  license: z.string().optional(),
  terms: termsSchema.optional(),
  attribution: z.string().optional(),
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
