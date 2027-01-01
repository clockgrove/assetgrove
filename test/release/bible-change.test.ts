import { painted } from "../fixtures/turnaround-ground.ts";
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { bibleEditRequest, planBibleEdit } from "../../src/bible-edit.ts";
import type { BibleChange } from "../../src/bible-edit.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { recordOf, writeConfirmation } from "../../src/confirm/index.ts";
import { editLockPath, editRequest } from "../../src/confirmed-edit.ts";
import type { KindRequest } from "../../src/confirm/index.ts";
import { FORM_MAX_CHARS, formLines } from "../../src/confirm/prompt.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { encodePng } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { loadSettings } from "../../src/settings.ts";
import { planSpecEdit, specEditRequest } from "../../src/spec-edit.ts";
import { loadPhotos, pickTurnaround, runTurnaround } from "../../src/turnaround.ts";
import { cli } from "../../src/testing/cli.ts";
import { drawSubject, sheetOf, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const confirm = (request: KindRequest) =>
  writeConfirmation(loadSettings().configDir, recordOf(request, "terminal"));

async function workDir() {
  return realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-bible-change-")));
}

/** A BIBLE.md a person formatted by hand, with a turnaround of `fern` run and ready to pick. */
async function arrange(mutate?: Parameters<typeof syntheticBibleMd>[1]) {
  const world = await syntheticWorld();
  const dir = await workDir();
  const biblePath = await syntheticBibleMd(world, mutate);
  const plain = await readFile(biblePath, "utf8");
  const text = plain
    .replace(
      "format: assetgrove-style-bible/1\n",
      "format: assetgrove-style-bible/1\n# kept by hand\n",
    )
    .replace("world: Synthetic Grove", 'world: "Synthetic Grove"');
  assert.notEqual(text, plain);
  await writeFile(biblePath, text);
  const photoPath = join(dir, "photo.png");
  await writeFile(photoPath, encodePng(drawSubject(64, 3)));
  const doc = await loadBible(biblePath);
  const runDir = join(dir, "run-1");
  await mkdir(runDir);
  await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photoPath]),
    bible: styleBibleOf(doc),
    biblePath,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: defaultRoutes,
    provider: new ScriptedProvider({
      vision: () => ({ text: "" }),
      image: ({ prompt }) => ({
        images: [{ mediaType: "image/png", bytes: painted(prompt, sheetOf()) }],
        costUsd: 0.04,
      }),
    }),
    capUsd: 1,
    runDir,
    candidates: 1,
  });
  return { biblePath, runDir, text };
}

const lines = (text: string) => text.split("\n");
const firstFeature = async (path: string) =>
  (await loadBible(path)).data.identities["fern"]?.signatureFeatures[0];

test("a pick locks the subject's current description, and an edit moves the lock with it, keeping the other bytes", async () => {
  const { biblePath, runDir, text } = await arrange();
  const description = (await loadBible(biblePath)).data.subjects?.["fern"]?.description;
  await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(await firstFeature(biblePath), description);
  const picked = await readFile(biblePath, "utf8");
  assert.ok(picked.includes("# kept by hand\n") && picked.includes('world: "Synthetic Grove"'));
  const front = (t: string) => t.split("\n---")[0] as string;
  assert.equal(picked.slice(front(picked).length), text.slice(front(text).length));

  const edit = ["bible", "subject", "--bible", biblePath, "--subject", "fern", "--json"];
  const next = "a silver fox with a torn left ear";
  const refused = await cli([...edit, "--description", next]);
  assert.equal(refused.code, 8);
  assert.equal(await readFile(biblePath, "utf8"), picked);
  const change: BibleChange = { action: "subject", subject: "fern", description: next };
  await confirm(bibleEditRequest(await planBibleEdit(biblePath, change), change));
  const written = await cli([...edit, "--description", next]);
  assert.equal(written.code, 0, written.stderr);
  const fields = JSON.parse(written.stdout) as { written: boolean; changes: { path: string }[] };
  assert.equal(fields.written, true);
  assert.deepEqual(
    fields.changes.map((c) => c.path).sort(),
    [
      "identities.fern.signatureFeatures",
      "identities.fern.version",
      "subjects.fern.description",
    ].sort(),
  );

  const edited = await readFile(biblePath, "utf8");
  assert.equal(await firstFeature(biblePath), next);
  const before = lines(picked);
  const after = lines(edited);
  assert.equal(after.length, before.length);
  // The description, and the flow-style lock's line: its feature and version (a new fingerprint
  // is a new version), each edited where it stands.
  const changed = after.filter((l, i) => l !== before[i]);
  assert.equal(changed.length, 2);
  const lockLine = before.find((l) => l.startsWith("identities: "));
  assert.equal(
    changed.find((l) => l.startsWith("identities: ")),
    lockLine
      ?.replace(
        /version: (\S+?),/,
        (_, v) => `version: ${v}+features-${/\+features-([0-9a-f]{8})/.exec(edited)?.[1]},`,
      )
      .replace(description as string, next),
  );

  await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(await firstFeature(biblePath), next);
  assert.equal(await readFile(biblePath, "utf8"), edited);
});

