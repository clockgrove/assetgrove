# The library: cards, review records, indexes and logs

A game's library is an Open Knowledge Format (OKF 0.2) bundle in its Git repository. Provenance and review records are the records. A card's machine fields, `index.md`, `log.md` and the credits report are projections rebuilt from them.

| File                                       | Module                   | What it holds                                  |
| ------------------------------------------ | ------------------------ | ---------------------------------------------- |
| `<assetId>.md`                             | `src/library/card.ts`    | The asset's card: YAML front matter and a body |
| `<assetId>.review.json`                    | `src/library/review.ts`  | A W3C Web Annotation `AnnotationCollection`    |
| `index.md`, `log.md`                       | `src/library/folder.ts`  | Each folder's listing and history              |
| `credits.report.json`, `credits.report.md` | `src/library/credits.ts` | The credits report at the library root         |
| any path read from a file                  | `src/library/paths.ts`   | The library path rule                          |
| media                                      | `src/library/lfs.ts`     | Media reads that understand Git LFS pointers   |

## The path rule

Every path read from a card, a review record, or an index or log row must resolve inside the library root, with symlinks resolved. Otherwise the read exits 2 `invalid_input`. Paths use `/`; an absolute path, a drive letter, a URL scheme, a `\` or a NUL is refused. So a shared card cannot point elsewhere. The card's `bible` source is never followed.

## Media and Git LFS

A media file that is a Git LFS pointer counts as present, and its oid is the media's sha256. Its bytes come from the local LFS object store when that object matches the pointer; otherwise the read reports a pointer with no bytes. A file that starts like a pointer but fails the strict parse exits 2 `invalid_input`. Reading media never runs `git lfs` or fetches, and never returns pointer text as media.

**`init`** needs a Git work tree (else exit 2 `git_required`). Missing Git LFS is a step for the person. Missing LFS hooks are installed by `init --lfs-hooks` (`git lfs install --local`), which setup passes; `init` never commits or migrates history. It writes one marked block (`# BEGIN assetgrove` … `# END assetgrove`) in `<library.root>/.gitattributes`, keeping lines outside it:

- `filter=lfs diff=lfs merge=lfs -text` for `*.png`, `*.jpg`, `*.jpeg`, `*.webp`, `*.gif`, `*.glb`, `*.ktx2`, `*.wav`, `*.ogg`, `*.opus`, `*.m4a`;
- `text eol=lf` for `*.md`, `*.review.json`, `*.provenance.json`;
- `merge=union` for `index.md`, `log.md`, `*.review.json`, so branches that each append a line keep both.

The `notice.lfs-metering` step reports the LFS objects' size under the library root, since hosts meter LFS.

**`pick`** asks Git before any write. Outside a work tree it exits 2 `git_required`. Media whose `git check-attr filter` is not `lfs` or `unset` exits 2 `lfs_required`. Assetgrove never runs `git add` or `git commit`.

## Cards

A card is `<assetId>.md` beside the media:

```markdown
---
type: Game Asset
format: assetgrove-card/1
title: Porch lantern
description: A brass lantern for the porch, lit.
resource: lantern-porch.png
tags: [prop, light]
generated: { by: "assetgrove/0.2.0 via openai:gpt-image-2.6-sunburst", at: "2026-11-20T21:04:00Z" }
verified:
  - { by: "process:assetgrove-qa", at: "2026-11-20T21:04:30Z" }
  - { by: "human:developer", at: "2026-11-20T21:10:00Z", method: elicitation }
sources:
  - { id: provenance, resource: lantern-porch.png.provenance.json }
  - { id: review, resource: lantern-porch.review.json }
  - { id: bible, resource: ../BIBLE.md }
kind: still
subject: lantern
state: approved
version: 2
bible: "3"
license: CC-BY-4.0
lock: { sha256: "<64 hex>", bible: "3" }
---

Used beside the front door; the glow should match the window light.
```

`type`, `format`, `title` and `resource` are required. A missing, unknown or newer `format` exits 2 `format_unsupported`.

**Machine fields** are rebuilt from the records on every write, in this order:

