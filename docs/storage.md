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
  "repositories": { "github.com/example/game": "public" }
}
```

`repositories` maps a normalised remote address (`host/owner/name`) to `public` or `private`. It is matched against each remote's `url` and `pushurl`; no hosting service is asked.

`storage.store` is a Git address (an absolute path, `file://`, an SSH or HTTPS Git URL), served by Assetgrove's `git` adapter, or `{ "use": "<name>" }` naming an entry of `storage.stores`.

### Named stores

`storage.stores` maps names to `{ "uri": "<store URI>", "access": "read" | "read-write", "auth": {...} }`; `access` defaults to `read-write`. In 1.0 a bucket store holds private media only; public media stays on the Git host's LFS.

```jsonc
"storage": {
  "store": { "use": "bucket" },
  "stores": {
    "bucket": {
      "uri": "s3://art/private?endpoint=https://r2.example.test&region=auto",
      "auth": { "kind": "keys", "env": { "id": "ART_KEY_ID", "secret": "ART_KEY_SECRET" } }
    }
  }
}
```

| Store URI                                    | Store                                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `file:///folder`                             | GroveStore's folder store; objects at `<folder>/sha256/<hex>`.                               |
| `https://...`                                | Read-only.                                                                                   |
| `s3://bucket/prefix?endpoint=...&region=...` | S3 or R2. Needs the optional `@aws-sdk/client-s3` and `@aws-sdk/lib-storage`, both 3.1194.0. |
| `git:<Git address>`                          | The `git` store.                                                                             |

