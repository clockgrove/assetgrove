# Transform and deliver

Read this to resize, convert or process media, build release files, check atlases in CI or answer a store's AI questions. Everything here runs locally and is free. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Which command

| Need | Use |
| --- | --- |
| One operation on images or WAVs, such as scale or gain | `op`; `ops` lists them |
| Several in a fixed order | `recipe` |
| A named project recipe from one exact source | `rendition` |
| The files of a release | `deliver` |
| Check committed `atlas-pack` pages, for a game's CI | `atlas check` |
| Text for Steam's AI survey or itch.io's AI tags | `disclosure` |

Preview a release with `deliver --preview`: it reports what the release gate would refuse. Disclosure text is a summary of the records, not a claim of compliance.

## Commands

### `ops`

```text
ops [--json]
```

Lists each operation's summary, parameters and engines. Local.

MCP tool: `ops`, no arguments.

### `op`

```text
op <operation> <input...> --out <path> [--params <json object>] [--profile <profile.json>] [--digital-source-type <IPTC code or URI>] [--json]
```

Runs one media operation (`ops` lists them) over images or WAV files. Writes the outputs and a provenance record to `--out`: a file for one output, else a directory. Local. See [transform](https://github.com/clockgrove/assetgrove/blob/main/docs/transform.md).

MCP tool: `op`, arguments `operation`, `inputs`, `out`, `params`, `profile`, `digitalSourceType`.

### `recipe`

```text
recipe <recipe.json> <input...> --out <path> [--profile <profile.json>] [--digital-source-type <IPTC code or URI>] [--json]
```

Runs a recipe's operations in order, deterministically, writing outputs and provenance to `--out`. Local.

MCP tool: `recipe`, arguments `recipe`, `inputs`, `out`, `profile`, `digitalSourceType`.

### `rendition`

```text
rendition --recipes <directory> --recipe <name> --source <image> --source-sha256 <64-hex-sha256> --out <directory> [--source-provenance <record.json>] [--profile <profile.json>] [--digital-source-type <IPTC code or URI>] [--preview] [--json]
```

Builds `<recipes>/<name>.json` from the exact source bytes `--source-sha256` names, into `<out>/<digest>/`. `--preview` shows the paths and hashes without writing. An undeclared source needs `--digital-source-type`. Local; never approves or adds a version.

MCP tool: `rendition`, arguments `recipes`, `recipe`, `source`, `sourceSha256`, `out`, `sourceProvenance`, `profile`, `digitalSourceType`, `preview`.

### `deliver`

```text
deliver --selection <delivery.json> --out <directory> [--profile <profile.json>] [--preview] [--draft] [--json]
```

Delivers exact library versions through project recipes, with a `delivery.json` manifest, all or nothing. A missing item or collision exits 2 before writing.

A release delivery (no `--preview` or `--draft`) is the release gate. It refuses a placeholder version (`placeholder_selected`) and a third-party asset whose terms forbid commercial use, modification or redistribution (`origin_terms`); if the profile's `release` policy asks, also an unapproved version (`version_unapproved`) or a licence outside its window (`license_window`). `--preview` and `--draft` only report. See [the release gate](https://github.com/clockgrove/assetgrove/blob/main/docs/transform.md#the-release-gate).

MCP tool: `deliver`, arguments `selection`, `out`, `profile`, `preview`, `draft`.

### `atlas check`

```text
atlas check [--target <dir>] [--profile <profile.json>] [--json]
```

Re-reads every `atlas-pack` atlas the profile lists. Pages must match their recorded sha256, KTX2 pages decode within their error. Every picked sprite must be in the index with matching pixels. Exits 6 `handoff_check_failed` naming each page or frame; a profile without `atlas-pack` exits 2. Offline, for a game's CI.

MCP tool: `atlas_check`, arguments `target`, `profile`.

### `disclosure`

```text
disclosure [<root>] [--selected <media-path>]... [--out <file>] [--json]
```

Reads cards and provenance under `<root>` (default `.`), never prompt text; reports assets by kind and source type, models, providers and terms, with text for Steam's AI survey and itch.io's AI tags. `--selected` (repeatable, from the library root) limits it to a release's files. `--out` writes Markdown inside the current directory. No compliance claimed. See [disclosure](https://github.com/clockgrove/assetgrove/blob/main/docs/disclosure.md).

MCP tool: `disclosure`, arguments `root`, `out`, `selected` (array of media paths).
