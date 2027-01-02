export const FIGURE_PRIORITY =
  "The subject's description and approved views override any conflicting proportions, build, clothing or equipment. Use figure defaults only for details the subject leaves open.";

// Prompt construction and picking must also work offline. Quote explicit measurements
// and build descriptions verbatim. Never turn a view into a guessed measurement.
const build =
  /\b(?:lean|wiry|slim|slender|stocky|athletic|muscular|lanky|petite|stout|burly|heavyset|thin|broad|squat|slight|gaunt|plump|build|physique)\b/i;
const stature = /\b(?:tall|short)\b/i;
const scale =
  /\b(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)[ -]heads?[ -](?:tall|high)\b/i;
const anatomy =
  /\b(?:long|short|large|small|oversized|tiny|wide|narrow|broad|strong|thick|thin)\s+(legs?|arms?|limbs?|hands?|feet|torso|body|shoulders?|head|thighs?)\b/i;

export function writtenBuild(description = ""): string | undefined {
  const traits = description.split(/[,;\n]/).flatMap((part) => {
    const phrase = part.trim().split(/\s+(?:in|with|wearing|carrying|holding)\s+/i)[0]!;
    const measurement = scale.exec(part) ?? anatomy.exec(part);
    if (measurement) {
      const before = part.slice(0, measurement.index).trim();
      return before && build.test(before) ? [before, measurement[0]] : [measurement[0]];
    }
    if (
      (!build.test(phrase) && !stature.test(phrase)) ||
      /\b(?:sleeves?|hair|coat|shirt|dress|boots?|hat|scarf)\b/i.test(phrase)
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
  const upperBody =
    /\b(?:shirt|blouse|tunic|jacket|coat|sleeves?|shoulder pads?|armou?r|bare shoulders?)\b/i;
  const clauses = axis.split(/\s*[,;\n]\s*/);
  const kept = clauses.filter((clause) => {
    if (description.toLowerCase().includes(clause.toLowerCase())) return true;
    if (scale.test(clause)) return !scale.test(description);
    if (upperBody.test(clause)) return !upperBody.test(description);
    const bodyPart = anatomy.exec(clause)?.[1];
    if (bodyPart) return !parts.includes(bodyPart.toLowerCase());
    if (stature.test(clause)) return !physique.some((part) => stature.test(part));
    return !build.test(clause) || !physique.some((part) => build.test(part));
  });
  return kept.length === clauses.length ? axis : kept.join(", ");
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
