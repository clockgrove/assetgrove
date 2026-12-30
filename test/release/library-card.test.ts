import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MACHINE_FIELDS,
  machineFields,
  parseCard,
  rewriteMachineFields,
  writeCard,
  type MachineInput,
} from "../../src/library/card.ts";
import { appendAnnotation, appendVersion, emptyReview } from "../../src/library/review.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "9f2c".repeat(16);

const CARD = `---
type: Game Asset
format: assetgrove-card/1
title: Porch lantern
description: A brass lantern for the porch, lit.
resource: lantern-porch.png
tags: [prop, light]
generated: { by: "assetgrove/0.2.0 via openai:gpt-image-2", at: "2026-11-20T21:04:00Z" }
verified:
  - { by: "process:assetgrove-qa", at: "2026-11-20T21:04:30Z" }
  - { by: "human:developer", at: "2026-11-20T21:10:00Z", method: elicitation }
sources:
  - { id: provenance, resource: lantern-porch.png.provenance.json }
  - { id: review, resource: lantern-porch.review.json }
  - { id: bible, resource: ../BIBLE.md }
kind: still
subject: lantern
state: approved
version: 2
bible: "3"
license: CC-BY-4.0
lock: { sha256: "${SHA_B}", bible: "3" }
x-studio: # note
  owner: art
---

Used beside the front door; the glow should match the window light.
`;

function input(operator?: string): MachineInput {
  let review = emptyReview("lantern-porch.review.json");
  review = appendVersion(review, { sha256: SHA_A, at: "2026-11-20T21:00:00Z" });
  review = appendVersion(review, {
    sha256: SHA_B,
    at: "2026-11-20T21:10:00Z",
    ...(operator
      ? { confirmation: { method: "headless", operator } }
      : { confirmation: { method: "elicitation" } }),
  });
  review = appendAnnotation(review, {
    type: "Annotation",
    motivation: "assessing",
    created: "2026-11-20T21:11:00Z",
    target: { source: "lantern-porch.png", "ag:version": SHA_B },
    "ag:action": "approve",
  });
  return {
    resource: "lantern-porch.png",
    provenance: {
      route: "openai:gpt-image-2",
      bibleVersion: "3",
      license: "CC-BY-4.0",
      finishedAt: "2026-11-20T21:04:00Z",
    },
    provenanceResource: "lantern-porch.png.provenance.json",
    review,
    reviewResource: "lantern-porch.review.json",
    bibleResource: "../BIBLE.md",
    kind: "still",
    subject: "lantern",
    assetgrove: "0.2.0",
  };
}

const entryText = (card: ReturnType<typeof parseCard>, key: string) =>
  card.entries.find((e) => e.key === key)?.text;

test("rewriting machine fields keeps person fields, unknown fields and the body", () => {
  const stale = CARD.replace("state: approved", "state: rejected")
    .replace("version: 2", "version: 9")
    .replace(/lock: .*\n/, "");
  const before = parseCard(stale, "c.md");
  const fields = machineFields(input());
  const after = rewriteMachineFields(before, fields, "c.md");
  for (const key of ["title", "description", "tags", "x-studio"]) {
    assert.equal(entryText(after, key)?.trimEnd(), entryText(before, key)?.trimEnd());
  }
  assert.equal(after.body, before.body);
  for (const key of MACHINE_FIELDS) assert.deepEqual(after.data[key], fields[key]);
  assert.equal(after.data["state"], "approved");
  assert.equal(after.data["version"], 2);
  const text = writeCard(after);
  assert.equal(writeCard(rewriteMachineFields(parseCard(text, "c.md"), fields, "c.md")), text);
});
