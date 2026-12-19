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

test("a flow list gains an item where it stands and prose is untouched", () => {
  const { out, lines } = run(lf, (d) => d.setIn(["tags"], ["a", "b", "c"]));
  assert.deepEqual(
    lines.map((l) => l.after),
    [["tags: [a,  b, c]"]],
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

test("jsonEdits removes an array's last element and keeps a one-line object on one line", () => {
  const list = '{\n  "fields": {\n    "levels": [1, 2]\n  }\n}\n';
  assert.equal(
    applyTextEdits(list, jsonEdits(list, ["fields", "levels", 1], undefined)),
    '{\n  "fields": {\n    "levels": [1]\n  }\n}\n',
  );
  assert.equal(
    applyTextEdits(list, jsonEdits(list, ["fields", "levels", 0], undefined)),
    '{\n  "fields": {\n    "levels": [2]\n  }\n}\n',
  );
  assert.throws(() => jsonEdits(list, ["fields", "levels", 7], 3), /past the end/);
  const still = '{"kind": "still",  "subject": "x", "fields": {"size": 1, "a": 2}}\n';
  assert.equal(
    applyTextEdits(still, jsonEdits(still, ["fields", "size"], undefined)),
    '{"kind": "still",  "subject": "x", "fields": {"a": 2}}\n',
  );
  assert.equal(
    applyTextEdits(still, jsonEdits(still, ["fields", "b"], [1, 2])),
    '{"kind": "still",  "subject": "x", "fields": {"size": 1, "a": 2, "b": [1, 2]}}\n',
  );
});

test("a scalar set in a sequence keeps its comment and exactly the value set", () => {
  const src = "lock:\n  - old # hello\n  - tail\n";
  for (const value of ["new\ntext", " fox\n", "plain"]) {
    const out = applyTextEdits(
      src,
      yamlEdits(src, (d) => d.setIn(["lock", 0], value)),
    );
    assert.deepEqual(parse(out).lock, [value, "tail"]);
    assert.match(out, /# hello\n {2}- tail\n$/);
  }
});

test("flow collections are edited entry by entry, their other bytes kept", () => {
  const src = [
    "identities: {moss: {version: '1',   kind: character}, fern: {version: '1', kind: prop}}",
    "positive: [{path: 'test.png',    role: positive} # drawn by hand",
    "]",
    "",
  ].join("\n");
  const out = applyTextEdits(
    src,
    yamlEdits(src, (d) => {
      d.setIn(["identities", "fern", "version"], "2");
      d.setIn(["identities", "fern", "approved"], true);
      d.addIn(["positive"], { path: "b.png", role: "positive" });
    }),
  );
  assert.equal(
    out,
    [
      "identities: {moss: {version: '1',   kind: character}, fern: {version: '2', kind: prop, approved: true}}",
      "positive: [{path: 'test.png',    role: positive}, { path: b.png, role: positive } # drawn by hand",
      "]",
      "",
    ].join("\n"),
  );
  const fewer = applyTextEdits(
    src,
    yamlEdits(src, (d) => d.deleteIn(["identities", "moss"])),
  );
  assert.ok(fewer.startsWith("identities: {fern: {version: '1', kind: prop}}\n"));
});

test("a block sequence that shrinks keeps its items' comments", () => {
  const src = "moods:\n- calm # note\n- sad\n- wry\n";
  const out = applyTextEdits(
    src,
    yamlEdits(src, (d) => d.setIn(["moods"], ["happy"])),
  );
  assert.equal(out, "moods:\n- happy # note\n");
  const grown = applyTextEdits(
    src,
    yamlEdits(src, (d) => d.setIn(["moods"], ["calm", "x", "sad", "wry"])),
  );
  assert.equal(grown, "moods:\n- calm # note\n- x\n- sad\n- wry\n");
});

test("a removed block scalar item keeps the comment on its header line", () => {
  const src = "moods:\n- calm\n- |- # note\n  sad\n  more\n- wry\n";
  const out = applyTextEdits(
    src,
    yamlEdits(src, (d) => d.setIn(["moods"], ["calm", "wry"])),
  );
  assert.equal(out, "moods:\n- calm\n# note\n- wry\n");
});
