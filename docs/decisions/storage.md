# Storage and archiving

## Storage lives in GroveStore

Private media goes through GroveStore (`@clockgrove/grovestore`), one store API over folders, HTTPS, buckets and Git, so anyone can write an adapter. Assetgrove uses only its public API and has no private hooks; it keeps the storage levels, cards, the `.gitignore` block and its `git` adapter. Core pins GroveStore to one exact version and never imports GroveIndex. A store is opt-in per repository; the Git host's LFS stays the default for media.

## Anonymous reads are for public media

An optional `storage.public` root lets `storage fetch` fill public Git LFS pointers through GroveStore's HTTPS adapter. The pointer supplies the expected hash, so the host needs no credential and cannot substitute different bytes. Anonymous stores are read-only and cannot serve as `storage.store` or `storage.runs` because both can contain private data.

An authenticated read says nothing about who else can read a bucket. `doctor --remote` therefore samples a private library object without credentials at the configured S3 or HTTPS address. It reports exposure only on success because a failed request says nothing about other objects or endpoints.

## Archiving a run requires consent

A run can contain private prompts and rejected candidates. By default only `runs push` sends it to a store. Automatic uploads require a person's confirmation through `settings change` because they share candidates before review. A separate receipt binds consent to the settings file and destination so editing the settings alone cannot authorize sharing. A read-only destination cannot accept uploads. The archive has its own root so library readers need no archive access and library pruning cannot delete run media.

GroveStore addresses blobs by hash. Assetgrove uses its public API at the archive root to verify and reuse identical media across runs. Each immutable snapshot under `runs/<run id>/` has its own digest so concurrent pushes remain individually retrievable. Fetch lists that prefix only when given no digest and refuses an ambiguous choice. Writing the snapshot last keeps an interrupted media upload from announcing a complete run.

Automatic uploads link successive snapshots so fetch can recover the latest staged work after a session ends without a final push. The runner waits for each checkpoint and reports upload failures separately so a storage failure never turns successful generation into a failed run. A manual push reuses verified media to complete the archive.

## Removing archived runs requires confirmation

GroveStore lists hashes within a root. To discover run IDs across roots, Assetgrove lists directory names with Node or object keys with the store’s AWS, Azure Blob or Google Cloud Storage SDK, then reads and conditionally removes blobs through GroveStore. Removal needs a person's confirmation of a saved report because a run can be the only copy. Every surviving snapshot protects its media, including older snapshots a person can still fetch. Bucket lifecycle rules operate independently and cannot check those references.

Before touching shared media, publishers and confirmed removals announce themselves under `runs/operations/` and check for unfinished operations of the opposite kind. Separate immutable completion markers allow upload credentials without delete rights. An interruption blocks conflicting work until manual cleanup because a timed takeover could race a slow client. Apply records verified media hashes beside the local report before removing snapshots so locked media can be retried without losing that association.

## Only a person can authorize pruning a report

A media store may serve several repositories. Prune checks all locally reachable history in the target and supplied clones, including remote-tracking refs, and refuses incomplete coverage of mapped repositories. A report warns that forks and outside clones are invisible. The runs root is outside this scan.

Prune binds confirmation to a saved report and shows the store, count, bytes and versioning because deletion can be permanent. Neither headless settings nor delegation can answer. Apply rechecks refs between removals and rescans changed history. A local rename can preserve modification time, so the report also records file status change time. Apply uses GroveStore’s write identities and guarded removal so a stale report cannot authorize deleting a replacement. For both prune and archive removal, the Azure SDK deletes only the base blob with a matching ETag. It omits snapshot deletion so Azure refuses when unreported snapshots exist. Google Cloud Storage checks the object generation. Assetgrove never requests deletion of an earlier S3 version.

## A store names one auth source, and only a person writes it

