import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readRun } from "../../src/loop.ts";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("one reading per sheet repairs explicit differences alongside gaps and reviews the best copies", async () => {
  const count = "four seeds",
    soil = "soil <here>",
    leaf = "missing leaf " + "葉".repeat(100),
    stem = "missing stem",
    fruit = "missing fruit " + "実".repeat(100);
  const answers = [
    [
      { id: 1, differences: [count] },
      { id: 2, differences: [soil] },
      { id: 3, differences: [leaf] },
      null,
      5,
      { id: 6, differences: [stem, fruit] },
    ],
    [
      4,
      1,
      { id: 2, differences: ["soil", "rock"] },
      "stone",
      { id: 6, differences: [fruit] },
      null,
    ],
  ];
  const { reports, display, batch, readings, states } = await drawReadings(answers);
  assert.equal(readings.length, 2);
  assert.equal(readings[0], readings[1]);
  const descriptions = readings[0]
    .split("\n")
    .slice(-states.length)
    .map((line: string) => JSON.parse(line));
  for (const [i, state] of states.entries()) {
    assert.equal(descriptions[i].subject, "bean");
    assert.equal(descriptions[i].state, state.name);
    assert.equal(descriptions[i].shows, state.shows);
  }
  assert.deepEqual(reports[0].missing, ["bean--stage3"]);
  assert.deepEqual(reports[0].differences, {
    "bean--stage0": [count],
    "bean--stage1": [soil],
    "bean--stage2": [leaf],
    "bean--stage5": [stem, fruit],
  });
  assert.deepEqual(reports[1].missing, []);
  assert.deepEqual(reports[1].differences, {
    "bean--stage1": [soil],
    "bean--stage2": [leaf],
    "bean--stage5": [fruit],
  });
  const entries: Array<{ run: string }> = JSON.parse(await readFile(batch, "utf8"));
  const records = await Promise.all(
    entries.map(async ({ run }) => (await readRun(run)).candidates[0]!.provenance),
  );
  assert.deepEqual(
    records.map((r) => r.requestIds[0]),
    [1, 0, 0, 1, 0, 1].map((i) => "scripted-image-" + i),
  );
  const lines = records[0]!.prompt.split("\n");
  for (const [i, notes] of [
    [0, [count]],
    [1, [soil]],
    [5, [stem]],
  ] as const)
    assert.ok(
      lines.some((line) => line.includes("stage" + i) && line.includes(JSON.stringify(notes))),
    );
  const correction = lines
    .find((line) => line.includes("stage2"))!
    .split(": ")
    .at(-1)!;
  assert.ok(Buffer.byteLength(correction) <= 256);
  assert.ok(JSON.parse(correction)[0].startsWith("missing leaf"));
  assert.ok(lines.some((line) => line.includes("stage3")));
  assert.ok(!lines.some((line) => line.includes("stage4")));
  const html = await readFile(display.review, "utf8");
  assert.ok(html.includes("bean--stage1</a> — soil &#60;here&#62;"));
  assert.ok(html.includes(leaf) && html.includes(fruit) && !html.includes(count));
});