test("a bible or spec edit returns its change, writes nothing without a person's yes and writes only the edited lines with it", async () => {
  const { biblePath } = await arrange();
  const before = await readFile(biblePath, "utf8");
  const moods = [
    "bible",
    "moods",
    "--bible",
    biblePath,
    "--mood",
    "quiet",
    "--mood",
    "dusk",
    "--json",
  ];
  const preview = await cli([...moods, "--preview"]);
  const shown = JSON.parse(preview.stdout) as {
    written: boolean;
    changes: unknown[];
    diff: unknown[];
  };
  assert.equal(preview.code, 0);
  assert.equal(shown.written, false);
  assert.ok(shown.changes.length > 0 && shown.diff.length > 0);
  const refused = await cli(moods);
  assert.equal(refused.code, 8);
  assert.equal(JSON.parse(refused.stdout).error.code, "confirmation_required");
  assert.equal(await readFile(biblePath, "utf8"), before);
  const change: BibleChange = { action: "moods", moods: ["quiet", "dusk"] };
  await confirm(bibleEditRequest(await planBibleEdit(biblePath, change), change));
  assert.equal((await cli(moods)).code, 0);
  assert.deepEqual((await loadBible(biblePath)).data.tone.moodRange, ["quiet", "dusk"]);
  assert.ok((await readFile(biblePath, "utf8")).includes("# kept by hand\n"));

  const spec = join(await workDir(), "spec.json");
  const source =
    '{\n    "kind": "still",\n    "name": "fern",\n    "fields": {\n        "size": "small",\n        "tint": 1\n    }\n}\n';
  await writeFile(spec, source);
  const args = [
    "spec-edit",
    "--spec",
    spec,
    "--field",
    "fields.size",
    "--value",
    '"large"',
    "--json",
  ];
  const refusedSpec = await cli(args);
  assert.equal(refusedSpec.code, 8);
  assert.equal(await readFile(spec, "utf8"), source);
  const set = { field: "fields.size", value: "large" };
  await confirm(specEditRequest(await planSpecEdit(spec, set), set));
  assert.equal((await cli(args)).code, 0);
  assert.equal(await readFile(spec, "utf8"), source.replace('"small"', '"large"'));
});

test("a spec edit that leaves the spec invalid for its kind is refused before anyone is asked", async () => {
  const spec = join(await workDir(), "spec.json");
  const source = '{\n  "kind": "still",\n  "fullFrame": true\n}\n';
  await writeFile(spec, source);
  const result = await cli([
    "spec-edit",
    "--spec",
    spec,
    "--field",
    "fullFrame",
    "--value",
    '"yes"',
    "--json",
  ]);
  assert.equal(result.code, 2);
  const out = JSON.parse(result.stdout);
  assert.equal(out.error.code, "invalid_input");
  assert.equal(out.field, "field");
  assert.equal(await readFile(spec, "utf8"), source);
});

test("a pick and a description edit keep the lock's own features and bump its version", async () => {
  const { biblePath, runDir } = await arrange((bible) => {
    bible.identities = {
      fern: {
        version: "1",
        approved: true,
        turnaround: "turnarounds/fern/three-quarter.png",
        signatureFeatures: ["dark mask", "banded tail"],
        proportions: "short legs",
        palette: ["#26242c"],
      },
    };
  });
  const description = (await loadBible(biblePath)).data.subjects?.["fern"]?.description as string;
  await pickTurnaround({ runDir, candidate: "c1" });
  const picked = (await loadBible(biblePath)).data.identities["fern"];
  assert.deepEqual(picked?.signatureFeatures, [description, "dark mask", "banded tail"]);
  const change: BibleChange = { action: "subject", subject: "fern", description: "a grey fox" };
  const plan = await planBibleEdit(biblePath, change);
  assert.deepEqual(
    plan.changes.find((c) => c.path === "identities.fern.signatureFeatures")?.after,
    ["a grey fox", "dark mask", "banded tail"],
  );
  const version = plan.changes.find((c) => c.path === "identities.fern.version");
  assert.equal(version?.before, picked?.version);
  assert.match(String(version?.after), new RegExp(`^${picked?.version}\\+features-[0-9a-f]{8}$`));
  const request = bibleEditRequest(plan, change);
  assert.equal(request.question, `Change ${basename(biblePath)}?`);
  assert.ok(request.facts?.some((f) => f.startsWith("subjects.fern.description: ")));
});