| Field             | Value                                                                                                                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`            | `Game Asset`                                                                                                                                                                                                                  |
| `format`          | `assetgrove-card/1`                                                                                                                                                                                                           |
| `resource`        | the media file, beside the card                                                                                                                                                                                               |
| `generated`       | `by`: `assetgrove/<version> via <provenance route>`; `at`: provenance `finishedAt`                                                                                                                                            |
| `verified`        | `process:assetgrove-qa`; the current version's pick, as `human:developer` with its method, `process:headless:<operator>` or `process:delegated:<person>`; each approval of the current version; a [summary](#summaries) entry |
| `sources`         | the `provenance` and `review` records, and the `bible`                                                                                                                                                                        |
| `kind`, `subject` | the asset's kind and bible subject                                                                                                                                                                                            |
| `animationFamily` | the spec's animation family, on a strip of one (the card id is then `<assetId>-<animationFamily>`)                                                                                                                            |
| `action`          | the spec's action, on a faced family                                                                                                                                                                                          |
| `facing`          | which way the family faces ([animation.md](animation.md#facing))                                                                                                                                                              |
| `form`, `tempo`, `edit`, `reference` | a music card's form, bpm, edit (parent sha256) and reference sha256; person fields elsewhere                                                                                                                                |
| `state`           | the current version's status: `approved`, `rejected`, `changes-requested` or `pending`                                                                                                                                        |
| `version`         | the current version's position in the stack                                                                                                                                                                                   |
| `bible`           | provenance `bibleVersion`                                                                                                                                                                                                     |
| `license`         | provenance `license` (SPDX)                                                                                                                                                                                                   |
| `origin`          | the [origin evidence](#origin-evidence)                                                                                                                                                                                       |
| `storage`         | only on a private or local asset: `level` and `files`; see [storage.md](storage.md)                                                                                                                                           |
| `lock`            | `sha256` of the current version's media, and the bible version                                                                                                                                                                |
| `media`           | the [measured media evidence](#measured-media-evidence)                                                                                                                                                                       |

**Person fields** are `title`, `description`, `tags`, the body and every field Assetgrove does not own. The first pick sets them; later writes keep them, unknown fields included. A model-written summary may fill `description` and `tags` while no person has written them.

A card parsed and written again is byte-identical. A machine-field rewrite replaces only machine-field entries, appends missing ones and drops ones that no longer apply. Every other entry, comments included, and the body keep their bytes.

### Measured media evidence

Picks and `library rebuild` write `media`, an `assetgrove-media/1` projection measured from the current version's bytes:

```yaml
media: { format: assetgrove-media/1, sha256: "<picked version sha256>", status: available, mediaType: image/png, width: 512, height: 256 }
```

PNG and JPEG record `width` and `height`; a WAV records `durationS`, `sampleRate` and `channels`; a GLB records only its media type. The media type comes from the bytes, never the filename or a provider's claim. Otherwise `status: unavailable` gives a reason: `missing_file`, `lfs_pointer`, `hash_mismatch`, `invalid_media` or `unsupported_media`. No embedded metadata (GPS, camera serials, EXIF/XMP text) is copied into the library.

### Summaries

A card's `description` and `tags` can be a model-written summary: one or two plain sentences and up to 12 lower-case tags. A `verified` entry names the operation and model and holds the sha256 of the `{description, tags}` it wrote:

```yaml
- { by: "process:assetgrove-summary:vision:google/gemini-3-flash", at: "2026-11-20T21:10:00Z", summary: "<64 hex>" }
```

- **Source.** Staging's per-candidate `vision` QA call also returns the summary, so it costs no extra call. `pick` writes the picked candidate's summary to the card. Other cards get theirs from `card describe`.
- **People win.** Each machine-field rewrite keeps the entry only while its sha256 matches the card's `description` and `tags`. Text set from the spec's `fields`, through `card edit` or by hand is a person's. A later pick keeps it, and `card describe` skips the card.
- **Model text is data.** It is folded to one line; the description is cut to 400 characters and each tag to 40. Tool results return it only under `sharedText`.

`card describe <address>` (tool `card_describe`) summarises one card, or with `--missing` every card of `--target`'s library with no description. It is paid: one `vision` call per card, with forecast, spend confirmation, run cap and ledger. `settings.routes.vision` or `settings.roles.vision` picks the provider. Each call sees the card's kind, subject and image view. Cards with person-written text or no image view are skipped and listed.

#### Review individual suggestions

`card describe <address> --propose` writes a proposal JSON in the run directory and leaves the card unchanged, even for person-written text. It proposes labels only from the project's [label vocabulary](#project-labels).

`card accept <proposal> --field description --field labels` applies the chosen fields. It calls no model but needs a person's pick confirmation. It holds the library write lock. It refuses when the source version or media changed, a selected field changed since the proposal, or a label left the vocabulary. Each accepted field carries its own attribution.

## Review records

A picked asset has `<assetId>.review.json` beside it, a W3C Web Annotation `AnnotationCollection` with `ag:format` `assetgrove-review/2`:

```text
{
"@context": ["http://www.w3.org/ns/anno.jsonld",{"ag":"https://github.com/clockgrove/assetgrove/ns/review#"}],
"id": "asset://my-game/lantern-porch/review",
"type": "AnnotationCollection",
"ag:format": "assetgrove-review/2",
"ag:versions": [
{"sha256":"<64 hex>","at":"2026-11-20T21:10:00Z","candidate":"2","confirmation":{"digest":"…","method":"elicitation"},"run":"r-…"},
{"sha256":"<64 hex>","answers":["#c41a09e2d7f3b815"],"at":"2026-11-22T09:00:00Z","candidate":"1","confirmation":{"digest":"…","method":"tty"},"run":"r-…"}
],
"first": { "type": "AnnotationPage", "items": [
{"id":"#c41a09e2d7f3b815","body":[{"purpose":"editing","type":"TextualBody","value":"tail tip darker"}],"created":"2026-11-21T08:00:00Z","motivation":"editing","target":{"ag:frame":3,"ag:version":"<64 hex>","selector":{"conformsTo":"http://www.w3.org/TR/media-frags/","type":"FragmentSelector","value":"xywh=percent:25,10,12.5,12.5"},"source":"lantern-porch.png"},"type":"Annotation"}
] }
}
```

**Layout.** Each version and each annotation is one line of canonical JSON, sorted by `at` or `created`. Readers accept the comma errors and duplicate lines of Git's union merge, and the next rewrite is strict JSON again. Each writer stamps its entry with its clock, or 1 ms after the record's latest stamp when that is later. So a successful write is always the latest entry.

**Versions** (`ag:versions`) are identified by their media `sha256`; a version's number is its position in the stack. Members:

- `sha256`, `at`, `run`, `candidate`, `provenanceSha256`;
- `contentSha256`: the hash before C2PA signing;
- `answers`: the `editing` annotations it answers;
- `confirmation`: `method`, `digest`, and `operator` when headless;
- [`lineage`](#typed-asset-relationships).

**Annotations.** An id is `#` plus the first 16 hex of the sha256 of the annotation's canonical JSON without `id`. A record whose id does not match its content is refused. Past lines are never rewritten, and readers keep members they do not know.