A scheme is read in any case, as GroveStore reads it (`GIT:` is `git:`), for every check. A scheme no adapter serves exits 2 `settings_invalid`, naming the available schemes. Roots that overlap (the state directory, each local store folder, a local Git store), two equal or one nested in another by real path (a folder not made yet by its nearest existing ancestor's), are refused by the storage commands with exit 2 `settings_invalid`; `doctor` lists them as the `storage-roots` prerequisite.

### Store credentials

Every store definition names one auth source, and a definition with none is refused, naming the accepted ones. The scheme decides which:

| URI scheme | `auth`                                                           |
| ---------- | ---------------------------------------------------------------- |
| `s3:`      | `{ "kind": "keys", "env": { "id", "secret", "sessionToken"? } }` |
| `file:`    | `{ "kind": "local" }`                                            |
| `git:`     | `{ "kind": "git" }`: Git's own credentials                       |
| `https:`   | `{ "kind": "none" }`                                             |

`keys` serves AWS and R2, with or without a session token. `env` holds variable names, never values, and the variables are read at each call. An unset one exits 2 `settings_invalid` naming it. Ambient AWS variables (`AWS_ACCESS_KEY_ID` and the like) are refused as for the search store. Never put a key in a file in the repository.

A person alone adds or changes a store: `assetgrove settings change --store <name>=<json> --use-store <name>` (MCP `settings_change` `stores` and `useStore`), confirmed like other protected settings ([settings.md](settings.md#who-writes-the-file)).

### The AWS SDK

A default install holds no cloud SDK. An `s3` store needs GroveStore's optional peers, installed beside Assetgrove, in the project or, for a global install, with `-g`:

```sh
npm install --save-exact @aws-sdk/client-s3@3.1194.0 @aws-sdk/lib-storage@3.1194.0
```

Without them the command is refused before any transfer, naming the packages, the version and this command (fields `packages`, `install`).

### Provider grants

Assetgrove does not enforce these; grant the least that works. On AWS, an IAM policy on the bucket and prefix with `s3:GetObject`, `s3:PutObject` and `s3:ListBucket` (conditioned on the prefix); read-only drops `PutObject`. On R2, an API token with Object Read & Write (or Read only) scoped to the one bucket. R2 tokens scope to buckets, not prefixes, so name the bucket root (or container) when the provider grants nothing narrower.

## The git store

Objects are `sha256/<hex>` on the store's `main` branch. It keeps a blobless partial clone (`--filter=blob:none --no-checkout`) under `<stateDir>/storage/git/` and fetches a blob only when asked to read it: every other Git call runs with lazy fetching off (`GIT_NO_LAZY_FETCH=1`). It fetches only `main`, pruned when the remote's is deleted, and no tags (a tag on a blob would bring the blob in). Before each transfer it checks that the server advertises the `filter` capability and refuses (exit 2 `storage_failed`) one that does not, which would send every object. A local or `file://` store is cloned over `file://` with an upload-pack that allows filters; a path is kept as written, spaces and `%` included.

A push builds its commit in a temporary index (`write-tree --missing-ok`), so it hydrates no other blob. `storage push` stages every object it sends and publishes them in one commit and one branch update, so a host that refuses any of them leaves the branch as it was. On a non-fast-forward it rebuilds on the new tip, up to 10 tries.

It needs Git 2.45.0 or later, the first with `GIT_NO_LAZY_FETCH`. `doctor`'s `git` prerequisite checks it and blocks `storage:git`.

A GitHub store holds objects up to 100 MiB: GitHub refuses a larger file, and larger media needs a bucket store.

Its identity is the address's user@host, else the local user. Its auth is `local`, `key` (SSH), `basic` (HTTPS) or `none` (`git://`).

## Commands

No storage command calls a model or spends.

- `storage set <asset> --level <level>` makes the asset's level stricter, lists its files in the card and adds them to the ignore block.
- `storage push` checks each private asset's files against the card's sha256 and copies new ones to the store, each sent as a stream verified against that sha256, so a file changed meanwhile is refused (exit 6 `storage_checksum`) and never stored. It refuses a store declared `"access": "read"` (exit 2 `storage_denied`) before touching it. Local assets are never copied. `--dry-run` asks the store only `has` and sends nothing.
- `storage fetch` asks the store only for the objects it needs and writes nothing unless every file verifies. It writes each private file that is missing here or differs from the card. Local assets are listed under `local` and not fetched. `--dry-run` reads only local files, never opens the store, and moves nothing.

A build with access runs `storage fetch` first, then reads the media as usual.

### Results and checks

- Every push and fetch result echoes `store` (its name), `objects` with sizes, `bytes` and what was already in place (`present`). Card `files` entries record `size`, which a fetch dry run sums (`bytes` is null when a card records none).
- `storage whoami` prints the store's URI (any password in it removed), identity, auth kind and access, and the state of each operation (`put get has list remove share`): `allowed`, `denied`, `unsupported` or `unknown`, with how it was learned (`adapter`, `probe` or `credential`). It also shows the store name and credential source (variable names, never values). `--remote` probes `has`, `get` and `list`; `--probe-write` puts one fixed object (`assetgrove storage probe`) and is refused for a `read` store.
- `doctor` checks each store as `storage-store:<name>` (SDK installed, credential variables set, the store answers; `--offline` skips the call), and for the store in use `storage-identity` and `storage-access`.

### Refusals

- exit 2 `storage_unset`: private media and no `storage.store`;
- exit 2 `restricted_media_public`: `push` to a store the settings call public, or to a remote of the target;
- exit 2 `restricted_media_public`: `fetch` into a repository the settings call public;
- exit 6 `storage_missing`: a file missing here (`push`), or the store's `not_found` (`fetch`);
- exit 6 `storage_checksum`: bytes that differ from the card's sha256, or the store's `hash_mismatch`;
- exit 2 `storage_denied`: the store's `forbidden`, with fields `store`, `operation` and `identity`, and `mayBeAbsent` when the store cannot tell a missing object from a refused one (the message says the object may also be absent), such as a host refusing a push (GitHub over 100 MiB, with the host's message; the store's branch is unchanged) or a folder that forbids reading;
- exit 2 `storage_unauthenticated`: `unauthenticated` (no credential) or `credential_failed`;
- exit 2 `storage_expired`: `expired`;
- exit 2 `storage_failed`: `unavailable` or `unsupported`, which includes a missing AWS SDK (fields `packages`, `install`);
- exit 2 `settings_invalid`: `invalid_input` or `unknown_scheme`.

A store that fails mid-push can leave objects already copied; the refusals before that come before anything is written.

## Public repositories

When the settings call the repository public, a hand-off of a private or local asset exits 2 `restricted_media_public` before any write. Hand such an asset off into a private repository instead.

`doctor` reports restricted media that Git tracks in a public repository as `restricted-media-tracked`, deriving the level as hand-off does. To fix it, run `git rm --cached` and commit, remove the file from published history, and keep it in the store with `storage push`.
