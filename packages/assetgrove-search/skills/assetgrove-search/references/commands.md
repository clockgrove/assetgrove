# Assetgrove search commands

One section per command: its usage, flags, and the MCP tool that serves it with its arguments. Every command takes `--help` and `--json` and needs the search package listed in the developer settings. A free request writes only under the state directory: the index and the sheet; a paid one also its run directory under `--runs`.

With the local model nothing spends, except `find --outliers`. With a hosted embedder (`search.embedder: "route"`), `search index` and a `find` with words or an image file are paid requests too. A paid request takes:

- `--dry-run`: print its plan and forecast;
- `--cap`: the run's cap, at most `caps.runUsd`;
- `--work-item`: the spend ledger's work item;
- `--runs`: where its run directory goes;
- `--round`: part of its digest.

It asks one spend confirmation and reserves each call against the caps. Run again, it answers from its run's journal and pays nothing twice. Everything else answers from stored vectors and spends nothing.

An index built by another embedder exits 2 `embedder_changed` until `search index --rebuild`.

### `find`

```text
find [words] [--like <address|path>] [--where <filter>...] [--source <source>...] [--game all] [--limit 20] [--outliers <set>] [--target <dir>] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Searches the library of the project at `--target` (default: the working directory's Git top level).

- **Words** rank by Reciprocal Rank Fusion over the image vector, the card-text vector and full text.
- `--like` ranks by look against an `asset://` address's indexed image or an image file. With words too, every ranking is fused.
- `--where` keeps rows whose fields match: `field=value`, `!=`, `<`, `>` or `tag=value`. Fields: `kind`, `subject`, `state`, `bible`, `license`, `origin`, `declaredOrigin`, `originSource`, `originLicense`, `digitalSourceType`, `source`, `game`, `id`, `address`, `path`, `view`, `form` (a music card's `track` or `cue`), `title`, `mediaType` and `mediaStatus`. Numeric fields also take `<=` and `>=`: `width`, `height`, `durationS` (a WAV's measured duration) and `tempo` (a music card's bpm); a row without the value never matches. An unknown field exits 2 `invalid_input`.
- On `bible`, `<` and `>` order values as versions (`v3` before `v10`), so `bible<10` keeps bibles 1 to 9. Other string fields compare character by character.
- An audio asset is found by its card text and fields: `find victory --where kind=music --where 'durationS<20'`.
- `--source` keeps `pick`, `reference`, `candidate` or `folder` rows before ranking. `--game all` searches every game in the store. `--limit` caps the hits.

Returns `{hits: [{address, rank, score, source, path, view, fields, sharedText}], fresh, builtFrom, sheet}`: one hit per asset at its best view, card text only under `sharedText`. `sheet` is a PNG of the hits numbered by rank, which the tool also returns as image content.

The index is brought up to date first. `fresh` is false when it was not:

- while another process is writing it;
- under a hosted embedder, for a find that is not a paid request.

`fresh` is also false for a shared index when, since the commit it was built from, a file changed under the library root, the style bible or its references. A commit that touches only code keeps it fresh.

**`--outliers <set>`** replaces the search and ignores the other search options. `<set>` is an `asset://` folder: the game root, `by-kind/<kind>/`, `by-subject/<subject>/`, `by-tag/<tag>/` or `stale/`.

1. The index ranks every member with an indexed image by its mean cosine distance to the others, most distant first, with no cut. It embeds nothing; a member not yet indexed is listed under `unranked`.
2. The most distant members get one `style-outlier` decision each (role `decisions`). That is up to five, always leaving one typical member; a set under three gets none. Each decision sees the member's image, a contact sheet of up to eight least-distant members, and the bible's world, axes and Do's and Don'ts. It answers: is this drawn in a different art style?
3. The yes answers are listed. Distance alone is never the verdict: it tracks subject and pose as much as style.

It is a paid request under every embedder. It returns `{set, members, outliers: [{address, distance, probability}], ranking: [{address, distance, differentStyle?, probability?}], unranked, typical, notJudged, spentUsd}`. `notJudged` lists distant members whose image is not on this machine (a Git LFS pointer). The human output prints the whole ranking, then the unranked members, and counts both on its last line.

MCP tool: `find`, arguments `words`, `like`, `where`, `source`, `game`, `limit`, `outliers`, `target`, `cap`, `workItem`, `runs`, `round`.

### `search index`

```text
search index [--rebuild] [--target <dir>] [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Waits for the index's write lock and indexes what changed, embedding only content it has not seen. `--rebuild` starts the local index afresh. With a hosted embedder it forecasts one embedding per new image view and card text.

With a shared store and `writer: true` it also builds the shared index from pick and reference rows. It exits 2 `invalid_input` while anything under the library root differs from HEAD. With `writer: false` it never writes the shared store.

MCP tool: `search_index`, arguments `rebuild`, `target`, `cap`, `workItem`, `runs`, `round`.

### `search status`

```text
search status [--target <dir>] [--json]
```

Reports the local store, the embedder, whether its model is installed, what the index was built from, and the shared store with whether it is fresh for this HEAD. Reads only.

MCP tool: `search_status`, arguments `target`.

### `extensions setup search`

```text
assetgrove extensions setup search [--json]
```

Downloads GroveIndex's pinned model to `<stateDir>/models` from Hugging Face, else GroveIndex's release `models-siglip2-base`, and checks each file's sha256. A failed download or a mismatch exits 4 `provider_error`. Needs no project.

MCP tool: `extensions_setup`, argument `name` (`search`).

## Near matches in the plan step

The plan step of `plan`, `stage`, `apply` and `generate-sheet` returns `nearMatches: {searched, reason?, libraryCount, considered, matches, sheet?}` in `--json`, dry runs, MCP and spend forms:

- `libraryCount`: picks in the library; `considered`: those of its kind.
- `searched: false` carries `reason`: `pack-off` (package not loaded), `setting-off` (`search.nearMatch: false`), `library-empty` (no pick of the kind), `platform` (with `platform`) or `model-missing` (with `fix`).
- `matches`: each `{address, rank, score, kind, subject, title?, why}`, `[]` when nothing ranks; `why` is `{words, references}`: whether words ranked it, which reference images it resembles.
- `sheet`: their contact sheet. A failed search sets `searchError` beside it.

## Search paths in the asset tree

While the package is listed, the server adds three resource templates under the game root. Each runs the same search as `find`, never spends, writes no sheet, and returns `{address, hits, fresh, builtFrom}`.

| Template                        | Same as                              |
| ------------------------------- | ------------------------------------ |
| `asset://<game>/find/{words}`   | `find "<words>"`                     |
| `asset://<game>/like/{asset}`   | `find --like asset://<game>/<asset>` |
| `asset://<game>/where/{filter}` | `find --where "<filter>"`            |

Percent-encode each segment (`find/red%20lantern`, `where/kind%3Dsprite`). A path takes one value; use the `find` tool for several filters, sources or a limit. `find`, `like` and `where` are reserved asset ids.
