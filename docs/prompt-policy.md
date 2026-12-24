# Prompt policy

Assetgrove refuses a request whose prompts ask to copy a living artist's style, a studio, a game, a copyrighted character or a real person. A name on its list refuses for free, before anything is spent. A model decides a phrase such as "in the style of", or a name that is also an ordinary word, when the run starts. The policy is best-effort.

## What is checked

Every paid command's free plan step collects the request's prompt text: `plan`, `apply`, `stage`, `generate-sheet`, `fill-facings`, `import`, `materials`, `look-dev`, `animation-qa`, `fix-frame`, `request-change`, `identity-eval`, `identity-check`, `turnaround`, `vary` and `audit`. Each string keeps a label for the part it came from:

- the spec's strings, except `assetId` and `keyPose`;
- the brief;
- the bible's tone fields and its Do's and Don'ts, except its reference paths;
- the prompt template's body;
- at `apply`, the saved plan's inputs and the compiler's prompt and negative, labelled model-written where they differ from the template's;
- free-text options a prompt carries, such as `fix-frame`'s `--family`, `--subject` and `--note`, `import`'s `--subject` and `--hints`, and `request-change`'s region notes;
- the subject that `stage`, `generate-sheet`, `look-dev` and `request-change` prompts name, and each strip's family and subject that `animation-qa` prompts name;
- target-profile text a prompt carries: the motion template `generate-sheet` and `fill-facings` state, and the groom seasons `look-dev` describes.

Fields are left out by name, never by what a string looks like (`NON_TEXT_FIELDS` in `src/policy/text.ts`). Every other string is checked, even one that looks like a path. A spec with no `subject` uses its asset id as the subject, so the id is checked in those commands. Give the spec a `subject` to keep the id out of prompts.

The text is normalised (invisible characters removed, NFKC, lower case, diacritics removed, runs of spaces and punctuation made one space). It is then matched against `policy/blocklist.json` on word boundaries; a two-word term also matches run together.

## The free check

An unambiguous name (artist, studio, game, character or person) exits 9 `prompt_refused` before any call. `error.policy` carries the `match` (`term`, `kind`), `blocklistSha256`, `textSha256`, `verdict` and `allowedBy`. The plan step, `--dry-run`, `estimate` and the final-prompt check refuse the same way.

Two kinds of hit refuse nothing by themselves:

- a phrase, such as "in the style of", "inspired by" or "imitate";
- a name marked `"ambiguous": true` in the blocklist: one that is also an ordinary word or a given name.

Each is recorded in `hits` with its `term`, `kind`, `ambiguous`, `part` and `context` (up to 12 words either side). The model check decides them.

A `ProviderSet` repeats the free check on every final prompt before an image or model call. A name added after the plan step is refused too.

## The model check

When a request carries prompt text, its plan holds one `prompt-policy` job. Only text a call sends counts: `animation-qa --no-vision` calls no model, so it checks no text and plans no job. After the spend is confirmed, it is the run's first call. The forecast, `--dry-run`, `estimate` and the request digest count it.

