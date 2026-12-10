# Style references on both arms, before and after #886

`scripts/style-references-bench.ts` staged 4 `still` candidates per subject from the seed art in [`seed/`](seed/): the six linocut cells (`art-1`, `art-2` and `art-4` are the style references, the other three are the judge's anchors) and one grey clay render per subject as its subject reference. Each candidate is scored by the set audit's style check on `google/gemini-3-flash`, and it passes at 0.7 or more. The two arms are the `still` route's default (`openai/gpt-image-2`) and `--model google/gemini-nano-banana-3`.

#886 gave Gemini image routes a labelled prompt layout. The default arm's request did not change, so its "before" and "after" are two runs of the same request.

## Files

- **Before:**
  - `bench/style-references/before-886/results.json` and `results-google-gemini-nano-banana-3.json` are #867's runs (2026-12-09) on gardener, owl, lantern and bucket.
  - `results-new-props-google-gemini-nano-banana-3.json` is Nano Banana 3 on bottle and anvil with the base commit's flat layout.
  - The candidates are in [`before-886/`](before-886/).
- **After:** `bench/style-references/results.json` (default) and `results-google-gemini-nano-banana-3.json` (Nano Banana 3), run 2026-12-09 and 2026-12-10. Every counted candidate (`<kind>-<with|without>-<subject>-c<n>.png`) and each stage's contact sheet (`...-contact.png`) are in [`default/`](default/) and [`nano-banana-3/`](nano-banana-3/).

## Passes and mean score per subject

Each cell gives passes out of 4 candidates, then the mean style score. On the default arm, "—" marks a subject #867 did not measure.

With style references:

| Subject      | Default before | Default after | Nano Banana 3 before (flat) | Nano Banana 3 after (labelled) |
| ------------ | -------------- | ------------- | --------------------------- | ------------------------------ |
| gardener     | 4/4, 1.00      | 4/4, 0.97     | 4/4, 0.94                   | 4/4, 0.99                      |
| owl          | 4/4, 1.00      | 4/4, 1.00     | 3/4, 0.74                   | 3/4, 0.81                      |
| lantern      | 4/4, 0.99      | 4/4, 1.00     | 0/4, 0.23                   | 2/4, 0.64                      |
| bucket       | 4/4, 0.99      | 4/4, 0.99     | 2/4, 0.74                   | 4/4, 0.96                      |
| bottle (new) | —              | 4/4, 1.00     | 2/4, 0.60                   | 1/4, 0.53                      |
| anvil (new)  | —              | 4/4, 0.99     | 3/4, 0.69                   | 4/4, 0.86                      |
| all          | 16/16, 0.99    | 24/24, 0.99   | 14/24, 0.65                 | 18/24, 0.80                    |

Without style references:

| Subject      | Default before | Default after | Nano Banana 3 before (flat) | Nano Banana 3 after (labelled) |
| ------------ | -------------- | ------------- | --------------------------- | ------------------------------ |
| gardener     | 2/4, 0.64      | 3/4, 0.76     | 1/4, 0.68                   | 3/4, 0.74                      |
| owl          | 0/4, 0.38      | 2/4, 0.60     | 2/4, 0.69                   | 3/4, 0.76                      |
| lantern      | 0/4, 0.43      | 1/4, 0.39     | 0/4, 0.20                   | 0/4, 0.17                      |
| bucket       | 0/4, 0.45      | 1/4, 0.49     | 0/4, 0.36                   | 0/4, 0.30                      |
| bottle (new) | —              | 1/4, 0.50     | 0/4, 0.39                   | 0/4, 0.35                      |
| anvil (new)  | —              | 2/4, 0.61     | 0/4, 0.38                   | 1/4, 0.49                      |
| all          | 2/16, 0.47     | 10/24, 0.56   | 3/24, 0.45                  | 7/24, 0.47                     |

Stage spend after the change, with style references: default $1.652 for 24 candidates; Nano Banana 3 $1.641 for 24.

## Re-measure

Copy `seed/*.png` into a work directory. Set `AI_GATEWAY_BASE_URL` when a relay fronts the gateway. Then, for each kind and each `--subjects` pair, run:

```sh
node scripts/style-references-bench.ts measure prop --subjects lantern,bucket --work <dir> --keep bench/nano-banana-3/style-references/default
```

Add `--model google/gemini-nano-banana-3` for the other arm and keep its images in `nano-banana-3/`. A `--subjects` run replaces a re-run subject's scores, spend and time in the results file and keeps the others'. The committed results record no spend per subject, so the script refuses to re-run one of their subjects into them: write to a new file with `--results <file>`. Run one process at a time on a ledger directory (`ASSETGROVE_REAL_LEDGER`): the real checks' $1.50 run cap counts all spend on that ledger since the process started, so two processes on one ledger use up each other's cap.
