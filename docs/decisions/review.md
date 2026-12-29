# Review and pick

## Pick checks and previews

Before asking, pick checks each entry’s profile, presets, extensions, settings and target. At least one candidate must pass the checks possible before a choice, including integrity, licensing and known destinations. Those paths include renditions and library files. A file cannot also be a directory, even across batch entries.

Presets declare unconditional tools in `requiredTools` and can use `toolsForPick` for dependencies determined by options, the candidate and existing target files. Pick resolves executables without running them, including FFmpeg for AAC. This avoids saving an unusable choice. If a later step fails, the unchanged request can reuse its saved choice.

The agent sends run previews before asking, including the staged master for a sound. Assetgrove cannot know what reached the person. The terminal prints paths, and the form names files in the run previews. Even when the names overflow, the form says to ask for any missing previews.

## A failed hand-off check leaves the target intact

A pick checks files after writing them, so a failed check could otherwise destroy a working version. Under the library lock, the pick saves each destination before replacing it. On failure it removes new files and restores previous ones, including changes to Git ignore rules. Validator rejection still records the version for review.

To keep picks portable, cards and review records reserve their ids across Unicode case variants. Different ids cannot share a media destination. A replacement confirmation names the working file if Git cannot find its bytes or their LFS pointer in reachable local commits. A staged copy alone can disappear on the next `git add`. The confirmation binds the path, working hash and warning so a later edit requires a new decision.

An interrupted hand-off can leave files without any library record. So `library check` also looks for media without cards and manifests or provenance without media using the profile's layout. A placeholder matches one folder, so files kept deeper in the tree stay outside the scan. Add a layout with the folders written out for each value that holds several, taken from the profile or read from the media path of an asset with a card. A layout without such a value never changes. Normalize expanded paths as on write. Recover the spec id by removing only the card’s recorded family suffix from the library id. When only that id links a record to a picture, prefer the known id if it fits the picture’s layout. A separator can occur inside either value, so splitting the filename alone can credit the wrong manifest. Read a card's picture by its kind's layout first, so one kind's folder cannot vouch for another kind's missing picture. Recorded sidecars distinguish auxiliary files from dotted asset ids. A media hash or resource path identifies a pair when layout fields cannot.

## Asset records reflect their inputs

A hand edit has no run or candidate. Adoption and change requests take both identifiers from the newest version naming a run so the original spec and output fields stay together. A change after adoption reads the current hand-off's provenance because only that record includes the human edit and its composite source type. Resolve the layout with the hand-off’s preset registry. If the adopted record is unavailable, refuse before spending because the run predates the edit.

A pick, approval or family write using a saved inline answer records `self-reported` in the review, card and credits. Only a live prompt or form can attest to its own channel. The separate `confirm <id>` command records `terminal` for replay. Local records remain unsigned.

`init` names the profile for the world (by default the directory). Its manifest takes the source kind from provenance, omits unavailable media fields and leaves mutable review state to the review record and card. Drift lists imported files separately because no bible shaped them.

## Review records order by stamps that never go back

A record's versions and annotations are ordered by their stamps (`at`, `created`), and "current" is the last. So a pick, adopt or assessment that succeeds must be the current one afterwards, whatever any clock says.

- Each writer stamps what it appends with the later of its clock and 1 ms after the record's latest stamp. It reads that stamp under the record's lock: a Lamport clock in the stamp.
- A parent pointer per version would add a field, need a second rule for assessments, and still need a tie-break for two branches' siblings. Stamps keep the format and order rule (stamp, then sha256 or id), so records merged by union still read in one order.
- The cost: a stamp can read later than the writer's clock.

## Compare at display size

`lineup` keeps input order and labels each row with its subject, model and candidate so the same sheet can compare subjects or models. Each view identifies the original file. The default pairs a 256 px view with a 32 px view on light and dark. Through 64 px, nearest-neighbour enlargement of the rendered thumbnail reveals exactly which pixels survived shrinking.
