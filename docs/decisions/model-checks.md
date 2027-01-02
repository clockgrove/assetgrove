# Model checks and measured bars

## Decision models for QA

Identity scoring, and animation QA's identity flicker and holes, use typed decision models. Each reports the model's probability for its answer. A confidence the model writes itself sits between 0.5 and 0.8 even on correct answers, so it is only logged.

- Identity flicker and holes are typed Boolean decisions on the `decisions` role. Each flags on the answer alone (cutoff 0.5).
- Perspective stays in the candidate's vision QA. There is no labelled perspective data to choose a decision model or cutoff from.

## `gemini-decision-2` is measured on every labelled decision route

`google/gemini-decision-2` is measured beside `perplexity/pplx-decider-v1.2` on each committed labelled set. A default switches only where a model agrees more at equal or lower cost and latency. It wins no route, so every default stays. It costs more on every bench, and its median latency is higher wherever it is measured except identity.

- **One call** ([`decision-models/`](../../bench/decision-models/README.md)): it reads Score, Boolean and Choice questions about images, takes 64 images in a call and answers a 16 px image. `DECISION_MODELS` lists it with no limit.
- **Style check** ([`style-decision/`](../../bench/style-decision/README.md), beside 17 other decision models): 38 of 64 agree with flash at 0.7, against `gemini-decision-1`'s 48 at the same cost.
- **Prompt policy** ([`prompt-policy-cut/`](../../bench/prompt-policy-cut/README.md)): it meets the bars at 0.5, so its cut is recorded. The default model refuses two more must-refuse rows at a fifth of the cost.
- **Labelled sets** ([`decision-routes/`](../../bench/decision-routes/README.md)): it fails 3 turnaround cases the default passes, and passes 22 wrong-sided handedness cases against 9. Both qualify on prop facing. On identity its AUC is 0.935 against 0.911, at 22 times the cost; neither meets the enforce bar.
- **Walk sheets** ([`rejudge/`](../../bench/nano-banana-3/rejudge/README.md)): no `sheet` verdict moves. It flags identity flicker on 10 strips the default passes, at 19 times the cost.

Routes with no labelled set are not measured: `brief-policy`, `brief-clamp`, `ui-asset`, `style-verdict`, `reference-view`, `clip-map`, `lookdev-marking`, `bible-staleness` and `motion-template`.

## Model-backed checks advisory at 0.1

A model-backed QA check can answer differently on the same input, and can agree with itself and be wrong. So it filters only where measured right against labels.

Each check declares whether it is model-backed (`src/qa/stability.ts`). `src/qa/stability.json` holds measured entries (`checkId`, `version`, `model`, the labelled cases and errors of each class, `repeats`, `agreement`, `measuredAt`, `measuredBy`, `labelledSetSha256`). A model-backed check filters only with an entry for its id, its version and the model its route resolves to on the run, that has:

- at least 15 cases of each class (`MIN_CLASS_CASES`);
- a false-pass rate (`falsePasses / failCases`) of 0.05 or less, and a false-fail rate (`falseFails / passCases`) of 0.10 or less;
- `repeats >= 3` and `agreement >= 0.95`.

Otherwise its reasons are advisory: marked `shadow`, recorded and shown as "not filtered", and never filter or fail a run. A candidate an advisory check faults is kept; the result says why in `filtering: [{check, state, cause?}]`, the cause being `no-entry`, `model-differs` or `undeclared`. A run on a non-default model turns filtering off for every check measured only on the default.

