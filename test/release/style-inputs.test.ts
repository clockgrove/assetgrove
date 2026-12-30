import "../fixtures/temporary-cwd.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { checkStyles, json, run, setup } from "../fixtures/style-slots.ts";

test("stage excludes perspective and composition style inputs before filling the route", async () => {
  const { w, spec, base, hashes } = await setup("clean", 2);
  await Promise.all([
    copyFile(join(w.bibleDir, "a.png"), join(w.bibleDir, "refs/perspective.png")),
    copyFile(join(w.bibleDir, "b.png"), join(w.dir, "layout.png")),
  ]);
  const composition = {
    image: "layout.png",
    landmarks: [{ name: "gate", x: 32, y: 32, tolerance: 20 }],
  };
  await writeFile(
    join(w.dir, "spec.json"),
    JSON.stringify({ ...spec, composition, fullFrame: false }),
  );
  const script = join(w.dir, "stage.mjs");
  const log = join(w.dir, "sent.json");
  await writeFile(
    script,
    `
    import base from "${new URL("../fixtures/script.ts", import.meta.url).href}";
    import { writeFileSync } from "node:fs";
    import { createHash } from "node:crypto";
    export default {
      ...base,
      image(request) {
        writeFileSync(${JSON.stringify(log)}, JSON.stringify(request.references.map(r => createHash("sha256").update(r.bytes).digest("hex"))));
        return base.image(request);
      },
      decide: r => r.operation === "landmark" ? { answer: { type: "score", score: 5 }, costUsd: 0.001 } : base.decide(r)
    };`,
  );
  approve(script);
  const args = [
    "stage",
    ...base,
    "--provider-script",
    script,
    "--runs",
    w.runsDir,
    "--candidates",
    "1",
  ];
  const dry = await run(...args, "--dry-run");
  const { candidates } = await run(...args);
  const sent = await json(log);
  assert.deepEqual(
    sent.filter((hash: string) => hashes.includes(hash)),
    [hashes[1], hashes[0], ...hashes.slice(2)],
  );
  checkStyles(dry.styleReferences, candidates[0].provenance.calls, "still", hashes.slice(2));
});
