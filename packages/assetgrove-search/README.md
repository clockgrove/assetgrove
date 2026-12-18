<img src="https://media.githubusercontent.com/media/clockgrove/assetgrove/main/docs/img/icon.png" alt="Assetgrove logo" width="96">

# @clockgrove/assetgrove-search

Find the assets a project already has, by words, by an image or by card fields, before you pay to generate another.

This is a pack for [Assetgrove](https://www.npmjs.com/package/@clockgrove/assetgrove). Before a paid generation it lists near matches, so a person sees whether an asset they own would serve. With the local SigLIP2 model, a search spends nothing.

**Pre-1.0.** This is a release candidate (`1.0.0-rc.N`, published on the `next` tag). Names and options may change before 1.0.

## Requirements

- Node 24 or later (26 recommended).
- `@clockgrove/assetgrove`, installed beside it (a peer dependency).
- Not on Intel Macs (exit 2 `extension_unavailable`): LanceDB and onnxruntime-node do not build for darwin-x64.
- A one-time model download: the pinned SigLIP2 files, 689,657,771 bytes (about 690 MB) in all, saved to `<stateDir>/models` and checked against pinned hashes.

## Quick start

In your game's repository:

```sh
npm install -D --save-exact @clockgrove/assetgrove@next
npx assetgrove extensions add search
```

It installs the pack at the version your core loads, proposes listing it under `extensions` in the developer settings and, once a person accepts that change, downloads the model. If the change waits on `npx assetgrove confirm <id>`, confirming only lists the pack: then run `npx assetgrove extensions setup search` to download the model. Queries never fetch a model, so a search exits 2 `invalid_input` until setup has run. Under pnpm the command allows this pack's `assetgrove.allowBuilds` and declines `cbor-extract` unless `pnpm-workspace.yaml` decides it.

### Claude Code and the MCP server

```sh
npx assetgrove keys --harness claude-code --providers vercel-ai-gateway
```

This asks for your provider key without echo and registers the MCP server, `npx assetgrove mcp`, in Claude Code. Quit and start Claude Code again: the search commands and the `assetgrove-search` skill then work through it. Other harnesses are in the [keys guide](https://github.com/clockgrove/assetgrove/blob/main/docs/keys.md).

## What's in the box

```sh
npx assetgrove find "red potion"
npx assetgrove find --like asset://my-game/red-potion
npx assetgrove find --where kind=music --where 'durationS<20' victory
npx assetgrove find --outliers asset://my-game/by-subject/potion/
npx assetgrove search index
npx assetgrove search status
```

| Command           | What                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `find`            | Ranks by words, by look (`--like`, an asset address or an image file) or by card fields (`--where`).                                                   |
| `find --outliers` | Ranks a folder's members by how far their look is from the rest, then asks a model which of the most distant are in another art style. A paid request. |
| `search index`    | Brings the index up to date (`--rebuild` starts afresh). A search does this first.                                                                     |
| `search status`   | Reports the store, the embedder, whether the model is installed and what the index was built from.                                                     |

- `--where origin=<kind>` filters by the card's origin: `ai-generated`, `human-made`, `third-party` or `unknown`.
- The index is a projection of the library. Deleting the store is safe: the next query rebuilds it.
- Every flag and output field is in the [command reference](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-search/skills/assetgrove-search/references/commands.md).

### Settings

The `search` block of the [developer settings](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md) configures the pack:

| Key          | Default   | What                                                                                      |
| ------------ | --------- | ----------------------------------------------------------------------------------------- |
| `embedder`   | `"local"` | `local` (SigLIP2), `scripted` (tests) or `route` (a hosted embedder, paid per embedding). |
| `candidates` | `true`    | Whether run candidates are indexed beside picks and the style bible's references.         |
| `folders`    | `[]`      | Absolute paths whose images are indexed too.                                              |
| `nearMatch`  | `true`    | Whether the plan step lists near matches.                                                 |
| `store`      | none      | A shared remote store for the team, built only on the machine with `writer: true`.        |

### Near matches before paid generation

The plan step of `plan`, `stage`, `apply` and `generate-sheet` says whether it searched. With `search.nearMatch` on, it lists up to three picked assets of the spec's kind, ranked closest to the request. The person at the spend confirmation judges whether one serves. A failed search never stops the plan. With no pick of the kind, nothing loads the model. A shared index exposes embeddings to whoever can read its bucket.
