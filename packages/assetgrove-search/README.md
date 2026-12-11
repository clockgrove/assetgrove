# @clockgrove/assetgrove-search

The search pack for Assetgrove. It finds the assets a project already has, by words, by an image or by card fields. Before a paid generation it lists near matches, so a person sees whether an asset they own would serve. With the local SigLIP2 model, a search spends nothing.

## Install

In the game's project:

```sh
npx assetgrove extensions add search
```

It installs the version that matches your `@clockgrove/assetgrove`, proposes listing it under `extensions` in the developer settings (installed alone, it loads nothing) and, once a person accepts that change in its form, downloads the model. When the change waits on `npx assetgrove confirm <id>` instead, confirming only lists the pack: then run `npx assetgrove extensions setup search` (or `extensions add search` again) to download the model. Under pnpm, `extensions add` allows the build scripts of onnxruntime-node, protobufjs and sharp (the pack's `assetgrove.allowBuilds`), and declines core's `cbor-extract`; pnpm records both in the project's `pnpm-workspace.yaml`. To do it by hand: `npm install -D @clockgrove/assetgrove-search@<v>` (with pnpm, `pnpm add -D --allow-build onnxruntime-node --allow-build protobufjs --allow-build sharp --allow-build '!cbor-extract' @clockgrove/assetgrove-search@<v>`), list it, then run `npx assetgrove extensions setup search`.

Setup downloads the pinned SigLIP2 files, 689,657,771 bytes (about 690 MB) in all, to `<stateDir>/models` and checks each against the hashes in `src/model-manifest.json`. Queries never fetch a model, so a search exits 2 `invalid_input` until setup has run.

## Use

```sh
npx assetgrove find "red potion"
npx assetgrove find --like asset://<game>/<asset>
npx assetgrove find --where kind=music --where 'durationS<20' victory
npx assetgrove find --outliers asset://<game>/by-subject/<subject>/
npx assetgrove search index
npx assetgrove search status
```

| Command           | What                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `find`            | Ranks by words, by look (`--like`, an asset address or an image file) or by card fields (`--where`). Hits carry the address, rank, source and fields.  |
| `find --outliers` | Ranks a folder's members by how far their look is from the rest, then asks a model which of the most distant are in another art style. A paid request. |
| `search index`    | Brings the index up to date (`--rebuild` starts afresh). A search does this first.                                                                     |
| `search status`   | Reports the store, the embedder, whether the model is installed and what the index was built from.                                                     |

- `--where origin=<kind>` filters by the card's origin: `ai-generated`, `human-made`, `third-party` or `unknown`. `declaredOrigin` matches a declared `human-made` or `third-party` origin even when an AI mark makes `origin` `ai-generated`. `originSource`, `originLicense` and `digitalSourceType` filter too.
- The index is a projection of the library. Deleting the store is safe: the next query rebuilds it.

The [skill's command reference](skills/assetgrove-search/references/commands.md) lists every flag, MCP tool argument and output field.

## Settings

The `search` block of the developer settings ([docs/settings.md](../../docs/settings.md)) configures the pack:

| Key          | Default   | What                                                                                      |
| ------------ | --------- | ----------------------------------------------------------------------------------------- |
| `embedder`   | `"local"` | `local` (SigLIP2), `scripted` (tests) or `route` (a hosted embedder, paid per embedding). |
| `candidates` | `true`    | Whether run candidates are indexed beside picks and the style bible's references.         |
| `folders`    | `[]`      | Absolute paths whose images are indexed too.                                              |
| `nearMatch`  | `true`    | Whether the plan step lists near matches.                                                 |
| `store`      | none      | A shared remote store for the team, built only on the machine with `writer: true`.        |

## Near matches before paid generation

The plan step of `plan`, `stage`, `apply` and `generate-sheet` always says whether it searched, in `nearMatches` (described in [the command reference](skills/assetgrove-search/references/commands.md#near-matches-in-the-plan-step)). With the pack loaded and `search.nearMatch` on, it lists up to three picked assets of the spec's kind, ranked closest to the request: its kind, subject and brief as words, fused with image similarity to its references. The references are the spec's key pose, its subject's identity turnaround and, for `stage` and `generate-sheet`, the bible's subject references for its subject; never the style anchors.

- Only the kind filters, and no similarity number cuts the list. The person at the spend confirmation judges whether one serves.
- The spend form names them; the request digest leaves them out. A failed search never stops the plan.
- With no pick of the kind, nothing loads the model.
- With a hosted embedder nothing is embedded before the person confirms. The list then searches the index as it stands, by stored vectors and full text.

## Limits

- Search is unavailable on Intel Macs (exit 2 `extension_unavailable`): LanceDB and onnxruntime-node do not build for darwin-x64.
- A shared index exposes embeddings to whoever can read its bucket.

## Extension API

The package declares `"assetgrove": { "api": 3 }` and a peer range on `@clockgrove/assetgrove`; core refuses it when the installed core is outside that range. It imports core's search types only as types, so the built package needs nothing from core at runtime. The contract is [the search slot](../../docs/extensions.md#the-search-slot).

Tests import core's pack test kit, `@clockgrove/assetgrove/testing`, and run with `node --conditions=assetgrove-source`.
