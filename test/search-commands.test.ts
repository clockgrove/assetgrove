// suite: contract
import "./fixtures/env.ts";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { cli } from "../src/testing/cli.ts";
import { connectMcp } from "../src/testing/mcp.ts";
import { fixtureLibrary } from "./fixtures/library.ts";

test("find, search index and search status are unknown commands", async () => {
  for (const args of [["find"], ["search", "index"], ["search", "status"]]) {
    const result = await cli([...args, "--json"]);
    assert.equal(result.code, 2, result.stderr);
    const doc = JSON.parse(result.stdout);
    assert.equal(doc.command, null);
    assert.equal(doc.error.code, "invalid_input");
  }
});

test("MCP lists no search tools or search resource paths", async () => {
  const lib = fixtureLibrary();
  const client = new Client({ name: "discovery-test", version: "0" });
  try {
    await connectMcp(client, { target: lib.dir });
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(tools.includes("ls"));
    for (const name of ["find", "search_index", "search_status"])
      assert.ok(!tools.includes(name), name);
    const paths = [
      ...(await client.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate),
      ...(await client.listResources()).resources.map((r) => r.uri),
    ];
    assert.ok(paths.length > 0);
    for (const path of paths) assert.doesNotMatch(path, /^asset:\/\/[^/]+\/(find|like|where)\//);
  } finally {
    await client.close();
    await rm(lib.dir, { recursive: true, force: true });
  }
});