A store explicitly selects one [credential source](../storage.md#store-credentials) its adapter accepts. This prevents accidental fallback to ambient credentials. Explicit inputs name variables read at each call. Only a selected profile or platform identity opts into the corresponding SDK's credential sources, which `settings check` lists. S3 identity refuses even a confirmed `AWS_PROFILE` because it would change the SDK’s credential precedence. GroveStore and the SDK own renewal so Assetgrove never needs to persist a token.

Azure Blob and Google Cloud Storage support pruning, run archives and review links with the same confirmations as S3. Assetgrove refuses known credential limits before transfer and names the operation to avoid sending private data for a request that cannot succeed. For example, an Azure SAS token cannot sign a review link.

- A store decides where private media goes and whose credential sends it, so only a person adds or changes one: `settings change` with a store exits 8 for an agent, and delegation never answers it.

## Cloud SDKs are optional

Most installs never use a bucket. GroveStore declares optional packages per adapter and sign-in, so the default install holds no cloud SDK. A missing package stops the command before transfer with GroveStore's install command so dependency ranges stay in sync.

## Only a person can share a version

Anyone with a [review link](../storage.md#review-links) can read the bytes. Confirmation therefore binds the asset, locked version, storage level, destination, size and explicit expiry. Neither delegation nor headless mode can authorize disclosure. Local media stays local.

GroveStore signs the read for one content hash. Assetgrove checks the requested lifetime before contacting the store and records the effective expiry locally because the signing credential can lapse sooner. The record omits the URL so reading the history grants no access.

## A cloud session holds only a bucket-scoped credential for a protected bucket

A cloud session's environment is readable by anyone using it, and the agent holds a shell. A store credential may be there only when it is scoped to one bucket and that bucket has versioning or an object lock, so misuse can neither reach other buckets nor destroy history. Provider keys stay network secrets.

## The git store never hydrates a blob it was not asked for

A store repository grows without bound, and a full clone would download every asset. The `git` store keeps a blobless partial clone and fetches a blob only to read it; every other Git call runs with `GIT_NO_LAZY_FETCH=1`, and a push builds its commit in a temporary index with `write-tree --missing-ok`. That is why it needs Git 2.45.0 or later.

- The adapter shells out to the `git` program. This is the recorded exception to "Dependencies": no Node Git library does partial clone (isomorphic-git has no `--filter`, and others wrap `git` itself), so a library would force a full clone.

## The private-media cache is machine-wide and content-addressed

Every clone on a machine shares one cache at `<stateDir>/storage/cache/sha256/<hex>`, so an object is downloaded once.

- Bytes are hashed before they enter the cache or the working tree; a mismatch exits 6 `storage_checksum` and writes nothing. A corrupt cached copy is never served.
- Last use is kept in `index.json`, not read from file access times: `noatime` mounts never update them.
- Pins are machine-local (`pins.json` in the state directory) because what a machine keeps is its own choice, not the library's.
- Pins are machine-local and win over both eviction and the `storage.cache.maxBytes` limit: a pinned object is never evicted or removed. The limit removes the least recently used unpinned objects, ordered by the index.
- Download advice escapes Git LFS wildcards in file names and preserves deliberate folder patterns, including backslashes that a POSIX shell would consume inside double quotes. LFS splits lists at commas before matching, so advice uses `?` for each comma and may fetch a sibling too. Storage commands refuse commas because their lists must be exact.
- `storage.fetch` defaults to `explicit`, so no command reaches the network unasked; `on-demand` is opt-in. A preview never fetches.

## Eviction needs proof the store holds the object

`storage evict` frees a local copy only after the store provably holds the object, so eviction never loses the only copy.

- Public media: `git lfs push --object-id origin <oid>` is the presence-or-upload step; it sends nothing when the server holds the object. `--dry-run` is not a check because it does not ask the server. Private media: `store.has`.
- With `storage.lfs.access: "read"` the server is asked first and nothing is uploaded.
- Every check runs before the first write, so a refused eviction leaves the clone as it was.
- "Provably holds" means a verified copy: private media is read back from the store and hashed before the working file goes, and the cache limit removes only objects the store answers it holds. A public file's recorded hash is its staged LFS pointer, so an edited or untracked sidecar is never uploaded or replaced.

## The Git LFS presence check is hand-written

`storage status --remote` and `doctor --remote` ask whether the Git host's LFS holds an object, with one LFS batch API `download` request that transfers no bytes (credentials from `git credential fill`).

- This is a recorded exception to "Dependencies": there is no maintained npm client for the LFS batch API, and git-lfs has no presence-only command (`git lfs push --dry-run` does not ask the server; its other commands transfer bytes). A `file://` endpoint is looked up in its folder, and an ssh-only endpoint is `unknown`.
