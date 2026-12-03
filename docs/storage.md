# Storage levels

Every library asset has a storage level: `public`, `private` or `local`, in that order from loosest to strictest. The level decides where the asset's binary files may live.

| Level     | Media                                                                                   |
| --------- | --------------------------------------------------------------------------------------- |
| `public`  | In the repository (Git LFS), as for any asset.                                          |
| `private` | At its library path on each machine that has it, kept out of Git and copied to a store. |
| `local`   | At its library path on this machine only. It never leaves it.                           |

## The default and stricter only

The default comes from the asset's third-party origin ([library.md](library.md)): `private` when the terms do not give redistribution (`no`, or not stated), else `public`. An asset with no third-party origin is `public`.

A level only gets stricter. The card's recorded level counts only when it is stricter than the default; hand-off, `library rebuild` and `library check` all derive it that way. `storage set` refuses a looser level with exit 2 `storage_level_looser`.

## What is where

A card records `storage: {level, files: [{path, sha256}]}` only for a restricted (`private` or `local`) asset; a card without it is public. The files are the asset's binary files: media, binary sidecars, binary preset files and C2PA sidecars. They stay at their library paths, so search, review and export read them unchanged on a machine that has them. Text files (the card, the provenance, the manifest) stay in Git, and the card's `storage.files` holds the checksums.

Git ignores the binary files through a managed block in `<target>/.gitignore`:

```text
# BEGIN assetgrove storage (managed block: restricted media)
...
# END assetgrove storage
```

Lines outside the block are kept. Media Git already tracks stays tracked until `git rm --cached` takes it out; `storage set` lists it under `tracked`.

A private asset's files are copied to the store as `sha256/<hex>` on the store's `main` branch. The store is any Git address, a private Git repository being the simplest case, reached with the `git` program. A clone is cached under `<stateDir>/storage/`.

## Settings

The developer settings' `storage` block ([settings.md](settings.md)):

```jsonc
"storage": {
  "store": "git@git.example.test:studio/game-art-private.git",
  "repositories": { "github.com/example/game": "public" }
}
```

`repositories` maps a normalised remote address (`host/owner/name`) to `public` or `private`. It is matched against the repository's remotes' `url` and `pushurl`; GitHub is never asked.

## Commands

- `storage set <asset> --level <level>` makes the asset's level stricter, lists its files in the card and adds them to the ignore block.
- `storage push` checks each private asset's files against the card's sha256 and copies the new ones to the store. A file missing here exits 6 `storage_missing`, differing bytes exit 6 `storage_checksum`, both before the store is touched. Private media to push with no `storage.store` exits 2 `storage_unset`; with none, nothing is pushed; a failed git step exits 2 `storage_failed`.
- `storage fetch` writes the files that are missing here or differ from the card, after checking the store's copy against the card's sha256. A bad or absent copy exits 6 `storage_checksum` or `storage_missing` and writes nothing. Local assets are listed under `local` and not fetched.

A build with access runs `storage fetch` first, then reads the media as usual.

## Public repositories

When the settings call the repository public and Git already tracks a restricted asset's file, hand-off refuses with exit 2 `restricted_media_public`, before any write. `doctor` reports the same files as `restricted-media-tracked`; the correction is `git rm --cached` and a commit, removing the file from published history too, and keeping it in the store with `storage push`.
