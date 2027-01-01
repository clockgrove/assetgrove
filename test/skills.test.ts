// suite: contract
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { commandNames, commands } from "../src/commands/registry.ts";
import { cliFlags, toolInputSchema } from "../src/commands/runner.ts";
import { writeProjectFiles } from "../src/init.ts";
import { listPacks } from "../scripts/packs.ts";
import { FIRST_RUN_GUIDE, mainUsage } from "../src/cli/main.ts";
import { FRONT_MATTER } from "./fixtures/front-matter.ts";

/** The Agent Skills rules every SKILL.md must meet, so each harness loads it. */
async function checkSkill(path: string): Promise<void> {
  const text = await readFile(path, "utf8");
  const match = FRONT_MATTER.exec(text);
  assert.ok(match, `${path}: front matter`);
  const doc = parseDocument(match[1]!, { strict: true, uniqueKeys: true });
  assert.deepEqual(doc.errors, [], `${path}: strict YAML`);
  const data = doc.toJS() as { name?: unknown; description?: unknown };
  assert.equal(data.name, basename(dirname(path)), `${path}: name matches its folder`);
  assert.match(String(data.name), /^[a-z0-9-]{1,64}$/, `${path}: name characters`);
  assert.equal(typeof data.description, "string", `${path}: description`);
  assert.ok((data.description as string).length <= 1024, `${path}: description length`);
  assert.ok(text.split("\n").length < 500, `${path}: under 500 lines`);
  // At about four characters a token: a harness may keep only a skill's first 5,000 after compaction.
  assert.ok(text.length < 4 * 5000, `${path}: under about 5,000 tokens`);
}

/** The headings outside fences, as the anchors GitHub gives them. */
function anchors(text: string): Set<string> {
  return new Set(
    [...text.replace(/^```.*?^```$/gms, "").matchAll(/^#{1,6} (.*)$/gm)].map((m) =>
      m[1]!
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replaceAll(" ", "-"),
    ),
  );
}

test("every shipped skill's links resolve, SKILL.md links each reference, and a long one has contents", async () => {
  const repo = fileURLToPath(new URL("..", import.meta.url));
  const skills = [
    ...(await readdir(join(repo, "skills"))).map((name) => join(repo, "skills", name)),
    ...listPacks(repo).flatMap((pack) => pack.skills.map((skill) => join(repo, skill.dir))),
  ];
  assert.equal(new Set(skills.map((dir) => basename(dir))).size, skills.length);
  const problems: string[] = [];
  for (const dir of skills) {
    await checkSkill(join(dir, "SKILL.md"));
    const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith(".md"));
    const linked = new Set<string>();
    for (const file of files) {
      const path = join(dir, file);
      const text = await readFile(path, "utf8");
      if (dirname(file) === "references" && text.split("\n").length > 100)
        if (!anchors(text).has("contents")) problems.push(`${path}: over 100 lines, no contents`);
      for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        // A link to this repository on GitHub is checked against the file here.
        const local = link!.replace(
          /^https:\/\/github\.com\/clockgrove\/assetgrove\/blob\/main\//,
          `${repo}/`,
        );
        if (/^[a-z]+:/.test(local)) continue;
        const [to, anchor] = local.split("#") as [string, string?];
        const target = to === "" ? path : resolve(dirname(path), to);
        if (file === "SKILL.md") linked.add(target);
        // The installed link is checked against the project below.
        if (
          path === join(repo, "skills/assetgrove-art-direction/SKILL.md") &&
          link === "../../../.assetgrove/art-direction/BIBLE.md"
        )
          continue;
        if (!existsSync(target)) problems.push(`${path}: ${link} names no file`);
        else if (anchor !== undefined && !anchors(await readFile(target, "utf8")).has(anchor))
          problems.push(`${path}: ${link} names no heading`);
      }
    }
    for (const file of files)
      if (dirname(file) === "references" && !linked.has(join(dir, file)))
        problems.push(`${dir}/SKILL.md does not link ${file}`);
  }
  assert.deepEqual(problems, []);
});

