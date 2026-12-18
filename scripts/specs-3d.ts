// Rewrites the field tables in skills/assetgrove/references/specs-3d.md from src/model3d/spec-schema.ts.
// Under each "## `<kind>`" heading, the block after one blank line (table and ```json example) is replaced.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SPEC_SCHEMAS, specFieldsMarkdown } from "../src/model3d/spec-schema.ts";

const path = fileURLToPath(new URL("../skills/assetgrove/references/specs-3d.md", import.meta.url));
let lines = readFileSync(path, "utf8").split("\n");

for (const [kind, schema] of Object.entries(SPEC_SCHEMAS)) {
  const heading = lines.indexOf(`## \`${kind}\``);
  if (heading < 0) throw new Error(`specs-3d.md has no "## \`${kind}\`" heading`);
  const start = heading + 2;
  const open = lines.findIndex((line, i) => i >= start && line.startsWith("```json"));
  const close = lines.findIndex((line, i) => i > open && line === "```");
  if (open < 0 || close < 0) throw new Error(`specs-3d.md: no json block under ${kind}`);
  lines = [
    ...lines.slice(0, start),
    ...specFieldsMarkdown(schema).split("\n"),
    ...lines.slice(close + 1),
  ];
}
writeFileSync(path, lines.join("\n"));
