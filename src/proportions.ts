import type { StyleBible, SubjectKind } from "./types.ts";

export const FIGURES_ONLY = "Apply proportions only to figures in the picture, if any.";

export function styleFigureScope(bible: StyleBible, subject: string, kind?: string) {
  return figureScope(
    kind,
    bible.subjects?.[subject]?.kind,
    bible.lockedSubjects?.includes(subject),
  );
}

export function figureScope(kind?: string, subjectKind?: SubjectKind, locked = false) {
  if (
    kind === "prop-3d" ||
    kind === "tiles:terrain" ||
    kind === "tiles:objects" ||
    kind === "tiles:sheet"
  )
    return "none";
  if (kind === "character-3d" || subjectKind === "character") return "figure";
  if (subjectKind) return "none";
  return locked ? "figure" : "unknown";
}

export const FIGURE_PRIORITY =
  "The subject's description and approved views override any conflicting proportions, build, clothing or equipment. Use figure defaults only for details the subject leaves open.";

// Prompt construction and picking must also work offline. Quote explicit measurements
// and build descriptions verbatim. Never turn a view into a guessed measurement.
// Shape and build compounds carry their own context, even with a novel adjective.
const compound =
  /\b[a-z]+-(?:built|bodied|shaped|framed|shouldered|chested|limbed|legged|hipped|waisted)\b/i;
const build =
  /\b(?:lean|wiry|slim|slender|stocky|athletic|muscular|lanky|petite|stout|burly|heavyset|thin|broad|squat|slight|gaunt|plump|chubby|skinny|fat|round|curvy|bulky|big|small|heavy|large|tiny|bony|compact|gangly|spindly|rotund|portly|pudgy|scrawny|solid|thickset|willowy|sinewy|diminutive|powerfully built|build|physique|frame|stature)\b/i;
function describesBuild(text: string) {
  return compound.test(text) || build.test(text);
}
const stature = /\b(?:tall|short)\b/i;
const scale =
  /\b(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)[ -]heads?[ -](?:tall|high)\b/i;
// A measurement can use an unfamiliar modifier ("stubby legs", "barrel-shaped chest").
// Keep the noun as the key so a leg measurement leaves arm defaults alone.
const anatomy =
  /\b(?!(?:a|an|the|with|and|on|in|over|his|her|their|its|both|one|two|left|right)\b)[a-z-]+\s+(?:bowed\s+)?(legs?|arms?|limbs?|hands?|feet|torso|body|shoulders?|head|thighs?|chest|waist|hips?)\b(?!\s+pads?\b)/i;
const upperBody =
  /\b(?:shirt|blouse|tunic|jacket|coat|raincoat|sleeves?|shoulder pads?|armou?r|bare shoulders?)\b/i;

export function writtenBuild(description = ""): string | undefined {
  const traits = description.split(/[,;\n]/).flatMap((part) => {
    const phrase = part.trim().split(/\s+(?:in|with|wearing|carrying|holding)\s+/i)[0]!;
    const measurement = scale.exec(part.trim()) ?? anatomy.exec(part.trim());
    if (measurement) {
      const before = phrase.slice(0, measurement.index).trim();
      return before && (describesBuild(before) || stature.test(before))
        ? [before, measurement[0]]
        : [measurement[0]];
    }
    if (
      upperBody.test(phrase) ||
      (!describesBuild(phrase) && !stature.test(phrase)) ||
      /\b(?:hair|dress|boots?|hat|scarf)\b/i.test(phrase)
    )
      return [];
    return [phrase];
  });
  return traits.join(", ") || undefined;
}

// Only remove a default when the subject supplies a competing detail. Keep
// unfamiliar language intact for the painter and brief judge to interpret.
export function figureDefaults(axis: string, description: string): string {
  if (!description) return axis;
  const traits = writtenBuild(description)?.split(", ") ?? [];
  const physique = traits.filter((part) => !scale.test(part) && !anatomy.test(part));
  const parts = traits.flatMap((part) => part.toLowerCase().split(/\W+/));
  const clauses = axis.split(/\s*[,;\n]\s*/);
  const kept = clauses.filter((clause) => {
    if (description.toLowerCase().includes(clause.toLowerCase())) return true;
    if (scale.test(clause)) return !scale.test(description);
    if (upperBody.test(clause)) return !upperBody.test(description);
    const bodyPart = anatomy.exec(clause)?.[1];
    if (bodyPart) return !parts.includes(bodyPart.toLowerCase());
    if (stature.test(clause)) return !physique.some((part) => stature.test(part));
    return !describesBuild(clause) || !physique.some(describesBuild);
  });
  return kept.length === clauses.length ? axis : kept.join(", ");
}

// A pre-migration copy can outlive a manual rewrite of the axis. Look for
// displaced clothing and physique together, never just overlapping measurements.
export function competingFigure(value: string, description: string): boolean {
  const retained = figureDefaults(value, description).split(/\s*[,;\n]\s*/);
  const displaced = value.split(/\s*[,;\n]\s*/).filter((part) => !retained.includes(part));
  return (
    displaced.some((part) => upperBody.test(part)) &&
    displaced.some((part) => describesBuild(part) && !upperBody.test(part) && !anatomy.test(part))
  );
}

export function isFigureNote(note: string): boolean {
  return /^proportions(?: for this look)?: /.test(note);
}

export function figureNotes(
  notes: string[],
  description: string,
  preservesPoseIdentity = false,
): string[] {
  if (!description) return notes;
  return notes.map((note) => {
    if (!isFigureNote(note)) return note;
    const prefix = note.slice(0, note.indexOf(": ") + 2);
    const suffix = note.endsWith(LOOK_QUALIFIER) ? LOOK_QUALIFIER : "";
    const axis = note.slice(prefix.length, note.length - suffix.length);
    const value = figureDefaults(axis, description);
    if (preservesPoseIdentity && value === axis) return note;
    return value ? `${prefix}${value}${suffix}. ${FIGURE_PRIORITY}` : FIGURE_PRIORITY;
  });
}

export const LOOK_QUALIFIER = " (unless the asset's look sets it)";
