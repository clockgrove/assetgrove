/**
 * Planning, dry runs and prompt assembly are free. Give the painter the subject first,
 * then drawing defaults. In a catalogue of traits only carry through shared rules and
 * scale conventions. The optional bible check can explain individual phrases to the author.
 */
export const FIGURE_PRIORITY =
  "The subject's description and approved views override any conflicting proportions, build, clothing or equipment. Use figure defaults only for details the subject leaves open.";

export function figureDefaults(axis: string, described: boolean): string {
  if (!described) return axis;
  const clauses = axis.split(/\s*[,;\n]\s*/);
  if (clauses.length === 1) return axis;
  return clauses
    .filter((clause) =>
      /\bheads?\b|\b\d+(?:\.\d+)?\s*[:/]\s*\d+|\b(?:all|every|each)\b/i.test(clause),
    )
    .join(", ");
}

/** Format the same default for the world note and a look's overriding note. */
export function figureNotes(
  notes: string[],
  described: boolean,
  preservesPoseIdentity = false,
): string[] {
  if (!described) return notes;
  return notes.map((note) => {
    const prefix = /^proportions(?: for this look)?: /.exec(note)?.[0];
    if (!prefix) return note;
    const axis = note.slice(prefix.length);
    const value = figureDefaults(axis, true);
    // Frame edits already require the approved character and proportions on every call.
    if (preservesPoseIdentity && value === axis) return note;
    return value ? `${prefix}${value}. ${FIGURE_PRIORITY}` : FIGURE_PRIORITY;
  });
}
