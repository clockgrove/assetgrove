import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LicenseError, requireOriginTerms } from "../../src/license.ts";
import { cli } from "../../src/testing/cli.ts";

export const origin = {
  kind: "third-party",
  source: "https://example.test/supplier",
  evidence: "Synthetic agreement",
  terms: {
    commercial: "yes",
    modification: "no",
    redistribution: "yes",
    reference: "yes",
    wording: "No modifications",
  },
};
export const other = {
  ...origin,
  terms: { ...origin.terms, modification: "yes", wording: "Modification allowed" },
};

export async function command(args: string[], code = 0) {
  const result = await cli([...args, "--json"]);
  assert.equal(result.code, code, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

export async function restricted(path: string) {
  const record = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(record.origin, origin);
  assert.throws(
    () => requireOriginTerms(record),
    (e) =>
      e instanceof LicenseError &&
      e.terms?.[0]?.permission === "modification" &&
      e.terms[0].outcome === "forbidden",
  );
  return record;
}
