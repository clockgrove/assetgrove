import { join } from "node:path";
import { sha256, GAME } from "./library.ts";
import {
  appendAnnotation,
  appendVersion,
  emptyReview,
  writeReview,
} from "../../src/library/review.ts";

export function sceneArgs(dir: string, source: string, script: string, runsDir: string) {
  return [
    "layer-scene",
    "--source",
    source,
    "--profile",
    join(dir, ".assetgrove", "profile.json"),
    "--target",
    dir,
    "--provider-script",
    script,
    "--runs",
    runsDir,
  ];
}
export function version(bytes: Uint8Array) {
  const hash = sha256(bytes);
  return appendVersion(emptyReview(`asset://${GAME}/big/review`), {
    sha256: hash,
    at: "2026-01-01T00:00:00Z",
    run: "r-0123456789abcdef",
    candidate: "c1",
    confirmation: { method: "headless", operator: "test" },
  });
}
export function approved(review: ReturnType<typeof version>, hash: string) {
  return writeReview(
    appendAnnotation(review, {
      type: "Annotation",
      motivation: "assessing",
      "ag:action": "approve",
      created: "2026-01-02T00:00:00Z",
      target: { source: "big.png", "ag:version": hash },
    }),
  );
}
