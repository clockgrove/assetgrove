# @clockgrove/assetgrove-search

The search pack for Assetgrove: it finds the assets a project has already picked, by words or by an image, and lists the near matches before a paid generation, so a person sees whether an asset they already own would serve. It indexes the library's picks, the style bible's references and run candidates with a local SigLIP2 model, so a search spends nothing. Core never imports it; it loads only when listed in the developer settings.

## Install

```sh
npm install -D @clockgrove/assetgrove-search@<v>
```

`<v>` is the version on npm, the same as `@clockgrove/assetgrove`. Then list the pack under `extensions` in the developer settings:

```json
{ "extensions": ["@clockgrove/assetgrove-search"] }
```

Installing it alone loads nothing. Then download the model once:

```sh
npx assetgrove extensions setup search
```

Setup downloads the pinned SigLIP2 model (about 655 MB) to the state directory and checks every file against hashes the pack ships. Queries run with remote models off, so a search exits 2 `invalid_input` until setup has run.

## Use

```sh
npx assetgrove find "red potion"
npx assetgrove find --like asset://<game>/<asset>
npx assetgrove find --where kind=music --where 'durationS<20' victory
npx assetgrove search index
npx assetgrove search status
```

- `find` ranks by words, by look (`--like`, an asset address or an image file) or by card fields (`--where`). Hits carry the address, rank, source and fields. `--source` limits it to picks, references, candidates or folders, and `--limit` caps the hits.
- `search index` brings the index up to date (`--rebuild` starts afresh). A search does this first, so running it yourself is for checking or warming the index. Deleting the store is safe: the next query rebuilds it.
- `search status` reports the local store, the embedder, whether the model is installed and what the index was built from.

The pack's [skill](skills/assetgrove-search/SKILL.md) lists every flag, what each command writes and its exit codes.

## Near matches before paid generation

`search.nearMatch` is in the `search` block of the developer settings ([docs/settings.md](../../docs/settings.md)), and its default is `true`.

With the package loaded and `search.nearMatch` on, the plan step of `plan`, `stage`, `apply` and `generate-sheet` lists up to three picked assets in `WorkPlan.nearMatches`, with a sheet, ranked closest to the request: its kind, subject and brief as words, fused with image similarity to its references (the spec's key pose, its subject's identity turnaround and, for `stage` and `generate-sheet`, the style bible's subject references tagged with the spec's subject and look; never the bible's style anchors). Only the kind filters. No similarity number cuts the list, because any number would be calibrated on one library's art; the person looking at the spend confirmation is the one who can judge whether one serves. The spend form names them; the request digest leaves them out.

With a paid (hosted) embedder nothing is embedded before the person confirms: neither the request nor library files not yet indexed. The list searches the index as it stands (reported not fresh), by stored vectors and full text only, and a reference counts only when an indexed file has the same bytes.

## Extension API

The package declares `"assetgrove": { "api": 3 }` and a peer range on `@clockgrove/assetgrove` that the installed core must satisfy, or core refuses it. It imports only from core's public exports: the search types from `@clockgrove/assetgrove/extension` (type-only, so the built package needs nothing from core at runtime) and, in its tests, the pack test kit `@clockgrove/assetgrove/testing` (a temporary project, core's CLI and MCP server, and the conformance suite in `test/conformance.test.ts`). It keeps no copy of core's contract. The tests run with `node --conditions=assetgrove-source`, which resolves the linked core to its TypeScript source; the same condition is in `tsconfig.json` for `tsc`. The contract is described under [the search slot](../../docs/extensions.md#the-search-slot).
