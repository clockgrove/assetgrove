import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "yaml";
import {
  type TextEdit,
  applyTextEdits,
  changedLines,
  frontMatterEdits,
  jsonEdits,
  yamlEdits,
} from "../../src/text-edit.ts";

const FRONT = [
  "# the bible",
  "format: assetgrove/style-bible@1  # keep",
  "",
  "name: 'Moss Garden'",
  "palette:",
  "- moss",
  "- clay # warm",
  "",
  "tags: [a,  b]",
  "style:",
  "    mood: calm",
  "    # light note",
  '    light: "soft"',
  "",
].join("\n");
const PROSE = "\n## Do's and Don'ts\n\nText   with  odd spacing.\n";
const lf = `---\n${FRONT}---\n${PROSE}`;
const crlf = lf.replace(/\n/g, "\r\n");

type Doc = Parameters<Parameters<typeof frontMatterEdits>[1]>[0];
const front = (text: string) =>
  parse(text.split(/\r?\n---\r?\n/)[0]?.replace(/^---\r?\n/, "") ?? "");
const run = (md: string, change: (doc: Doc) => void) => {
  const edits = frontMatterEdits(md, change);
  return { out: applyTextEdits(md, edits), lines: changedLines(md, edits) };
};
const eol = (md: string, text: string) =>
  md.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text;

for (const [name, md] of [
  ["LF", lf],
  ["CRLF", crlf],
] as const) {
  test(`front matter edits keep every other byte (${name})`, () => {
    const scalar = run(md, (d) => d.setIn(["style", "light"], "bright"));
    assert.deepEqual(scalar.lines, [
      { line: 14, before: ['    light: "soft"'], after: ['    light: "bright"'] },
    ]);
    assert.equal(front(scalar.out).style.light, "bright");
    assert.ok(scalar.out.endsWith(eol(md, `---\n${PROSE}`)));

    const added = run(md, (d) => d.addIn(["palette"], "sand"));
    assert.deepEqual(
      added.lines.map((l) => [l.before, l.after]),
      [[[], ["- sand"]]],
    );
    assert.deepEqual(front(added.out).palette, ["moss", "clay", "sand"]);

    const dropped = run(md, (d) => d.deleteIn(["palette", 0]));
    assert.deepEqual(
      dropped.lines.map((l) => [l.before, l.after]),
      [[["- moss"], []]],
    );
    assert.deepEqual(front(dropped.out).palette, ["clay"]);

    const key = run(md, (d) => d.setIn(["style", "era"], "dusk"));
    assert.deepEqual(
      key.lines.map((l) => l.after.slice(-1)),
      [["    era: dusk"]],
    );
    assert.equal(front(key.out).style.era, "dusk");

    const gone = run(md, (d) => d.deleteIn(["name"]));
    assert.deepEqual(
      gone.lines.map((l) => [l.line, l.before, l.after]),
      [[5, ["name: 'Moss Garden'"], []]],
    );
    assert.equal(front(gone.out).name, undefined);
  });
}

test("a flow list is replaced where it stands and prose is untouched", () => {
  const { out, lines } = run(lf, (d) => d.setIn(["tags"], ["a", "b", "c"]));
  assert.deepEqual(
    lines.map((l) => l.after),
    [["tags: [ a, b, c ]"]],
  );
  assert.deepEqual(front(out).tags, ["a", "b", "c"]);
  assert.ok(out.endsWith(`---\n${PROSE}`));
});

test("a file without front matter is an input error", () => {
  assert.throws(() => frontMatterEdits("# Title\n", () => {}), { name: "InputError" });
});

test("changedLines merges touching edits and applyTextEdits takes any order", () => {
  const edits: TextEdit[] = [
    { offset: 6, length: 1, content: "X" },
    { offset: 0, length: 1, content: "Y" },
    { offset: 2, length: 1, content: "Z" },
  ];
  assert.equal(applyTextEdits("a\nb\nc\nd\n", edits), "Y\nZ\nc\nX\n");
  assert.deepEqual(changedLines("a\nb\nc\nd\n", edits), [
    { line: 1, before: ["a", "b"], after: ["Y", "Z"] },
    { line: 4, before: ["d"], after: ["X"] },
  ]);
});

for (const [name, indent] of [
  ["4-space", "    "],
  ["tab", "\t"],
] as const) {
  test(`jsonEdits set and remove keep the ${name} file's other bytes`, () => {
    const src = `{\n${indent}"a": 1,\n${indent}"list": [\n${indent}${indent}1,\n${indent}${indent}2\n${indent}],\n${indent}"b": "x"\n}\n`;
    const set = applyTextEdits(src, jsonEdits(src, ["b"], "y"));
    assert.equal(set, src.replace('"x"', '"y"'));
    const added = applyTextEdits(src, jsonEdits(src, ["c"], true));
    assert.deepEqual(JSON.parse(added), { a: 1, list: [1, 2], b: "x", c: true });
    assert.ok(added.includes(`${indent}"c": true`));
    const removed = applyTextEdits(src, jsonEdits(src, ["a"], undefined));
    assert.equal(removed, src.replace(`${indent}"a": 1,\n`, ""));
  });
}

test("yamlEdits changes nothing when nothing changes", () => {
  assert.deepEqual(
    yamlEdits(FRONT, () => {}),
    [],
  );
});
