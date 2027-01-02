# Identity checks

## A character’s build

A free pick quotes explicit build details from the description in `proportions` and keeps independently written measurements. The approved views supply visual evidence without guessing measurements from pixels. A description edit updates the quoted build.

Older picks copied the world axis. Readers ignore a matching copy unless the subject independently supplies it. A preset marks the old value in `inheritedProportions` so it stays identifiable until the next pick or subject edit. After a manual axis rewrite, competing clothing and physique together signal an old copy. A shared head count alone cannot distinguish a copy from authored measurements. A build quoted from a signature feature identifies the previous description to replace on a new pick.

Painting and brief policy retain defaults for traits the subject leaves open. Free prompt construction omits competing details it recognises and instructs the model to resolve ambiguous language in favour of the description and approved views. Keep the look qualifier separate from the axis text. An identity lock without a kind means character unless the subject declares another kind. Only bible or inventory characters get figure defaults on a piece sheet, because a shared style can cover different subjects. Elsewhere omit the axis for known non-figures, including tiles. When the kind is unknown, including on a first turnaround, restrict the rule to any figures in the picture so it cannot describe the subject by default. Apply the same scope when judging the result.

`bible check` asks the vision model to distinguish individual traits from shared conventions in context. It quotes verified spans and reports unverifiable findings separately to preserve the rest of a paid answer. This separate action keeps reading and editing free.

## Identity lock scoring

Every candidate of a character with an identity lock is scored against its identity record on the `identity` route. The scorer is a typed decision model asked a five-level Score question. The default model is `perplexity/pplx-decider-v1.2`, the more accurate and cheaper of the two measured. `openai/gpt-6-luna-decisions` is the alternate.

The fallback threshold of the `score` and `boolean` questions is 0.68 (`DEFAULT_IDENTITY_THRESHOLD`), where wrong-character crops stopped passing on one labelled set. It only labels shadow scores: a run uses the threshold recorded for its bible and decision model when there is one ([identity lock bar](#identity-lock-bar)).

## Shadow mode is the identity default

Scoring runs in shadow mode by default: it records the score beside QA and filters nothing. Filtering (`identity.mode: "enforce"`) is opt-in per target profile and needs a recorded eval that met the [identity lock bar](#identity-lock-bar). Enforce never applies to 3D characters ([3D identity results are provisional](#3d-identity-results-are-provisional)). Scoring never approves.

## No enforce mode for look-alike casts

Do not use enforce mode for a cast of look-alike characters. A lock with one reference tells a character's kind from something else. On a labelled look-alike set, it separated cast members no better than chance, whichever model answered.

## Identity records are checked against their references

In enforce mode, each identity record is first checked on the `identity-check` route. The check asks whether its written signature agrees with its own approved references. Models trust the text, so a wrong record rejects the real character and accepts a look-alike.

- A record that disagrees is untrusted. Its candidates are scored in shadow until a person fixes the text or the references.
- The check runs before the first paid generation. A check that cannot run stops the run before any generation spend.
- A candidate whose scoring call failed is kept unscored and excluded from agreement. Planned pictures await that answer before pick, even in shadow mode.

## Identity lock bar

Enforce mode needs a measured bar: ROC AUC ≥ 0.95, false accepts ≤ 5% and false rejects ≤ 10% (`IDENTITY_ENFORCE_BAR`, `src/identity-eval.ts`).

- Every negative kind (drift, generic, look-alike) and every cast must meet it on 2D cases of trusted records, at a threshold fixed before the run.
- Only held-out cases count: positives and drift added after the prompt's last rewording.
- `identity-eval` recommends, among thresholds whose false-accept rate is within the bar overall, for every kind and every cast, the one with the fewest false rejects.
- `identity-eval --record --bible <BIBLE.md>` writes it with its eval to `identity-thresholds.json` beside that bible, keyed by question and model. It is refused when a case names another bible, or when the threshold misses the bar.
- Enforce mode refuses a bible, question and model with no record that met the bar. It never falls back to a default threshold.
- A plan hashes the record it uses, so a record changed before apply makes the plan stale. `import` and `generate-sheet` hash it in their request.
- No question meets the bar on held-out cases, so shadow mode stays the default.

## Identity cast question: only what the animation implies is excused

`identity.question: "cast"` is opt-in. It judges a candidate as a choice among the whole cast, every identity record in the bible. It also asks whether the candidate is on-model against the subject's approved references, which win over the written record. The score is p(subject) × p(on-model).

For each case bible, `identity-eval` plans the turnarounds and references of every lock for `cast` and only the case subjects for `score` and `boolean`. This catches local pictures before the first record check and prevents reuse after a reference changes.

- With no threshold set or recorded, shadow mode labels `cast` scores at 0.5 (`DEFAULT_CAST_IDENTITY_THRESHOLD`), because its score is a product of probabilities.
- One call sends at most 16 images (`IDENTITY_CAST_MAX_IMAGES`), so a bible with more than 15 identity records is refused.

The on-model step names no species or cast. Posture is not drift; hue, marking and proportion changes are.

- **Excused:** bent, turned or overlapping parts; a swung tail; folded wings; a blink; parts hidden by the view. A held prop or open mouth only when the named animation implies it. These are `poseDifferences`, which never lower the score.
- **Deviations:** a repainted region; a marking missing, added or moved; a see-through hole; a wrong count of marks fully in view; a signature feature changed.
- **Stretch:** a pose bends the body but never rescales it, so a body or rigid part longer or shorter than the references is a stretch.

## 3D identity scores share a lock hash

`stage` and `look-dev` use `identityRecordOf` to hash the fingerprint (including the palette) and each selected reference's role, path and content hash. The lock puts front views first and keeps bible order within each group. For scoring, `stage` sends front views first and `look-dev` keeps bible order. Scores against the same inputs can then be compared, and edits are visible even without a version bump.

## 3D identity results are provisional

`identity-eval` reports 3D cases apart and marks them provisional: no threshold or bar rests on them. Identity never filters a 3D character (`stage` of a `character-3d` spec, `look-dev`), because no question separates lit renders of the right character from their drift. With `enforce`, a 3D character is scored in shadow mode, its reason says why, and no record check runs.
