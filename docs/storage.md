# Storage levels

An asset's storage level decides where its binary files may live. From loosest to strictest:

| Level     | Media                                                                        |
| --------- | ---------------------------------------------------------------------------- |
| `public`  | In the repository, through Git LFS.                                          |
| `private` | At its library path on each machine that has it, out of Git, and in a store. |
| `local`   | At its library path on this machine only.                                    |

## The default and stricter only

An asset with a third-party origin ([sheet-import.md](sheet-import.md#declared-origins)) defaults to `private` when its terms do not grant redistribution (`no`, or not stated). Every other asset defaults to `public`.

A level only gets stricter. The card's recorded level counts only when it is stricter than the default; hand-off, `library rebuild` and `library check` all derive it that way. `storage set` refuses a looser level with exit 2 `storage_level_looser`.

## What is where

A restricted (`private` or `local`) asset's card records `storage: {level, files: [{path, sha256}]}`; a card without `storage` is public. The files are the asset's binary files: media, binary sidecars, preset images and C2PA sidecars. A card that records no files takes its media and each binary file beside the card named `<card name>.*` or `<resource>.*`. Paths are relative to the card and must stay inside the library, else exit 2 `storage_path_unsafe`.

The binary files stay at their library paths, so every command reads them unchanged on a machine that has them. Text files (the card, the provenance, the manifest) stay in Git.

Git ignores the binary files through a managed block in `<target>/.gitignore`, keeping lines outside it:

```text
# BEGIN assetgrove storage (managed block: restricted media)
...
# END assetgrove storage
```

Media Git already tracks stays tracked until `git rm --cached` removes it; `storage set` lists it under `tracked`.

A private asset's files go to the store `storage.store` names. Storage goes through GroveStore (`@clockgrove/grovestore`, its own open-source store API; core pins one exact version). Assetgrove is one caller with no private hooks; it keeps the storage levels, the cards, the `.gitignore` block and its `git` adapter. The Git host's LFS stays the default for media; a store is opt-in per repository.

## Settings

The developer settings' `storage` block ([settings.md](settings.md)):

```jsonc
"storage": {
  "store": "git@git.example.test:studio/game-art-private.git",
  "repositories": { "github.com/example/game": "public" },
  "fetch": "explicit",
  "cache": { "maxBytes": 5368709120 },
  "lfs": { "access": "read-write" }
}
```

`repositories` maps a normalised remote address (`host/owner/name`) to `public` or `private`. It is matched against each remote's `url` and `pushurl`; no hosting service is asked. `fetch` is `explicit` (the default) or `on-demand` ([below](#fetching-on-demand)). `cache.maxBytes` is the limit `doctor` and `storage status` report the cache against and the cache keeps ([Evicting](#evicting)). `lfs.access` is `read-write` (the default) or `read`, which [evict](#evicting) reads as a ban on uploading public media.

`storage.store` is a Git address (an absolute path, `file://`, an SSH or HTTPS Git URL), served by Assetgrove's `git` adapter, or `{ "use": "<name>" }` naming an entry of `storage.stores`.

### Named stores

`storage.stores` maps names to `{ "uri": "<store URI>", "access": "read" | "read-write" }`; `access` defaults to `read-write`.

```jsonc
"storage": {
  "store": { "use": "bucket" },
  "stores": { "bucket": { "uri": "s3://art/private?endpoint=https://r2.example.test&region=auto" } }
}
```

| Store URI                                    | Store                                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `file:///folder`                             | GroveStore's folder store; objects at `<folder>/sha256/<hex>`.                               |
| `https://...`                                | Read-only.                                                                                   |
| `s3://bucket/prefix?endpoint=...&region=...` | S3 or R2. Needs the optional `@aws-sdk/client-s3` and `@aws-sdk/lib-storage`, both 3.1194.0. |
| `git:<Git address>`                          | The `git` store.                                                                             |

A scheme is read in any case, as GroveStore reads it (`GIT:` is `git:`), for every check. A scheme no adapter serves exits 2 `settings_invalid`, naming the available schemes. Roots that overlap (the state directory, each local store folder, a local Git store), two equal or one nested in another by real path (a folder not made yet by its nearest existing ancestor's), are refused by the storage commands with exit 2 `settings_invalid`; `doctor` lists them as the `storage-roots` prerequisite.

## The git store

Objects are `sha256/<hex>` on the store's `main` branch. It keeps a blobless partial clone (`--filter=blob:none --no-checkout`) under `<stateDir>/storage/git/` and fetches a blob only when asked to read it: every other Git call runs with lazy fetching off (`GIT_NO_LAZY_FETCH=1`). It fetches only `main`, pruned when the remote's is deleted, and no tags (a tag on a blob would bring the blob in). Before each transfer it checks that the server advertises the `filter` capability and refuses (exit 2 `storage_failed`) one that does not, which would send every object. A local or `file://` store is cloned over `file://` with an upload-pack that allows filters; a path is kept as written, spaces and `%` included.

A push builds its commit in a temporary index (`write-tree --missing-ok`), so it hydrates no other blob. `storage push` stages every object it sends and publishes them in one commit and one branch update, so a host that refuses any of them leaves the branch as it was. On a non-fast-forward it rebuilds on the new tip, up to 10 tries.

It needs Git 2.45.0 or later, the first with `GIT_NO_LAZY_FETCH`. `doctor`'s `git` prerequisite checks it and blocks `storage:git`.

Its identity is the address's user@host, else the local user. Its auth is `local`, `key` (SSH), `basic` (HTTPS) or `none` (`git://`).

## Commands

No storage command calls a model or spends.

- `storage set <asset> --level <level>` makes the asset's level stricter, lists its files in the card and adds them to the ignore block.
- `storage push` checks each private asset's files against the card's sha256 and copies new ones to the store, each sent as a stream verified against that sha256, so a file changed meanwhile is refused (exit 6 `storage_checksum`) and never stored. It refuses a store declared `"access": "read"` (exit 2 `storage_denied`) before touching it. Local assets are never copied.
- `storage fetch` asks the store only for the objects it needs and writes nothing unless every file verifies. It writes each private file that is missing here or differs from the card. Local assets are listed under `local` and not fetched.
- `storage whoami` prints the store's URI (any password in it removed), identity, auth kind and access, and the state of each operation (`put get has list remove share`): `allowed`, `denied`, `unsupported` or `unknown`, with how it was learned (`adapter`, `probe` or `credential`).

- `storage status [--remote]` lists each asset's files (a restricted asset's `storage.files`, else its media and binary files beside it; a public asset's media and LFS-routed files beside it) with `state` (`hydrated`, `pointer` or `missing`), `cached` (the recorded object is in the machine cache, or the clone's LFS store for public media), `pinned`, and `matches: false` when the file here is another object. It gives the cache's size and `maxBytes`. `--remote` adds `remote`: `held`, `missing`, `denied`, `unknown` or `none` (local), the only form that asks the network.
- `storage pin <asset>` and `storage unpin <asset>` pin or unpin the asset's media.
- MCP tools: `storage_status`, `storage_pin`, `storage_unpin`, `storage_evict`.

A build with access runs `storage fetch` first, then reads the media as usual.

### Refusals

- exit 2 `storage_unset`: private media and no `storage.store`;
- exit 2 `restricted_media_public`: `push` to a store the settings call public, or to a remote of the target;
- exit 2 `restricted_media_public`: `fetch` into a repository the settings call public;
- exit 6 `storage_missing`: a file missing here (`push`), or the store's `not_found` (`fetch`);
- exit 6 `storage_checksum`: bytes that differ from the card's sha256, or the store's `hash_mismatch`;
- exit 2 `storage_denied`: the store's `forbidden`, such as a host refusing a push (GitHub over 100 MiB, with the host's message; the store's branch is unchanged) or a folder that forbids reading;
- exit 2 `storage_unauthenticated`: `unauthenticated` or `credential_failed`;
- exit 2 `storage_expired`: `expired`;
- exit 2 `storage_failed`: `unavailable` or `unsupported`;
- exit 2 `settings_invalid`: `invalid_input` or `unknown_scheme`.

A store that fails mid-push can leave objects already copied; the refusals before that come before anything is written.

## Cache and pins

Private media is cached at `<stateDir>/storage/cache/sha256/<hex>`, shared by every clone on the machine. `storage fetch` reads through it and opens the store only for objects the cache lacks; it checks the store setting first, so media with no store named exits 2 `storage_unset` even when the cache holds it. Bytes are hashed before they enter the cache or the working tree; a mismatch exits 6 `storage_checksum` and writes nothing.

`<stateDir>/storage/cache/index.json` records each object's size and last use; last use is not read from file access times. A fetch records last use only once its whole batch verified. A pin, in `<stateDir>/storage/pins.json`, marks a sha256 this machine keeps. Pins are local to this machine and never enter the library. Every change to the index or the pins holds `<stateDir>/storage/state.lock`, so clones on one machine never lose each other's entries. An index or pins file that cannot be read or parsed exits 2 `storage_failed` and is left as it is; a missing one is empty. The cache's folders are created mode 0700 and its files 0600.

`doctor`'s `storage-cache` prerequisite reports the cache's size against `storage.cache.maxBytes`. `doctor --remote` asks each asset's store whether it holds the current version and reports `storage-cold` (it does not), `storage-denied` (it will not answer) or `storage-remote-failed` (the library or storage setting cannot be used). A public `storage-cold` names that one object: `git lfs push --object-id origin <oid>`. With no private store named, the public findings stand beside one `storage-remote-failed`.

### Fetching on demand

A public asset's media is a Git LFS pointer until fetched. The Git host's LFS is its store: presence is asked through the LFS batch API, a download request that transfers no bytes, with the endpoint's own user and password or else credentials from `git credential fill`. Credentials go only over https or to this machine; a plain http endpoint elsewhere is asked without them. A `file://` endpoint is looked up in its folder (a folder that refuses reading is `denied`), and an ssh-only endpoint is `unknown`.

With `storage.fetch` `explicit`, no command reaches the network unasked. With `on-demand`, `deliver` fetches a selected version whose media is an LFS pointer with `git lfs fetch --include=<path> --exclude=` into the clone's LFS store, reads the bytes from there, and lists the path under `fetched`. It changes neither the working tree nor the Git configuration, so a delivery refused later has written nothing there. The local LFS object is hashed before and after: one that does not match exits 6 `storage_checksum`. A path goes to Git LFS as a literal (`*`, `?`, `[`, `]` and `\` escaped). A preview fetches nothing.

### Evicting

`storage evict <asset>...` (MCP `storage_evict`) turns an asset's media back into something small, only when the store provably holds the object. Every check runs before any write:

- a pinned file exits 2 `storage_pinned`; bytes that differ from the recorded sha256 exit 6 `storage_checksum`; a store lacking the object exits 6 `storage_missing`; a local asset exits 2. A symbolic link, or a path that leads out of the library through one, exits 2 `storage_path_unsafe`, before it is read, as does a public path with a comma (no `lfs.fetchexclude` can hold it). A pointer or missing file is skipped and listed under `skipped`; the result lists `evicted` and `skipped`.
- The recorded sha256 of a public file is the LFS pointer Git's index holds for it (and the card's lock for the media): a sidecar edited since it was staged, or a file Git does not track, exits 6 `storage_checksum`. A private asset's files are the ones its card's `storage.files` lists, as `storage fetch` reads them; a private card that lists none exits 2.
- `storage pin` and `storage unpin` take the same library lock as evict, so no pin lands between evict's checks and its writes. At the destructive step each file is moved aside and hashed again: one that changed during the remote checks is put back and nothing is written.
- Public media: `git lfs push --object-id origin <oid>` is the presence-or-upload step (it sends nothing when the LFS server holds the object; `--dry-run` is never the check, because it does not ask the server). Then the pointer is written and `git add`ed, so `git status` stays clean (the committed blob is unchanged), and the path joins this clone's `lfs.fetchexclude`, so it stays a pointer through `git lfs pull` and branch switches. With `storage.lfs.access: "read"` the server is asked first: an object it lacks exits 6 `storage_missing` (denied: 2 `storage_denied`) and nothing is uploaded.
- Private media: the store's copy is read back in full and hashed first (a presence check alone cannot tell a corrupt copy from a good one; a mismatch exits 6 `storage_checksum`), then the working-tree file is deleted. The cache copy stays.
- Paths in `lfs.fetchexclude` and in `git lfs pull --include` are relative to the Git work tree's root, also when `--target` is a folder inside it. An LFS object already in the clone's store that does not hash to its oid is replaced from the verified working bytes before `git lfs push`.

### Fetching, pins and the cache limit

`storage fetch` also fetches public assets' pointer files: every public object is downloaded and verified before any private file is written, so a mismatch anywhere in the batch writes nothing in the working tree; after the objects verify, their paths leave `lfs.fetchexclude` and `git lfs pull --include=<path> --exclude=` fills them, listed under `fetched`. `storage pin` of a public asset removes its paths from `lfs.fetchexclude`, and evict never evicts a pinned asset.

`storage evict --cache` releases the private cache's unpinned objects the store holds (an object the store lacks is kept), runs `git lfs prune --verify-remote --verify-unreachable` for public media (an object the remote lacks stays, reachable or not; this machine's pinned objects are linked aside and put back, since Git LFS knows nothing of pins), and deletes `<stateDir>/storage/git/`, the git store's partial clone; the next use re-clones trees only.

With `storage.cache.maxBytes`, every cache write then removes the least recently used unpinned objects until the cache fits, each only once the store answers that it holds it. Pinned objects, and objects the store no longer holds or cannot be asked about, are never removed, so the cache can stay over the limit. `library check` lists media that is a Git LFS pointer under `pointers` (`{file, code: "lfs_pointer"}`), whether or not the clone's LFS store still holds its object; that is not a problem and the check passes.

## Public repositories

When the settings call the repository public, a hand-off of a private or local asset exits 2 `restricted_media_public` before any write. Hand such an asset off into a private repository instead.

`doctor` reports restricted media that Git tracks in a public repository as `restricted-media-tracked`, deriving the level as hand-off does. To fix it, run `git rm --cached` and commit, remove the file from published history, and keep it in the store with `storage push`.
