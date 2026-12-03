# Assetgrove plan

This plan delivers [the 1.0 PRD](PRD.md) in five phases, plus 2D tile games, which run alongside Phase 4. All are taken from its [Scope of 1.0](PRD.md#scope-of-10). Each phase ends at a gate that checks everything in it, and the next phase builds on what the gate proved. Every phase ships its skills with its code: a feature isn't done until the skill that teaches an agent to use it is. Each work area states what, not how; the PRD section linked holds the detail.

1.0 is the first release on npm. Before it, Assetgrove proves itself on a neutral sample set made on the release candidate, which loads in Godot and in a Three.js load test. Nothing in the plan waits on developers outside the team.

**A person only where the product needs one.** Agents build, review, check and measure. A person is needed for three things: picking assets (Assetgrove never approves an asset), adding a paid provider key with its limit, and the first npm publish. Picks and confirmations come from a phone as readily as from a terminal, so batches of picks are the unit of a person's time.

## Phase 1: safe core

**Outcome:** a core that is safe to share and complete enough that later phases only add. Every operation runs through the official SDKs, a person confirms picks and spend, shared files can't run code or steer keys. See [Phase 1: safe core](PRD.md#phase-1-safe-core) and [What the controls stop, and what they don't](PRD.md#what-the-controls-stop-and-what-they-dont).

**Work areas:**

- Every CLI operation as an MCP tool on the official MCP SDK, with progress for long generations and runs that survive a dropped connection.
- Confirmation in Claude Code, locally and from a phone through a remote session; a headless mode for unattended runs, set by the operator outside the repository.
- Spend: a limit at the provider required at `init`, caps in the developer's own settings that only a person raises, the ledger compared with the provider's usage, and cost decided by the provider's adapter.
- Shared files: no commands or endpoints taken from shared files; developer-written commands run only after an approval tied to that exact command.
- Keys and licences: a recipe per harness for where the key goes, redacted provider errors, and no hand-off for a route without a declared grant.
- The prompt policy, best-effort, before spend.
- Generic settings in place of those named after a CI product.
- The rest of the core: the extension contract, core routes (Vercel AI Gateway, Anthropic, OpenAI and any OpenAI-compatible endpoint), generic sprite-atlas hand-off, runs that resume and never pay twice, versioned shared files, `init` with the style bible, and the skills in the Agent Skills format. See [What we build on](PRD.md#what-we-build-on) and [Trust, safety and legal](PRD.md#trust-safety-and-legal).
- Linux, macOS and Windows in CI.

**Gate:** everything above checked, the data-dependent bars in [Success measures and the 1.0 exit](PRD.md#success-measures-and-the-10-exit) set, and each harness shown not to confirm a spend by itself when no person is present. Passed.

## Phase 2: asset management and search

**Outcome:** everything Assetgrove makes becomes a library a developer and their agent can browse, review, change and search. See [Phase 2](PRD.md#phase-2-asset-management-and-search) and the [Assetgrove Search PRD](PRD-search.md).

**Work areas:**

- Asset cards in the Open Knowledge Format, with an index and a log per folder.
- The `asset://` tree as MCP resources, walked by `assetgrove ls` and `cat`.
- Review and changes: a version stack per asset, `request_change` by region, compare contact sheets, and review records as W3C Web Annotation.
- Locks and drift reports when the style bible changes.
- Storage: picks committed with media in Git LFS, set up and checked by `init`.
- The optional search add-on, with its own skill.
- The set-level audit.

**Gate:** on a labelled test library, every asset has a card, reviews and change requests round-trip through new versions, and search meets the bars set for it before the run. Passed.

## Phase 3: extensions

**Outcome:** engines and asset kinds as their own packages on the Phase 1 contract, each with its own skill. See [Phase 3](PRD.md#phase-3-extensions).

**Work areas:**

- The Godot pack, checked in CI by a headless Godot import on a pinned version ([`packages/assetgrove-godot`](../packages/assetgrove-godot/README.md)).
- Asset-kind packs: tile sets and UI icon families.
- Audio in core: sound effects, ambience loops and music, with live routes qualified by a spike whose pass bars were set before it runs ([PRD-audio.md](PRD-audio.md)).

**Gate:** the packs pass their checks, and audio meets its [release acceptance](PRD-audio.md#release-acceptance).

## Phase 4: proven on a sample set

**Outcome:** what a game's art tools would otherwise do as a workaround is generic in Assetgrove, and a neutral sample set made on the release candidate, through the same CLI and MCP tools anyone would use, loads in Godot and in a Three.js load test. No game or engine client that uses Assetgrove takes part. See [Phase 4](PRD.md#phase-4-proven-on-a-sample-set).

**Work areas:**

- Static 3D props and structures as a core kind, handed off as glTF within a detail-level budget.
- Turnarounds from photos: a subject's photos become four-view turnaround candidates, picked like any other asset and used as that subject's references.
- `stage` and `pick` apply the target profile's style to every candidate.
- A run's options carry its cost cap.
- Every default route option a game needs (such as a model's forward axis) can be set from a settings route.
- The matte check catches a pale edge on a pale background.
- Core checks every 3D model's container, budgets, bounds, rig and clips, so a target's own validator adds only what the game owns.
- An audio hand-off any engine can read: loop points, tempo, loudness and variant sets as documented hand-off fields, with the renditions the target asks for.

**Gate:** on the release candidate, Assetgrove makes a neutral sample set: a static prop, a rigged and animated character, a sprite strip, a tile set and a sound. Every item loads in Godot and in a Three.js load test, and the [1.0 measures](PRD.md#success-measures-and-the-10-exit) hold on the runs that made the set. `pnpm gate` checks it from the `sample-set` evidence record ([release.md](release.md#the-evidence-file)).

## 2D tile games

**Outcome:** top-down and isometric 2D tile games get their art from bought, generated and rendered tile sheets through one path, with licence terms enforced and restricted media kept private. The owner added this work to 1.0 on 2026-12-02, and it runs alongside Phase 4. See [2D tile games](PRD.md#2d-tile-games).

**Work areas:**

- A tile sheet as a first-class asset with a declared layout and stable cell addresses.
- Import of a bought or hand-drawn sheet by cell, with its origin on record.
- Licence terms recorded and enforced by pick, adopt and deliver.
- A storage level per asset, with restricted media in a store the developer names.
- A Godot tile-set export from any sheet, then labels per tile, animated tiles and more autotile layouts.
- A 3D model rendered to a sprite at a fixed camera the profile declares.
- A facing on character animations.
- Generated tile sheets on a route chosen by a qualification run, including the pixel-art spike: object tiles qualified, a larger autotile layout did not.

**Gate:** every item has merged. The generated-sheet item counts once its qualification is recorded, whether or not a route qualifies. On the release candidate, a synthetic bought-style sheet goes from import to a Godot tile set, and sprites rendered from a synthetic model go through the existing hand-off into the same Godot test project. The pinned headless Godot loads both. Restricted media never lands in a public repository.

## Phase 5: first public release

**Outcome:** a stranger can install Assetgrove from npm and succeed from the quick start alone. See [Phase 5](PRD.md#phase-5-first-public-release).

**Work areas:**

- The quick start timed on a fresh machine from the packed release, by an automated run.
- The prompt policy's red-team set, including prompts written outside the team.
- Issue templates, one place for feedback, and listings in skills and MCP directories.
- Positioning in the README and the launch guide.

**Gate:** the [1.0 exit](PRD.md#success-measures-and-the-10-exit). 1.0.0 of core and every pack is published to npm and tagged.

Work outside these phases, including a game's next art run on a released Assetgrove and the adoption measures, is listed in [After 1.0](PRD.md#after-10).
