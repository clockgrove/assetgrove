# Storage, links and run archives

Read this to keep media private, move it between machines, free disk space, share a review link or archive runs. Each asset has a storage level, `public`, `private` or `local`, never looser than its origin's terms allow; public media is in Git LFS. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments. See [docs/storage.md](https://github.com/clockgrove/assetgrove/blob/main/docs/storage.md).

## Contents

- [Which command](#which-command)
- [Commands](#commands): [`storage set`](#storage-set), [`storage push`](#storage-push), [`storage fetch`](#storage-fetch), [`storage status`](#storage-status), [`storage whoami`](#storage-whoami), [`storage pin`](#storage-pin), [`storage unpin`](#storage-unpin), [`storage evict`](#storage-evict), [`storage share`](#storage-share), [`storage prune`](#storage-prune), [`runs push`](#runs-push), [`runs fetch`](#runs-fetch), [`runs remove`](#runs-remove)

## Which command

| Need | Use |
| --- | --- |
| Keep an asset out of the public repository | `storage set --level private` or `local`, then `storage push` |
| Media missing before a build | `storage fetch` |
| Where is it, and who am I to the store? | `storage status`, `storage whoami` |
| Free disk space | `storage evict`; `storage pin` keeps an asset here |
| Show someone one version | `storage share` |
| Delete unused stored media for good | `storage prune` |
| Keep a run after this machine or cloud session is gone | `runs push`, then `runs fetch` elsewhere |

A person confirms `storage share`, `storage prune --apply` and `runs remove --apply`, whatever is delegated: a link discloses private media, and without versioning a deletion is permanent. An archived run includes its prompts and unpicked candidates, so push only a run they want kept.

## Commands

### `storage set`

```text
storage set <asset> --level <level> [--target <target directory>] [--profile <profile.json>] [--json]
```

Sets a picked asset's storage level (`public`, `private` or `local`); a looser level than the card's exits 2 `storage_level_looser`. A restricted level lists the media in the card's `storage.files` and adds it to the managed block of `<target>/.gitignore`. Media Git already tracks goes under `tracked`.

MCP tool: `storage_set`, arguments `asset`, `level`, `target`, `profile`.

### `storage push`

```text
storage push [--target <target directory>] [--profile <profile.json>] [--dry-run] [--json]
```

Copies each private asset's media to the store `storage.store` names (a Git address, or `{ "use": "<name>" }` of an entry of `storage.stores`), as `sha256/<hex>`, after checking it against the card; local assets are skipped. No store exits 2 `storage_unset`; a store declared `"access": "read"` exits 2 `storage_denied` before it is touched; nested storage folders or an unknown scheme exit 2 `settings_invalid`. A missing file exits 6 `storage_missing`, differing bytes 6 `storage_checksum`.

Returns `store`, `objects` and `present` (each `{sha256, size}`), `bytes`, `pushed` and `assets`. `--dry-run` asks the store only `has` and moves nothing.

MCP tool: `storage_push`, arguments `target`, `profile`.

### `storage fetch`

```text
storage fetch [--target <target directory>] [--profile <profile.json>] [--dry-run] [--json]
```

Writes each private asset's media missing or differing here, from the store, after checking the copy (else exit 6, writing nothing), and fills a public asset's Git LFS pointer through Git LFS. A store that refuses exits 2 `storage_denied`, `storage_unauthenticated` or `storage_expired`. Local assets go under `local`. Run it before a build needing the media.

Returns `store`, `objects` (`{path, sha256, size}`), `bytes`, `fetched`, `present`. `--dry-run` reads only local files and moves nothing.

MCP tool: `storage_fetch`, arguments `target`, `profile`.

### `storage status`

```text
storage status [--remote] [--target <target directory>] [--profile <profile.json>] [--json]
```

Shows each asset's media files: `hydrated`, `pointer` or `missing`, whether the machine cache holds it (`cached`) and whether it is `pinned`, each object's `size` when recorded, the private `store` (null when none), plus the cache's size and limit. `--remote` asks the store each asset's level sends it to (network) and adds `remote`: `held`, `missing`, `denied` (with `mayBeAbsent` when the object may also be absent), `unknown` or `none`; an unset credential variable or a refused environment exits 2 `settings_invalid` before the store is asked.

MCP tool: `storage_status`, arguments `remote`, `target`, `profile`.

### `storage whoami`

```text
storage whoami [--target <target directory>] [--remote] [--probe-write] [--json]
```

Shows the identity the store uses and what it may do: `uri` (any password removed), `scheme`, `identity`, `auth`, `access`, `store`, `credentialSource` (variable names only), and each operation's state with how it was learned. `--remote` probes `has`, `get` and `list`; `--probe-write` writes one fixed object (`probe`, with `present`: whether it was already in place); a read-only MCP server does not offer it. A denial that may hide a missing object carries `mayBeAbsent`.

MCP tool: `storage_whoami`, arguments `target`, `remote`, `probeWrite`.

### `storage pin`

```text
storage pin <asset> [--target <target directory>] [--profile <profile.json>] [--json]
```

Marks the asset's media objects (each sha256) to stay on this machine, in `<stateDir>/storage/pins.json`.

MCP tool: `storage_pin`, arguments `asset`, `target`, `profile`.

### `storage unpin`

```text
storage unpin <asset> [--target <target directory>] [--profile <profile.json>] [--json]
```

Removes the marks `storage pin` set for the asset's media.

MCP tool: `storage_unpin`, arguments `asset`, `target`, `profile`.

### `storage evict`

```text
storage evict <asset>... [--cache] [--target <target directory>] [--profile <profile.json>] [--json]
```

Frees disk space, only for objects the store provably holds. Public media is checked by pushing its object id with `git lfs push`, then becomes a pointer kept out of this clone's `lfs.fetchexclude`; private media is deleted from the working tree and stays in the cache. A pinned file (2 `storage_pinned`), changed bytes or a public file without a matching staged LFS pointer (6 `storage_checksum`), an object the store lacks or holds corrupt (6 `storage_missing`, 6 `storage_checksum`), a symbolic link or a path leading out of the library (2 `storage_path_unsafe`), a private card without `storage.files` or a local asset refuses it before any write. With `storage.lfs.access: "read"`, nothing is uploaded. Pointer or missing files are listed under `skipped`; returns `evicted`, `skipped`. `--cache` releases the private cache's unpinned objects the store holds, prunes public LFS objects the remote holds (reachable or not; pinned objects stay), and deletes the git store's partial clone.

MCP tool: `storage_evict`, arguments `assets`, `cache`, `target`, `profile`.

### `storage share`

```text
storage share <asset> --until <time> [--target <target directory>] [--profile <profile.json>] [--json]
storage share --list [--json]
```

Returns a signed read link for one version. Give an absolute expiry with a time zone, up to seven days on S3 or R2. Anyone with the URL can read private media. Only a person confirms it, since it discloses private media (exit 8 `confirmation_required`). Delegation cannot answer. `--list` shows unexpired local records without URLs.

MCP tool: `storage_share`, arguments `asset`, `until`, `list`, `target`, `profile`.

### `storage prune`

```text
storage prune [--target <target directory>] [--repo <path>] [--apply <report>] [--json]
```

Lists unreferenced media hashes and sizes, saves the report in developer state and returns its digest. Repeat `--repo` to cover every mapped repository. Update local refs first. Forks and outside clones are invisible.

Only a person can confirm `--apply` for that digest. Check store, count, bytes and versioning. Without versioning deletion is permanent. Apply skips newly referenced or rewritten objects and lists individual refusals.

MCP tool: `storage_prune`, arguments `target`, `repo`, `apply`.

### `runs push`

```text
runs push <r-16hex> [--runs <dir>] [--json]
```

Archive a run from the runs directory to the separate `storage.runs` store. Only push a run the user wants to share, including prompts and unpicked candidates. Push verifies existing media before reuse. Save the returned `snapshot` digest.

MCP tool: `runs_push`, arguments `run`, `runs`.

### `runs fetch`

```text
runs fetch <r-16hex> [--runs <dir>] [--snapshot <digest>] [--json]
```

Restore an archived run from `storage.runs` into a new directory under `--runs`. Use `--snapshot` with the digest from push to choose among versions. Fetch needs read access and only lists snapshots when no digest is given. Pass the restored directory to `pick`.

MCP tool: `runs_fetch`, arguments `run`, `runs`, `snapshot`.

### `runs remove`

```text
runs remove <run> [--json]
runs remove --before <time> [--json]
runs remove --apply <report> [--json]
```

Supply one archived run ID or use `--before` with an ISO timestamp including a time zone to select runs last archived before that time. Both forms save a report of all selected records and media no other archived run names. Neither deletes anything.

Pause uploads before applying the report digest with `--apply`. The command exits 8 until a person confirms that report. Without versioning, deletion is permanent. Library objects stay untouched.

MCP tool: `runs_remove`, arguments `run`, `before`, `apply`.