test("every skill the package ships meets the Agent Skills rules", async () => {
  const root = fileURLToPath(new URL("../skills/", import.meta.url));
  const folders = await readdir(root);
  assert.ok(folders.length > 0);
  for (const folder of folders) await checkSkill(join(root, folder, "SKILL.md"));
});

test("the skill init writes meets the rules, where every harness reads skills", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-skills-"));
  try {
    const files = await writeProjectFiles({
      directory: dir,
      profilePreset: "sprite-32",
      stylePreset: "cozy-storybook",
      world: "Synthetic world",
    });
    const skillPaths = files.filter((f) => f.role === "skill").map((f) => f.path);
    const biblePath = files.find((f) => f.role === "bible")!.path;
    assert.equal(skillPaths.length, 2);
    for (const path of skillPaths) await checkSkill(path);
    const [claude, agents] = await Promise.all(skillPaths.map((p) => readFile(p, "utf8")));
    assert.equal(claude, agents);
    // The skill's links resolve from its folder to the bible init wrote.
    const link = /\]\(([^)]*BIBLE\.md)\)/.exec(claude!)![1]!;
    assert.equal(join(dirname(skillPaths[0]!), link), biblePath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const skillDir = fileURLToPath(new URL("../skills/assetgrove/", import.meta.url));

test("init copies the package's assetgrove skill into every skill root and keeps it at this version", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-skills-"));
  const options = { directory: dir, world: "Synthetic world" };
  try {
    const shipped = (await readdir(skillDir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(skillDir, join(entry.parentPath, entry.name)));
    const copies = (await writeProjectFiles(options)).filter(
      (f) => f.role === "assetgrove-skill" && relative(dir, f.path).split(sep)[2] === "assetgrove",
    );
    assert.equal(copies.length, shipped.length * 2);
    for (const root of [".claude/skills", ".agents/skills"])
      for (const file of shipped)
        assert.equal(
          await readFile(join(dir, root, "assetgrove", file), "utf8"),
          await readFile(join(skillDir, file), "utf8"),
        );
    await checkSkill(join(dir, ".claude/skills/assetgrove/SKILL.md"));
    // An older copy is replaced, never refused: the skill is Assetgrove's, not the developer's.
    const first = join(dir, ".claude/skills/assetgrove/references/first-run.md");
    await writeFile(first, "an older version\n");
    const again = await writeProjectFiles(options);
    assert.equal(again.find((f) => f.path === first)?.status, "overwritten");
    assert.equal(
      await readFile(first, "utf8"),
      await readFile(join(skillDir, "references/first-run.md"), "utf8"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** The `--flag` names a text mentions. */
function flags(text: string): Set<string> {
  return new Set(text.match(/(?<![\w-])--[a-z][a-z0-9-]*/g) ?? []);
}

/** SKILL.md and every Markdown file of its folder it links, by path relative to the folder. */
async function shippedSkill(dir = skillDir): Promise<Map<string, string>> {
  const entry = await readFile(join(dir, "SKILL.md"), "utf8");
  const files = new Map([["SKILL.md", entry]]);
  for (const m of entry.matchAll(/\]\(((?:[\w-]+\/)*[\w-]+\.md)(?:#[^)]*)?\)/g))
    files.set(m[1]!, await readFile(join(dir, m[1]!), "utf8"));
  return files;
}

/**
 * What the skill gets wrong about the registry: a command with no `### <name>` section, a section
 * for no command, a section that lacks one of its command's flags or names a flag the command
 * lacks, a section that does not name its command's MCP tool, and, outside the sections, a flag
 * no command takes.
 */
function referenceProblems(texts: Iterable<string>): string[] {
  const problems: string[] = [];
  const sections = new Map<string, string>();
  const rest: string[] = [];
  for (const text of texts) {
    let current: string | undefined;
    for (const line of text.split("\n")) {
      if (/^#{1,6} /.test(line)) {
        current = /^### `?([a-z0-9-]+(?: [a-z0-9-]+)?)`?$/.exec(line)?.[1];
        if (current !== undefined) {
          if (sections.has(current)) problems.push(`the skill describes ${current} twice`);
          sections.set(current, "");
        }
      }
      if (current === undefined) rest.push(line);
      else sections.set(current, `${sections.get(current)!}${line}\n`);
    }
  }
  for (const spec of commands) {
    const section = sections.get(spec.name);
    if (section === undefined) {
      problems.push(`no section for ${spec.name}`);
      continue;
    }
    const accepted = new Set(cliFlags(spec).map((f) => `--${f}`));
    // A command's name may hold a flag (`pick --batch`): that is its name, not an option.
    const mentioned = flags(spec.name.includes("--") ? section.replaceAll(spec.name, "") : section);
    for (const flag of accepted)
      if (flag !== "--help" && !mentioned.has(flag))
        problems.push(`the ${spec.name} section lacks ${flag}`);
    for (const flag of mentioned)
      if (!accepted.has(flag))
        problems.push(`the ${spec.name} section names ${flag}, not a flag of it`);
    const toolLines = section.split("\n").filter((l) => l.startsWith("MCP tool:"));
    if (spec.tool === null) {
      if (toolLines.length > 0) problems.push(`the ${spec.name} section names a tool, it has none`);
    } else if (toolLines.length === 0) {
      problems.push(`the ${spec.name} section does not name its tool`);
    } else {
      const properties = Object.keys(
        (toolInputSchema(spec) as { properties: Record<string, unknown> }).properties,
      );
      for (const line of toolLines) {
        const names = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
        const [tool, ...args] = names;
        if (tool !== spec.tool)
          problems.push(`the ${spec.name} section names tool ${tool}, not ${spec.tool}`);
        for (const arg of args)
          if (!properties.includes(arg))
            problems.push(
              `the ${spec.name} section names argument ${arg}, not an argument of tool ${spec.tool}`,
            );
        for (const arg of properties)
          if (!args.includes(arg)) problems.push(`the ${spec.name} section lacks argument ${arg}`);
      }
    }
  }
  for (const name of sections.keys()) {
    if (!commandNames.includes(name)) problems.push(`a section for ${name}, not a command`);
  }
  const known = new Set([
    "--json",
    "--help",
    "--version",
    ...commands.flatMap((c) => cliFlags(c).map((f) => `--${f}`)),
    ...commands.flatMap((c) => [...flags(c.name)]),
  ]);
  for (const flag of flags(rest.join("\n")))
    if (!known.has(flag)) problems.push(`the skill names unknown ${flag}`);
  return problems;
}

test("the registry lists every exported command exactly once", async () => {
  const dir = new URL("../src/commands/", import.meta.url);
  const exported = new Set<unknown>();
  for (const file of await readdir(dir)) {
    if (!file.endsWith(".ts")) continue;
    const module = await import(new URL(file, dir).href);
    for (const [key, value] of Object.entries(module)) {
      if (
        !value ||
        typeof value !== "object" ||
        !("run" in value && "name" in value && "tool" in value)
      )
        continue;
      exported.add(value);
      assert.ok(
        commands.some((c) => c === value),
        `${file} exports unlisted ${key} (${value.name})`,
      );
    }
  }
  const names = new Set<string>();
  for (const command of commands) {
    assert.ok(exported.has(command), `unexported command ${command.name}`);
    assert.ok(!names.has(command.name), `duplicate command ${command.name}`);
    names.add(command.name);
  }
});

test("the shipped skill describes every registry command with exactly its flags", async () => {
  const skill = await shippedSkill();
  assert.ok(skill.has("references/commands.md"), "SKILL.md links the command reference");
  assert.ok(skill.has("references/first-run.md"), "SKILL.md links the first-run guide");
  assert.deepEqual(referenceProblems(skill.values()), []);
  // The index sends an agent to the file that holds each command's section.
  const index = new Map<string, string>();
  for (const [, file, names] of skill
    .get("references/commands.md")!
    .matchAll(/^\| \[([^\]]+)\]\([^)]+\) \| (.*) \|$/gm))
    for (const [, name] of names!.matchAll(/`([^`]+)`/g)) index.set(name!, file!);
  assert.deepEqual(
    commands
      .map(({ name }) => name)
      .filter((name) => !skill.get(`references/${index.get(name)}`)?.includes(`\n### \`${name}\``)),
    [],
  );
  // The first-run guide names tools to call; each must be one.
  const tools = new Set(commands.map((c) => c.tool));
  const named = [...skill.get("references/first-run.md")!.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)];
  assert.deepEqual(
    named.map((m) => m[1]!).filter((name) => !tools.has(name)),
    [],
  );
});

test("the CLI's help names the first-run guide, which the package ships", () => {
  assert.ok(mainUsage().includes(FIRST_RUN_GUIDE));
  assert.ok(existsSync(FIRST_RUN_GUIDE));
});

test("the reference check fails when a command has no section or a section lacks a flag", async () => {
  const skill = await shippedSkill();
  const reference = [...skill.values()].join("\n");
  const withOut = (text: string) => referenceProblems([text]);
  const noSection = reference.replace(/^### `ops`$/m, "#### ops");
  assert.notEqual(noSection, reference);
  assert.ok(withOut(noSection).includes("no section for ops"));
  const noFlag = reference.replaceAll("[--dry-run] ", "").replace(/`--dry-run`/g, "dry run");
  assert.notEqual(noFlag, reference);
  assert.ok(withOut(noFlag).includes("the stage section lacks --dry-run"));
  const extraFlag = reference.replace("ops [--json]", "ops [--json] [--bogus]");
  assert.ok(withOut(extraFlag).includes("the ops section names --bogus, not a flag of it"));
  const wrongTool = reference.replace("MCP tool: `look_dev`", "MCP tool: `look_devs`");
  assert.notEqual(wrongTool, reference);
  assert.ok(withOut(wrongTool).includes("the look-dev section names tool look_devs, not look_dev"));
  const wrongArg = reference.replace("`jitterBound`", "`jitterBounds`");
  assert.notEqual(wrongArg, reference);
  assert.ok(
    withOut(wrongArg).includes(
      "the write-families section names argument jitterBounds, not an argument of tool write_families",
    ),
  );
  assert.ok(withOut(wrongArg).includes("the write-families section lacks argument jitterBound"));
  const noArg = reference.replace(", `jitterBound`.", ".");
  assert.notEqual(noArg, reference);
  assert.ok(withOut(noArg).includes("the write-families section lacks argument jitterBound"));
  const noLine = reference.replace(/^MCP tool: `ops`.*\n/m, "");
  assert.notEqual(noLine, reference);
  assert.ok(withOut(noLine).includes("the ops section does not name its tool"));
});

test("the skill's metadata.version is the package version", async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const text = await readFile(join(root, "skills/assetgrove/SKILL.md"), "utf8");
  const front = FRONT_MATTER.exec(text)![1]!;
  const data = parseDocument(front).toJS() as { metadata?: { version?: unknown } };
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version: string };
  assert.equal(data.metadata?.version, pkg.version);
});

// The issue asks for these prose checks, so matching doc text is intended here.
const commandsDoc = async () => [...(await shippedSkill()).values()].join("\n");

function entryOf(doc: string, name: string): string | undefined {
  const start = doc.indexOf(`### \`${name}\`\n`);
  if (start < 0) return undefined;
  const rest = doc.slice(start + 1);
  return rest.slice(0, rest.search(/\n#+ /) < 0 ? undefined : rest.search(/\n#+ /));
}

test("each command a person must answer says so in its entry", async () => {
  // A spend is every paid command's, said once under "How paid commands run".
  const names = commands
    .filter((c) => c.confirm !== undefined && c.confirm !== "spend")
    .map((c) => c.name);
  assert.ok(names.includes("pick") && names.includes("approve"), names.join(", "));
  const doc = await commandsDoc();
  const says = (name: string, words: string) =>
    entryOf(doc, name)?.toLowerCase().includes(words) === true;
  const missing = [
    ...names.filter((n) => !says(n, "only a person confirms")),
    // The commands no agent can run: each needs a terminal.
    ...["confirm", "keys"].filter((n) => !says(n, "only a person runs it")),
  ];
  assert.deepEqual(missing, []);
});

test("commands recorded as spending nothing still say so", async () => {
  const SPENDS_NOTHING = [
    "lod",
    "render-sprite",
    "rig",
    "spend",
    "spend batch",
    "spend reconcile",
    "write-families",
  ];
  const doc = await commandsDoc();
  const saying = [...doc.matchAll(/^### `([^`]+)`\n/gm)]
    .map((m) => m[1]!)
    .filter((n) => /\bspends (?:and writes )?nothing\b/i.test(entryOf(doc, n) ?? ""));
  assert.deepEqual(saying.sort(), [...SPENDS_NOTHING].sort());
});

test("init alone and either order with a skills copy install the same core trees", async (t) => {
  const source = fileURLToPath(new URL("../skills/", import.meta.url));
  const names = ["assetgrove", "assetgrove-art-direction", "assetgrove-make"];
  for (const order of ["alone", "first", "last"]) {
    const directory = await mkdtemp(join(tmpdir(), "skills-order-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const copy = () => cp(source, join(directory, ".agents/skills"), { recursive: true });
    if (order === "first") await copy();
    await writeProjectFiles({ directory, world: "Synthetic world" });
    if (order === "last") await copy();
    for (const root of [".agents/skills", ".claude/skills"]) {
      const installed = join(directory, root);
      assert.deepEqual((await readdir(installed)).sort(), names);
      for (const file of await readdir(source, { recursive: true, withFileTypes: true })) {
        if (!file.isFile()) continue;
        const path = join(file.parentPath, file.name);
        assert.deepEqual(
          await readFile(join(installed, relative(source, path))),
          await readFile(path),
        );
      }
      const art = join(installed, names[1]!);
      const link = /\]\(([^)]*BIBLE\.md)\)/.exec(
        await readFile(join(art, "SKILL.md"), "utf8"),
      )![1]!;
      assert.ok(existsSync(resolve(art, link)));
    }
  }
});

test("init previews and retires only unchanged generated art guides", async (t) => {
  const directory = realpathSync(await mkdtemp(join(tmpdir(), "skills-upgrade-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = { directory, world: "Grove" };
  const original =
    "---\nname: art-direction\ndescription: Load when generating or reviewing art for Grove.\n---\n# Art direction\n\nRead [the style bible](../../../.assetgrove/art-direction/BIBLE.md), including its positive and negative anchor paths and Do's and Don'ts.\nSee [starting presets](../../../.assetgrove/art-direction/presets/) for visual alternatives. The bible is a constitution; briefs cannot override it.\nBefore `init`, run `doctor` and read its `ready` field; when `ready.now` is false, run `ready.fixes` in order first.\nTo change the bible, follow [the BIBLE.md reference](https://github.com/clockgrove/assetgrove/blob/main/skills/art-direction/references/bible-format.md): every field, which commands read it, and how to change it safely.\n";
  const generated = join(directory, ".agents/skills/art-direction/SKILL.md");
  const edited = join(directory, ".claude/skills/art-direction/SKILL.md");
  for (const file of [generated, edited]) await mkdir(dirname(file), { recursive: true });
  await writeFile(generated, original.replaceAll("\n", "\r\n"));
  await writeFile(edited, original + "Local notes");
  const preview = await writeProjectFiles({ ...options, preview: true });
  assert.equal(preview.find((f) => f.path === generated)?.status, "would-change");
  assert.ok(existsSync(generated));
  await writeProjectFiles({ ...options, overwrite: true });
  assert.ok(!existsSync(generated));
  assert.equal(await readFile(edited, "utf8"), original + "Local notes");
});
