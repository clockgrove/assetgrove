import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseCard } from "../../src/library/card.ts";
import { commitLibraryWrite, prepareLibraryWrite } from "../../src/library/write.ts";
import { gitTarget } from "../fixtures/git.ts";
import { libraryProfile } from "../fixtures/library.ts";

const PARENT = "b".repeat(64);
const REFERENCE = "c".repeat(64);
const parameters = {
  edit: { parent: PARENT, op: "remove-stem", stem: "drums" },
  reference: { sha256: REFERENCE },
};

async function pick(t: { after(fn: () => Promise<void>): void }, kind: "music" | "sound") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "assetgrove-music-edit-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = gitTarget(root);
  await mkdir(join(dir, "assets"));
  const mediaPath = join(dir, "assets", "theme.wav");
  const mediaBytes = Buffer.from("not really audio");
  await writeFile(mediaPath, mediaBytes);
  const spec = { kind, assetId: "theme", subject: "theme", form: "track" } as never;
  const plan = await prepareLibraryWrite({
    profile: libraryProfile(),
    spec,
    targetDir: dir,
    mediaPath,
    mediaBytes,
    manifestPath: join(dir, "assets", "theme.json"),
  });
  await commitLibraryWrite(plan, {
    mediaBytes,
    spec,
    run: "r-theme",
    candidate: "c1",
    assetgrove: "0.2.0",
    now: new Date("2026-11-18T00:00:00Z"),
    provenance: {
      route: "scripted",
      bibleVersion: "1",
      license: "CC0-1.0",
      finishedAt: "2026-11-18T00:00:00Z",
      parameters,
    },
  });
  const cardPath = join(dir, "assets", "theme.md");
  const text = await readFile(cardPath, "utf8");
  return { text, data: parseCard(text, cardPath).data };
}

test("a picked music candidate's edit and reference land on its card as machine fields", async (t) => {
  const { text, data } = await pick(t, "music");
  assert.deepEqual(data["edit"], parameters.edit);
  assert.deepEqual(data["reference"], parameters.reference);
  assert.match(text, new RegExp(`edit: \\{ parent: ${PARENT}, op: remove-stem, stem: drums \\}`));
  assert.match(text, new RegExp(`reference: \\{ sha256: ${REFERENCE} \\}`));
});

test("a card of another kind never gets edit or reference", async (t) => {
  const { data } = await pick(t, "sound");
  assert.equal(data["edit"], undefined);
  assert.equal(data["reference"], undefined);
});