The checks with no qualifying entry on the core default vision model are listed in [`src/qa/advisory.json`](../../src/qa/advisory.json), and [below](#the-advisory-checks-and-what-they-judge) by what they judge. A test fails on a model-backed check with neither such an entry nor a place in that list.

## The advisory checks and what they judge

Each check in `src/qa/advisory.json`, by what it judges:

- `background`, `frame-count`, `identity`, `perspective`: the vision verdict on a still or strip ([models.md](../models.md)).
- `identity-flicker`, `holes`: animation QA's decisions on each frame ([animation.md](../animation.md)).
- `cutout`: `stage`'s background removal ([background removal](prompts.md#stages-background-removal-is-the-sheet-paths-matte-judged-by-a-model)).
- `handedness`, `direction-flicker`, `direction-identity`: `fill-facings` and the directions of one action ([animation.md](../animation.md)).
- `turnaround:not-subject`: whether each turnaround view shows its subject alone ([turnaround.md](../turnaround.md)).
- `turnaround:views` checks directions and accessory visibility across the generated sheet ([turnaround.md](turnaround.md)).
- `prop-facing`: which way a prop's raw mesh faces ([props-3d.md](../props-3d.md)).
- `lookdev-markings`: whether each identity marking survives look-dev ([look-dev.md](../look-dev.md)).
- `style-score`: `apply`'s style verdict on each candidate ([generation-knobs.md](../generation-knobs.md)).
- `flat-albedo`, `normal-orientation`, `emissive-placement`, `dusk-rain`, `night`: the material pipeline's lit verdict ([materials.md](../materials.md)).
- `material-flicker`: the `map-flicker` decision on a material frame pair ([materials.md](../materials.md)).
- `audit-style`, `audit-identity`: `audit`'s style and identity score of each set member. They never filter: each score says `advisory: true` in `audit.json`.

The deterministic `transparency` and `frame-count` checks always filter, as do `material-flicker`'s pixel reasons. `turnaround:not-subject` and `prop-facing` have entries for `perplexity/pplx-decider-v1.2`, and `prop-facing` also for `google/gemini-decision-2`; each filters only on a model with an entry.

## The data-dependent bars

Three measures need a number only real use can test. They are fixed before the records exist, so a result cannot shape its own bar. Each is read once its minimum count is reached. No release waits for them: the counts come from people using a release. A bar the records show is wrong is corrected then.

```json
{
  "dataBars": {
    "qa": {
      "minPrecision": 0.6,
      "minRecall": 0.9,
      "minShownJudged": 100,
      "minFilteredSampled": 50
    },
    "setConsistency": {
      "maxStdDev": 0.1,
      "maxBelowMedian": 0.2,
      "minSetSize": 5
    },
    "changeRequests": { "minApprovedWithinTwoVersions": 0.7, "minRequests": 30 }
  }
}
```

**QA precision and recall.** Precision is the share of shown candidates a person accepts; recall, the share of acceptable candidates shown, estimated from a sample of the filtered. Recall's bar is stricter, because a good candidate filtered out is paid for and never seen, matching the [identity lock bar](identity.md#identity-lock-bar)'s false-reject limit. The measure spans at least three asset kinds and two subjects.

**Consistency of a set.** The set audit scores each asset for style and, under a lock, identity. A set of five or more is consistent when each score's standard deviation is at most 0.10. No asset may be more than 0.20 below the median. One off-model asset in nine (0.40 among 0.75s) gives 0.12 and fails both rules. The audit is advisory and names assets beyond the bar.

**Change requests land.** A change request gets two attempts at a marked region, so it should do at least as well as one fresh request.

## Picture checks

Vision sees a review copy of the cut-out over neutral #808080 so light and dark edges remain visible. It judges residue, halos and fringe. Only the pixel check answers transparency. The stored picture and its pixel hashes come from the original.

For rate limits, timeouts and server errors, core reserves and settles up to two more attempts per picture check, waiting for Retry-After or one then two seconds. Adapters recognize abort timeouts and Node transport timeout codes through nested causes so an SDK wrapper cannot hide a timeout. Generation stays outside this retry scope. If a retry cannot be reserved, keep the first provider error so the paid picture survives without exceeding the cap. A provider failure leaves the check `notMade` with its error. Even an advisory check needs an answer before pick. Filtered media stays visible and the run stays resumable so the journal supplies generation and answered checks.
