// suite: must-have:exit-codes
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { classify, failureOutcome } from "../src/commands/result.ts";
import { SettingsError } from "../src/env.ts";
import { EXIT, EXIT_MEANING, InputError } from "../src/errors.ts";
import { FormatError, readFormat } from "../src/formats.ts";

/** Design section 5: each exit with the error codes that map to it. */
const DESIGN: Record<number, string[]> = {
  0: [],
  1: ["internal_error", "candidate_error"],
  2: [
    "invalid_input",
    "not_ready",
    "settings_invalid",
    "key_tracked",
    "git_required",
    "lfs_required",
    "format_unsupported",
    "extension_unavailable",
    "extension_refused",
    "extension_conflict",
    "route_unavailable",
    "plan_changed",
    "run_in_progress",
    "command_refused",
    "asset_id_reserved",
    "asset_conflict",
    "version_exists",
    "version_changed",
    "card_field_owned",
    "provenance_mismatch",
    "restricted_media_public",
    "storage_level_looser",
    "storage_unset",
    "storage_failed",
    "storage_pinned",
    "storage_denied",
    "storage_unauthenticated",
    "storage_expired",
    "storage_path_unsafe",
    "github_approval_refused",
  ],
  3: ["cap_refused", "provider_limit_undeclared", "provider_limit_mismatch", "spend_hold"],
  4: ["provider_error", "install_failed"],
  5: ["qa_found_nothing"],
  6: [
    "validator_rejected",
    "handoff_check_failed",
    "library_check_failed",
    "storage_checksum",
    "storage_missing",
  ],
  7: ["license_refused"],
  8: ["confirmation_required", "confirmation_declined", "github_approval_pending"],
  9: ["prompt_refused"],
};

/** The exit table of src/errors.ts as exit → meaning and codes. */
function table(): Map<number, { meaning: string; codes: string[] }> {
  const rows = new Map<number, { meaning: string; codes: string[] }>();
  for (const [exit, meaning] of Object.entries(EXIT_MEANING))
    rows.set(Number(exit), { meaning, codes: [] });
  for (const [code, exit] of Object.entries(EXIT)) rows.get(exit)!.codes.push(code);
  return rows;
}

test("every error code of design section 5 maps to its exit, and no other code exists", () => {
  for (const [exit, codes] of Object.entries(DESIGN))
    for (const code of codes) assert.equal(EXIT[code as keyof typeof EXIT], Number(exit), code);
  assert.deepEqual(Object.keys(EXIT).sort(), Object.values(DESIGN).flat().sort());
  assert.deepEqual(Object.keys(EXIT_MEANING).map(Number), Object.keys(DESIGN).map(Number));
});

/** The skill's exit table (references/exit-codes.md): `| <exit> | <meaning> | <codes> |` rows under `## Exit codes`. */
function skillExitTable(skill: string): Map<number, { meaning: string; codes: string[] }> {
  const section = skill.split(/^## Exit codes$/m)[1]?.split(/^## /m)[0] ?? "";
  const rows = new Map<number, { meaning: string; codes: string[] }>();
  for (const line of section.split("\n")) {
    const cells = /^\|\s*(\d+)\s*\|(.*)\|(.*)\|\s*$/.exec(line);
    if (!cells) continue;
    const codes = [...cells[3]!.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!);
    rows.set(Number(cells[1]), { meaning: cells[2]!.trim(), codes });
  }
  return rows;
}

test("the skill's exit table equals src/errors.ts", async () => {
  const skill = await readFile(
    new URL("../skills/assetgrove/references/exit-codes.md", import.meta.url),
    "utf8",
  );
  assert.deepEqual(skillExitTable(skill), table());
});

test("the skill exit-table check fails on a copy that disagrees", async () => {
  const skill = await readFile(
    new URL("../skills/assetgrove/references/exit-codes.md", import.meta.url),
    "utf8",
  );
  const changed = skill.replace("`spend_hold`", "`spend_held`");
  assert.notEqual(changed, skill);
  assert.notDeepEqual(skillExitTable(changed), table());
});

test("classify keeps an error's own code from the exit table", () => {
  assert.deepEqual(classify(new SettingsError("refused")), {
    code: "settings_invalid",
    message: "refused",
  });
  assert.equal(failureOutcome(new SettingsError("refused")).exitCode, 2);

  let format: unknown;
  try {
    readFormat("settings", { format: "assetgrove-settings/99" }, "settings.json");
  } catch (error) {
    format = error;
  }
  assert.ok(format instanceof FormatError);
  assert.equal(classify(format).code, "format_unsupported");
  assert.equal(failureOutcome(format).exitCode, 2);

  assert.equal(classify(new InputError("bad")).code, "invalid_input");
  assert.equal(classify(Object.assign(new Error("x"), { code: "ENOENT" })).code, "internal_error");
});