test("a spec edit of an array element changes exactly that element, and an index past the end is refused", async () => {
  const spec = join(await workDir(), "spec.json");
  const source =
    '{\n  "kind": "still",\n  "name": "fern",\n  "fields": {\n    "levels": [1, 2]\n  }\n}\n';
  await writeFile(spec, source);
  const removed = await planSpecEdit(spec, { field: "fields.levels.1", remove: true });
  assert.deepEqual(JSON.parse(removed.text).fields.levels, [1]);
  assert.deepEqual(removed.changes, [{ path: "fields.levels.1", before: 2, after: null }]);
  for (const field of ["fields.levels.7", "fields.levels.3"])
    await assert.rejects(planSpecEdit(spec, { field, value: 3 }), { name: "SpecFieldError" });
  await assert.rejects(planSpecEdit(spec, { field: "fields.levels.2", remove: true }), {
    name: "SpecFieldError",
  });
  const appended = await planSpecEdit(spec, { field: "fields.levels.2", value: 3 });
  assert.deepEqual(appended.changes, [{ path: "fields.levels.2", before: null, after: 3 }]);
  assert.equal(appended.text, source.replace("[1, 2]", "[1, 2, 3]"));
  const nested = await planSpecEdit(spec, { field: "fields.tint.hue", value: 0.5 });
  assert.deepEqual(JSON.parse(nested.text).fields.tint, { hue: 0.5 });
});

test("removing one of two equal list items shows the list's change on the form", async () => {
  const spec = join(await workDir(), "spec.json");
  await writeFile(
    spec,
    '{\n  "kind": "still",\n  "name": "fern",\n  "fields": {\n    "parts": ["ear", "ear"]\n  }\n}\n',
  );
  const change = { field: "fields.parts.0", remove: true };
  const plan = await planSpecEdit(spec, change);
  assert.deepEqual(plan.changes, [
    { path: "fields.parts", before: ["ear", "ear"], after: ["ear"] },
  ]);
  assert.deepEqual(specEditRequest(plan, change).facts, ['fields.parts: ["ear","ear"] -> ["ear"]']);
});

test("a 500-character value is cut on the form and every other change still shows", () => {
  const plan = {
    path: "spec.json",
    changed: true,
    text: "",
    before: "",
    after: "",
    diff: [],
    changes: [
      { path: "fields.size", before: "s", after: "x".repeat(500) },
      { path: "fields.parts", before: ["ear"], after: ["ear", "tail"] },
    ],
  };
  const form = formLines(editRequest(plan, "spec edit", "spec", {}, "Change spec.json"));
  assert.deepEqual(form.unshown, []);
  assert.match(form.lines[1] ?? "", /^- fields\.size: "s" -> "x+…\(\d+ more\)$/);
  assert.equal(form.lines[2], '- fields.parts: ["ear"] -> ["ear","tail"]');
  assert.ok(form.lines.join("\n").length <= FORM_MAX_CHARS);
});

const formOf = (
  changes: Array<{ path: string; before: unknown; after: unknown }>,
  points?: string[],
) =>
  formLines(
    editRequest(
      {
        path: "spec.json",
        changed: true,
        text: "",
        before: "",
        after: "",
        diff: [],
        changes,
        points,
      },
      "spec edit",
      "spec",
      {},
      "Change spec.json",
    ),
  );

test("a long value being replaced still shows the new value on the form", () => {
  const form = (after: string) =>
    formOf([{ path: "fields.size", before: "x".repeat(500), after }]).lines.join("\n");
  assert.notEqual(form("small"), form("large"));
  assert.match(form("large"), /-> "large"$/);
});

test("more changes than the form has lines all show, each named with both sides", () => {
  const changes = Array.from({ length: 6 }, (_, i) => ({
    path: `tokens.field${i}`,
    before: `old ${"o".repeat(60)}`,
    after: `new ${"n".repeat(60)}`,
  }));
  const form = formOf(changes, ["It replaces a different file at art/fern.png"]);
  assert.deepEqual(form.unshown, []);
  const text = form.lines.join("\n");
  for (const c of changes)
    assert.match(text, new RegExp(`${c.path}: "old o+…\\(\\d+ more\\) -> "new n+`));
  assert.equal(form.lines.at(-1), "- It replaces a different file at art/fern.png");
  assert.ok(text.length <= FORM_MAX_CHARS);
});

test("an edit's lock is the same through a symlink and through the file's real path", async () => {
  const dir = await workDir();
  const real = join(dir, "BIBLE.md");
  await writeFile(real, "---\nformat: x\n---\n");
  await symlink(real, join(dir, "link.md"));
  assert.equal(editLockPath("/state", join(dir, "link.md")), editLockPath("/state", real));
});
