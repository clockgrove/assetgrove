# The library

Read this to find an asset, see what is missing, stale or inconsistent, or judge a set. Everything here is free except `library judge-stale` and `audit`. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [Which command](#which-command)
- [Commands](#commands): [`ls`](#ls), [`cat`](#cat), [`library check`](#library-check), [`library rebuild`](#library-rebuild), [`library labels`](#library-labels), [`library stats`](#library-stats), [`library worklist`](#library-worklist), [`library relations`](#library-relations), [`library diff`](#library-diff), [`library drift`](#library-drift), [`library judge-stale`](#library-judge-stale), [`audit`](#audit)

## Which command

| Question | Use |
| --- | --- |
| What do we have? | `ls`, `cat`; `library stats` for counts |
| Is anything broken or missing? | `library check`; `library rebuild` rewrites what the records can fix |
| What still needs work? | `library worklist --open` |
| What was made under an older look? | `library drift`, then `library judge-stale` (paid) to decide what to redo |
| Does this set look or sound consistent? | `audit` (paid for images, free for loudness) |
| What came from what? | `library relations` |
| What changed between two commits? | `library diff` |

Addresses start `asset://<name>/`, `<name>` being the profile's `name`. See [library](https://github.com/clockgrove/assetgrove/blob/main/docs/library.md).

## Commands

### `ls`

```text
ls <address> [--target <dir>] [--json]
```

Lists a folder of the `asset://<game>/` tree: the root, `by-kind/<kind>/`, `by-subject/<subject>/`, `by-tag/<tag>/`, `stale/`, `runs/`, `runs/<run>/`, `<asset>/` or `<asset>/versions/`. Returns `{address, kind: "folder", children, next?}`, at most 200 children per read. `--target` defaults to the Git top level. A file or unknown address exits 2.

MCP tool: `ls`, arguments `address`, `target` (default: the server's project).

### `cat`

```text
cat <address> [--target <dir>] [--out <file>] [--json]
```

Returns any tree address's `{address, contents}`, as `resources/read` does. `<asset>/card` and `log` are Markdown, `provenance` and `review` JSON, `image` a thumbnail of at most 512 px, `image/full` the file. Content over 64 KB becomes a `tooLarge: true` pointer. `--out` (CLI only) writes the addressed file. Read-only over MCP.

MCP tool: `cat`, arguments `address`, `target` (default: the server's project).

### `library check`

```text
library check [--target <dir>] [--profile <profile.json>] [--json]
```

Checks the library at the profile's `library.root`. Each pick needs a card matching its review record, and media a `.gitattributes` filter; layout-only differences go under `needsRebuild`. Exits 6 `library_check_failed` with `error.problems` `[{file, code}]`. With `animation.facings`, a missing facing is `facing_missing`. Read-only. See [library](https://github.com/clockgrove/assetgrove/blob/main/docs/library.md).

MCP tool: `library_check`, arguments `target`, `profile`.

### `library rebuild`

```text
library rebuild [--target <dir>] [--profile <profile.json>] [--json]
```

Rewrites every card's machine fields, every `index.md` and `log.md`, the credits report and the review records' layout from the records; a rerun changes nothing. Problems the records cannot fix still exit 6.

MCP tool: `library_rebuild`, arguments `target`, `profile`.

### `library labels`

```text
library labels [--target <dir>] [--dry-run] [--apply] [--json]
```

Previews label mappings, collisions, unknown labels and affected cards from `.assetgrove/labels.json` (dry run by default). `--apply` normalizes known labels and keeps unknown ones. Collisions refuse every write.

MCP tool: `library_labels`, arguments `target`, `apply`.

### `library stats`

```text
library stats [--target <dir>] [--profile <profile.json>] [--json]
```

Counts assets by `kind` and `state` and the share of change requests approved within the next two versions. Read-only.

MCP tool: `library_stats`, arguments `target`, `profile`.

### `library worklist`

```text
library worklist [--target <dir>] [--profile <profile.json>] [--open] [--json]
```

Lists every review note with its `state` (`open` or `resolved`), anchor, source version and resolution; `--open` keeps open ones. Note text comes only under `sharedText`. Read-only.

MCP tool: `library_worklist`, arguments `target`, `profile`, `open`.

### `library relations`

```text
library relations [--target <dir>] [--profile <profile.json>] [--asset <id>] [--sha256 <hash>] [--json]
```

Lists recorded `derived-from`, `variant-of` and `part-of` links in both directions. `--asset` selects an asset and `--sha256` one of its versions. Reports changed sources and the downstream versions depending on them. Read-only.

MCP tool: `library_relations`, arguments `target`, `profile`, `asset`, `sha256`.

### `library diff`

```text
library diff [--target <dir>] --base <ref> --head <ref> [--json]
```

Compares committed asset versions, labels, reviews and tracked renditions between two Git refs, as pull-request Markdown or JSON. No checkout or fetch. Read-only.

MCP tool: `library_diff`, arguments `target`, `base`, `head`.

### `library drift`

```text
library drift [--target <dir>] [--profile <profile.json>] [--bible <bible>] [--json]
```

Lists `otherVersion`: assets made under another bible version, each with its cached `judgement`; `stale`, those judged to need redoing; and `modified`, whose file differs from the card's `lock.sha256`. No model call. Read-only.

MCP tool: `library_drift`, arguments `target`, `profile`, `bible`.

### `library judge-stale`

```text
library judge-stale [--target <dir>] [--profile <profile.json>] [--bible <bible>] [--asset <id>]... [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

For each unjudged asset made under another bible version (or each `--asset`), makes one `bible-staleness` decision: redo it? Answers are cached in `<stateDir>/staleness/` for `library drift`. An asset without a local thumbnail stays unjudged (`noThumbnail`). An unversioned bible exits 2. A rerun replays its journal; a lost cache refills free.

MCP tool: `library_judge_stale`, arguments `target`, `profile`, `bible`, `asset`, `cap`, `workItem`, `runs`, `round`.

### `audit`

```text
audit <set address> [--checks style,identity,loudness] [--bible <BIBLE.md>] [--target <dir>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Scores a set, any `asset://` folder, and reports each score's spread. Informs only; never rejects or approves.

- Images get `style` (one vision call each) and, for a locked subject, `identity`.
- With `routes.vision` on a gateway decision model, `style` is one Score decision each; `audit.json` records each score's `judge` and level `probabilities`. Too few images allowed exits 2 `route_unavailable`. `card`, sheet grouping, the loop's vision verdict and planning's compiler fallback need text from `routes.vision`: set a decision model only for audits.
- `sfx` members with a WAV, grouped by subject, get `loudness`: each within `audio.setSpreadLu` (default 2 LU) of the set's median. Free. Other audio is not judged.
- `--bible` defaults to the project's `.assetgrove/art-direction/BIBLE.md`.
- Writes `audit.json` and `audit-sheet.png` only into its run directory.

MCP tool: `audit`, arguments `set`, `checks`, `bible`, `target`, `cap`, `workItem`, `runs`, `round`.
