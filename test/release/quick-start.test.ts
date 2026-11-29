// The timed quick start (issue #549, scripts/quick-start.ts): the doc and the marker list agree, so
// the release run executes the doc as written. The run itself needs the packed release and Godot,
// so quick-start.yml runs it; this checks what it reads from the doc on every pull request.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  MARKS,
  commitIndex,
  docCommands,
  godotErrors,
  runCommands,
  tarballName,
} from "../../scripts/quick-start.ts";

const doc = readFileSync("docs/quick-start.md", "utf8");
const version = (path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as { name: string; version: string };

test("every marked line of the quick start has its scripted equivalent, and every entry a line", () => {
  const commands = runCommands(doc);
  const marked = commands.filter((command) => command.mark !== undefined);
  assert.deepEqual(marked.map((command) => command.mark).sort(), Object.keys(MARKS).sort());
  for (const command of commands)
    if (command.mark === undefined) assert.equal(command.run, command.doc);
    else assert.equal(command.run, MARKS[command.mark]);
});

test("the marker list is the only difference: an unknown, unused or repeated marker is refused", () => {
  const block = (...lines: string[]) => `\`\`\`sh\n${lines.join("\n")}\n\`\`\`\n`;
  assert.throws(
    () => runCommands(block("echo a # timed-run: nope"), { yes: "true" }),
    /marks "echo a # timed-run: nope" nope, which the marker list lacks/,
  );
  assert.throws(
    () => runCommands(block("echo a # timed-run: yes"), { yes: "true", spare: "true" }),
    /has spare, which no line of the doc carries/,
  );
  assert.throws(
    () => runCommands(block("echo a # timed-run: yes", "echo b # timed-run: yes"), { yes: "true" }),
    /marks two lines yes/,
  );
  assert.deepEqual(
    runCommands(block("echo a \\", "  b", "", "# a note", "echo c # timed-run: yes"), {
      yes: "true",
    }),
    [
      { doc: "echo a b", run: "echo a b" },
      { doc: "echo c # timed-run: yes", mark: "yes", run: "true" },
    ],
  );
});

test("a block in another shell language is refused, not skipped", () => {
  for (const fence of ["```bash", "```shell", "```console", "```zsh", "~~~sh", "``` bash"])
    assert.throws(
      () => docCommands(`\`\`\`sh\necho a\n\`\`\`\n${fence}\necho b\n${fence.slice(0, 3)}\n`),
      /the timed run reads only ```sh blocks/,
    );
  assert.doesNotThrow(() => docCommands(doc));
  assert.deepEqual(docCommands("```json\n{}\n```\n```sh\necho a\n```\n"), [{ doc: "echo a" }]);
});

test("the quick start installs this checkout's tarballs, commits once, then imports in Godot", () => {
  const commands = docCommands(doc).map((command) => command.doc);
  const install = commands[0]!;
  assert.match(install, /^npm install /);
  for (const pkg of [version("package.json"), version("packages/assetgrove-godot/package.json")])
    assert.ok(
      install.includes(`../assetgrove-release/${tarballName(pkg)}`),
      `the install line does not install ${tarballName(pkg)}`,
    );
  const commit = commitIndex(docCommands(doc));
  const pick = commands.findIndex((command) => command.startsWith("npx assetgrove pick "));
  assert.ok(pick >= 0 && pick < commit, "the doc commits before it picks");
  assert.equal(commands.at(-1), "godot --headless --path . --import");
  assert.equal(commit, commands.length - 2, "Godot's import is not the step after the commit");
});

test("only the lines that need a key, Claude Code or a printed id are marked", () => {
  const marked = docCommands(doc).filter((command) => command.mark !== undefined);
  for (const command of marked)
    assert.match(command.doc, /^(claude mcp add|npx assetgrove (plan|apply|pick)) /);
  // The scripted plan and apply are the doc's own lines with the provider script added.
  for (const id of ["plan", "apply"]) {
    const line = marked.find((command) => command.mark === id)!;
    assert.equal(
      MARKS[id],
      `${line.doc.replace(/\s+# timed-run: \w+$/, "")} --provider-script "$ASSETGROVE_QUICK_START_PROVIDER"`,
    );
  }
  // The dry run spends nothing and needs no key, so it runs as written.
  assert.ok(docCommands(doc).some((command) => command.doc.endsWith("--dry-run") && !command.mark));
});

test("Godot's error lines are found in a command's output", () => {
  assert.deepEqual(
    godotErrors(
      "Godot Engine v4.7.2.stable\nERROR: Cannot open file 'res://a.png'.\n   at: load (x.cpp:1)\nSCRIPT ERROR: Parse Error\nno errors here\n",
    ),
    ["ERROR: Cannot open file 'res://a.png'.", "SCRIPT ERROR: Parse Error"],
  );
  assert.deepEqual(
    godotErrors('{"ok": true, "errors": []}\nwrote assets/source/fern/idle.png\n'),
    [],
  );
});
