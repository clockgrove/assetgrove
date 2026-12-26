// suite: contract
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { z } from "zod";
import { listPacks, packSkills } from "../scripts/packs.ts";

const root = join(import.meta.dirname, "..");
const text = z.string().trim().min(1);
const skill = {
  type: z.literal("tool_used"),
  tool: z.literal("Skill"),
};
const required = z.strictObject({ ...skill, name: text, input_match: text });
const both = z.literal("both");
const forbidden = {
  ...skill,
  min: z.literal(0),
  max: z.literal(0),
  arm: both,
};
const loading = z.union([
  z.tuple([z.strictObject({ ...forbidden, name: z.literal("none") })]),
  z.tuple([
    required.extend({ arm: both }),
    z.strictObject({ ...forbidden, name: z.literal("wrong"), input_match: text }),
  ]),
]);
const result = z.strictObject({
  name: text,
  type: z.literal("regex"),
  target: z.literal("last_message"),
  pattern: text,
  flags: z.literal("i"),
  match: z.literal("not_contains").optional(),
});
const task = z.tuple([required, result], result);

test("plugin evals cover shipped skills, reject wrong loads and grade task answers", () => {
  const packs = listPacks(root).filter((pack) => pack.skills.length);
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8")), {
    name: "assetgrove",
    skills: packs.map((pack) => `./${pack.dir}/skills`).sort(),
  });
  const skills = [...packSkills(root, "."), ...packs.flatMap((pack) => pack.skills)];
  const names = skills.map(({ name, dir }) => {
    assert.equal(basename(dir), name);
    return name;
  });
  assert.equal(new Set(names).size, names.length);

  const loads: string[] = [];
  const tasks = new Set<string>();
  const prompts = new Set<string>();
  const cases = join(root, "evals");
  for (const id of readdirSync(cases).sort()) {
    if (id === "results") continue;
    assert.match(id, /^(load|task)-[a-z0-9-]+$/);
    const dir = join(cases, id);
    assert.deepEqual(readdirSync(dir), ["case.yaml"], id);
    const schema = z.strictObject({
      schema_version: z.literal("1.1"),
      name: z.literal(id),
      execution: z.strictObject({
        prompt: text,
        allowed_tools: z.tuple([z.literal("Skill"), z.literal("Read")]),
        append_system_prompt: text,
      }),
      graders: id.startsWith("load-") ? loading : task,
    });
    const parsed = schema.safeParse(parse(readFileSync(join(dir, "case.yaml"), "utf8")));
    assert.ok(parsed.success, `${id}: ${parsed.error}`);
    const { execution, graders } = parsed.data;
    assert.ok(!prompts.has(execution.prompt), id);
    prompts.add(execution.prompt);
    assert.equal(new Set(graders.map((g) => g.name)).size, graders.length, id);
    const [first, second] = graders;
    if (id.startsWith("load-")) loads.push(first.name);
    else tasks.add(first.name);
    if (!("input_match" in first)) continue;
    assert.ok(names.includes(first.name), id);
    const expected = new RegExp(first.input_match);
    const wrong = second?.type === "tool_used" && new RegExp(second.input_match);
    const allowsCore = ["assetgrove-icons", "assetgrove-godot", "assetgrove-tiles"].includes(
      first.name,
    );
    const also = allowsCore
      ? "assetgrove"
      : id === "load-fern"
        ? "assetgrove-art-direction"
        : undefined;
    for (const name of names) {
      for (const prefix of ["", "assetgrove:"]) {
        const input = JSON.stringify({ skill: prefix + name });
        assert.equal(expected.test(input), name === first.name, id);
        if (wrong) assert.equal(wrong.test(input), name !== first.name && name !== also, id);
      }
    }
    for (const grader of graders) {
      if (grader.type === "regex") {
        assert.ok(!new RegExp(grader.pattern, grader.flags).test(""), id);
      }
    }
  }
  assert.ok(loads.length >= 20);
  const fraction = loads.filter((name) => name === "none").length / loads.length;
  assert.ok(fraction >= 0.4 && fraction <= 0.6);
  for (const name of names) {
    assert.ok(loads.filter((load) => load === name).length >= 2, name);
    assert.ok(tasks.has(name), name);
  }
});
