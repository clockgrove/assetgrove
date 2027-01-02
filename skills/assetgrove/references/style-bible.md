# The style bible and specs

Read this to change what the game looks like, a subject's description or an existing spec, or to check that a subject's record agrees with its pictures. The bible is `.assetgrove/art-direction/BIBLE.md`; every field is in the [bible format](https://github.com/clockgrove/assetgrove/blob/main/skills/assetgrove-art-direction/references/bible-format.md), and the `assetgrove-art-direction` skill covers writing one. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [Change the bible or a spec](#change-the-bible-or-a-spec)
- [Commands](#commands)

## Change the bible or a spec

Every later asset follows the bible, so a person agrees to each change.

1. Use the action for the field: `bible add-subject` (a new subject), `bible subject` (an existing one's description), `bible perspective` (the camera sample), `bible moods`, `bible content-limits`, `bible preset`, `bible anchor add` or `remove`, and `spec-edit` for a field of an existing spec. Each touches only its own lines.
2. Show the person the change by its effect ("brighter greens, softer shadows"), not raw values, and say that art already made stays as it is until it is remade. `--preview` returns the change and writes nothing.
3. Call it. It writes only after their yes.

A field with no action, such as `styleReferences` or `axes`, is edited in the file: show the exact change, wait for their yes in chat, edit only those lines, then run `bible describe`. Never commit or push a bible or spec change before their yes. Never change an identity lock by hand; a turnaround pick writes it.

**New colours: show the new palette, not the current one.** `bible swatch` draws whatever bible file it is given and takes no proposed change, so copy BIBLE.md to `BIBLE.proposed.md` beside it, change the copy, run `bible swatch --bible` on that, send the picture, then delete the copy. A swatch shows colours only; describe other changes in words. `bible preset` keeps the palette, so it changes no swatch.

Raise `version` when the look changes: cards record it, and `library drift` lists what was made under another. Changing the bible also outdates saved plans, which `apply` then refuses.

## Commands

### `bible`

```text
bible describe --bible <BIBLE.md> [--json]
bible preset --bible <BIBLE.md> --preset <preset> [--preview] [--json]
bible preview --look <file.json> --style-preset <id> [--world <name>] [--real-subjects] [--json]
bible swatch --bible <BIBLE.md> --out <file.png>
bible anchor add --bible <BIBLE.md> --image <file>[#xywh=…] --role positive|negative [--subject] [--look] [--view] [--license] [--preview]
bible anchor remove --bible <BIBLE.md> --path <path> [--preview]
bible add-subject --bible <BIBLE.md> --subject <id> --description <text> [--preview]
bible subject --bible <BIBLE.md> --subject <id> --description <text> [--preview]
bible perspective --bible <BIBLE.md> --path <positive-anchor-path> [--preview]
bible moods --bible <BIBLE.md> --mood <mood>... [--preview]
bible content-limits --bible <BIBLE.md> --limit <limit>... [--preview]
```

`describe`, `preview` and `swatch` ask no one. `describe` validates and prints a bible; `warnings` name non-`accent` colours outside `valueRange` or `saturation`. `preset` rewrites look and tone from a style preset, keeping palette, anchors, locks. `preview` prints `init --look`'s BIBLE.md without writing; `--json` adds `fromLook`, `fromPreset`, `realism`. `swatch` writes the palette swatch `stage` sends, and a phone-sized `<out stem>.preview.png` listed in `previews`. `anchor add` copies the image (or region) beside the bible, lists it, returns `source`, `region` (`{x,y,w,h}`/null), `width`, `height`, `mediaType`, `bytes`, `sha256`, `undo` (`command`, `mcp`) and `anchors`. `anchor remove` unlists one (file kept), returning `path`, `role`, `fileKept`, `anchors`. Actions `anchor-add`, `anchor-remove`; neither bumps `version`. Refusals list `allowed`. Local. 

MCP tool: `bible`, arguments `action`, `bible`, `preset`, `look`, `stylePreset`, `world`, `realSubjects`, `out`, `image`, `role`, `subject`, `view`, `license`, `path`, `description`, `mood` and `limit` (string arrays), `preview`.

### `bible` edits

`add-subject` creates a new subject. `perspective` sets the camera sample to a positive anchor, by its path in the bible. `subject` sets a subject's description and puts it in its identity lock's `signatureFeatures` in place of the old description (else first; other features kept), bumping the lock's `version` to `<version>+features-<hash>`; `moods` sets `tone.moodRange` (dropped moods leave `adjustable.mood`), `content-limits` sets `tone.contentLimits`. `preset`, `anchor add|remove`, `add-subject`, `perspective`, `subject`, `moods` and `content-limits` return `changes` and `diff`, edit only their lines (comments and formatting keep their bytes) and write only after a person confirms: exit 8 `confirmation_required` until an MCP form, the terminal or `assetgrove confirm <id>`; headless settings and delegations do not answer. `anchor add` copies its image only after the yes. `--preview` returns the change, writes nothing and asks no one.

### `spec-edit`

```text
spec-edit --spec <spec.json> --field <path> (--value <json> | --remove) [--preview] [--json]
```

Sets or removes one dotted field of an asset spec (`fields.size`, `frames.width`; a digit indexes an array), keeping the file's indentation, line endings and other fields. `--value` is JSON text (`'"large"'`, `64`). Returns `changed`, `changes` (`path`, `before`, `after`), `diff` and `written`, validates the edited spec as its kind's spec before asking, so a person never confirms a spec `plan` or `stage` refuses, and writes only after the yes. Only a person confirms it, never headless settings or a delegation. Refusals name `field` (`spec`, `field`, `value`). Local.

MCP tool: `spec_edit`, arguments `spec`, `field`, `value`, `remove`, `preview`.

### `look sample`

```text
look sample --image <file>[#xywh=…][&mask=…] [--colours 12] [--white-point auto|none|<box>] [--segment auto|none] [--exclude <box>]... [--include <box>]... [--swatches <png>] [--json]
```

Measures the art's colours into `{look, colours, whitePoint, measured}`; `init` takes `look`. Segments first unless `#mask=` or `--segment none`. Free.

MCP tool: `look_sample`, arguments `image`, `colours`, `whitePoint`, `segment`, `exclude`, `include`, `swatches`.

### `look segment`

```text
look segment --image <file>[#xywh=…] [--exclude <x>,<y>,<w>,<h>]... [--include <x>,<y>,<w>,<h>]... --out <mask.png> [--preview <preview.png>] [--json]
```

Writes a `#mask=` mask of the art without edge-connected `background`, one-colour `frame` and `--exclude` boxes (`--include` keeps; exclude wins). Prints `{mask, source, parts}`; source-image options take `source`. `--preview` dims the rest. Free.

MCP tool: `look_segment`, arguments `image`, `exclude`, `include`, `out`, `preview`.

### `bible check`

```text
bible check --bible <BIBLE.md> [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

One paid model call checks the axes and look overrides for individual traits. Each warning quotes the words to move. The check reports unverifiable quotes separately. The file stays unchanged.

MCP tool: `bible_check`, arguments `bible`, `cap`, `workItem`, `runs`, `round`.

### `identity-check`

```text
identity-check --bible <BIBLE.md> [--subject <name>]... [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Asks whether each identity record's features, proportions and palette agree with its approved references, for every identity or named subject. Exits 1 when a record disagrees or could not be checked; enforce mode then ignores it until a person fixes it.

MCP tool: `identity_check`, arguments `bible`, `subject`, `cap`, `workItem`, `runs`, `round`.

### `identity-eval`

```text
identity-eval [--bible <BIBLE.md>] --cases <cases.json> [--profile <profile.json>] [--log <identity-eval.jsonl>] [--record] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Scores a local labelled image set against identity locks (accuracy per threshold, recommended threshold, agreement with QA verdicts); logs cases to `--log`. `--record` (needs `--bible`) writes the recommended threshold, which enforce mode requires, to `identity-thresholds.json` beside it. Never filters or approves; keep both local. See [identity-lock scoring](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md#identity-lock-scoring).

MCP tool: `identity_eval`, arguments `bible`, `cases`, `profile`, `log`, `record`, `cap`, `workItem`, `runs`, `round`.