- `commenting` and `replying`: notes.
- `assessing`: approve or reject (`ag:action`); an approval carries `ag:confirmation`.
- `editing`: change requests.
- `tagging`: a placeholder mark (body `placeholder`), or a card edit of only the tags.
- `describing`: card edits (`ag:action` `card-edit`).
- `moderating`: `ag:action` `pick`, `replace`, `answer`, `adopt` or `resolve`; a `resolve` names its request in `ag:resolves`.

`body` holds `TextualBody` or `SpecificResource` items. `target` is a source path, or an object with `source`, `ag:version` (a sha256), `ag:frame`, `ag:view`, `ag:mask`, `selector` and the [anchors](#anchors) `ag:frames` and `ag:cell`. A `selector` is a media-fragments `FragmentSelector`: an `xywh=` box in pixels or percent, or a `t=<start>,<end>` range in seconds. Assetgrove writes percent boxes so they fit a version of another size. Masks and references live in `<assetId>.review/<sha256>.<ext>`, and every path is checked by the path rule.

A record of an older format exits 2 `format_unsupported` (reason `too_old`), and `library check` reports it `review_invalid`. A newer one also exits 2 `format_unsupported`.

**Status.** A version's status is its latest `assessing` annotation (`approved` or `rejected`). Without one it is `changes-requested` while an `editing` annotation targets it that no version answers and no `resolve` names, else `pending`. The card's `state` is the current version's status.

### Anchors

A note can name part of an exact version:

- `ag:frames` (`{from, to}`, 0-based, inclusive): a frame range of a strip;
- `ag:cell` (`{column, row}`, 0-based): a cell of an atlas;
- a `t=` selector: a time range of a track.

`review --comment` checks each against that version's own bytes:

- a strip has frames `0` to `frameCount - 1`, from its provenance's `frame` and `frameCount`;
- an atlas's cells are the image size divided by the `frame` size;
- an image without those parameters is one frame and one cell;
- a track runs from `0` to its duration.

An anchor out of range, or one the version cannot have (a time range on an image), exits 2 `invalid_input`. The error names the valid range, and nothing is written. Example: `ag:frames 2-9 is outside version 1 of walk: valid frames are 0-3`.

## Folder index

`index.md` sits in every folder from the library root to each card. Only the root index has front matter:

```markdown
---
okf_version: 0.2
type: Asset Library
game: my-game
---

# my-game

## Folders

- [props/](props/index.md)

## Assets

- [Porch lantern](lantern-porch.md): A brass lantern for the porch, lit.
```

Folders come first, then assets by id, sorted by code unit; an empty section is left out. Card text folds newlines to a space and backslash-escapes `\`, `[`, `]`, `<`, `>` and `|`. Link targets are percent-encoded per segment, so card text cannot forge a link. Readers merge duplicate headings and rows left by a union merge.

## Folder log

`log.md` sits in every folder that holds cards, newest first under UTC `## YYYY-MM-DD` headings:

```markdown
# Log

## 2026-11-22

- 09:00:00Z answer [Porch lantern](lantern-porch.md): version 2; tail tip darker
- 08:10:00Z bible 2 → 3

## 2026-11-20

- 21:10:00Z pick [Porch lantern](lantern-porch.md): version 1
```

Each line comes from an annotation with `ag:action` `pick`, `replace`, `approve`, `reject`, `answer`, `card-edit` or `adopt`, with the version number and the first text body. A hand edit has no annotation and is never logged. The root log also carries one `bible <old> → <new>` line per style bible change. The profile's `library.log: false` writes no logs.

## Credits report

Every library has a credits report at its root: `credits.report.json` (format `assetgrove-credits/2`) and `credits.report.md`. The Markdown holds the same content as a Credits list, a Licences list and an Assets table. It is built from each card's machine fields and its provenance, never from developer settings. It has no timestamp, so the same records give the same bytes.

`credits.report.json` holds `game`, `credits` (every required credit line, once), `licenses` (`[{license, assets}]`) and `assets`, one entry per card. Each entry has:

- `asset`, `card`, `license`, `storage`, `animationFamily`, and `sha256` (the card's `lock.sha256`);
- `origin`: `generated`, `human-made`, `third-party` or `unknown`; a card classified `ai-generated` is `generated` whatever was [declared](sheet-import.md#declared-origins);
- `sourceType`: the IPTC digital source type code the origin declares, or null;
- `provider`, `models`, `grants` (each provider grant's `license`, `plan`, `commercial`, `relabel`) and `attribution` (required credit lines);
- `supplierTerms`: a third-party origin's licence and terms answers;
- `creator` (`{type: "model", provider, models}` or `{type: "person", name}`) and `tool` (`{assetgrove, route}`);
- `review`: the card's `state` and each person's or delegate's `verified` entry.

A restricted asset shows only its storage level: no media path, checksum or store. The supplier's verbatim `wording` and the origin's `evidence` are not copied.

Every library write rewrites the report: a pick, `write-families`, `library adopt`, `storage set`, and each review or card action. No command removes an asset; after a person deletes its files, `library check` names it and `library rebuild` drops it.

`library check` reports each asset whose entry differs as `credits_stale`, with the asset id as `reference`. A JSON file that is not a report is `credits_invalid`. A missing report, or one that differs only in layout or licence counts, is listed under `needsRebuild` instead.

## Writes

`pick`, `write-families` and the 3D hand-off write the library after preset checks, before ordinary validators and after [`{{decide}}` validators](handoff.md#validator-exchange), even on rejection. The profile's [`library`](target-profile.md#library) block sets the root, the game id and whether logs are kept.

- **Asset id.** The spec's `assetId`, or `<assetId>-<animationFamily>` for an animation family. Before any write, an id of `index`, `log` or a view name, in any case, exits 2 `asset_id_reserved`. An id carded in another folder, or for other media in the same folder, exits 2 `asset_conflict`. The same error covers another id's media path and Unicode case variants of an id in a card or review record, even on Linux.
- **One lock.** The whole hand-off holds the library write lock: `assetgrove/library.lock` in the repository's common Git directory. A library outside Git locks a file under `<stateDir>/library-locks/` instead. A second writer exits 2 `run_in_progress`; a lock held by a dead process is taken over. `review`, `approve`, `card edit` and `library rebuild` take the same lock.
- **Order.** Each file is written to a temporary file and renamed over the target: media and hand-off files, provenance, then the review record (the commit point), then the card, each `index.md` from the root down, and `log.md`.
### Picking a version

- **Versions.** The version is appended with a `moderating` annotation: `pick` for the first version, `replace` for a later one. A later hand-off replaces the media at the same path; the card's person fields and body are kept. Media equal to an older version, before or after signing, exits 2 `version_exists`.
- **The pick form.** A replacement names the current version in the form and its digest, so a stored confirmation does not outlive a new version. The form warns when the working media differs from `lock.sha256`, and lists each hand-off preset's known usage of the asset ([extensions.md](extensions.md#engine-presets)). If the version changed meanwhile, the pick exits 2 `version_changed` and writes nothing.
- **Uncommitted media.** The confirmation names the file and warns if Git cannot find its current bytes or LFS pointer in any reachable local commit. Staging alone leaves the warning in place. A change to the path, file contents or warning requires fresh confirmation.
- **Candidate annotations.** Notes in `<run>/reviews/<candidate>.review.json` move into the asset's record, retargeted at the new version.
- **Card.** The first hand-off sets `title` (else the asset id), `description` and `tags` from the spec's `fields`.
- **Recovery.** On a failed hand-off check, the pick removes its new files and restores each file it replaced. Re-running the pick completes a half-finished hand-off without appending the version twice.

### Final picks

The MCP form has a Boolean `final`, on by default: it records the pick and approves the written version in the same form, with the same `assessing` annotation `approve` writes. Off, the pick is not final and review stays pending until `approve`. A turnaround pick is never final, and a `--duplicate existing-version` selection writes nothing and offers no `final`. A target pick's digest also covers the target asset's review-record head, so a record that changes after the form makes the pick ask again. Only the MCP form approves along with a pick.

### Batch picks

`pick --batch <file.json>` (tool `pick_batch`, argument `entries`) picks one candidate from each of several runs with one confirmation. The form lists each entry's subject, run, candidate and whether it approves an identity lock. Changed bytes or a changed list exit 2 `plan_changed`. Headless settings answer a batch only where they would answer every entry alone.

A failing check writes nothing for the batch and names the `entry`. After that each entry is written as a single pick; a failing write stops the batch; earlier entries stay written. Entries sharing `atlas-pack` pages follow [handoff.md](handoff.md#packed-atlas-pages).

## Commands

`library check`, `library rebuild`, `library stats`, `library drift` and `library judge-stale` take `--target` and `--profile` (default `<target>/.assetgrove/profile.json`).

**`library check`** is read-only and reports `problems: [{file, code}]`, relative to the library root, and exits 6 `library_check_failed` on any.

- `card_missing`, `card_invalid`, `review_missing`, `review_invalid`, `media_missing`, `media_invalid`;
- `media_without_card`, `manifest_without_media`, `provenance_without_media` name the file found under the profile's layout. A dotted id such as `lantern.blue` can have its own media. Check uses recorded sidecars to distinguish auxiliary files and can match metadata by media hash or resource path. A path starting with `../` points outside the library root within the target.
- `media_not_lfs`: `git check-attr filter` is not `lfs` or `unset` (skipped outside Git);
- `machine_field_mismatch`, and `index_*` or `log_*` with `missing`, `mismatch` or `invalid`;
- `credits_stale`, `credits_invalid`: see [Credits report](#credits-report);
- `provenance_unrecorded`: the provenance holds a `human-edit` step no version records, left by an interrupted `library adopt`; re-run the adopt;
- `machine_identity`: a record holds this machine's user name, host name or home path. Rewrite the value (a `declaredBy` to `human:unknown`) and run `library rebuild`. A provenance holding the home path: hand the asset off again;
- `path_leaves_target`: the provenance holds a source path outside the target; hand the asset off again;
- `facing_missing`: a facing in the profile's `animation.facings` that a character lacks ([animation.md](animation.md#facing));
- `lineage_invalid`, `lineage_cycle`: see [Typed asset relationships](#typed-asset-relationships);
- `layer_set_length`: a [layer set](audio.md)'s members differ in frames, each named with its `frames`; re-pick the edit.

A Markdown file is a card when its `type` is `Game Asset`, or when a review record of its id sits beside it. Indexes, logs and review records are compared after normalising order and duplicates. A file differing only in layout is listed under `needsRebuild`, not a problem. Media that is a Git LFS pointer (after `storage evict`) is listed under `pointers: [{file, code: "lfs_pointer"}]`, not a problem.

### Rebuilding and inspecting the library

**`library rebuild`** rewrites machine fields, every `index.md` and `log.md`, the credits report and the canonical layout of review records, under the library write lock. A second run changes nothing. The root log's `bible` lines are kept from the existing file, so a deleted root log loses them. An unreadable card or review record keeps its asset's index and log rows and is reported by name. Picks in that folder list it under `library.unreadable`.

**`library stats`** gives counts by `kind` and `state`, and `changeRequests` (`total`, `approvedWithinTwoVersions`, `share`). A change request counts as approved when either of the next two versions is approved.

### Drift and staleness

**`library drift`** lists, with no model call:

- `imported`: files brought in without a style bible (source, import or render route with `bible: none`), excluded from version comparisons;
- `otherVersion`: every remaining asset whose card `bible` differs from the style bible's `version` (`--bible`, default `<target>/.assetgrove/art-direction/BIBLE.md`), with its cached judgement;
- `stale`: those judged to need redoing ([Staleness](#staleness));
- `modified`: assets whose file (or LFS pointer oid) differs from `lock.sha256`.

**`library judge-stale`** makes the staleness calls that `library drift` reads. It is paid: plan step, forecast, confirmation, run cap and spend ledger.

### Staleness

An asset counts under `otherVersion` when its card's `bible` differs from the current version. A bump, a rollback and a rename all count. That count is exact and free.

Whether such an asset is stale is a model's decision. `library judge-stale` makes one `bible-staleness` call (decisions role; route in [models.md](models.md#default-routes)) per asset and version pair not yet judged. The call sees:

- the bible's change: the newest commit whose bible text carries the card's version, diffed against the working file (at most 12,000 characters);
- the asset's kind, subject and tags;
- its thumbnail (at most 512 px, a strip's key frames, or a 3D turntable row).

An asset whose old bible version is not in Git history is listed under `noHistory`. One with no thumbnail on this machine is listed under `noThumbnail`. Neither is judged. A card without `lock.sha256` cannot be judged.

A probability of 0.5 or more means redo. Answers are cached by asset sha256 and version pair in `<stateDir>/staleness/`, where `library drift` and the `stale/` view read them. Re-running the same request replays its journal, so no call is paid twice.

## The asset tree

The library is served as `asset://<game>/` addresses by one resolver (`src/tree/`). MCP `resources/read` and the commands `ls` and `cat` return the same documents. The tree serves `--target`, or the working directory's Git top level, using its `.assetgrove/profile.json`. Reading never picks, spends, edits or waits on a write, and never makes a model call.

```text
asset://<game>/                          views, counts and the root index.md
  by-kind/<kind>/  by-subject/<subject>/  by-tag/<tag>/  stale/
  runs/  runs/<run>/  runs/<run>/<candidate>
  <asset>/                               the asset's files and machine fields
  <asset>/card  <asset>/provenance  <asset>/review  <asset>/log
  <asset>/image  <asset>/image/full
  <asset>/versions/  <asset>/versions/<n>
```

- **Assets** are found by card id, wherever their folder. A card whose id is a view name is left out of the tree and listed under `reserved`.
- **Folders** return `{address, kind: "folder", children, next?}`, at most 200 children per read; `next` is the address with `?after=<last name>`. The game root adds `counts` and the root `index.md`.
- **`stale/`** holds the assets `library judge-stale` judged stale; it carries `bible`, `otherVersion` and `unjudged`.
- **Runs.** A run folder carries its state, as `assetgrove runs` shows it, and lists each staged candidate and each one QA rejected. `runs/<run>/<candidate>` gives its QA reasons and cost.
- **Card text** in JSON documents appears only under `sharedText: [{source, text}]`.
- **Files.** `card` and `log` are Markdown; `provenance` and `review` are JSON. `image` is a PNG thumbnail of at most 512 px (a strip's key frames, a 3D asset's turntable row); `image/full` is the file. `versions/<n>` is a version record, with a thumbnail when its bytes are on this machine.
- **Size.** A read's encoded content stays at or under 64 KB. Thumbnails shrink to fit; other oversized content returns a stub with `tooLarge: true`. `cat --out <file>` (CLI only) writes the whole file. Thumbnails are cached in `<stateDir>/thumbs/`.
- **Listing.** `resources/list` pages the root, folders and cards 200 at a time.
- **Live updates.** After each of its own tool calls, the server sends `notifications/resources/updated` for each subscribed `<asset>/` or `runs/<run>/` that changed. It sends `notifications/resources/list_changed` after a `pick` or `write_families`. Other changes show at the next read.

### Facets and staged candidate links

`assetgrove-library://facets` returns `{game, total, kinds, labels}`: asset counts in total, per supported kind and per canonical label.

Staging results and the pick form carry `assetgrove-candidate://` links to staged candidates; reading one returns the full bytes, checked against the recorded sha256. A link never approves anything.

Forms hold no pictures: a run's result `previews` lists what to send first, captioned by asset and candidate: `compare-c<n>.png`, the audio master (over MCP also `audio` content under 64 KB, else a `file://` link), 3D [`.usdz`](characters-3d.md#phone-preview) and MP4 loops. The 3D `compare-views.png` shows candidates side by side from the same angles, look-dev lists `compare-<view>.png`, each loop has a `<loop>-frames.png` of its numbered frames, and `bible swatch` lists `<out stem>.preview.png`. Image previews carry `width` and `height`, at least 256 px. The pick form names its pick's by caption and file. `previewsSkipped` says why loops are missing; `previewsError`, why all are.

## Read-only MCP mounting

`assetgrove mcp --read-only --target <project>` serves only tools whose registry effect is read-only, never spends and writes nothing, plus `cat` without its `--out` option. A call to any other tool is refused, not just hidden. Resource reads stay available and may fill the thumbnail cache. The mount limits effects, not filesystem access: paths in tool inputs are local to the server.

## Review actions

`review`, `approve`, `library adopt` and `card edit` act on the records after a pick. Each takes an address: the asset's card, media or review record. `--version` names a version by number or sha256, the current one by default. `review` also takes a run directory and `--candidate`. Each action holds the library write lock and rewrites the card, the indexes and the log. Tool results carry annotation and card text only under `sharedText`.

- **`review`** appends one annotation and needs no confirmation: `--comment <text>`, `--reply <id> --comment <text>`, `--resolve <id>`, `--reject <reason>` or `--placeholder`. A comment on a version may carry [anchors](#anchors): `--frames <from>-<to>`, `--cell <column>,<row>` or `--time <start>,<end>`. `--placeholder` marks that exact version, and a release `deliver` refuses it ([transform.md](transform.md)).
- **`library worklist`** (read-only) lists every `editing` or `commenting` note of `--target`'s library, sorted by asset, then time. Each note has its `state` (`open` or `resolved`), anchor, and `source` version with an `asset://` link. A `resolution`, when recorded, names the answering version or the `resolve` annotation. `--open` lists only open notes.
- **`approve`** is for a pick left not final or an older version. It needs a person's pick confirmation; headless settings get exit 8 `confirmation_required`. The digest covers the record's last line, so a record that changes first exits 2 `plan_changed`. It appends an `assessing` annotation and rewrites the card's `state`, `verified` and `lock`.
- **`library adopt`** makes a person's hand edit the asset's next version: `library adopt <address> --original <file>`, or `--asset <id>`. `--original` is the AI-made version the card locks.
  - The free QA checks run on the edit with the spec and profile of the run that made the asset. Partial alpha fails only under a `binary` alpha style. An audio edit must be a WAV. A failure exits 5 `qa_found_nothing`.
  - A person confirms it, never headless settings. The digest covers the run and its profile, so a changed run asks again.
  - The edit is handed off through `pick`'s path, from `<target>/.assetgrove/runs/<run>` or `<target>/.assetgrove/imports/<run>`. The provenance gains a `human-edit` step. The file is marked `compositeWithTrainedAlgorithmicMedia`. When enabled, its C2PA credentials record the original as `c2pa.opened` ([disclosure.md](disclosure.md#content-credentials)).
  - The validator runs before the library is written, so a rejection records no version. If any step fails, every file it touched is restored; any it could not restore are named in the error.
- **`card edit`** changes person fields: `--title`, `--description`, `--tag` or `--label` (repeated; replaces the tags), `--body` and `--field <name=value>`. Naming a machine field exits 2 `card_field_owned`. Editing `description` or `tags` drops a [summary](#summaries)'s `verified` entry.

## Change requests

`request-change` records its request once the spend is confirmed, before the first provider call. Each region becomes an `editing` annotation on the current version, which turns `changes-requested`.

- **Images.** A region's target carries `ag:frame` or `ag:view`, `ag:mask`, and an `xywh=percent:` selector. A 3D view keeps `xywh=pixel:`, since the record does not know its render size.
- **Masks.** A mask-taking `edit` model changes only masked pixels, `fix-frame` included ([why](decisions/stills.md#an-edit-changes-only-the-pixels-inside-its-region)).
- **Audio.** A region is a `t=<start>,<end>` range in seconds, checked against the version's duration. The run regenerates from the brief with `From <start> s to <end> s: <note>` per region. A box or mask on audio, or a time range on an image, exits 2.

Still edits run the kind's [registered checks](extensions.md#qa-checks) before staging, with the source spec, target profile and `--bible` (default `.assetgrove/art-direction/BIBLE.md`). A failed exact check, or a failed model check with qualifying stability, rejects the candidate. When every candidate is rejected, the command returns `qa_found_nothing`.

Each staged candidate is compared with the version before, for free:

- a pixel has changed when a channel differs by more than 8 of 255;
- `changed` is the share of all pixels that changed;
- `outsideChange` is the share of the figure's pixels that changed outside every region.

The figure is every pixel not fully transparent in either image. When the version before has a one-colour opaque border (a turntable's backdrop), pixels within 8 of that colour in both images are left out. Above 0.05, the candidate gets the advisory reason `changed_outside_region`.

A `pick` of one of the run's candidates answers the request. The version is appended with `answers` naming the requests, and a `moderating` annotation with `ag:action` `answer`. A candidate made on an older version exits 2 `version_changed`.

## Project labels

A project can replace free-form tags with a shared vocabulary in `.assetgrove/labels.json`:

```json
{
  "format": "assetgrove-labels/1",
  "labels": [
    { "name": "prop", "aliases": ["props", "object"] },
    { "name": "light", "aliases": ["lamp", "old-light"] }
  ]
}
```

- A label's `name` is its canonical spelling. Aliases match after trimming, NFKC normalisation and lower-casing.
- To rename a label, change its name and keep the old name as an alias.
- Each normalised spelling must name one label. Collisions block writes.
- `tileKinds` lists the kinds a tile can be labelled with; the default is `ground`, `wall`, `object`, `water`. `import` and `stage` read it from the nearest `labels.json` at or above their `--profile`, so keep the profile inside the project.

`library labels --target <project>` (tool `library_labels`) is a dry run by default. It lists mappings, collisions, unknown values and each affected card's labels before and after. `--apply` normalises known values under the library write lock. Collisions or unreadable records refuse it before any card changes.

`card edit --label` and `--tag` resolve through the vocabulary: `--label lamp` writes `light`. A new unknown label is refused; one already on the card may stay until the vocabulary adds it. A first pick checks the spec's tags too. Without a vocabulary, any tag is accepted.

Labels live only in the card's `tags`. The `by-tag` views use canonical names. Summaries write only known labels.

## Typed asset relationships

A version in `ag:versions` may carry `lineage`, a list of sources. Each edge points from this version to an exact source version:

```json
{ "relation": "derived-from", "asset": "props/lantern", "sha256": "<source version's 64-hex hash>" }
```

- `relation` is `derived-from`, `variant-of` or `part-of`.
- `asset` is the source's library-relative id (its review record path without `.review.json`), and the source version must exist.
- A source may instead be a `file` under the library root, with the sha256 of its bytes. The file need not exist.
- `pick` writes a `file` edge (`derived-from`) when the candidate was staged from an editable source. A source edit that renders the same strip updates the edge's sha256 on the current version.

`library relations --target <project>` (tool `library_relations`) reads the graph from review records, with no index or model call. `--asset <id>` selects every version of an asset; `--sha256 <hash>` selects one. The result has `forward` (the selection's sources), `reverse` (its direct dependents), and the full graph's `nodes`, `edges`, `changedSources` and `affected`.

- `changedSources` lists edges whose source hash differs from the source asset's latest version, or from a source file's current bytes (`currentSha256`, null when missing).
- `affected` lists every downstream version reached from those edges, transitively.

Neither list says an asset needs redoing; that is `library judge-stale`'s decision. `library check`, `library rebuild` and `library relations` report invalid lineage and every edge in a cycle, and exit 6.

## Origin evidence

The machine field `origin` records `kind` (`human-made`, `third-party`, `ai-generated` or `unknown`), the supplied `declaredKind`, `evidence`, `source` and `license`, and the IPTC `digitalSourceType` when known. [`import --origin`](sheet-import.md#declared-origins) supplies the declaration. A declaration is a recorded claim, not verification or approval. A hand edit of generated media stays AI-derived. Rebuild derives the field from the current provenance and keeps the supplied evidence and licence.

## Reviewing committed library changes

`library diff --target <repository> --base <ref> --head <ref>` prints a Markdown report for a pull request; `--json` returns structured changes. It reads only tracked Git blobs at the two commits: cards, version stacks, labels, review annotations and rendition media. It never checks out, fetches, downloads LFS objects, rebuilds or posts comments, and needs no provider credentials.

Renditions are tracked media named with the card's asset prefix (`lamp.small.png` for `lamp.md`). A missing local LFS object is `missing_lfs_object` and a corrupt one `invalid_lfs_object`. Media links point at the commit on GitHub when the repository has a GitHub origin, else `git:<commit>:<path>`.

## Exact duplicate media

`intake <file> --target <project>` (tool `intake`) hashes a file's complete bytes and reports `matches` (`assetId`, `version`, `sha256`, `card`) against every recorded version, historical ones included. A signed version also matches its unsigned bytes (`contentSha256`). It writes nothing and calls no model. An LFS input needs its local bytes. Only identical bytes match: names and looks do not.

`pick` runs the same check first. On a match it returns `outcome: decision-required` and writes nothing. Pick again with an outcome:

- `--duplicate existing-version --existing-version <id>@<version>` returns that reference and changes nothing.
- `--duplicate keep-separate` admits the candidate as a separate asset. It cannot re-add an asset's own older version.
- `--duplicate exit` exits and changes nothing.

`existing-version` and `keep-separate` need a person's confirmation even under headless settings. The confirmation covers the candidate, the match set and the outcome, so a change to any of them asks again.

## Light and weather sets

To paint the same scene at another hour or in other weather with nothing moved, give `vary` the run, picked still candidate and a JSON file. The source names the current card, media or review record relative to the JSON file. Mark every painted word with a rectangle in source pixels from the top left. Supply `words: []` for a picture without text. These pixels are copied back exactly, including their original lighting.

```json
{
  "source": "assets/porch.md",
  "words": [{ "x": 10, "y": 20, "width": 60, "height": 18 }],
  "versions": [
    { "name": "day", "description": "Bright dry noon" },
    { "name": "wet", "description": "Rain at dusk" }
  ]
}
```

```sh
assetgrove vary --run "$run" --candidate c1 --versions set.json
assetgrove vary --run "$run" --candidate c1 --versions set.json --only wet --palette assets/porch-day.png
```

### Picking the set

Each unique lowercase name (letters, digits, internal underscores or hyphens) adds a suffix to the source id. The list replaces the count. Budget one edit and one `compare` call per selected name, plus the request's prompt check. The default gateway comparison uses `anthropic/claude-opus-5.6` at an estimated $0.02. Set `routes.compare` to change it independently of `vision`. Edits close to the source aspect ratio scale to its dimensions. Other shapes are named and dropped. Use `--dry-run` to forecast. Change `--round` to repeat identical inputs.

Review `versions.json` and each run’s `compare.png` (source left, finished version right). Vision checks for shifted framing, moved, missing or new objects and changed lettering. Give `pick --batch` the printed file for unchanged scenes. Inspect versions marked `review: "layout"` or `review: "not compared"` separately and pick them individually. Each hand-off's provenance lists the whole requested set, including outstanding names. Each picked member links to the original library version by `variant-of`. A retry keeps that source and takes an optional second picture for colours alone.
