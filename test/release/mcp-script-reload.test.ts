/**
 * A long-lived `assetgrove mcp --provider-script <file>` session runs the script's current approved
 * code: after the file is rewritten and approved again, the next call in the same session runs the
 * new code, not the module the process imported first.
 */
import "../fixtures/command-directory.ts";
import "../fixtures/env.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { connectMcp } from "../../src/testing/mcp.ts";

import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;

delete process.env["VERCEL_AI_GATEWAY_API_KEY"];
const freeScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(freeScript);

const temporary: string[] = [];
const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function stageArgs() {
  const world = await syntheticWorld();
  temporary.push(world.dir);

  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  return { spec, bible, profile, runs: world.runsDir, candidates: 1 };
}

test("an MCP session runs a provider script rewritten and re-approved after its first call", async () => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-mcp-reload-")));
  temporary.push(dir);
  const script = join(dir, "provider.mjs");
  await writeFile(
    script,
    `import base from ${JSON.stringify(pathToFileURL(freeScript).href)};\nexport default { ...base };\n`,
  );
  approve(script);

  const client = new Client({ name: "assetgrove-script-reload-test", version: "0.0.0" });
  await connectMcp(client, { providerScript: script });
  clients.push(client);

  const args = await stageArgs();
  const stage = async (round: number) => {
    const result = await client.callTool({ name: "stage", arguments: { ...args, round } });
    return result.structuredContent as Doc;
  };
  const first = await stage(1);
  assert.equal(first["exitCode"], 0, JSON.stringify(first["error"]));

  await writeFile(
    script,
    `export default {\n  image: () => {\n    throw new Error("script B ran");\n  },\n  vision: () => ({ text: "" }),\n};\n`,
  );
  approve(script);

  const second = await stage(2);
  assert.notEqual(second["exitCode"], 0, "the rewritten script must run, not the first import");
  assert.match(JSON.stringify(second["error"]), /script B ran/);
});
