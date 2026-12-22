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

`storage.stores` maps names to `{ "uri": "<store URI>", "access": "read" | "read-write", "auth": {...} }`; `access` defaults to `read-write`. Every bucket can hold private library media and a [run archive](#run-archives) in separate roots. Public library media defaults to the Git host's LFS.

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

| Store URI                                    | Store                                                                                           |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `file:///folder`                             | GroveStore's folder store; objects at `<folder>/sha256/<hex>`.                                  |
| `https://...`                                | Read-only.                                                                                      |
| `s3://bucket/prefix?endpoint=...&region=...` | S3 or R2. Needs the three optional [AWS SDK packages](#the-aws-sdk) at 3.1194.0 or a later 3.x. |
| `az://account/container/prefix`              | Azure Blob Storage.                                                                             |
| `gs://bucket/prefix`                         | Google Cloud Storage.                                                                           |
| `git:<Git address>`                          | The `git` store.                                                                                |

A scheme is read in any case, as GroveStore reads it (`GIT:` is `git:`), for every check. A scheme no adapter serves exits 2 `settings_invalid`, naming the available schemes. Roots that overlap (the state directory, each local store folder, a local Git store), two equal or one nested in another by real path (a folder not made yet by its nearest existing ancestor's), are refused by the storage commands with exit 2 `settings_invalid`; `doctor` lists them as the `storage-roots` prerequisite.

### Store credentials

Every store definition names one auth source, and a definition with none is refused, naming the accepted ones. The scheme decides which:

| URI scheme          | `auth`                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `s3:`               | `{ "kind": "keys", "env": { "id", "secret", "sessionToken"?, "expiresAt"? } }`                                                     |
| `s3:`               | `{ "kind": "key", "env": { "id": "ART_ID", "secret": "ART_SECRET" } }` (same as `keys`)                                            |
| `s3:`               | `{ "kind": "profile", "env": { "profile": "ART_PROFILE" } }`                                                                       |
| `az:`               | `{ "kind": "accountKey", "env": { "accountKey": "ART_ACCOUNT_KEY" } }`                                                             |
| `az:`               | `{ "kind": "sas", "env": { "token": "ART_SAS" } }`                                                                                 |
| `gs:`               | `{ "kind": "serviceAccount", "env": { "projectId": "ART_PROJECT", "clientEmail": "ART_EMAIL", "privateKey": "ART_PRIVATE_KEY" } }` |
| `s3:`, `az:`, `gs:` | `{ "kind": "identity" }`                                                                                                           |
| `file:`             | `{ "kind": "local" }`                                                                                                              |
| `git:`              | `{ "kind": "git" }`: Git's own credentials                                                                                         |
| `https:`            | `{ "kind": "none" }` or `{ "kind": "anonymous" }` for a public root                                                                |

`keys` serves AWS and R2, with or without a session token. `env` holds variable names, never values, and the variables are read at each call. An unset one exits 2 `settings_invalid` naming it. For explicit keys, ambient AWS credentials are refused. For `accountKey`, `sas` or `serviceAccount` you can also name an `expiresAt` variable containing an ISO timestamp with a time zone. Keep secrets out of URIs and repositories.

Run `assetgrove settings check` to see which variables and files your [sign-in](keys.md#bucket-sign-in) admits. GroveStore and the cloud SDK renew profile and platform credentials. See [GitHub Actions](keys.md#github-actions-without-stored-secrets) for one example per cloud.

A person alone adds or changes a store: `assetgrove settings change --store <name>=<json> --use-store <name>` (MCP `settings_change` `stores` and `useStore`), confirmed like other protected settings ([settings.md](settings.md#who-writes-the-file)).

### Azure and Google Cloud operations

Azure Blob (`az:`) and Google Cloud Storage (`gs:`) support private media transfers, pruning, run archives and review links. The same confirmations apply as on S3. Tests use stand-ins for both services.

For review links, use Azure `accountKey` or `identity`, or Google `serviceAccount` or `identity` with signing permission. An Azure SAS token cannot sign a link. For pruning and archive removal, allow listing and reading for reports and deletion for apply. Archive publishers and removers also write coordination markers.

When a credential rules out an operation, Assetgrove names the operation and refuses before transfer. For example, a SAS token with explicit permissions needs `l` for listing and `d` for deletion. The service checks permissions that the credential does not disclose.

### Publishing a public root

Use a separate bucket or web directory containing only media cleared for public distribution. For each public Git LFS pointer, upload the original bytes under `sha256/<hex>`, where `<hex>` is the pointer's SHA-256 digest. Allow anyone to read those objects over HTTPS. For the settings below, serve the bytes at `https://media.example.test/art/sha256/<hex>`.

```jsonc
"storage": {
  "public": { "use": "art" },
  "stores": {
    "art": {
      "uri": "https://media.example.test/art",
      "auth": { "kind": "anonymous" }
    }
  }
}
```

Run `assetgrove storage fetch` to fill public pointers without credentials. GroveStore verifies each download against the pointer. A mismatch exits 6 `storage_checksum`. HTTP 404 gives `storage_missing` and 403 gives `storage_denied`. On-demand delivery and remote LFS presence checks still use Git LFS.

Anonymous stores are read-only. With only the public store selected, `storage whoami` reports `get` and `has` allowed and other operations unsupported. `storage push` refuses before contacting the host. Neither `storage.store` nor `storage.runs` accepts anonymous stores because both can hold private files.

### Checking for exposure

`assetgrove doctor --remote` tries to read a sample private library object from the named S3 or HTTPS store without credentials. A `storage-exposure:<name>` warning means anyone with the object's address can read it. Disable public access on that store, review what it exposed and run the check again. Keep the public root separate. A refusal, a failed probe or no sample gives no warning, so silence cannot establish that every object is private.

### The AWS SDK

A default install holds no cloud SDK. An `s3` store needs GroveStore's optional peers, installed beside Assetgrove, in the project or, for a global install, with `-g`:

```sh
npm install @aws-sdk/client-s3@^3.1194.0 @aws-sdk/lib-storage@^3.1194.0 @aws-sdk/s3-request-presigner@^3.1194.0
```

Without them the command is refused before any transfer, naming the packages, the version and this command (fields `packages`, `install`).

For `profile`, also install `@aws-sdk/credential-provider-ini@^3.974.2`. For `identity`, add `@aws-sdk/credential-provider-node@^3.973.2` instead.

### Azure and Google Cloud SDKs

Install the package for your store beside Assetgrove. The second package on each line is needed only for `identity`. A missing SDK produces GroveStore's install command.

```sh
npm install @azure/storage-blob@^12.34.0 @azure/identity@^4.14.1
npm install @google-cloud/storage@^9.1.0 google-auth-library@^11.4.1
```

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
- `storage fetch` asks the store only for the objects it needs and writes nothing unless every file verifies. It writes each private file missing here or differing from the card. Local assets are listed under `local` and not fetched. `--dry-run` reads only local files, never opens the store, and moves nothing.

- `storage status [--remote]` lists each asset's files (a restricted asset's `storage.files`, else its media and binary files; a public asset's media and LFS-routed files) with `state` (`hydrated`, `pointer` or `missing`), `cached` (in the machine cache, or LFS store for public media), `pinned`, `matches: false` when the file here is another object, and each object's known `size`. It names the private `store` (null when none) and the cache's size and `maxBytes`. `--remote`, the only networked form, adds `remote`: `held`, `missing`, `denied` (with `mayBeAbsent` when the store cannot tell refused from missing), `unknown` or `none` (local). It first applies `storage push`'s environment check: an unset credential variable or a disallowed ambient one exits 2 `settings_invalid`.
- `storage pin <asset>` and `storage unpin <asset>` pin or unpin the asset's media. MCP tools: `storage_status`, `storage_pin`, `storage_unpin`, `storage_evict`.

A build with access runs `storage fetch` first, then reads the media.

### Results and checks

- Every push and fetch result echoes `store` (its name), `objects` with sizes, `bytes` and what was already in place (`present`). Card `files` entries record `size`, which a fetch dry run sums (`bytes` is null when a card records none).
- `storage whoami` prints the store's URI (any password in it removed), identity, auth kind, credential expiry when available, access and the state of each operation (`put get has list remove share`): `allowed`, `denied`, `unsupported` or `unknown`, with how it was learned (`adapter`, `probe` or `credential`). It also shows the store name and credential source (variable names, never values). `--remote` probes `has`, `get` and `list`; `--probe-write` puts one fixed object (`assetgrove storage probe`) and is refused for a `read` store.
- `doctor` checks each store as `storage-store:<name>` (SDK installed, credential variables set, the store answers; `--offline` skips the call), and for the store in use `storage-identity` and `storage-access`. Check these for the credential's expiry when available and the operations the store offers.

### Refusals

- exit 2 `storage_unset`: private media and no `storage.store`;
- exit 2 `restricted_media_public`: `push` to a store the settings call public, or to a remote of the target;
- exit 2 `restricted_media_public`: `fetch` into a repository the settings call public;
- exit 6 `storage_missing`: a file missing here (`push`), or the store's `not_found` (`fetch`);
- exit 6 `storage_checksum`: bytes that differ from the card's sha256, or the store's `hash_mismatch`;
- exit 2 `storage_denied`: the store's `forbidden`, with fields `store`, `operation` and `identity`, and `mayBeAbsent` when the store cannot tell a missing object from a refused one (the message says the object may also be absent), such as a host refusing a push (GitHub over 100 MiB, with the host's message; the store's branch is unchanged) or a folder that forbids reading;
- exit 2 `storage_unauthenticated`: `unauthenticated` (no credential) or `credential_failed`;
- exit 2 `storage_expired`: `expired`, with instructions for renewing that credential;
- exit 2 `storage_failed`: `unavailable` or `unsupported`, which includes a missing cloud SDK (fields `packages`, `install`);
- exit 2 `settings_invalid`: `invalid_input` or `unknown_scheme`.

A store that fails mid-push can leave objects already copied; the refusals before that come before anything is written.

## Run archives

By default, only `runs push` (MCP `runs_push`) archives a run. Check the run before sharing it. Readers can see prompts, journal entries and unpicked candidates.

Select a separate [named store](#named-stores) in developer settings on both machines. Use a shared folder or a prefix on S3, R2, Azure Blob or Google Cloud Storage with [store credentials](#store-credentials). For a folder, use a block like this one.

```jsonc
"storage": {
  "runs": { "use": "archive" },
  "stores": {
    "archive": { "uri": "file:///shared/archive", "auth": { "kind": "local" } }
  }
}
```

Push from the first project. In a second checkout with the same target profile, use `runs fetch` (MCP `runs_fetch`) and pick as usual. Substitute your run ID and a passing candidate.

```sh
# First project
assetgrove runs push r-0123456789abcdef --runs .assetgrove/runs

# Second project
assetgrove runs fetch r-0123456789abcdef --runs .assetgrove/runs
assetgrove pick --run .assetgrove/runs/r-0123456789abcdef --candidate c1 --target .
```

Fetch requires a new local run directory. A store with `"access": "read"` allows fetch and refuses push.

### Automatic archiving

After selecting a writable runs store, run `assetgrove settings change --runs-archive automatic` and confirm the destination. This shares even rejected candidates before you can review them. Each staged candidate uploads immediately and the archive follows changes to the run's records. If the session stops, use the fetch command above on another machine to restore the last complete snapshot.

Upload failures appear in `archiveFailures` in the run result and leave the run's exit code unchanged. Correct the storage problem and run `runs push` from the original machine. It sends only missing objects. To return to manual uploads, confirm `assetgrove settings change --runs-archive explicit`.

### Archive layout

Push verifies the hash of media already present at `sha256/<hex>` under the archive root and refuses corrupt objects without uploading them again. It writes the run's records together as a JSON snapshot at `runs/<run id>/sha256/<digest>` after the media. Identical pushes reuse the same snapshot.

Save the digest that push returns as `snapshot`. Fetch follows automatic updates to the latest complete snapshot. If several independent versions share a run ID, select one with `runs fetch <run-id> --snapshot <digest>` or the MCP `snapshot` argument. Only fetch without a digest needs list access under the run prefix.

### Removing archived runs

Run `assetgrove runs list --remote` (MCP `runs_list` with `remote: true`). Each row gives the run ID, latest snapshot time, size, candidate count and whether a candidate was picked. Size includes all snapshots and counts shared media once per run. Missing media makes a run incomplete. Once all its records expire, the run disappears from the list.

Choose one report command. The second selects runs whose latest snapshot predates the given time. Include a time zone.

```sh
assetgrove runs remove r-0123456789abcdef
assetgrove runs remove --before 2027-03-10T18:00:00Z
```

Both save a report in developer state without deleting anything. Review all selected snapshots and the media exclusive to those runs. Other runs' media, library objects and local runs stay in place.

Run `assetgrove runs remove --apply <report>` with the report digest. Until a person confirms, it exits 8. Run `assetgrove confirm <id>` with the confirmation ID, then repeat the apply command. MCP `runs_remove` takes one of `run`, `before` or `apply`.

### Retrying a removal

Check for skipped objects and denied deletes, including locks. After unlocking media, apply the same report from the same developer state. Versioned S3 retains earlier versions. Treat deletion as permanent when versioning is off or unknown.

Concurrent uploads and removal can refuse one another. Retry after the other operation finishes. Keep lifecycle rules off `runs/operations/`. Each push, checkpoint and confirmed apply writes two small coordination objects there. After an interruption or to clear accumulated markers, stop all writers on every machine and clear only `runs/operations/` before restarting them.

### Optional bucket lifecycle rules

Assetgrove keeps archives by default. A bucket rule acts independently of reports and confirmation. For an archive rooted at `archive/`, either example expires old records while leaving shared media intact.

- AWS S3 — filter the rule by prefix `archive/runs/r-` and expire current versions 90 days after creation.
- Cloudflare R2 — set the object lifecycle rule prefix to `archive/runs/r-` and delete objects 90 days after upload.

For timestamped rig and LOD runs, use `archive/runs/2` as the prefix instead. Keep `archive/runs/operations/` out of expiry rules. Each snapshot ages separately. These rules can leave unreferenced media behind. Expiring the entire archive prefix can break newer runs that reuse older media. Use confirmed removal for reference-aware cleanup before records expire, or for a file store.

## Review links

Run `assetgrove storage share <asset> --until <time>` (MCP `storage_share`) to share the current version's main file. The store signs a read link for the SHA-256 recorded on the card. A later version leaves that link pointing to the same bytes.

Give an absolute time with a time zone, for example `2027-03-10T18:00:00Z`. There is no default. S3, R2, Azure Blob and Google service accounts allow up to seven days (604800 seconds). Google platform identity allows up to 12 hours (43200 seconds). A longer request fails before any network call. If the signing credential expires sooner, the result gives the earlier `expiresAt` and `limitedBy: "credential"`.

For temporary credentials, set the optional `auth.env.expiresAt` to the name of a variable holding the credential's absolute ISO expiry with a time zone. An opaque session token alone cannot tell the signer when it expires.

Only a person can confirm the asset, version, level, store, size and expiry. The prompt warns that anyone with the link can read private media. Without confirmation the command exits 8 `confirmation_required`. Run `assetgrove confirm <id>` and repeat the request. Neither headless settings nor delegation can consent.

### Where a link works

`local` media cannot be shared. The `file`, `git` and `https` stores report `share` as `unsupported`. Public media uses Git LFS.

Copy the URL from the result. Assetgrove records each issuance under `<stateDir>/storage` without the URL. `storage share --list` shows entries whose reported expiry is still ahead. It cannot detect early revocation. Rotating or revoking the signing credential ends every link it signed.

## Pruning the media store

Run `assetgrove storage prune` from the target. Add `--repo <path>` for each additional clone. The command lists unreferenced objects in `storage.store` by hash and size, saves a report in developer state and returns its digest as `report`. It deletes nothing and never lists the runs root.

Update local refs first. Prune never fetches. It checks every reachable commit on every local ref, including remote-tracking branches, for LFS pointers, card `lock.sha256` and `storage.files` hashes and review records. Supply complete history for every repository in `storage.repositories`. Prune refuses a missing repository or shallow history. It cannot see forks or outside clones. Check for unpublished work before proceeding.

### Applying a report

Run `assetgrove storage prune --apply <report>` with the same repositories. Check the store, count, total bytes and versioning. A person must confirm the report. Without confirmation the command exits 8 `confirmation_required`, even with delegation or headless settings.

Apply checks Git refs before each removal and rescans changed history. Avoid concurrent commits because a store delete and a Git update cannot be atomic. For file objects, prune checks both modification and status change times to detect backdated writes. It lists removed hashes, skips newly referenced objects and objects written since reporting began, and reports refused deletes individually as `storage_denied`. On versioned S3, removal leaves earlier versions available for recovery. Without versioning, including on a file store, deletion is permanent. Treat unknown versioning as permanent.

### Prune permissions

The report needs listing and reads to measure candidates. Apply needs `read-write` access and guarded removal. Azure refuses to delete a blob with snapshots during prune or archive removal because those snapshots are outside the report. Azure checks the reported ETag and Google checks the object generation so a replacement survives a stale report. Missing list or remove permission yields `storage_denied`. For S3, grant `s3:ListBucket` and `s3:GetObject`, plus `s3:GetBucketVersioning` to check recovery. Only apply needs `s3:DeleteObject`. Keep `s3:DeleteObjectVersion` out of the grant.

## Cache and pins

Private media is cached at `<stateDir>/storage/cache/sha256/<hex>`, shared by every clone on the machine. `storage fetch` reads through it and opens the store only for objects the cache lacks; it checks the store setting first, so media with no store named exits 2 `storage_unset` even when the cache holds it. Bytes are hashed before they enter the cache or the working tree; a mismatch exits 6 `storage_checksum` and writes nothing.

`<stateDir>/storage/cache/index.json` records each object's size and last use; last use is not read from file access times. A fetch records last use only once its whole batch verified. A pin, in `<stateDir>/storage/pins.json`, marks a sha256 this machine keeps. Pins are local to this machine and never enter the library. Every change to the index or the pins holds `<stateDir>/storage/state.lock`, so clones on one machine never lose each other's entries. An index or pins file that cannot be read or parsed exits 2 `storage_failed` and is left as it is; a missing one is empty. The cache's folders are created mode 0700 and its files 0600.

`doctor`'s `storage-cache` prerequisite reports the cache's size against `storage.cache.maxBytes`. `doctor --remote` asks each asset's store whether it holds the current version and reports `storage-cold` (it does not), `storage-denied` (it will not answer) or `storage-remote-failed` (the library or storage setting cannot be used, a credential variable is unset, or the environment is refused, checked before the store is asked). `doctor --offline --remote` exits 2: the two conflict. A public `storage-cold` names that one object: `git lfs push --object-id origin <oid>`. With no private store named, the public findings stand beside one `storage-remote-failed`.

### Fetching on demand

A public asset's media is a Git LFS pointer until fetched. The Git host's LFS is its store: presence is asked through the LFS batch API, a download request that transfers no bytes, with the endpoint's own user and password or else credentials from `git credential fill`. Credentials go only over https or to this machine; a plain http endpoint elsewhere is asked without them. A `file://` endpoint is looked up in its folder (a folder that refuses reading is `denied`), and an ssh-only endpoint is `unknown`.

With `storage.fetch` `explicit`, no command reaches the network unasked. With `on-demand`, `deliver` fetches a selected version whose media is an LFS pointer with `git lfs fetch --include=<path> --exclude=` into the clone's LFS store, reads the bytes from there, and lists the path under `fetched`. It changes neither the working tree nor the Git configuration, so a delivery refused later has written nothing there. The local LFS object is hashed before and after: one that does not match exits 6 `storage_checksum`. A path goes to Git LFS as a literal (`*`, `?`, `[`, `]` and `\` escaped). A preview fetches nothing.

### Evicting

`storage evict <asset>...` (MCP `storage_evict`) frees an asset's media here only when the store provably holds it. Every check runs before any write:

- Refusals: pinned, 2 `storage_pinned`; bytes differing from the recorded sha256, 6 `storage_checksum`; the store lacking the object, 6 `storage_missing`; a local asset, 2; a symbolic link, a path leading out of the library, or a public path with a comma, 2 `storage_path_unsafe`, before it is read. Pointers and missing files are listed under `skipped`, beside `evicted`.
- A public file's recorded sha256 is the LFS pointer Git's index holds (and the card's lock for the media), so an edited or untracked sidecar is refused. A private asset's files are its card's `storage.files`, as `storage fetch` reads them; a private card listing none exits 2.
- Writes hold `storage pin`'s state lock and re-read pins; a file pinned since its check, or whose file, size, times or hash changed (rechecked just before writing), is left alone, under `skipped`.
- Public media: `git lfs push --object-id origin <oid>` is the presence-or-upload step (it sends nothing the server holds; `--dry-run` never asks the server). A local LFS object not hashing to its oid is first replaced from the verified bytes. The pointer is written and `git add`ed, so `git status` stays clean, and the path joins `lfs.fetchexclude`, so it stays a pointer through `git lfs pull` and branch switches. With `storage.lfs.access: "read"` the server is asked instead: an object it lacks exits 6 `storage_missing` (denied: 2 `storage_denied`), with no upload.
- Private media: the store's copy is read back and hashed (a mismatch exits 6 `storage_checksum`), then the working file is deleted; the cache copy stays.
- LFS paths (`lfs.fetchexclude`, `--include`) are relative to the work tree's root, also when `--target` is inside it.

### Fetching, pins and the cache limit

`storage fetch` also fetches public assets' pointer files: every public object is downloaded and verified before any private file is written, so a mismatch anywhere in the batch writes nothing in the working tree; after the objects verify, their paths leave `lfs.fetchexclude` and, by default, `git lfs pull --include=<path> --exclude=` fills them, listed under `fetched` only once each holds its bytes. A failed evict `git add` or `lfs.fetchexclude` write restores files still holding their new pointer. `storage pin` of a public asset removes its paths from `lfs.fetchexclude`, and evict never evicts a pinned asset.

`storage evict --cache` releases the private cache's unpinned objects the store holds (an object the store lacks is kept), runs `git lfs prune --verify-remote --verify-unreachable` for public media (Git LFS 3.5.0 or later; an older one exits 2 `storage_failed` before anything is released) (an object the remote lacks stays, reachable or not; this machine's pinned objects are linked aside and put back, since Git LFS knows nothing of pins; objects are found where Git LFS keeps them, under `lfs.storage` when set, read in the work tree, so a linked worktree's own value counts), and deletes `<stateDir>/storage/git/`, the git store's partial clone; the next use re-clones trees only.

With `storage.cache.maxBytes`, every cache write then removes the least recently used unpinned objects until the cache fits, each only once the store answers that it holds it. Pinned objects, and objects the store no longer holds or cannot be asked about, are never removed, so the cache can stay over the limit. `library check` lists media that is a Git LFS pointer under `pointers` (`{file, code: "lfs_pointer"}`), whether or not the clone's LFS store still holds its object; that is not a problem and the check passes.

## Public repositories

When the settings call the repository public, a hand-off of a private or local asset exits 2 `restricted_media_public` before any write. Hand such an asset off into a private repository instead.

`doctor` reports restricted media that Git tracks in a public repository as `restricted-media-tracked`, deriving the level as hand-off does. To fix it, run `git rm --cached` and commit, remove the file from published history, and keep it in the store with `storage push`.
