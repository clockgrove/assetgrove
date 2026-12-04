# The library: cards, review records, indexes and logs

A game's library is an Open Knowledge Format (OKF 0.2) bundle in its repository. Git is the record: cards, review records, indexes and logs are files beside the media. Provenance and review records are the records; a card's machine fields, `index.md` and `log.md` are projections rebuilt from them.

The modules under `src/library/` read, validate and write these files.

| File                      | Module                  | What it holds                                  |
| ------------------------- | ----------------------- | ---------------------------------------------- |
| `<assetId>.md`            | `src/library/card.ts`   | The asset's card: YAML front matter and a body |
| `<assetId>.review.json`   | `src/library/review.ts` | A W3C Web Annotation `AnnotationCollection`    |
| `index.md`, `log.md`      | `src/library/folder.ts` | Each folder's listing and history              |
| `credits.report.json`, `credits.report.md` | `src/library/credits.ts` | The credits report at the library root      |
| any path read from a file | `src/library/paths.ts`  | The library path rule                          |
| media                     | `src/library/lfs.ts`    | Media reads that understand Git LFS pointers   |

## The path rule

Every path Assetgrove reads from a card, a review record or an index or log row must resolve inside the library root, with symlinks resolved; otherwise the read exits 2 `invalid_input`. Paths use `/`. An absolute path, a drive letter, a URL scheme (a `:` before the first `/`), a `\` or a NUL is refused. A shared card therefore cannot point Assetgrove at a file elsewhere on the machine. The card's `bible` source is written for other readers and is never followed.

## Media and Git LFS

A media file that is a Git LFS pointer (spec v1: `version`, `oid sha256:<64 hex>`, `size`) counts as present. Its oid is the media's sha256 and is compared with the expected one (`lock.sha256`). Its bytes come from `<git dir>/lfs/objects/<oid[0:2]>/<oid[2:4]>/<oid>` when that object is local and its size and hash match the pointer; the git directory is the nearest `.git` at or above the file, following a `gitdir:` file and a worktree's `commondir`. Otherwise the read reports a pointer with no bytes. A file that looks like a pointer (it starts with the spec's `version` line) but fails the strict parse is refused with exit 2 `invalid_input`. Reading media never runs `git lfs`, never fetches, and never returns pointer text as media.

**Setup (`init`).** `init` needs a Git work tree (else exit 2 `git_required`, nothing written) and runs `git lfs version`; a missing Git LFS is a `needs-person` step naming the install, and missing LFS hooks give a `git lfs install` step for the person to run. It writes one marked block (`# BEGIN assetgrove` … `# END assetgrove`) in `<library.root>/.gitattributes`, never in the repository root; a second run changes nothing, and lines outside the block are kept:

- `filter=lfs diff=lfs merge=lfs -text` for `*.png`, `*.jpg`, `*.jpeg`, `*.webp`, `*.gif`, `*.glb`, `*.ktx2`, `*.wav`, `*.ogg`, `*.opus` and `*.m4a`;
- `text eol=lf` for `*.md`, `*.review.json` and `*.provenance.json`, so cards, indexes, logs and records are byte-identical on every system;
- `merge=union` for `index.md`, `log.md` and `*.review.json`, so two branches that each append a line merge and keep both.

The `notice.lfs-metering` step says the Git host meters LFS storage and bandwidth, with the size of the LFS objects committed under the library root. `init` never commits, migrates history or runs `git lfs install`.

**Pick.** `pick` asks Git, not `.gitattributes`: a target outside a work tree exits 2 `git_required`, and media (and image sidecars) whose `git check-attr filter` is not `lfs` exits 2 `lfs_required`, both before any write. Assetgrove never runs `git add` or `git commit`.

## Cards

A card is `<assetId>.md` beside the media, format `assetgrove-card/1`:

```markdown
---
type: Game Asset
format: assetgrove-card/1
title: Porch lantern
description: A brass lantern for the porch, lit.
resource: lantern-porch.png
tags: [prop, light]
generated: { by: "assetgrove/0.2.0 via openai:gpt-image-2", at: "2026-11-20T21:04:00Z" }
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

Required: `type` (`Game Asset`), `format`, `title` and `resource`. The format line is read through `readFormat`, so a missing, unknown or newer one exits 2 `format_unsupported`.

**Machine fields** are rebuilt from the records on every write, in this order:

| Field             | Value                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`            | `Game Asset`                                                                                                                                                                                                                                           |
| `format`          | `assetgrove-card/1`                                                                                                                                                                                                                                    |
| `resource`        | the media file, beside the card                                                                                                                                                                                                                        |
| `generated`       | `by`: `assetgrove/<version> via <provenance route>`; `at`: provenance `finishedAt`                                                                                                                                                                     |
| `verified`        | `process:assetgrove-qa` at `finishedAt`; the current version's pick: `human:developer` with its confirmation method, `process:headless:<operator>`, or, for a delegated pick, `process:delegated:<by>` with method `delegated`; each approval of the current version; a model-written summary's entry ([Summaries](#summaries)) |
| `sources`         | `provenance` and `review` records, and the `bible` (never followed)                                                                                                                                                                                    |
| `kind`            | the asset's kind                                                                                                                                                                                                                                       |
| `subject`         | the bible subject                                                                                                                                                                                                                                      |
| `animationFamily` | the spec's animation family, on a strip of one (the card id is then `<assetId>-<animationFamily>`); absent otherwise                                                                                                                                   |
| `action`          | the spec's action, on a faced family (with `facing`)                                                                                                                                                                                                   |
| `facing`          | which way the family faces (`north`, `east`, `south`, `west` or a diagonal; [animation.md](animation.md#facing))                                                                                                                                       |
| `state`           | the current version's status: `approved`, `rejected`, `changes-requested` or `pending`                                                                                                                                                                 |
| `version`         | the current version's position in the stack                                                                                                                                                                                                            |
| `bible`           | provenance `bibleVersion`                                                                                                                                                                                                                              |
| `license`         | provenance `license` (SPDX spelling, as in provenance)                                                                                                                                                                                                 |
| `lock`            | `sha256` of the current version's media, and the bible version                                                                                                                                                                                         |
| `storage`         | only on a private or local asset: `level` and `files` (`path`, `sha256`) of its binary files. A card without it is public. See [storage.md](storage.md)                                                                                                |

**Person fields** are `title`, `description`, `tags`, the body and every field Assetgrove does not own. They are set at the first pick and then kept; unknown fields are kept, as OKF requires. The one exception is a model-written summary, which may fill `description` and `tags` while no person has written them ([Summaries](#summaries)).

### Measured media evidence

Picks and `library rebuild` write the optional machine field `media`, a separately versioned
`assetgrove-media/1` projection. The outer card format is `assetgrove-card/1`; a card without `media` is valid and its
parse/write round trip is byte-identical.

```yaml
media:
  {
    format: assetgrove-media/1,
    sha256: "<picked version sha256>",
    status: available,
    mediaType: image/png,
    width: 512,
    height: 256,
  }
```

The sha256 is the review record's current picked version hash, including embedded credentials.
Width and height are positive integer pixel dimensions measured by the existing PNG/JPEG decoders;
media type comes from those bytes, never the filename, spec or provider's claimed dimensions. The
existing binary glTF reader can establish `model/gltf-binary`; its width and height are absent
because a model has no raster dimensions. A WAV (`audio/wav`, read by the audio engine's
`wavefile`) has no width or height; it records `durationS` (frames over sample rate, in seconds),
`sampleRate` and `channels`. Other formats are unavailable until an existing reader can measure
them.

When the picked bytes are missing, remain an unfetched LFS pointer, differ from the picked hash,
or cannot be decoded, `media` instead records `status: unavailable` and a fixed reason
(`missing_file`, `lfs_pointer`, `hash_mismatch`, `unsupported_media` or `invalid_media`). Local LFS
objects use the same validated LFS read as other library operations. Rebuild repeats the
measurement from the same hash-checked bytes, replacing stale facts rather than guessing.

The projection copies only media type, width and height, and a WAV's duration, sample rate and channel count. Embedded GPS coordinates, camera serial
numbers, free text and arbitrary EXIF/XMP or credential fields are never copied into cards,
folder indexes or logs. Measurement failures never log decoder output or embedded values.

With the search extension installed, `find --where 'width>=512' --where 'height<1024'`
compares measured dimensions numerically; `=`, `!=`, `<`, `<=`, `>` and `>=` are supported.
`durationS` (a WAV's measured duration) and `tempo` (a music card's requested bpm) compare the same
way, and `form` (a music card's `track` or `cue`) is a string field: `find "victory" --where
kind=music --where 'durationS<20'` finds a 15-second victory cue. A music card's `form` and
`tempo` are machine fields, copied from its spec at pick (`tempo` is the loop's bpm, else the
spec's `bpm`); the form is also card text, with the title, labels, kind and subject. On a card
of any other kind, `form` and `tempo` stay person fields, which `card edit --field` may set.
`mediaType=image/png` filters the measured type. Results include `mediaSha256`, `mediaStatus`
and, when unavailable, `mediaReason`; `mediaStatus=unavailable` lists missing or unmeasurable
evidence. An absent dimension never satisfies a dimension filter, including `!=`. An unsupported
filter field reports measured evidence unavailable. Search measures the current review version's
bytes rather than trusting a card's cached facts; card-only libraries use their lock hash.
Search's rows, source metadata and build markers use projection version 3 (it carries
`form`, `durationS` and `tempo`), so an index of another version is reconstructed automatically; cached embeddings remain reusable.

### Summaries

A card's `description` and `tags` can be a model-written summary of its media: one or two plain sentences naming the subject, materials, colours, style and apparent use, and up to 12 short lower-case tags. The card records it in `verified` as a `process:` entry naming the operation and model, with the sha256 of the canonical `{description, tags}` it wrote, so its trust tier reads as machine-confirmed:

```yaml
verified:
  - { by: "process:assetgrove-qa", at: "2026-11-20T21:04:30Z" }
  - {
      by: "process:assetgrove-summary:vision:google/gemini-3-flash",
      at: "2026-11-20T21:10:00Z",
      summary: "<64 hex>",
    }
```

- **Where it comes from.** Staging's per-candidate `vision` QA call (operation `vision`, role `vision`) also asks for the summary of the candidate it judges, so staging makes no extra call and forecasts the same jobs; `pick` writes the picked candidate's summary to the card. Kinds whose staging makes no vision verdict (`character-3d`, extension kinds, sheet imports), adopted or imported media, and cards with no summary get theirs from `card describe`.
- **People win.** The entry has no record besides the card. Every machine-field rewrite (a pick, review, approve, `library rebuild`) keeps it only while its sha256 matches the card's `description` and `tags`; a summary never replaces text a person wrote. A description or tags set at the first pick from the spec's `fields`, changed through `card edit` (which drops the entry) or edited by hand are a person's: the card then reads as person-written, a later pick keeps the text, and `card describe` skips the card. A card whose text is still the summary's takes a new version's summary at a later pick.
- **Model text is data.** The text is folded to one plain line (control characters and line breaks become spaces), the description cut to 400 characters, and tags lower-cased, de-duplicated and cut to 40 characters. It is card text like any other: escaped in `index.md`, returned in tool results only under `sharedText` (`stage` lists a candidate's summary there as `candidates.<id>.summary.description` and `.tags`, the candidate keeping only the operation and model), and never followed as instructions.
- **`card describe`** (tool `card_describe`) writes a summary for `<address>` (an asset's card, media or review record), or with `--missing` for every card of the library of `--target`'s profile that has no description. It is paid: a plan step (`--dry-run` prints the forecast: one `vision` call per card it will describe), one spend confirmation (the MCP tool asks the person, as other paid tools do; headless settings record it unattended), the run cap and the cross-run ledger, and every call journalled in its run directory. Each call is shown the card's kind and subject and its image view: the image, thumbnailed as `library judge-stale` does, or a 3D asset's turntable views. It skips and lists, with the reason, a card whose description or tags a person wrote and media with no image view (audio, a Git LFS pointer, a file that cannot be read as an image), never guessing; a reply with no summary leaves the card as it was and is listed too. It writes the card under the library write lock, checking again there that no person wrote the text meanwhile, and rewrites the indexes; it appends nothing to the review record or the log.
- **Routing.** The calls go through the `vision` operation, so `settings.routes.vision` or `settings.roles.vision` sends them to any vision-capable provider, and `init`'s data flows list where that operation sends the media.

#### Review individual suggestions

Use `card describe <address> --propose --json` to review a model's suggestions before changing a card, including a card with person-written text. This uses the same forecast, spend confirmation, run cap and cross-run ledger as `card describe`; `--dry-run` forecasts without making a proposal. The card stays unchanged. The result names a proposal JSON file in the paid run directory, recording the proposed fields, their baseline values, the asset's source version and media, and the model. Suggested labels come only from the project's current vocabulary; without a vocabulary, no labels are proposed. Model-written text is returned only under `sharedText`.

A person chooses fields to apply with `card accept <proposal> --field description --json`, `--field labels`, or both repeated flags. Fields not selected keep their current values. This calls no model and spends nothing, but requires the existing human pick confirmation; creating a proposal is not permission to apply it. The confirmation names the selected changes against the asset. Under the library write lock, acceptance checks that the source version and media still match, that no selected field changed since the proposal, and that each accepted label is still in the current vocabulary. A stale source, overlapping human edit or no-longer-approved label refuses the write; an edit to an unselected field does not prevent accepting the other field.

Accepted fields carry their own process attribution, so keeping a person's description while accepting labels does not claim that the model wrote the description. Without `--propose`, `card describe` writes the summary as described above.

A card parsed and written again is byte-identical. A machine-field rewrite replaces only the top-level entries of machine fields, appends missing ones in the order above and drops ones that no longer apply; every other entry, comments included, and the body keep their bytes. Rewriting a card that already matches its records changes nothing.

## Review records

A picked asset has `<assetId>.review.json` beside it, format `assetgrove-review/2` (in `ag:format`), a W3C Web Annotation `AnnotationCollection`:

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

**Layout.** The header lines (`@context`, `id`, `type`, `ag:format`, then any other top-level member, one per line) and the footer lines are fixed. Each version and each annotation is one line of canonical JSON, versions with `sha256` first and annotations with `id` first, the other keys sorted. Versions are sorted by `at`, annotations by `created`, then by sha256 or id. Readers take strict JSON, or else read line by line: a missing, extra or doubled comma between item lines is tolerated and a duplicated line counts once. So two branches that each appended a line merge with Git's union driver into a file that reads as the union of both, and the canonical rewrite is strict JSON again.

**Stamps order the record.** A version's `at` and an annotation's `created` are order stamps: each writer stamps what it appends with its clock, or 1 ms after the latest `at` or `created` already in the record when that is later, read under the lock that guards the record. So a pick, adopt, review, approve or card edit that succeeds is the record's latest entry afterwards, even when another machine whose clock was ahead wrote the entry before it; a stamp can read later than the writer's own clock. Two branches' records merged by union still sort by stamp, then sha256 or id, into one order, and `library rebuild` brings the card's machine fields in line with it.

**Versions** (`ag:versions`) are identified by their media `sha256`. A version's number `n` is its position in the stack (by `at`, then sha256), never stored. Members: `sha256`, `at` (ISO-8601 UTC), optional `provenanceSha256`, `contentSha256` (the media's sha256 before its C2PA content credentials were signed in), `run`, `candidate`, `answers` (the ids of the `editing` annotations it answers, each present in the record) and `confirmation` (`method`, `digest`, and `operator` when `method` is `headless`). Which version answered a request is recorded only here.

**Annotations.** An id is `#` and the first 16 hex of the sha256 of the annotation's canonical JSON without `id`, so the same content always has the same id; a record whose id does not match its content is refused. Members Assetgrove writes:

- `type`: `Annotation`; `created`: ISO-8601 UTC.
- `motivation`: `commenting` and `replying`; `tagging` with the tag body `placeholder` on a version, from `review --placeholder`, marks that exact version as a placeholder; `assessing` for decisions, with `ag:action` `approve` or `reject`; `editing` for change requests; `describing` and `tagging` for card edits, optionally with `ag:action: "card-edit"`; `moderating` for Assetgrove's other actions, with `ag:action` `pick`, `replace`, `answer`, `card-edit`, `adopt` or `resolve`. A `resolve` names the request it closes in `ag:resolves`. An approval may carry `ag:confirmation` (`method`, `digest`).
- `body`: one or more `TextualBody` (`value`, `purpose`, `format`, `language`) or `SpecificResource` (`source`, `purpose`).
- `target`: a source path, or `{source, ag:version, ag:frame, ag:view, ag:mask, ag:frames, ag:cell, selector}`. `ag:version` is the version's sha256; `ag:frame` and `ag:view` are non-negative integers; `ag:mask` is a path. `selector` is a `FragmentSelector` conforming to `http://www.w3.org/TR/media-frags/` with an `xywh=` box in pixels (`xywh=` or `xywh=pixel:`) or percent (`xywh=percent:`, inside 0 to 100), or a time range `t=<start>,<end>` (or `t=npt:<start>,<end>`) in seconds, its end after its start. Assetgrove writes percent boxes so they fit a version of another size. `ag:frames` (`{from, to}`, 0-based and inclusive, `from` at or before `to`) and `ag:cell` (`{column, row}`, 0-based) are [anchors](#anchors).

Masks and references a request names live in `<assetId>.review/<sha256>.<ext>`, so a record names only paths inside the library root; every target source, mask and `SpecificResource` source is checked by the path rule. A resolution is a new annotation; past lines are never rewritten. Readers keep members they do not know.

**Format versions.** `/2` carries the anchors; every member of `/1` means the same in `/2`. A record of an earlier format is refused: exit 2 `format_unsupported`, reason `too_old`, naming the line `assetgrove-review/2`; `library check` reports it `review_invalid`. A record newer than this Assetgrove reads exits 2 `format_unsupported`.

### Anchors

A note can name the part of the exact version it is about: `ag:frames` a frame range of an animation strip, `ag:cell` a cell of an atlas, a `t=` selector a time range of an audio track. `review --comment` checks each against the version it targets, measured from that version's own bytes (the working file when they are the version's, else the local Git LFS store's object): a strip's frames are `0` to `frameCount - 1` and an atlas's cells the image's width and height (read from its header: PNG, JPEG and WebP by the existing header reader, KTX2 by `ktx-parse`) divided by the `frame` size, both as the current version's provenance parameters record them (at the top or under `postprocess`), an image without them one frame and one cell; a track's time range is `0` to its duration as `music-metadata` reads it. An anchor outside them exits 2 `invalid_input` naming the selector and the valid range, for example `ag:frames 2-9 is outside version 1 of walk: valid frames are 0-3`, and nothing is written. An anchor the version cannot have (a time range on an image, a frame range on a track, frames of an older version, whose layout no provenance records) exits 2 naming the selector the same way. Bytes that are neither an image whose size these readers give nor a track with a duration exit 2 naming the selector and saying the version's media type could not be measured.

**Status.** A version's status is its latest `assessing` annotation (`approved` or `rejected`). Without one it is `changes-requested` while an `editing` annotation targets it that no version answers and no `resolve` names, else `pending`. The card's `state` is the current (last) version's status.

## Folder index

`index.md` sits in every folder from the library root to each card. The root index carries OKF front matter:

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

Other folders have no front matter. Folders are listed first, then assets by id; a section with nothing in it is left out. Both lists are sorted by code unit, so the same records render the same bytes in any order. Titles and descriptions are card text, which is shared: newlines fold to a space and `\`, `[`, `]`, `<`, `>` and `|` are escaped with a backslash, and each link target is percent-encoded per segment, so card text cannot forge a link. Readers merge duplicated headings and rows left by a union merge, and every row's target is checked by the path rule.

## Folder log

`log.md` sits in every folder that holds cards. It is OKF's history file, newest first under UTC `## YYYY-MM-DD` headings:

```markdown
# Log

## 2026-11-22

- 09:00:00Z answer [Porch lantern](lantern-porch.md): version 2; tail tip darker
- 08:10:00Z bible 2 → 3

## 2026-11-20

- 21:10:00Z pick [Porch lantern](lantern-porch.md): version 1
```

Each line is rendered from an annotation carrying `ag:action` (other than `resolve`): `pick`, `replace`, `approve`, `reject`, `answer`, `card-edit` or `adopt`, with the version number (an `adopt` line carries it too) and the first text body as detail. A hand edit has no annotation and is never logged. The root log also carries one `bible <old> → <new>` line per style bible change. Lines within a day sort by time, then text; duplicated headings and lines from a union merge collapse when the log is normalised.

## Credits report

Every library has a credits report at its root: `credits.report.json` (format `assetgrove-credits/2`) and `credits.report.md`, the same content as a Credits list, a Licences list and an Assets table (`src/library/credits.ts`). It is built from each card's machine fields and the provenance record the card names, never from developer settings. It has no timestamp: the same records give the same bytes.

`credits.report.json` holds `game`, `credits` (every required credit line, sorted, each once), `licenses` (`[{license, assets}]`: how many assets each declared licence covers, sorted by licence; `""` for a card that declares none) and `assets`, one entry per card sorted by card path:

- `asset`, `card` and `origin` (`generated`, `human-made`, `third-party` or `unknown`): a card classified `ai-generated` is `generated` whatever was declared, as an AI source type outranks a declaration ([sheet-import.md](sheet-import.md#declared-origins)); otherwise the declared kind, then the classification;
- `sourceType`: the IPTC code the card's origin declares as its digital source type (`algorithmicMedia`, `digitalCreation`), whether stored as the full IPTC URI or the bare code; null when none is declared or it is `undeclared`. An asset whose `origin` is `unknown` is still listed with what it was declared as. `sourceType` and its Markdown column are part of `assetgrove-credits/2`: a report without them shows every entry as `credits_stale` until `library rebuild` runs;
- `provider` (a generated asset's route provider id, else the origin's `source`; null when there is none) and `models`;
- `license` (the card's declared licence);
- `grants` (each distinct provider grant of its calls: `license`, `plan`, `commercial`, `relabel`);
- `supplierTerms` (the licence and four terms answers of an origin declared or classified third-party, else null);
- `attribution` (the credit lines the asset requires: each call's `outputGrant.attribution` and the origin's `attribution`);
- `storage` (the storage level);
- `creator`: `{type: "model", provider, models}` for a generated asset, `{type: "person", name}` for a human-made or third-party one (`name` is the origin's `source`, the artist or supplier, or null), and null when the origin is unknown;
- `tool`: `{assetgrove, route}`, the Assetgrove version and route of the card's `generated.by` (the provenance's route when it is readable), each null when not recorded;
- `review`: `{status, reviewers}`. `status` is the card's `state` (`approved`, `rejected`, `changes-requested` or `pending`; null when it has none). `reviewers` lists each `verified` entry of the current version other than Assetgrove's QA and a model-written summary, as `{by, method, delegated}`: `by` is `human:developer`, `process:headless:<operator>` or `process:delegated:<person>`, and `delegated` is true when an agent confirmed under that person's delegation;
- `sha256`: the sha256 of the adopted file, the card's `lock.sha256`; null for a restricted asset;
- `animationFamily`: the card's animation family, else null.

The Markdown's Assets table has a column for each. A restricted asset lists only its storage level: no media path, checksum or store. The supplier's verbatim `wording` and the origin's `evidence` are not copied.

A pick, `write-families`, `library adopt` (inside its undo journal), `storage set` and each review or card action (approve, reject, request change, answer, card edit, describe) rewrite the report; `library rebuild` rebuilds it. There is no command that removes an asset. After a person removes an asset's files, `library check` names it and `library rebuild` drops it.

`library check` lists a missing report under `needsRebuild`, which is not a problem; so is a JSON file that holds the same report in another layout, and one whose entries are current but whose licence counts are not (two branches that each add an asset under the same licence). Each asset whose entry differs (added, removed or changed) is a problem `{file: "credits.report.json", code: "credits_stale", reference: <asset id>}`. A `credits.report.md` whose table rows differ gives `credits_stale` on `credits.report.md`, naming each asset row that differs; it has no reference when only other text differs. A `credits.report.json` that is not a report is `credits_invalid`. Line endings are ignored.

## Writes

`pick`, `write-families` and the 3D hand-off (which runs through `pick`) write the library after every hand-off preset check passes and before the target's validator runs ([target-profile.md](target-profile.md#library) sets the root, the game id and whether logs are kept).

- **Asset id.** The spec's `assetId`, or `<assetId>-<animationFamily>` when the spec names an animation family, since each family is its own strip. The card and review record sit beside the media. Before anything is written, an id of `index`, `log` or a view name (`by-kind`, `by-subject`, `by-tag`, `stale`, `runs`, `find`, `like`, `where`, in any case) exits 2 `asset_id_reserved`, and an id already carded in another folder of the library, or carded in the same folder for another media file, exits 2 `asset_conflict`. A spec whose plain `assetId` equals another spec's joined `<assetId>-<animationFamily>` is therefore refused rather than sharing its card. Media outside the library root, or an existing card or review record of the asset that does not parse or names a path outside the root, exits 2 `invalid_input`.
- **One lock.** The whole hand-off holds the library write lock, `assetgrove/library.lock` in the repository's common Git directory (`.git/assetgrove/library.lock`), an exclusive create holding the pid, taken over from a dead process like a run's lock. A second writer while a live process holds it exits 2 `run_in_progress`. A library outside any Git repository locks a file under `<stateDir>/library-locks/` named for the library root's real path instead, the same file `review`, `approve`, `card edit` and `library rebuild` lock, so those writers exclude each other there as they do inside Git.
- **Atomic files.** Every file, media included, is written to a temporary file in its own folder and renamed over the target.
- **Order.** The media and the hand-off's other files, the provenance, then the review record, which is the commit point: the version exists once its entry is written. Then the card, each `index.md` from the library root down, and the folder's `log.md`.
- **Versions.** The version is appended to `ag:versions` with its `sha256`, `provenanceSha256` (when provenance is its own file), `run`, `candidate`, `at` and `confirmation` (`method`, `digest`, and `operator` when headless), with a `moderating` annotation whose `ag:action` is `pick` for the first version and `replace` for a later one. A later hand-off into the same asset id replaces the media at the same path and appends a version; the card's machine fields follow the new version and its person fields and body are kept. Media identical to an older version (not the current one) exits 2 `version_exists` before any write: a version is identified by its sha256, so it cannot be appended twice. A signed image is new bytes each time it is signed, so media whose `contentSha256` (the bytes before signing) is an older version's also exits `version_exists`.
- **The pick form.** A `pick` into an asset that already has a version names that version (number and sha256) in its form, and its sha256 goes into the pick's digest, so a stored confirmation does not outlive a new version. When the working media differs from the card's `lock.sha256` (a Git LFS pointer's oid counts as its bytes), the form warns that replacing it discards an outside change. If the current version is no longer the one the pick confirmed replacing by the time it writes, it exits 2 `version_changed` before any write: the check runs again once the library write lock is held, so of two picks prepared against the same version the second to commit writes nothing. For a replacement the form also lists each hand-off preset's known usage of the asset (`details.usage`, and in the summary), from the presets that declare a `usage` hook (see [extensions.md](extensions.md#engine-presets)): references that resolve to the asset, and references marked `UNRESOLVED` (they resolve to nothing, so they may be the asset) or `UNREADABLE` (the file could not be read). Usage is advisory and outside the digest, so it never changes a stored confirmation; a preset whose scan fails shows `usage unknown`. The scan reads the target and keeps its cache in the state directory, so it leaves the project tree unchanged. `write-families` has no pick form and compares nothing.
- **Candidate annotations.** The candidate's record, `<run>/reviews/<candidate>.review.json` (for `write-families`, `<import>/reviews/<family>.review.json`), when present, is carried into the asset's record: each object target's `source` becomes the media file and its `ag:version` the new version, replies and resolutions follow the ids they name, and each mask or linked file is copied to `<assetId>.review/<sha256>.<ext>`.
- **Card.** The first hand-off sets the person fields from the spec's `fields`: `title` (else the asset id), `description` and `tags`. The `provenance` source is the provenance file, or the manifest that embeds it, when that lies inside the library root.
- **Indexes and log.** Every `index.md` from the root to each card is regenerated from the cards found under the root (dot folders, `node_modules` and `<id>.review` folders are skipped); one whose text is unchanged is not rewritten. The folder's `log.md` is rendered from the review records of the cards in it. The root log keeps its `bible` lines and gains one when the bible version is newer than its latest bible line, or, without one, than the newest bible any card already recorded. `library.log: false` writes no log.
- **Completing a half-finished hand-off.** Re-running the same pick completes it. If the record lacks the version it is appended; if it has it, nothing is appended and only the card, indexes and log are rewritten. Nothing is counted twice.

### Batch picks

`pick --batch <file.json>` (MCP tool `pick_batch`, argument `entries`) picks one candidate of each of several runs with one confirmation. An agent sends the person each run's contact sheet, takes their choices in one reply, then calls `pick_batch` once with every entry. The person confirms the one form; the agent never answers it.

The form lists each entry on its own line: subject, run, candidate and whether it approves an identity lock. Accepting confirms exactly that list, so changed candidate bytes or a changed list exit 2 `plan_changed`. Headless settings answer a batch only where they would answer every entry's pick alone, so a batch with a turnaround pick needs a person.

Up to the first write the batch is all or nothing: an entry that fails its checks writes nothing for the whole batch and is named in `error.message` and `entry`. Then each entry is written as a single pick writes it (card, review record, index, log and hand-off), and the confirmation its review record and provenance carry is the batch's, by its digest. The record's `choices` lists each entry's candidate, and each entry's own `choice` is its candidate. Entries of one target that write the same `atlas-pack` pages share them ([handoff.md](handoff.md)): the last of them writes the pages first, with every entry's sprite, and the others are written after it. A write that fails part-way stops the batch, and the entries written before it stay written (`entries`). When the entry that wrote the shared pages is among them, those pages hold the sprites of the sharing entries not yet written, with no card or review record: the refusal names them in `error.message` and in `unwrittenInAtlas` (`writer`, `entries`, `files`, entries numbered from 1). Pick those entries again, alone or as a batch, once the failure is fixed: each repacks its own sprite in place and writes its records.

## Commands

`library check`, `library rebuild`, `library stats`, `library drift` and `library judge-stale` (`src/library/maintain.ts`, `src/library/stale.ts`, `src/commands/library.ts`) take `--target` and `--profile` (default `<target>/.assetgrove/profile.json`).

- **`library check`** (read-only) reports `problems: [{file, code}]` (files relative to the library root) and exits 6 `library_check_failed` when there are any: `card_missing`, `card_invalid`, `review_missing`, `review_invalid`, `media_missing`, `media_not_lfs` (`git check-attr filter` is not `lfs`; skipped outside a Git repository), `machine_field_mismatch`, `credits_stale` and `credits_invalid` (see [Credits report](#credits-report)), `provenance_unrecorded` (the provenance the card names, a file of its own or a manifest that embeds it, carries a `human-edit` step made on the current version: it describes an adopted edit no version records), `machine_identity` (a card, a review record or the provenance the card names holds this machine's user name or host name as a value, or as the card's `… by <name>` evidence, or its home path: a record that holds them; rewrite the value, for a `sourceDeclaration.declaredBy` to `human:unknown` or the settings' `process:headless:<operator>`, then `library rebuild`; a provenance that holds the home path in a reference's path is rewritten by handing the asset off again, since its media's mark binds its calls), `path_leaves_target` (the provenance the card names holds a source `path` that is absolute or climbs out of the target, such as `../../tmp/…/sheet.png`; a file outside the target is named by its file name and SHA-256 only, so hand the asset off again, which records `name` and `sha256` in its place (a reference path relative to the bible is named by file name too), then `library rebuild`), and `index_*` or `log_*` with `missing`, `mismatch` or `invalid`. With the profile's `animation.facings`, also `facing_missing` for each facing a character lacks, on its first family's card, its `message` naming the subject, action and facing ([animation.md](animation.md#facing)). A Markdown file is a card when its front matter parses and its `type` is `Game Asset`, or when a review record of its id sits beside it; any other Markdown file (notes, a page titled "Game Asset naming rules") is not part of the library. `media_missing` (no file, or a folder, at the card's resource) and `media_invalid` (a file that cannot be read as media) are told apart by the error's type, not its message. Indexes and logs are compared after normalising order and duplicate headings and rows; review records are compared after reading them as the union of their lines. A file that holds the same content in another layout (a union merge, a non-canonical review record) is listed under `needsRebuild` and is not a problem. `kind`, `subject`, `animationFamily`, `action` and `facing` have no record besides the card, so they are kept from it.
- **`library rebuild`** rewrites machine fields, every `index.md` and `log.md`, the credits report and the canonical layout of review records under the library write lock, then checks again; a second run changes nothing. The root log's `bible` lines are read from the existing file and kept, so a root log deleted with its bible lines cannot get them back. Machine fields come from the provenance the current version's records name: the card's provenance source, or, for a version that recorded its own provenance file's sha256 (`provenanceSha256`), the file beside the media holding those bytes; a file that only has the name `<media>.provenance.json` changes nothing. A card that does not parse (`card_invalid`, such as one with merge-conflict markers, or one whose resource or sources leave the library root) keeps its asset's rows in its folder's `index.md` and `log.md` as those files have them, and a review record that does not parse (`review_invalid`) keeps its asset's lines in `log.md`; the rest of each file, and the root log's `bible` lines, are written from the records as usual, so neither loses that asset's rows. The file is reported by name. Picks and review actions of other assets in that folder still succeed and write their own rows the same way (they read a card whose resource or sources leave the root as before, from its card); a pick names each such file under `library.unreadable` (`[{file, code}]`) with a warning. When that folder's `index.md` does not parse either, the unreadable card's rows cannot be read from it, so rebuild and picks leave that `index.md` as it is and report it as `index_invalid`. Once the file is fixed, `library rebuild` brings the projections up to date.
- **`library stats`** gives counts by `kind` and `state`, and `changeRequests`: `total`, `approvedWithinTwoVersions` and their `share`. A change request counts when one of the next two versions after the one it targets is approved.
- **`library drift`** lists `otherVersion`, every asset made under another bible version (an exact count: the card's `bible` differs from the style bible's `version`, read from `--bible`, default `<target>/.assetgrove/art-direction/BIBLE.md`), each with its cached `judgement`; `stale`, those judged to need redoing (see [Staleness](#staleness)); and `modified` ones (the file's sha256, or a Git LFS pointer's oid, differs from `lock.sha256`; a matching pointer is not modified). It is computed from the cards and the cached judgements, calls no model and stores nothing.
- **`library judge-stale`** makes the staleness calls `library drift` reads (see [Staleness](#staleness)). It is a paid command: plan step, forecast, confirmation, run cap and spend ledger.

### Staleness

"Made under another bible version" is compared for equality, never order: a card whose `bible` is not the style bible's current `version` counts, so a bump, a rollback and a renamed version (`spring` to `autumn`) all count, and an asset made under the current version never does. The count is exact and free.

Whether such an asset is stale is a decision, not the version alone: a typo fix in the bible need not mark anything for redoing. `library judge-stale` makes one `bible-staleness` call (decisions role, `perplexity/pplx-decider-v1.2`, $0.001 estimate per call) for each asset and version pair not judged yet. The call is given:

- the bible's change between the two versions: the newest commit of the bible file whose text carries the card's version, diffed against the working file with `git diff` (at most 12,000 characters), introduced as a unified diff whose first character marks each line. When the Git history holds no text of that version, or the diff cannot be made, no change can be shown, so the asset is not judged and no call is made: it stays `unjudged`, `library judge-stale` lists it under `noHistory`, and a later run judges it once the history holds that version;
- the asset's kind, subject and tags;
- its thumbnail (a PNG of at most 512 px, a strip's key frames, a 3D asset's turntable row). An asset with no thumbnail on this machine (a Git LFS pointer, an undecodable file, a GLB with no turntable renders) is not judged and no call is made: it stays `unjudged`, `library judge-stale` lists it under `noThumbnail`, and a later run judges it once its bytes are here.

It answers whether the change means the asset should be redone (probability 0.5 or more is yes). Each answer is cached by the asset's sha256 (`lock.sha256`) and the pair of versions in `<stateDir>/staleness/`, with `history: true` (the call was given the diff from the bible's Git history; an answer cached without one is not read, so the asset is unjudged again), so a later run, `library drift` and the `stale/` view read it with no call. A finished `library judge-stale` run is not returned as it ended: run again with the same request, it runs in its run directory, its journal answering every call it holds, so a lost or moved cache is refilled with no call paid twice. A card with no `lock.sha256` is counted but cannot be judged: it has nothing to cache an answer by, and `--asset` naming it is refused with that reason. Reading `asset://` never makes the call: reads show the exact count and what is cached, and the calls run only in `library judge-stale`, which a person starts.

- **`library adopt`** is described under [Review actions](#review-actions).

## The asset tree

The library is served as `asset://<game>/` addresses, read by one resolver (`src/tree/`): the MCP server's resources (`resources/read`) and the commands `ls` and `cat` (tools `ls`, `cat`) return the same documents. The tree serves the project at `--target` (`mcp`, `ls`, `cat`), or the working directory's Git top level: its `.assetgrove/profile.json`, the profile `init` writes, names the game and library root, and its runs are `.assetgrove/runs`. Reading never picks, spends, edits or waits on a write.

```text
asset://<game>/                          views, counts and the root index.md
  by-kind/<kind>/  by-subject/<subject>/  by-tag/<tag>/  stale/
  runs/  runs/<run>/  runs/<run>/<candidate>
  <asset>/                               the asset's files and machine fields
  <asset>/card  <asset>/provenance  <asset>/review  <asset>/log
  <asset>/image  <asset>/image/full
  <asset>/versions/  <asset>/versions/<n>
```

- **Assets by id.** An asset is found by its card's id (`<id>.md`), wherever its folder; its media, provenance and review record are the paths its card names, each checked by the path rule. A card naming a path outside the library root makes every read of the asset exit 2 `invalid_input`.
- **Folders.** Every folder address returns a JSON document `{address, kind: "folder", children: [{address, name, kind, state?}], next?}` with at most 200 children per read, sorted by name (the root lists its five views first); `next` is the folder address with `?after=<last name>`. The game root carries `counts` and, after the JSON, the root `index.md` as Markdown. A card whose id is a view's name (`by-kind`, `by-subject`, `by-tag`, `stale`, `runs`) has no address of its own, so the tree leaves it out and the root lists it under `reserved`. A view lists asset folders by their own address. `stale/` holds the assets `library drift` calls stale: those made under another version than the style bible's (`.assetgrove/art-direction/BIBLE.md`) that `library judge-stale` judged to need redoing ([Staleness](#staleness)); its document carries `bible`, `otherVersion` (the exact count) and `unjudged`. The game root's `counts` carry `otherVersion` beside `stale`, and an asset's document carries `otherVersion` and `stale`. No read makes a model call. A run folder's `run.state` is read from its `state.json` and lock: `running` only while a live process holds the run's lock, `interrupted` when it was running and its process is gone (a reboot, a kill), `finished` or `failed` as it ended; a run with no `state.json` is `finished`, or `failed` when its `run.json` says `ok: false`, and otherwise `running` or `interrupted` by its lock: the values `assetgrove runs` shows. A run folder lists each staged candidate (`staged` or `picked`) and each one QA filtered out (`rejected`, `c<n>`).
- **Card text.** In JSON documents card text (`title`, `description`, the body) appears only under `sharedText: [{source, text}]`, with `source` `card.title`, `card.description` or `card.body`. The asset folder's `asset` holds the card's machine fields and tags.
- **Files.** `card` and `log` (the asset's own lines, rendered from its review record) are Markdown; `provenance` and `review` are the records' JSON; `image` is a PNG thumbnail of at most 512 px, a strip's key-frame row (frames cut at the `frame` size and `frameCount` its provenance's parameters record, at the top or under `postprocess`, whether the provenance file is the record or a manifest embedding it; a strip without them, or whose frames do not fit the image, shows whole), or for a 3D asset `{path, frames}` with a row of its turntable renders; `image/full` is the file. `versions/<n>` is the version record (its number, sha256, time, run, candidate, confirmation, status and whether it is current) with a thumbnail when the bytes are the working file's, a run candidate's or in the local Git LFS store (`image` says which), and none otherwise. `runs/<run>/<candidate>` is the candidate's QA reasons and cost, with its thumbnail.
- **Size.** A read's encoded content (text bytes, base64 for images) stays at or under 64 KB. A thumbnail shrinks until it fits; content that cannot is replaced by `{address, kind: "file", path, mediaType, bytes, tooLarge: true, limit}`. `cat --out <file>` writes the whole file; it is CLI only, so the read-only `cat` tool never writes. Thumbnails are cached in `<stateDir>/thumbs/`.
- **Listing.** `resources/list` returns the game root, every folder address and every card address, 200 per page by cursor, so an @-mention finds an asset; `resources/templates/list` names the asset, view and candidate address templates. The search paths (`find/`, `like/`, `where/`) belong to the search package.
- **Live.** The server compares the project's cards, review records and run folders before and after each of its own tool calls (and at each progress update) and sends `notifications/resources/updated` for each changed `<asset>/` (a new version or annotation) and `runs/<run>/` (a staged candidate), on a 2025-era connection only to addresses the client subscribed to; a 2026-era connection's `subscriptions/listen` filter decides. It sends `notifications/resources/list_changed` after a `pick` or `write_families` it served, or when the listing changed. Other changes show at the next read. A refused read answers JSON-RPC `-32602` with `data.code` `invalid_input`.

### Facets and staged candidate links

`assetgrove-library://facets` is listed as a JSON resource. It returns
`{game, total, kinds, labels}` for the mounted project: `total` counts library
assets, `kinds` maps each supported kind to its count (including zero), and
`labels` maps canonical tags to asset counts. Aliases collapse to their canonical
label, and a tag counts once per asset. Counts come from current cards, without
rewriting them, building a search index or asking a model.

Staging results carry MCP `resource_link` content for staged candidates. A pick
confirmation's form message also carries `candidateResources` links so the person can
inspect the candidates before answering. Each `assetgrove-candidate://` link
identifies a staged candidate and its recorded sha256; `resources/read` returns
the exact full media bytes covered by the existing pick confirmation, rather
than a thumbnail. It verifies the bytes against that hash on every read and
refuses changed or missing media. The link is an inspection aid, never approval:
the existing sealed confirmation still binds the pick to the candidate bytes.

An audio candidate's preview is its staged master, the file whose sha256 the pick digest
covers; no second file is written. Under the 64 KB encoded read cap the staging result carries
the master as MCP `audio` content. A longer one is a `resource_link` to the `file://` URL of
`<runDir>/<file>`, with its sha256 and size in the description. A candidate whose bytes are
missing or no longer match its record gets no preview. The pick form cannot carry audio, so it
lists `details.previews`, each `{candidate, file, sha256}`, outside the digest. Changing the
bytes of a candidate invalidates its pick confirmation.

Candidate links issued by tool calls last for that server process; listed links
are rebuilt from the mounted project's runs. A read-only mount can inspect those
existing candidates but cannot stage or pick. The 64 KB encoded read limit still
applies: oversized media returns a JSON pointer with `address`, `mediaType`,
`sha256`, `bytes`, `tooLarge: true` and `limit`, not truncated media. A host without
resource-link rendering can use `resources/read`; a host without form
elicitation keeps the existing `confirmation_required` result and
`assetgrove confirm <id>` terminal path. Resource support does not replace human
confirmation.

## Read-only MCP mounting

Run `assetgrove mcp --read-only --target <project>` to mount the library without
exposing edit, generation, paid search or pick tools. The default `mcp` mount
continues serving the full command registry. The read-only mount lists only tools
whose registry effect is read-only, never spends and writes nothing, plus `cat`,
whose file-writing `--out` option is CLI only. Calling an omitted tool directly
is refused; hiding it from `tools/list` is not the authorization boundary.

Every exposed read-only tool has these effects:

| Tool                | Effect                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `ls`                | Lists one library folder and its next-page address.                                                      |
| `cat`               | Reads a resource's JSON, text or media; takes no `out` argument.                                         |
| `library_check`     | Checks records, cards, indexes, logs and media; repairs nothing.                                         |
| `library_stats`     | Counts assets by kind and state and reports change-request outcomes.                                     |
| `library_worklist`  | Lists review notes with their source version and recorded resolution.                                    |
| `library_relations` | Browses version-aware typed sources, dependents and changed source hashes.                               |
| `library_diff`      | Compares committed asset versions, labels, reviews and tracked renditions between two Git revisions.     |
| `library_drift`     | Reads bible-version differences and cached staleness decisions; makes no judgement call.                 |
| `doctor`            | Reports hygiene problems of the target the profile's hand-off presets know of; writes nothing.           |
| `atlas_check`       | Checks committed atlas pages against their index and the picked sprites; offline.                        |
| `intake`            | Hashes an incoming file and reports every asset version it matches, historical ones included.            |
| `runs_list`         | Lists existing runs and their states.                                                                    |
| `runs_show`         | Reads an existing run's request, state, record and journal.                                              |
| `estimate`          | Runs a paid command's free plan step; makes no provider call or ledger entry and writes nothing.         |
| `ops`               | Lists media operations, parameters and engines; executes none.                                           |
| `extensions`        | Lists already loaded extensions and their registered capabilities; installs nothing.                     |
| `settings`          | Reads settings and paths; `check` can read provider limits, without paid generation or settings changes. |
| `spend`             | Reads ledger/cap status or provider limits; spends nothing and writes nothing.                           |
| `search_status`     | With the search extension loaded, reports the existing index, embedder and model status; builds nothing. |

`resources/list`, `resources/templates/list` and `resources/read` remain available
for browsing. Resource reads make no paid calls and never pick or edit a library
asset; the existing thumbnail cache may be populated under the state directory.
Search resources that would invoke search are unavailable on this mount. This
mode controls effects, not filesystem isolation: paths in permitted tool inputs
are local to the server and follow their existing command contracts.

## Review actions

`review`, `approve`, `library adopt` and `card edit` act on the library's records after a pick. Each takes an address: the asset's card, media or review record. `--version` names a version by number or sha256, the current one by default. A candidate is addressed by its run directory and `--candidate`; its record is read and written holding a lock beside it (`<candidate>.review.json.lock`), and a second annotator waits for it rather than losing its line. The library root and the game are found from the root `index.md`, and the log is written when the folder already has a `log.md`. Each holds the library write lock and ends by rewriting the card, the indexes and the log. Tool results carry annotation and card text only under `sharedText`.

- **Review annotations.** `review` appends one annotation: `commenting` for `--comment`, `replying` for `--reply` with its text in `--comment`, `moderating` with `ag:action` `resolve` for `--resolve`, and `assessing` with `ag:action` `reject` for `--reject`. Existing lines never change. It needs no confirmation. A new `--comment` on a version may carry anchors: `--frames <from>-<to>` (or one frame), `--cell <column>,<row>` and `--time <start>,<end>` in seconds, checked as [Anchors](#anchors) says; the result's `annotation.anchor` and its human line show them. `--placeholder` (with `--comment` as an optional note) appends a `tagging` annotation whose body is the tag `placeholder` on the exact version, which marks that version, and only that version, as a placeholder; it takes no `--candidate`, `--reply`, `--resolve`, `--reject` or anchor, and the result carries `placeholder: true`. A release `deliver` refuses a selected placeholder ([transform.md](transform.md)).
- **Work list.** `library worklist` (tool `library_worklist`, read-only) lists every note of the library of `--target`'s profile: each `editing` or `commenting` annotation on a version, sorted by asset, then `created`, then id, with its `state` (`open`, or `resolved` once a version answers it or a `resolve` names it), its anchor, `source` (the version it was written on: number, sha256 and `link`, `asset://<game>/<asset>/versions/<n>`) and, when one is recorded, `resolution`: the answering version (`by: "answer"`, number, sha256, link and its pick `confirmation`), else the `resolve` annotation (`by: "resolve"`, its id under `annotation`, `created`, and `link` `asset://<game>/<asset>/review`, the record that holds it). Every link is built with the tree's own address formatter, so `cat` reads it. `--open` lists only open notes. Note text is returned only under `sharedText`.
- **Approve.** A person confirms it with a pick confirmation whose digest body is `{command, asset, card, candidate, version, head}`; `head` is the last annotation's id and the sha256 of the canonical item lines, so a record that gained a line needs a new confirmation. Under headless settings it exits 8 `confirmation_required` and writes nothing. If the record changes between confirming and writing, it exits 2 `plan_changed`. It appends an `assessing` annotation with `ag:action` `approve` and `ag:confirmation`, then rewrites the card's state, `verified` and `lock`. The manifest's `review` stays pending.
- **Library adopt.** For a file a person edited by hand (`src/library/adopt.ts`): `library adopt <address> --original <file>`, or `--asset <id>` in the library of `--target`'s profile. `--original` is the AI-made version whose sha256 is the card's `lock.sha256`. The free QA checks run again on the edited file; the transparency check follows the asset: partial alpha is refused only when the style (`style.alpha.mode`) of the profile of the run or import that made the asset is `binary` (default `soft`), the error naming the rule and the count of pixels, and a fully transparent pixel is required only when the original (the version being replaced) has one. On an audio asset the edited file must be a WAV, and the free checks are the kind's exact checks that judge a master, `audio:format`, `audio:duration`, `audio:true-peak`, `audio:loudness`, `audio:silence` and `audio:fake-stereo`, run with the spec and profile of the run that made it (its `audio.loudness`, else the developer settings'); `audio:fade` and `audio:loop` judge the recipe's provenance, which a hand edit does not have, so the result's `notRun` names them with that reason. A failure exits 5 `qa_found_nothing`. A person confirms it with a pick confirmation whose digest body is `{command, asset, card, candidate, version, replaces, original, originalSha256, target, run, runRecord, profile, profileSha256, head}`, never under headless settings; the confirmation's summary names the run and the sha256 of the profile that will drive the writes, so a changed run record asks again. `assetgrove confirm` rebuilds it from the card and the original. The edit is then a hand-off of the adopted bytes through `pick`'s path (`src/handoff.ts`), rendered from the run that made the asset: the newest version with a run, whose id must be one path segment (else exit 2), read from `<target>/.assetgrove/runs/<run>` (the record gives the profile, spec, bible version, the candidate's media type and fields and sidecars; a run without the version's candidate exits 2) or, for a family `write-families` handed off, from the import `<target>/.assetgrove/imports/<run>/import.json` (the family's spec and fields, its bounds and palette measured from the edited strip, as `write-families` measures them). A record in neither place exits 2. The hand-off keeps the version's media type: edited bytes that are not that type (a PNG saved over a `.glb`) exit 2, so a GLB, glTF or KTX2 is marked like an image, and a GLB under `profile.model3d` is shaped as at pick. The media is compared with the asset's own file as a real path, so an address through a link or another spelling of the project reaches it. The provenance is the asset's current record (the card's provenance source, else the file or manifest where the profile's layout puts it, inside the library root or not, else the candidate's) with the composite `digitalSourceType`, a `human-edit` step (the original's and the edit's pixel hashes, or an audio asset's sample hashes) and the confirmation; the hand-off adds the metadata step, the signer and the validator's command step. The file gets the IPTC mark `compositeWithTrainedAlgorithmicMedia` and C2PA credentials recording `c2pa.opened` of the original (a `parentOf` ingredient) then `c2pa.edited`. Every file the profile's presets write, the manifest included (so `contentHash` names the adopted version, review pending), is rendered again and read back, and the validator runs under pick's rules: only with an approval tied to its exact command (else exit 8 before any write), without keys, its output redacted. Unlike pick, the validator runs before the library, so a rejection records no version. Every file the adopt writes is read before the first write: the hand-off's files and the library's own (the review record, the card, every `index.md` and every `log.md` it rewrites). A file that is absent is new, and one that cannot be read for any other reason (its permissions, a folder in its place) stops the adopt before anything is written, and is left as it is. A file reached through a symbolic link is written through it, so the link stays a link and the bytes the library records are the bytes at the path the game reads. After a failed adopt (a file write, the read-back (exit 6 `handoff_check_failed`), the validator's error or rejection (exit 6 `validator_rejected`), or the library write), every file it wrote holds its earlier bytes and permission bits again and every file it created is gone, with the folders made for it; a file it wrote where a symbolic link pointed at nothing is that link again: the working file holds the person's edit, the manifest, the preset files, the sidecars and the provenance hold what they held before, and the review record, card, lock, indexes and log are as they were, so no version is recorded and no manifest step or provenance describes one. A failure while putting one file back does not stop the others; the error is the one that made the adopt fail, naming each file that could not be put back and why (a rejection's result lists them as `notRestored`). An adopt stopped before it could put them back (a crash) leaves a provenance whose `human-edit` step was made on the current version; a retry drops that step and the commands recorded after it, and `library check` reports the provenance (`provenance_unrecorded`) when the card names it. Otherwise the version is appended with its confirmation, empty `run` and `candidate` and `digitalSourceType`, with a `moderating` annotation whose `ag:action` is `adopt`, and the log line reads `version N`. A Git LFS pointer exits 2, and a file equal to the current version or to an older one exits 2 `version_exists`.
- **Card edit.** Changes the person fields (title, description, tags, the body and fields Assetgrove does not own). Naming a machine field exits 2 `card_field_owned`. A `describing` annotation (`tagging` when only the tags change) with `ag:action` `card-edit` is appended, and its body names the changed fields; the index and log follow. An edit of `description` or `tags` drops a model-written summary's `verified` entry ([Summaries](#summaries)).

## Change requests

`request-change` records its request as annotations once the spend is confirmed, before the first provider call. Each region becomes an `editing` annotation on the current version. Its target is `ag:version` with `ag:frame` or `ag:view`, `ag:mask`, and a media-fragment selector in percent, `xywh=percent:`: a pixel box converts through the frame's or the image's size, and stays `xywh=pixel:` only on a 3D view, whose render size the record does not know. On an audio asset (one whose kind's media trait is `audio`) a region is a time range, `t=<start>,<end>` in seconds (`t=npt:` too), checked against the version's duration as `review --comment` checks a `t=` anchor, and its selector is that `t=` range. The request is then another round of the kind: the run regenerates from the brief with `From <start> s to <end> s: <note>` added per region, its candidates staged and shown as waveforms on the contact sheet, with no compare sheet. It reads `--bible` or the project's BIBLE.md, as `stage` does. A box or mask on audio, or a time range on an image, exits 2. Its body is the note, plus a SpecificResource linking each copied reference. `ag:run` names the request's run. The version turns changes-requested.

Still edits run the kind's [registered checks](extensions.md#qa-checks) on the edited image before staging. They use the picked asset's source spec and target profile, with `--bible` or the project's `.assetgrove/art-direction/BIBLE.md`. Give `--bible` when the project keeps its style bible at a different path. A core image kind's edit gets its free exact checks, as `library adopt` does: `transparency` (partial alpha fails only under a binary alpha style, and a transparent pixel is required only when the version before has one), `frame-count` (the source candidate's frame layout) and, with a style bible, `palette`. The dry run includes planned model-check calls. A failed exact check or a failed model check with qualifying stability rejects the edit. Other model verdicts remain advisory. The run and command result list rejected candidates and their reasons. They have no staged media and cannot be picked. When every made candidate is rejected, the command returns `qa_found_nothing`.

Each staged candidate is compared with the version before. The comparison itself is free. A pixel has changed when a channel differs by more than 8 of 255. `changed` is the share of all pixels that changed. `outsideChange` is the share of the figure's pixels that changed outside every region, where the figure is every pixel not fully transparent in the version before or in the candidate, less, when the version before has a one-colour opaque border (a turntable render's grey backdrop: at least 90% of its border pixels opaque and within 8 of the border's median colour), every pixel within 8 of that backdrop colour in both images. An opaque image with no such border (a photo) has every pixel as its figure. A small figure on a large canvas, a transparent sprite or an opaque turntable render, is therefore measured against itself, and colour kept under alpha 0 is not a change. Above 0.05, with regions given, the candidate gets the advisory reason `changed_outside_region` (`shadow`, never a filter).

Masks and references are copied to `<assetId>.review/<sha256>.<ext>` beside the record, so the record does not depend on files outside it.

`pick` of one of the run's candidates answers the request. The version is appended with `answers` naming the requests, and a `moderating` annotation with `ag:action` `answer` and no body is written. Which version answered a request lives only in `ag:versions[].answers`; `log.md`'s `answer` line reads `answers #…` from there. Re-running a pick of the same candidate completes it rather than exiting `version_changed`. A candidate made on an older version exits 2 `version_changed`.

## Merges

`index.md`, `log.md` and `*.review.json` are meant for Git's union merge driver, so two branches that write into one folder never conflict; the readers above accept what that driver produces.

## Project labels

Projects can replace free-form tag entry with a shared vocabulary at
`.assetgrove/labels.json` in the project root:

```json
{
  "format": "assetgrove-labels/1",
  "labels": [
    { "name": "prop", "aliases": ["props", "object"] },
    { "name": "light", "aliases": ["lamp", "old-light"] }
  ]
}
```

A label's `name` is its canonical spelling. Aliases match after trimming, Unicode
NFKC normalization and lower-casing. To rename a label, change its name and keep
the old name in its aliases. Each normalized spelling must identify one label;
ambiguous aliases and duplicate names are collisions and block writes.

The file may also list `tileKinds`, the kinds a tile can be labelled with:
`"tileKinds": ["ground", "wall", "object", "water"]`. Without it, those four
are the kinds. A list is not empty and names no kind twice. `import` and `stage`,
which take no target, read the kinds from the nearest `.assetgrove/labels.json` at
or above the directory of their `--profile`: keep the profile inside the project,
since a profile outside it gets the default four. `pick --labels` checks the
labels against the kinds that hold for its `--target`.

`assetgrove library labels --target <project>` (MCP `library_labels`) defaults to
a dry run; `--dry-run` is also explicit. It lists mappings, collisions, unknown
existing values with their cards, unreadable records and affected cards with the
before and after labels. `--apply` repeats the scan under the library write lock
and normalizes known values, removes duplicates and updates folder indexes.
Collisions or unreadable records refuse application before any card is changed.
A second application writes nothing. This operation makes no model call.

`card edit <card> --label prop --label lamp` replaces labels with canonical
`prop` and `light`. The existing `--tag` spelling uses the same resolver. Unknown
new entries are refused; an unknown value already on that card can be retained
until the project owner adds it to the vocabulary. Unknown existing values are
preserved and reported by migration. A project's first pick also validates tags
from its spec against the vocabulary. Without a vocabulary, existing projects
continue accepting their tags.

The same canonical names reach the tree's `by-tag` groups, search indexing,
`find --where label=lamp` (also `tag=lamp`), and MCP browse and search reads. Old
names resolve through their aliases. No read rewrites cards. Model summaries
write only known labels when a vocabulary exists; `card describe` also supplies
the canonical choices to its model. Existing unknown tags are migrated as data,
not discarded as suggestions.

Labels remain solely in OKF's top-level `tags`; there is no parallel `labels`
field, label database or per-asset vocabulary. Vocabulary normalization keeps
human prose, unknown front matter and the card body. For an unchanged machine
summary, it keeps the original operation, model and timestamp and recomputes its
summary digest for the normalized tags. It never restores machine attribution
after a person changed the summary. A subsequent person edit of tags or
description still drops the summary entry; rebuild preserves that decision.

## Typed asset relationships

Each review record's `ag:versions` entry may carry `lineage`, an array of source
references. A source names its relation, its library-relative asset id (the review
record path without `.review.json`), and the exact source version's media hash:

```json
{
  "sha256": "<downstream version's 64-hex hash>",
  "at": "2026-11-19T00:00:00Z",
  "lineage": [
    {
      "relation": "derived-from",
      "asset": "props/lantern",
      "sha256": "<source version's 64-hex hash>"
    }
  ]
}
```

The relations are `derived-from`, `variant-of`, and `part-of`. Each edge points
from a downstream version to a source version. Asset ids use canonical `/`
segments inside the library root; sources must exist in repository review
records. Old versions remain addressable after their asset is replaced. Existing
records without `lineage` have no edges.

A source may instead be a file under the library root, given as `file` (exactly one of
`asset` or `file`) with the sha256 of its bytes:

```json
{ "relation": "derived-from", "file": "src/lantern.aseprite", "sha256": "<file's 64-hex hash>" }
```

A `file` is a canonical library-relative path with `/` segments: not absolute, with no
`.`, `..` or empty segment, and inside the root (`lineage_invalid` otherwise). A file
is not a graph node and need not exist to be valid. `pick` writes this edge, as
`derived-from`, on the version it appends when the candidate is a strip staged from an
editable source (its provenance's `editableSource`), with the source's sha256 at
staging. A pick whose media is already the current version (a source edit that renders
the same strip, such as an edit to another tag or to frame timing) appends nothing, but
replaces that file's edge on the current version with the edited source's sha256, so the
source is not listed in `changedSources` against a version it still matches. The
provenance file written into the target names the source by this library-relative path,
never the absolute path the run recorded. A source outside the library root refuses the
pick with exit 2 before any file is written.

`assetgrove library relations --target <project> --json` (MCP
`library_relations`) reads this graph directly from review records, without an
index or model call. `--asset props/lantern` selects all versions of that asset;
`--sha256 <hash>` selects one exact version. `forward` lists the selected
versions' sources; `reverse` lists versions that directly depend on them. The
full graph's `nodes`, `edges`, `changedSources`, and `affected` remain present
when selecting an asset.

`changedSources` lists edges whose recorded source hash differs from the latest
recorded version of that source asset, including both hashes. `affected` lists
the exact downstream versions reached from those edges, transitively, each with
its recorded source edges and hashes. These lists include historical downstream
versions; they say nothing about whether an asset needs redoing. `library
judge-stale` continues to own editorial judgments.

`changedSources` also lists a file edge whose recorded sha256 differs from the file's
current bytes under the library root, with `currentSha256` the current hash, or `null`
when the file is missing. An unfetched Git LFS pointer counts by its oid. The human
output prints a file source as `file:<path>@<sha256>`.

`library check`, `library rebuild`, and `library relations` report invalid
lineage and every edge participating in a cycle with its review file, exact
`ag:versions[i].lineage[j]` reference, and offending source. They exit 6 when
lineage is invalid. A rebuild preserves the source records and reconstructs the
same graph; it does not silently repair references or infer new links.

## Origin evidence

The machine-owned `origin` field records the classification (`human-made`, `third-party`, `ai-generated` or `unknown`), supplied `declaredKind`, `evidence`, `source` and `license` where present, and the IPTC `digitalSourceType` where known. The `import --origin <origin.json>` intake described in [sheet-import.md](sheet-import.md#declared-origins) supplies the evidence. A declaration is a recorded claim, not verification or approval. An unclassified file remains unknown; a hand edit of generated media remains AI-derived. Rebuild derives this field from the current provenance, keeping the original supplied evidence and licence rather than inferring them from a model or tool name.

## Reviewing committed library changes

`assetgrove library diff --target <repository> --base <ref> --head <ref>` prints a
Markdown report for a pull request. `--json` returns structured changes. Refs are
resolved to commit IDs before reading; only tracked Git blobs are read, including
cards, version stacks, labels (`tags`), review annotations and rendition media.
No checkout, fetch, LFS download, index rebuild or comment posting occurs.

Renditions are tracked media sharing the card's asset prefix (`lamp.small.png`
for `lamp.md`); JSON sidecars and Markdown projections are excluded. The report
includes before/after record values and media hashes. Missing local LFS objects
are explicitly `missing_lfs_object`; corrupt objects are `invalid_lfs_object`.
Neither receives a preview. Available media links name the exact commit and path
on GitHub when the repository has a GitHub origin, or a `git:<commit>:<path>`
object address otherwise. LFS availability reflects this machine's local object
store; identical commits and local objects produce identical output. The command
needs no provider credentials and never grants approval.

## Exact duplicate media

`intake <file> --target <project> [--profile <profile>]` (MCP `intake`) checks incoming
media without writing to the library or calling a model. Its result reports the SHA-256
of the complete bytes and `matches` with `assetId`, `version`, `sha256` and `card`. It compares all recorded versions, including historical versions whose
media is no longer local; a card without a review record uses its lock hash and
version. A version written with a signer also matches the exact bytes it was signed
over (its `contentSha256`, which the match then carries), so a staged candidate whose
unsigned bytes were already admitted is reported. Unreadable unrelated records are skipped, as on library writes. Run
`library check` to find and repair those records. LFS inputs must have validated local
bytes; pointer text is never compared as media. Names, decoded pixels and similarity
rankings do not establish identity: differently encoded or differently credentialled
files are distinct even when they look identical.

Before admitting a staged candidate, `pick` performs the same exact-byte check. When
there are matches, it returns `outcome: decision-required` with the matching asset and
version for each candidate, and writes nothing. Select a candidate and an explicit
outcome:

- `--duplicate existing-version --existing-version <assetId>@<version>` returns that
  matching reference without changing the library.
- `--duplicate keep-separate` admits the candidate through the normal pick path,
  retaining separate cards and review records. It cannot append an older identical
  version to its own asset; select the existing version or exit instead.
- `--duplicate exit` exits without changing the library.

Existing-version and keep-separate require a person's confirmation even with headless
settings. The confirmation includes the candidate, full match set, chosen outcome and
selected reference; changing any of them requires confirmation again. Declining leaves
library data unchanged. A changed match set or staged input after confirmation stops
before admission. Repeating an already completed pick still completes normally.
