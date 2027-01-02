# Provenance and source declarations

## Model edits

Read the mark from the input used for the edit, such as a key pose or a music master. A style reference guides new work and contributes no edited material. Combine the edited source type (undeclared if absent) with generated media. Only a fully model-generated source stays fully generated. Every other result is composite because the model contributed to existing work. Mark the file with the result recorded in provenance. Keep source declarations for attribution and supplier terms. The result type takes precedence when classifying the card and credits.

Each still change carries forward every recorded `human-edit` once. A later model round replaces the previous round’s processing steps but retains the evidence for the composite mark.

Model source hashes identify the file a person can verify. Hash the supplied GLB before decoding meshopt geometry for inspection or editing. For staged inputs, verify the main file and side files before decoding. LOD and pick decode meshopt geometry in every GLB together so both operate on the same geometry. LOD records the verified candidate digest.

## Finding a picked record

Every hand-off stores the target-relative record path and library root on the current review version, including adoption and repeat picks of identical bytes. Layouts can depend on transient run or spec values. Read the stored file inside the target, falling back only for older versions to the card source and then the adjacent sidecar. In a marked project the resolved record must also stay inside the outermost Git or Assetgrove root below home. A library can have its own marker while the enclosing project holds its manifests. A stored file without a record must stop a send because its source restrictions are unknown.

A file-only lookup can recover the asset from the current review annotation when its card is missing or unreadable. For older versions without a stored path or card source, adoption and change requests retain the profile lookup so an existing external record survives the upgrade. When an adopt renders a run-dependent record destination, it uses an edit identifier derived from the media path and replaced version. This keeps separate edits from sharing an empty run name while leaving run history unchanged.

Hand-off can omit the separate file wherever a manifest embeds the whole record. Readers therefore search the selected file from its root through objects and arrays in depth-first order, without a depth cutoff. Take the first object with a `models` array and string fields `route`, `bibleVersion`, `license` and `finishedAt`. A profile can copy the route and models into a summary before the record, so those two fields alone cannot identify it. Each reader checks the fields it uses.

## Call routes

Journals, approvals and grants compare `provider:operation:model` verbatim. Any field can contain colons, so reports remove the exact `:operation:model` suffix using the recorded call and take the gateway vendor from its model. Credits and the manifest’s `maker` use the last call whose media contributed to the file because later attempts can be discarded. `relight.selected` counts lighting rounds from one, excluding empty retries. Zero keeps the original picture. A local `rerig` keeps the mesh and discards provider rigging and clips. Vision, planning and decisions only read or guide the work. Extension calls record whether they make media so rebuilding credits needs no extension installed. With no identifiable maker, credits retain the first call and route fallbacks.

## Provenance is bound to its media

`lod`, `rig` and `look-dev` (`--model` with `--provenance`) and `fix-frame` read the record whose calls carry the licence grant hand-off checks. So it must be the record of the media it is named with (`src/provenance-binding.ts`). The file cannot vouch for itself, so the check reads evidence outside it first:

- **The media's mark.** Hand-off and `fix-frame` write `assetgrove:callsSha256`, the sha256 of the record's `calls` as canonical JSON, into the mark (XMP namespace `https://assetgrove.dev/ns/xmp/1.0/`; for glTF, the `KHR_xmp_json_ld` packet). When the mark carries it, the record's calls must hash to it.
- **The library review record** (`<assetId>.review.json`). A version listing the media's sha256 with a `provenanceSha256` must list this file's sha256.
- **The run record** (`run.json`). A candidate staging the media's sha256 must have this record as its provenance.

Raw `op` and `recipe` records have `generator: "transform"` and no `binding`. Readers match one of their outputs by pixels for `fix-frame` or by file SHA-256 for `rendition`. A frame fix keeps the generator, so the presence of `binding` takes precedence even if the binding is malformed.

