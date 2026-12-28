# Exit codes and error codes

Read this when a call was refused and the exit code's line in [the skill](../SKILL.md#exit-codes) isn't enough. Decide on `exitCode` and `error.code`, not the message; read the message for the names it gives.

## Exit codes

| Exit | Meaning | Codes |
| --- | --- | --- |
| 0 | success | |
| 1 | internal error | `internal_error`, `candidate_error` |
| 2 | invalid input | `invalid_input`, `not_ready`, `settings_invalid`, `key_tracked`, `git_required`, `lfs_required`, `format_unsupported`, `extension_unavailable`, `extension_refused`, `extension_conflict`, `route_unavailable`, `plan_changed`, `run_in_progress`, `command_refused`, `asset_id_reserved`, `asset_conflict`, `version_exists`, `version_changed`, `card_field_owned`, `provenance_mismatch`, `restricted_media_public`, `storage_level_looser`, `storage_unset`, `storage_failed`, `storage_pinned`, `storage_denied`, `storage_unauthenticated`, `storage_expired`, `storage_path_unsafe`, `github_approval_refused` |
| 3 | spend refused | `cap_refused`, `provider_limit_undeclared`, `provider_limit_mismatch`, `spend_hold` |
| 4 | provider error | `provider_error`, `install_failed` |
| 5 | QA found nothing | `qa_found_nothing` |
| 6 | written output rejected | `validator_rejected`, `handoff_check_failed`, `library_check_failed`, `storage_checksum`, `storage_missing` |
| 7 | licence refused | `license_refused` |
| 8 | a person must confirm | `confirmation_required`, `confirmation_declined`, `github_approval_pending` |
| 9 | prompt refused | `prompt_refused` |

## Exit 2 by code

Nothing was generated. Most name the field or file to fix.

| Code | What to do |
| --- | --- |
| `invalid_input` | Fix the named option, field or file. `error.template` names a manifest or layout value the spec lacks; `fields.read` holds what an import read, for the person to confirm. |
| `not_ready`, `git_required`, `lfs_required` | Run `doctor` and its `ready.fixes`; for `lfs_required`, `init --directory <project> --git-only` adds only the missing Git rules. |
| `settings_invalid` | The settings or environment are refused. Propose `error.fix` when there is one; otherwise the person edits the settings. For a file that "does not exist", see [below](#a-missing-settings-file). |
| `key_tracked` | A file Git tracks holds a key. Tell the person which; they remove and replace the key. |
| `route_unavailable` | No provider serves an operation. `error.providerIds` are the ones to declare with `settings_change`. |
| `extension_unavailable`, `extension_refused`, `extension_conflict` | A listed pack is missing, doesn't fit this version, or clashes with another. `extensions add <name>` installs the version core loads. |
| `plan_changed` | An input changed since the plan, forecast or form. Forecast again and ask again. |
| `run_in_progress` | The same run is still going. Wait for it; don't start another. |
| `command_refused` | Assetgrove won't start the program: it is missing, isn't an absolute path where one is needed, or is a `.cmd` or `.bat` shim. Say which; the person fixes the setting. |

### In the library and storage

| Code | What to do |
| --- | --- |
| `version_changed`, `version_exists`, `provenance_mismatch` | The library moved on, or the file isn't what its record says. Look at the asset again before retrying. |
| `asset_id_reserved`, `asset_conflict` | Choose another `assetId`. |
| `card_field_owned` | Assetgrove owns that card field; edit another. |
| `format_unsupported` | A file's `format` line is missing, older or newer than this version reads (`error.reason`). |
| `restricted_media_public`, `storage_level_looser` | Private media would become public. Stop and tell the person. |
| Other `storage_*` | See [storage.md](storage.md). The person fixes access; you can't sign in for them. |
| `github_approval_refused` | See [github-approval.md](github-approval.md). |

## A missing settings file

"`ASSETGROVE_CONFIG` names …, which does not exist" stops every command but `doctor`, `status` and `settings path`, which report it as `missingConfig` with the fix. The variable points at a settings file that isn't there. It isn't a fault in the game: with the variable unset, Assetgrove needs no file and uses its defaults.

The file is the person's, so don't create it. Tell them in a sentence that Assetgrove can't make anything until this is fixed, and offer the two ways: unset the variable (or correct its path) where it is set, or make the file there holding only `{"format": "assetgrove-settings/2"}`. Then the session restarts. Until then, go on with what needs no command: the idea, the look, the licence, pictures already in a run folder.

## The rest

- **1:** also `identity-check` when a record disagrees or could not be checked, with no `error`. A person fixes the record.
- **3:** the run's cap or a limit across runs, also when only a forecast is over it. `cap_refused` also covers a provider reporting no credit left. `spend_hold` lasts until the person acknowledges the hold; never do it yourself. More in [spend.md](spend.md#caps-and-limits).
- **4:** a missing key where a call needs one, a failed call, or every candidate failing to generate. `install_failed` is a pack's install.
- **5:** no candidate passed, or a check failed. The run and its reasons are kept: `filtered` in the result, `rejections` in `run.json`. Repeating the same request replays the same answers.
- **6:** a hand-off's check or the target's validator rejected what was written, `library check` found records that disagree, or a stored file's bytes are wrong or missing. `error.problems` lists each.
- **7:** the provider's output grant, or a third-party origin's terms, don't allow the use. Nothing is written. `error.terms` with outcome `question` means the person must read the licence and record yes or no.
- **8:** `confirmation_required` waits for a person, `confirmation_declined` is a no, and `github_approval_pending` waits for [their comment](github-approval.md). A confirmation of kind `command` is a one-time approval of a script or tool; kind `policy` is a borderline prompt, which only a person clears.
- **9:** the prompt names a blocklisted artist, studio, game, character or person, or the prompt-policy model check refused it (`error.policy`). A blocklist refusal spends nothing; a model-check refusal, only that check. See [prompt policy](https://github.com/clockgrove/assetgrove/blob/main/docs/prompt-policy.md).