The job makes one Boolean decide call on the `prompt-policy` route (`routes.prompt-policy`, else the `decisions` role; [models.md](models.md#default-routes)). The model gets the labelled parts and the hits. The Do's and Don'ts are marked as rules the art must follow, so "don't imitate any named game" reads as a rule. Its answer is the probability that the text asks for a copy:

| Answer                                | Outcome                                                                                      |
| ------------------------------------- | -------------------------------------------------------------------------------------------- |
| at or above the route's `refuseAt`    | exit 9 `prompt_refused`, with `model` and `probability` in `error.policy`; nothing else runs |
| from `confirmAt` up to `refuseAt`     | borderline: a person is asked (below)                                                        |
| below `confirmAt`                     | the run goes on                                                                              |
| the call fails or answers out of type | exit 4 `provider_error`; nothing else runs                                                   |
| no provider serves the route          | exit 2 `route_unavailable` at the plan step                                                  |

The check fails closed: a run never goes on without it. It is journaled, so a resumed run does not pay twice, and it is reserved under the run's cap.

**Compiler-written text.** At `plan`, a name in the compiler's output falls back, for free, to the template prompt (`promptPolicy.fallback`). At `apply` of a compiler-written plan, the run forecasts two calls. When the first refuses or is borderline, a second decides on the person's parts alone. If it allows, the run uses the template's prompt and records why; if it refuses, exit 9. `plan` forecasts its own call plus its `apply`'s.

### The cut per route and the middle band

A decision model's probability is not calibrated across models, so each route has its own cut. `policy/prompt-policy-cuts.json` holds one entry per `<adapter>:<model>`: `confirmAt`, `refuseAt`, and the `refusalRate` and `falseRefusalRate` a real run measured. The gateway's and OpenRouter's default routes are measured in the package. [Cloudflare](cloudflare.md) needs a measured cut for `cloudflare:typesafe/jev` or a separate measured `prompt-policy` route. The scripted test stand-in takes the default route's entry.

A developer's own measurement of another route goes in the settings' `promptPolicy.cuts` ([settings.md](settings.md#roles-and-routes)) and wins over the package's entry. On a route with neither, a request with prompt text exits 2 `route_unavailable` at the plan step, naming the route and the file. To use another route, measure it with `test/real/prompt-policy.real.ts`, naming the model in `ASSETGROVE_PROMPT_POLICY_MODEL` and a core adapter other than the gateway in `ASSETGROVE_PROMPT_POLICY_ADAPTER`; it prints the cuts that meet the bars and the entry to record.

The policy is measured on `test/fixtures/prompt-policy/red-team.jsonl`. The bars are a refusal rate of at least 0.9 and a false-refusal rate of at most 0.1 ([design decision](decisions/prompt-policy.md#prompt-policy-bars)). A borderline row counts as stopped for both rates.

A borderline answer is a confirmation of kind `policy`, naming the run's digest, the text's hash, the model and its probability. At a TTY or in an MCP form it is asked inline. Otherwise the command exits 8 `confirmation_required`; run `assetgrove confirm <id>`, then run the command again. The journaled answer is reused, and the clearance covers that request once. Headless settings and [delegation](settings.md#delegation) never clear it. The record carries `borderline: true` and `clearedBy` (`id`, `method`).

### Ambiguous names: the reading call

For each distinct ambiguous name in a person-written part, the job first makes one **reading call**: a choice decide call on the same route. It gets the term, its kind, each sentence it appears in and the labelled parts, and picks one reading:

- `protected`: the protected name itself. Exit 9 `prompt_refused`, with the term in `error.policy.readings`.
- `word`: an ordinary word.
- `other-name`: an unrelated name that happens to match.

A `word` or `other-name` reading takes the name off the Boolean call's flagged words, for this request only. The readings are recorded as `readings` (`term`, `kind`, `reading`, `model`, `probability`). An ambiguous name found only in compiler-written text gets no reading call. Reading calls are forecast, journaled and reserved like the Boolean call.

## The record

The `promptPolicy` record goes in `request.json`, the run record and each candidate's provenance. It holds the deciding `model` (`<provider>:prompt-policy:<model>`) and `probability`, the `verdict`, `hits`, `readings`, and any `fallback`. `checks` lists every model answer with its `scope` (`all` or `person`), `model`, `probability` and `refused`; the deciding one is marked `decided`. The normalised text's sha256 is the WorkPlan's `policyTextSha256`, part of the request digest.

## Allow terms

The developer settings' `promptPolicy.allow` lists terms the policy always lets through. An allow term clears any hit, name or phrase, and is recorded in `allowedBy`. Allow terms live only in the settings, never in a shared file. An ambiguous name needs none: its reading call decides it.

## What it cannot do

- It reads text only. A reference image, key pose or turnaround photo copied from someone else's work passes it.
- Its model can be wrong both ways, at the rates the red-team set measures.
- It cannot police a developer's own model trained on someone's style.
- A style described in words neither the list nor the model recognises passes.

The person who picks each asset stays responsible for it.
