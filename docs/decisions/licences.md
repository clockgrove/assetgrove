# Routing and licences

## Routes come only from developer settings; grants belong to provider and model

Which provider and model serve an operation decides what is spent and what the output may become. So routes come only from the developer settings: `routes.<operation>` over `roles.<role>` over the configured adapters' default routes. Shared files, run options and plans carry no route.

- A route must name a configured provider whose adapter has the role's capability, or the command exits 2 `route_unavailable` before any reservation.
- An output grant and provider terms describe one (provider, model) pair. An override that changes either carries only the grant and terms it declares itself.
- Each call records its route as `<providerId>:<operation>:<model>`.
- The direct routes use the AI SDK's own provider packages (`@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/openai-compatible`), pinned exactly. Each is given its key and endpoint explicitly, so no `*_BASE_URL` variable applies.
- Typed decisions on these routes use the SDK's structured output (`Output.object`), and the call's `decision.decisionSource` is `structured-output`. The gateway's decision models record `decision-model`.

## Model use limits

A route can carry `useLimits`, each with `text`, a terms `url` and the date read (`asOf`). Settings can add to the model’s limits. Jobs bind them to spend confirmation and calls preserve them for hand-off, so readers see the terms in effect for that run. They are notices only. A model’s permitted audience cannot be inferred from the machine running Assetgrove.

## Provider output grants

Provider terms differ on who owns an output, so each route declares its `outputGrant` (`license`, `plan`, `commercial`, `relabel`, `attribution`). Each call records it when available, and the provenance carries the most restrictive combination over its calls.

- To keep a take without regenerating it, a person can use `runs declare-grant` to fill missing grants on staged calls from the exact provider, operation and model in developer settings. Each such call records `outputGrantDeclaration` with the settings field, self-reported name, UTC time and `afterCall: true`. Existing grants and the call journal stay untouched.
- **No grant, no hand-off.** A provenance with a call that records no grant is refused at `pick` and `write-families` with exit 7 `license_refused`. The message names the call's route and the settings field that declares it (`routes.<operation>.outputGrant` or `roles.<role>.outputGrant`).
- The provenance's `license` is the target's licence only when the grant allows relabelling. Otherwise it is the granted licence, when that licence is commercial and the target lists it in `acceptedLicenses`. Anything else exits 7 before a file is written.
- A pick treats `license` as a hand-off field. It applies the grant to the current profile when planning and writing so `{{profile.license}}` resolves to the same licence for the confirmed media path and the provenance directory. A profile edit during confirmation requires a fresh confirmation.
- When adopting a hand edit from a run, use the licence from the current version’s provenance in the run profile. The staged licence can predate the pick, and someone can edit the card’s copy. Using either can change the licence or move the media.
- Staging is unaffected, so free-credit trials that never reach a target still run.

## A third-party origin's terms

A supplier's licence is recorded as terms Assetgrove can act on. A person decides the answers; Assetgrove never reads licence text.

- `import --origin` records `terms`: `commercial`, `modification`, `redistribution` and `reference` (use as a generation reference), each `yes`, `no` or `not-stated`, with the supplier's `wording` verbatim.
- Every hand-off's confirmation (`write-families`, `pick`, `library adopt`) shows the terms, and its digest covers them.
- Image and audio transforms and renditions use the picked record, including one embedded in a manifest or stored separately. A current review requires a record even when an older pick omitted the path. Transforms protect and hash the container and refuse unreadable records so a different layout or an explicit rendition record cannot drop supplier terms.
- Side files inherit the same restrictions as their asset unless they have their own card. If the card is missing or unreadable, use the current review to identify the parent. The parent record cannot authenticate different bytes. Extraction masks and the albedo, requested maps, their dependencies and light masks in `materials` contribute terms like direct inputs. Different third-party records cannot share one origin, so conflicting terms stop the operation.
- Every hand-off is commercial use of a modified copy. It is also reference use when its provenance records a call that makes media. A release `deliver` adds redistribution.
- What the terms do not allow is refused: exit 7 `license_refused` at hand-off, `origin_terms` at delivery. Each refused permission has an outcome: `forbidden`, `unstated-no` or `question`.
- Not stated is no for redistribution and reference use. For commercial use and modification it is a question for the developer, refused until they record an answer.

## Licence windows use the licence's time zone and fail closed

The release gate's licence windows ([transform.md](../transform.md#the-release-gate)):

- A window's `from` and `until` are both inclusive.
- The delivery date is the calendar date in the target profile's `release.timeZone`, an IANA zone, computed with `Intl.DateTimeFormat`. It is required with `licenseWindows`, with no default: the right zone is the licence's, not the machine's. The evidence prints the zone and date.
- The card's `license` is parsed with `spdx-expression-parse`; one that does not parse is refused with the parse error. An `AND` needs every component to pass; an `OR` passes when one alternative passes. A licence id no window names passes, and the evidence says so.
- A window's `license` must be a single licence id (or `id WITH exception`), checked when the profile is read. So a typo cannot leave a licence without a window.
- With `licenseWindows` set, a card with no `license` refuses a release (`license_window`); `--preview` and `--draft` report it without refusing. Without `licenseWindows`, the gate checks no licence.
