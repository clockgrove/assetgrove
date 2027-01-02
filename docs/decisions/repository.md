# Repository checks and file formats

## Repair Git rules without regenerating project files

`init --git-only` reads the current profile to locate the library and adds missing rules to its `.gitattributes` and the project's `.gitignore`. Attribute defaults precede local overrides. Repairing LFS routing must preserve the developer's profile, bible and existing Git rules.

## Settings changes are written with jsonc-parser

`settings change` (`src/settings-write.ts`) edits the developer settings in place with `jsonc-parser`. The edit skips `modify`'s own formatting and keeps only the formatter's changes inside the new span. Every other byte stays as the person wrote it. `JSON.stringify` would rewrite the whole file, and `yaml` writes JSON back in its own layout.

## Bible and spec edits keep the file's bytes

Every change to `BIBLE.md` and an asset spec goes through an Assetgrove command, so its formatting has to stay byte-stable: an agent's next exact-text edit must still match. Re-serialising the front matter does not keep it.

- **Parsing and writing: `yaml`**, already a dependency, parses a YAML document and writes any new node. **JSON: `jsonc-parser`'s `parseTree`**, already a dependency, finds each value's range. Its `modify` is not used: it mangles an array's last-element removal and re-lays one-line objects.
- **Written here:** `src/text-edit.ts` compares the document before and after a change and splices only the differing ranges into the source. A scalar keeps its quoting, a block map or sequence keeps its indentation, a flow collection is edited entry by entry with replacements rendered in flow context so commas stay inside strings, a new scalar is written on one line (quoted when it must be), and comments, blank lines and line endings stay. A JSON entry is set or removed with its comma, on one line in a one-line container. Every edit is parsed again and must give exactly the values asked for, or it is refused.
- **Why not the library:** no library guarantees a byte-stable YAML round trip. `Document.toString()` re-indents sequences, re-flows flow collections, drops blank-line layout and re-wraps long scalars, so `parseDocument` then `toString()` rewrites lines nobody touched.
- **Limits:** an emptied collection is written anew; reordering keys is not an edit. The node ranges `yaml` reports are used only to find a node's lines.

## The tracked-key scan is hand-written

The tracked-key guard (`src/guard.ts`) refuses (exit 2 `key_tracked`, naming the file, never the value) a file Git tracks that holds a key.

- It reads each file in `git ls-files -z --cached`, staged and working-tree, skipping Git LFS pointers and files over 4 MB.
- A hit is the exact value (16 characters or more) of a configured key variable. A key-shaped literal assigned to one by name in shell, JSON or YAML form is also a hit. A by-name hit can be acknowledged by blob id in `keyGuard.acknowledgedBlobs` ([settings.md](../settings.md#tracked-keys)).
- The key variables are the adapters' defaults, a loaded pack's included, and every `keyEnv` in the settings.
- It runs at MCP server start, at each paid command's start, and on the `pick` and `write-families` target. A git that cannot list or read the files is a refusal, never a pass.

gitleaks and TruffleHog are native binaries, and detect keys by pattern rather than by this process's configured names and values.

`redact(text)` (`src/redact.ts`) replaces each configured key's value (8 characters or more) with `[redacted:<ENV>]`, and masks Authorization, Bearer, `Key <token>` and x-api-key values.

## Shared files carry a format line

Shared files travel between developers and Assetgrove versions, so a loader refuses a file it does not read instead of misreading it.

- Each carries `format: "assetgrove-<kind>/<n>"` first, at the versions in `FORMAT_VERSIONS` (`src/formats.ts`): the target profile, the style bible's front matter, style presets and recipes.
- `readFormat` exits 2 `format_unsupported` with a reason: `missing`, `too_new`, `too_old` or `unknown`.
- A file in an older format is refused, never upgraded; the error names the version found and the one Assetgrove reads. Loaders never change a file by reading it.
- Per-request inputs (specs, briefs, groupings) carry no format line.

The target profile's top-level fields are validated with zod, so an unknown field is invalid input.

A bible that lists references requires `referenceLicense`, and provenance records `referenceLicenses`. They gate nothing: Assetgrove cannot know whether a stated licence is true.

Reference paths in shared files must resolve, symlinks resolved, inside the project root. That root is the nearest ancestor of the bible's directory holding `.git` or `.assetgrove`, else the bible's directory. The home directory is never a project root. So a shared file cannot make Assetgrove read or send an image from elsewhere on the machine.

## Record paths use /; case-only collisions are refused

Runs, targets and shared files move between Linux, macOS and Windows. `src/paths.ts` holds the rules.

- Relative paths in records and JSON output use `/` on every OS, and readers accept `/` only.
- A provenance record names its paths relative to its own directory, so a committed record carries no home path. A reader matches a reference by its hash.
- Stage, rig, lod and look-dev use the last segment of each artifact name (either slash), make it portable and number collisions ignoring case. This keeps subject names usable on every OS. Look-dev checks paths during command preparation because the runner can pay for prompt policy before look-dev starts. Side files keep their exact names because models reference them.
- Before a hand-off or staged candidate writes anything, its whole write set is checked. Two paths differing only by case, or a segment holding `:`, exit 2 `invalid_input` on every OS.
- Windows cannot start a process in a working directory past 260 characters, which limits a target's validator; Node's own file I/O is not limited.

## The Web Annotation subset is validated by zod

Review records (`<assetId>.review.json`, [library.md](../library.md#review-records)) are W3C Web Annotation `AnnotationCollection`s. `src/library/review.ts` checks the subset Assetgrove writes with a zod schema of loose objects, so readers keep members it does not know.

- No maintained Node library writes Web Annotation. The npm packages are unmaintained, or are browser clients with their own UI and storage. Others read JSON-LD in general and would not keep the one-item-per-line layout Git's union merge needs.
- An annotation id is the first 16 hex of the sha256 of its canonical JSON. So two branches writing the same annotation write the same line.
- Review anchors: a time range is the Media Fragments form `t=start,end` or `t=npt:start,end` in plain seconds, checked by `parseTimeFragment` with one regular expression. Any other temporal form is refused. The npm Media Fragments parsers are unmaintained or aimed at IIIF.

Git LFS pointers are parsed by hand: three lines of text, and the `git-lfs` binary touches the work tree and the network.

## Recording design decisions

This is Assetgrove's current design: each rule with the reason it holds now, grouped by subject. A change that changes a rule changes it here, in the same pull request as the code. A dependency exception (hand-written format, protocol or codec code) is recorded here with the libraries looked at and why none fits.

## Docs stay short by review

Keep docs short: cut what is no longer true, and don't repeat what the code already says. The reviewer judges that. A word count can't tell a useful sentence from a wasted one, and a limit that fails the check stops changes that have nothing wrong with them.

A PR edits only the sections its issue concerns, and never trims, rewords or drops a line in another section.
