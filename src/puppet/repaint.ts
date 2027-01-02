import { z } from "zod";

const issue = z.strictObject({
  remedy: z.enum(["paint", "rig", "overlap"]),
  fault: z.string().trim().min(1),
  omit: z.string().trim().describe("What to leave out of this picture. Empty if nothing."),
});

// Older readings have no paint assessment. Keep all fields required on strict vision routes.
export const assessment = z.preprocess((v) => v ?? [], z.array(issue));
export const assessments = z.preprocess(
  (v) => v ?? [],
  z.array(issue.extend({ picture: z.string().describe("Exact picture ID, not joint name.") })),
);
export type Assessment = z.output<typeof assessments>[number];

export function paintFaults(readings: Assessment[]) {
  const faults = new Map<string, Set<string>>();
  for (const { picture, remedy, fault, omit } of readings) {
    if (remedy !== "paint") continue;
    const lines = faults.get(picture) ?? new Set<string>();
    lines.add(fault + (omit ? ". Leave out: " + omit : ""));
    faults.set(picture, lines);
  }
  return faults;
}

export const paintChoice = z.enum(["original", "replacement", "same"]);
export const paintComparison =
  "\nImage 3 is the replacement and image 4 the finished original. Which paint better matches the approved figure, considering repaintFaults and any new defects? Set paintChoice to original, replacement or same. Ignore correctable joint differences. Report faults and corrections only for the replacement.";
