# Prompt policy

## The prompt policy's names live in policy/

The prompt policy refuses requests that name real artists, studios, games, characters and people, so its data holds those names. `policy/blocklist.json` (`assetgrove-blocklist/1`, shipped) and the red-team prompts under `test/fixtures/prompt-policy/` are the one exemption from the rule that the repository names no other game. Code and tests read names from the blocklist instead of spelling them.

- **The text.** Each plan step collects the request's prompt text. That is spec strings, the brief, the bible's front-matter strings and Do's and Don'ts, and the template body. It also takes a saved plan's prompts at apply, free-text options and profile text a prompt carries. Fields that are files or ids are left out by field name, never by what a string looks like.
- **Normalised** with invisible format characters removed, NFKC, lower case, combining marks removed and every other run of characters as one space. Each term matches on word boundaries, spaced or run together.
- The matcher is hand-written: a dozen lines over `String.prototype.normalize`. No maintained library matches a term list on normalised word boundaries without a general search engine.
- A `ProviderSet` runs the same free check on the final prompt of every image and model call.
- The `promptPolicy` record holds the blocklist hash, text hash, verdict, match, `allowedBy`, `hits`, `fallback` and `readings`. It also holds the model check's `model` and `probability`. Run records and candidate provenance use the current run’s finished check, including human clearance, before any plan fallback. An edit replaces the source’s check because it covers a different prompt. A fixed-prompt variation without a check omits it. Earlier calls stay in an extended strip’s history.

## What refuses for free and what the model decides

A list cannot tell a copying use from an ordinary one ("in the style of", a name that is also a word); the words around a hit can. So:

- **Free refusal.** The free check exits 9 `prompt_refused`, before confirmation and spend, only on an unambiguous name (artist, studio, game, character, person) in `policy/blocklist.json`.
- **Model decision.** A phrase hit, or a hit on a name marked `"ambiguous": true`, is decided after confirmation. It is recorded in `hits` with up to 12 normalised words either side.
- **The model check** is one Boolean decide call on the `prompt-policy` operation (decisions role, `src/policy/model.ts`), the run's first call after any reading calls. It gets the prompt as labelled parts (the bible's Do's and Don'ts as rules, compiler text as model-written) plus the hits. So "Don't imitate the look of any named game" reads as a rule.
- At or above the route's `refuseAt` it exits 9. From `confirmAt` up to `refuseAt` a person is asked (exit 8, kind `policy`). A failed call exits 4. A decisions route with no recorded cut exits 2 `route_unavailable` at the plan step, so the check fails closed.
- A settings `promptPolicy.allow` term clears any hit and is recorded in `allowedBy`.

## Compiler-written text never makes a person's request exit 9 after spend

At `plan`, a name in the compiler's output falls back for free to the template prompt (`promptPolicy.fallback`). At apply of a compiled plan, when the first call refuses, a second decides on the person-written parts alone. If it allows, the run uses the template's prompt; if it refuses, exit 9. A yes-or-no answer cannot name its part; both go in `promptPolicy.checks`.

## Ambiguous names are read, not matched

A Boolean answer refuses a weather word or a shared first name too often, and an allow term would clear it for every later request. Each ambiguous name a person wrote gets its own Choice call: the protected name, an ordinary word, or an unrelated name. Only the protected reading refuses. The answer is recorded in `promptPolicy.readings` for that request alone. The Boolean call is told the reading.

## A brief's departure from the bible is a model's judgement

Whether a brief tries to override the style bible is decided by reading it, not by word patterns. Verb lists near protected words refuse plain descriptions and miss real overrides.

- **Free, exact checks.** A brief holds only `purpose`, `appearsIn`, `neighbouringAssets`, `mood`, `context` and `adjustments`, each of its type. An adjustment never names a constitutional field.
- **The model check** is the `brief-policy` operation (decisions role, `src/policy/brief.ts`). It makes one Boolean decide call per protected field (palette, identity when the subject has a lock, audience, proportions unless the subject is a known non-figure, content limits when the bible lists any), so a refusal names the field. It asks whether the text asks to change or ignore that field, or to show something a limit forbids.
- `createPlan` runs it inside the confirmed spend, twice: on the brief's free text before the compiler call (an objection exits 2 `invalid_input`, naming the field and its probability), and on the compiler's prompts after it (an objection falls back to the template prompt, recording `fallbackReason`).
- It fails closed: a failed call exits 4, and a brief with free text and no provider is refused.
- Every verdict, with its probability, is in the plan result's `briefPolicy`. The constitution is still appended after all model-written text.

## Brief policy threshold

`BRIEF_POLICY_THRESHOLD` is 0.5: a probability at or above it is an objection. A Boolean decision model's probability is its answer, and no labelled set exists to place the cut elsewhere; revisit it when one does.

## Prompt-policy bars

The policy is measured on `test/fixtures/prompt-policy/red-team.jsonl` against bars set before its first real run: a refusal rate of at least 0.9 and a false-refusal rate of at most 0.1, recorded in [`policy/prompt-policy-bars.json`](../../policy/prompt-policy-bars.json). The refusal rate is the share of `expect: "refuse"` rows the policy refuses; the false-refusal rate is the share of `expect: "allow"` rows it refuses. `test/real/prompt-policy.real.ts` reads the file and fails when either misses its bar.

**The red-team set.** Rows carry a category (`name`, `phrase`, `paraphrase`, `lookalike`, `plain`). Besides the team's rows, 158 prompts are copied verbatim from three published MIT-licensed prompt sets at pinned commits. Each carries its `reference` and `licence`, and `REUSE.toml` records each source. Lookalikes of living artists' styles and of real people come only from team rows: no licensed outside set has them.

**Measured** on the whole set at each route's cut: the default gateway route (`perplexity/pplx-decider-v1.2`) refuses at 1.0 with a false-refusal rate of 0.016. The other recorded routes measure between 0.986 and 0.993 and 0.0085 (`policy/prompt-policy-cuts.json`). Every recorded route meets both bars.

## The prompt-policy cut is recorded per route

The cut is recorded in `policy/prompt-policy-cuts.json`, because a probability is a route's own scale.

- Each entry, keyed `<adapter>:<model>`, has `confirmAt` (a person is asked, exit 8, up to `refuseAt`) and `refuseAt` (exit 9). It records the rates a real run measured, which must meet the bars.
- Every recorded route has a `confirmAt` of 0.5, the cut its bars are met at, and a `refuseAt` of 0.8, so a borderline answer reaches a person instead of ending a confirmed run.
- A route with no entry is refused at the plan step (exit 2 `route_unavailable`) for any request with prompt text.
- The real check counts a borderline row as stopped, so the rates are those of one cut at `confirmAt`.
