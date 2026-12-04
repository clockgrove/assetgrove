/** The error a failed hand-off check throws (exit 6); its own module so a preset can throw it. */

/** One problem a preset's check found. */
export interface HandoffProblem {
  preset: string;
  problem: string;
  /** The written file the problem is in, relative to the target, when it is one file's. */
  file?: string;
  /** What is wrong with that file: `mark_missing`, `credentials_missing`, `credentials_invalid` or `credentials_mismatch`. */
  code?: string;
}

/** A preset's check found problems in what was written; the validator did not run. Exit 6. */
export class HandoffCheckError extends Error {
  readonly code = "handoff_check_failed";
  readonly problems: HandoffProblem[];
  constructor(problems: HandoffProblem[]) {
    super(
      `the hand-off check failed: ${problems.map((p) => `${p.preset}: ${p.problem}`).join("; ")}`,
    );
    this.name = "HandoffCheckError";
    this.problems = problems;
  }
}
