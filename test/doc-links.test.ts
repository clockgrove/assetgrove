// suite: contract
import assert from "node:assert/strict";
import { test } from "node:test";
import { brokenDesignLinks, decisionPages } from "./fixtures/design.ts";

test("decision pages have titles and unique rule headings", () => {
  const owners = new Map<string, string>();
  for (const { file, headings } of decisionPages()) {
    assert.ok(headings[0]?.level === 1 && headings[0].title, file);
    for (const { level, title } of headings) {
      if (level !== 2 && level !== 3) continue;
      assert.ok(!owners.has(title), `${title} in ${file} and ${owners.get(title)}`);
      owners.set(title, file);
    }
  }
});

test("design links resolve to their page and heading", () => {
  assert.deepEqual(brokenDesignLinks(), []);
});

test("design links reject a second hash after a valid heading", () => {
  const page = "docs/decisions/tooling.md";
  const link = page + "#language-and-tooling#packaging";
  const text = `[rule](${link})\r\n${link}`;
  assert.deepEqual(brokenDesignLinks(new Map([["example.md", text]])), [
    `example.md:1 ${link}`,
    `example.md:2 ${link}`,
  ]);
});