Every generation record Assetgrove writes beside media carries `binding`: `mediaSha256` (the exact bytes) and `recordSha256` (the record without `binding`). Hand-off binds last, after the mark and any content credentials rewrite the file. A binding is a pair of digests, not a signature.

**Acceptance.** Outside evidence naming this exact record accepts it. A record nothing outside names needs its binding to hold. Every model in the mark's IPTC `AISystemUsed` must also be a call's model, or an imported strip's sheet tool. Anything else exits 2 `provenance_mismatch` before any spend, naming the media and the file. When the record has no binding, the message names the command that hands the media off again (`pick`, `write-families --import` or `fix-frame`).

## Local sources

`stage-source` takes `sourceFile.use` (or `editableSource.use` for Aseprite) from the same read that reports `localImages`. This keeps the staged record and the command result in agreement when a sheet inherits a local mark from the project bible or a prior record. Later reads check both records so the strip retains the mark even without the original bible. An explicit `#use=local` takes precedence. Staging sends no pixels to a model, so a local mark never prevents staging.

Everything made from a local model, picture or sound is local, because it holds the same content: a rendered strip or facing, a transformed or mixed sound, a run's renders, previews and detail-level files, and a sheet that shows it beside other pictures. The record is what carries the mark, so each writer puts `use: local` on the source it names, and a sheet written outside a run gets a provenance file beside it. One reader, `madeFrom` in `src/local-use.ts`, finds the record for every kind of output. A new kind of output is added there, so that no command needs its own lookup.

A picked asset's side files are named after it (`prop.lod1.glb`) and have no record of their own, so they take the asset's. A file with its own card does not.

The plan step refuses a request that would send a local file, music parents and references included, so nothing is reserved or confirmed for a request that cannot run. The call layer checks pictures and sounds again, in case a plan step missed one.

## Source declarations for 3D models

The mark and the provenance must agree when a pick reads the model back. So `lod`, `rig` and `look-dev` accept an IPTC short code such as `digitalCreation` or its full URI in `digitalSourceType` and record the URI. An unknown value exits 2 at input.

## The exact provenance checks, and what no check can catch

A record with no calls is refused, bound or not, when the mark records calls, or when the mark or content credentials (`softwareAgent`) name a model the record does not account for. `fix-frame` with no record refuses a strip whose mark records calls, because a new record would drop them and their grant.

**What no check can catch.** A record whose binding is recomputed after its calls are edited, on unmarked media with no library or run record beside it. Nor can a check tell outside media from Assetgrove media whose mark is stripped and whose calls are emptied with the binding. Records are editable files, and a person confirms every hand-off.

## Media made outside Assetgrove hands off, with any unchecked licence stated

A record with no calls, on media whose mark names no calls and no model, hands off marked `madeOutsideAssetgrove: true`. `fix-frame` drops the mark when it adds a call.

**Such a record may be as short as `{ "calls": [] }`.** `rig`, `lod` and `look-dev` state what it leaves unsaid as `stage-source` states it of a file: route `source:file`, bible `none`, no model, cost 0, and the time it is read. So the run they stage hands off and its card is whole. They state no licence: hand-off declares the target's. A `costUsd` that is not a number exits 2.

**Nothing guesses a source type.** When neither the record's `digitalSourceType` nor the model's own mark declares one, `rig`, `lod` and `look-dev` exit 2 before any call or run, naming the field with an example. `pick` would refuse the run, and a guess would put on the card a source nobody stated. Assetgrove's own candidates and hand-offs carry both.

**Media another tool marked as model-made hands off, with the unchecked licence stated.** When the digital source type is `trainedAlgorithmicMedia` or `compositeWithTrainedAlgorithmicMedia`, the record gets `modelMadeOutsideAssetgrove: { digitalSourceType, licenceGrantChecked: false }`. It is derived from the media on every check, never read from the file. `pick`'s confirmation warns of it and lists the candidates as `licenceGrantUnchecked`. Refusing such media would block another tool's model in `lod`, `rig` or `look-dev`; the person confirming decides.
