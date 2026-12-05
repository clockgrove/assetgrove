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

A private asset's files go to the store as `sha256/<hex>` on its `main` branch. The store is any Git address, such as a private repository, reached with the `git` program. A clone is cached under `<stateDir>/storage/`.

## Settings

The developer settings' `storage` block ([settings.md](settings.md)):

```jsonc
"storage": {
  "store": "git@git.example.test:studio/game-art-private.git",
  "repositories": { "github.com/example/game": "public" }
}
```

`repositories` maps a normalised remote address (`host/owner/name`) to `public` or `private`. It is matched against each remote's `url` and `pushurl`; no hosting service is asked.

## Commands

No storage command calls a model or spends.

- `storage set <asset> --level <level>` makes the asset's level stricter, lists its files in the card and adds them to the ignore block.
- `storage push` checks each private asset's files against the card's sha256 and copies new ones to the store, then commits and pushes. Local assets are never copied.
- `storage fetch` writes each private file that is missing here or differs from the card, after checking the store's copy. Local assets are listed under `local` and not fetched.

A build with access runs `storage fetch` first, then reads the media as usual.

Refusals:

- exit 2 `storage_unset`: private media and no `storage.store`;
- exit 2 `restricted_media_public`: `push` to a store the settings call public, or to a remote of the target;
- exit 2 `restricted_media_public`: `fetch` into a repository the settings call public;
- exit 6 `storage_missing`: a file missing here (`push`) or in the store (`fetch`);
- exit 6 `storage_checksum`: bytes that differ from the card's sha256;
- exit 2 `storage_failed`: a `git` step failed.

Every refusal but `storage_failed` comes before anything is written.

## Public repositories

When the settings call the repository public, a hand-off of a private or local asset exits 2 `restricted_media_public` before any write. Hand such an asset off into a private repository instead.

`doctor` reports restricted media that Git tracks in a public repository as `restricted-media-tracked`, deriving the level as hand-off does. To fix it, run `git rm --cached` and commit, remove the file from published history, and keep it in the store with `storage push`.
