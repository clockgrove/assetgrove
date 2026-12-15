/**
 * A provider script module for `turnaround --check-photos`: photo 1 shows the subject's front and
 * every other photo its own left side, at probability 0.9. It is a paid provider, so the check's
 * cost counts. An image or vision call fails, since the check makes no sheet. Each decision adds a
 * line to the file `SCRIPT_PHOTO_VIEW_LOG` names, so a test can count them across processes.
 */
import { appendFileSync } from "node:fs";

export default {
  paid: true,
  referenceView: (request: { prompt: string }) => {
    const log = process.env["SCRIPT_PHOTO_VIEW_LOG"];
    if (log !== undefined) appendFileSync(log, "decision\n");
    const choice = /photo 1 of/.test(request.prompt) ? "front" : "left";
    return {
      answer: { type: "choice" as const, choice, probabilities: { [choice]: 0.9 } },
      costUsd: 0.00003,
    };
  },
  image: () => {
    throw new Error("the photo check asked for an image");
  },
  vision: () => {
    throw new Error("the photo check asked for a vision verdict");
  },
};
