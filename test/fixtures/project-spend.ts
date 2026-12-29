import { approve, ledgerPath } from "./env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function paidScript(path: string, base: string) {
  writeFileSync(
    path,
    `import base from "${pathToFileURL(base).href}"; export default {...base,paid:true};`,
  );
  approve(path);
  return ["--provider-script", path, "--json"];
}

export const ledger = () => (existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "");
export function promptTarget(before: string, target: string) {
  const entries = ledger()
    .slice(before.length)
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(
    entries.find((e) => e.route?.includes(":prompt-policy:"))?.target,
    realpathSync(target),
  );
}
