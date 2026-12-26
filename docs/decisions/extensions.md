# Extensions and packs

## Extensions load only from developer settings

An extension is code, so the only input that may name one is the developer settings' `extensions` array. Shared files travel between developers and must never steer code.

- The CLI warns once per unresolved package with its install command so unrelated work and installation can proceed. Listing all extensions requires the complete registry. Installed packs still undergo all checks. Doctor reports pack problems in its prerequisites.
- A `<ext>:<name>` id in a shared file loads nothing; it exits 2 `extension_unavailable` when that extension is not loaded. A package.json dependency alone loads nothing either.
- A package whose entry file a Git work tree at or above it tracks is refused (`extension_refused`). A project must never make Assetgrove run its code.
- The manifest (`assetgrove.api`, the peer range on `@clockgrove/assetgrove`, `entry` inside the package) is read from package.json before any import.
- Core registers its own kinds, presets and adapters through the same contract.

## Packs speak a versioned contract, checked before import

A pack's package.json declares the contract it speaks (`assetgrove.api`) and the core releases it targets (`peerDependencies["@clockgrove/assetgrove"]`). Core reads both before importing anything.

- Core refuses (`extension_refused`) a pack whose `api` it does not speak, or whose range is missing, not a semver range, or excludes core's version. The message names the api versions core speaks and its version.
- The range is checked with `semver`, pre-releases included, so a pre-release core inside a pack's bounds loads it.
- Core speaks api 3 only (`EXTENSION_APIS` in `src/extension/api.ts`).

## A pack's network goes through the injected fetch

An adapter declares its hosts (`fixedHosts`, and the settings `baseURL` when `endpointFromSettings`). `AdapterContext.fetch`, and `ExtensionContext.http` for the same hosts, is a `fetch` that refuses any other host and checks each redirect hop before requesting it.

- It guards provider-steered URLs (a download link, a redirect), not pack code: a pack can still reach the global `fetch`. So a pack's SDK must take the injected `fetch`.
- An SDK that cannot is an exception, recorded under this heading. The record names the pack, the SDK, what it examined and why it does not fit. None is recorded.
- Core's own adapters keep their SDKs' default fetch; their hosts are core's and tested here.
- The conformance suite (`@clockgrove/assetgrove/testing`) traps the global `fetch`, so a pack that bypasses `http` in what the suite exercises fails it.

## A pack's redirect loop is hand-written

The redirect loop of a pack's `http` (`src/extension/http.ts`) is the Fetch standard's HTTP-redirect fetch, plus a host check before each hop:

- It follows statuses 301, 302, 303, 307 and 308, at most 20 hops.
- A 303, or a 301 or 302 after a POST, drops the body and becomes a GET; a HEAD stays a HEAD.
- A change of origin drops `authorization`, `proxy-authorization` and `cookie`.
- `redirect: "manual"` and `"error"` are honoured.

Why it is hand-written:

- undici's dispatcher interceptors would check each hop, but Node does not expose its bundled undici. Adding it means a second HTTP stack whose dispatcher Node's `fetch` accepts only while versions agree.
- A dispatcher also guards only undici's `fetch`, while this guard wraps whichever `fetch` it is handed.

`test/release/extension-http.test.ts` runs it against loopback servers.

## A pack registers its QA checks; an undeclared reason never filters

Every kind declares each check its reasons name in `checks` (`exact` or `model`, with an optional `operation`, `version` and `source`). A kind may ship `stability` entries for its model checks, validated when the pack loads. Otherwise a pack's model-backed check could filter unmeasured.

- A reason naming a check neither its own kind nor core declares is advisory (`shadow`, cause `undeclared`) and never filters; `stage` names it.
- A kind's reasons are judged by core's declarations and entries and the kind's own, never another pack's.
- A pack that declares a check id core declares (or a family covering one) is refused at load. So no pack changes core's filtering.
- Where two of a kind's declarations cover a reason, the model-backed one wins.
- `facing` and `identity-lock` have a mode `gated` only core may use: core gates those decisions by its own rules.

## A kind's exact checks make no call

An exact check is deterministic and free. Core runs it under a `Caller` that refuses every call (`RefusingCaller`, which records each attempt). The conformance suite runs each one twice: a call, or a different answer the second time, fails the suite. A `model` check runs under the candidate's `Caller`, reserved and recorded like every call.

## A pack runs its own tools in scratch under approval, and downloads only pinned files

Packs go through core to run an engine headless or download files they do not ship.

- **Declared, from settings.** A pack lists its tools (`tools: [{ id: "<name>:<id>", setting }]`). The executable's path is in its `extensionSettings` block, so the developer names the program. Core's FFmpeg is the exception: with `audio.ffmpeg` unset it uses `ffmpeg` from PATH. A preset runs one only through its context's `run`.
- **Approved by bytes** (kind `tool`). The hash covers the tool id, the argv relative to scratch and the executable's sha256. It also covers every file the argv names, or lies under a named directory. Identity is read from bytes, never by running the program. Unnamed per-asset data is not hashed, so one approval holds across assets.
- **Scratch, never the project.** A game resource can embed a script, so no target file reaches scratch unread. The tool runs key-free in a temp directory outside the project, and its output returns under core's usual path checks and confirmation.
- **The record.** A tool run in `write` is a provenance `commands` step; every run is listed in `handoff[i].tools`.
- **Pinned downloads.** `assetgrove extensions setup <name>` runs the pack's `setup(ctx)`, which fetches only through `ctx.download` with a shipped version and sha256 (or `sha512`). On a mismatch it deletes the file and fails, and tries no other host.

## Project skills

`init` copies the core skill trees into both harnesses. The packaged art guide links to the project bible by relative path so a skills installer can replace it in either order. On upgrade, retire only the exact former init guide for this world so that custom guidance survives. Terminal confirmation writes settings only, so the pending result names the add command to repeat. After settings approval and loading, `extensions add` copies only the resolved pack's namesake skill, even if installation or setup is skipped. These files follow the installed code, so either command replaces edits to its packaged files. Keep project choices in the bible.
