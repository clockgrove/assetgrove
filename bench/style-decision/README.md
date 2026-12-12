# Style check: decision model against the flash score

The set audit's style check judged by `google/gemini-decision-1` on the 64 candidates #867 committed (bench/nano-banana-3/style-references/before-886), next to their committed `google/gemini-3-flash` scores (bench/style-references/before-886). Image 1 is the candidate, then three held-out judge anchors; a candidate passes at 0.7. The flash score is judged again only to measure its spend.

Re-run with `node scripts/style-decision-bench.ts [--judge decision|flash|both] [--dry]`; it needs VERCEL_AI_GATEWAY_API_KEY and skips candidates already in results.json. `--tables` rewrites this file from results.json without a call.

## Pass counts

| arm / style           | committed flash | flash again | decision |
| --------------------- | --------------- | ----------- | -------- |
| default/without       | 2/16            | 6/16        | 6/16     |
| default/with          | 16/16           | 16/16       | 15/16    |
| nano-banana-3/without | 3/16            | 6/16        | 0/16     |
| nano-banana-3/with    | 9/16            | 10/16       | 11/16    |

## Agreement with the committed pass or fail

| arm / style           | decision | flash again |
| --------------------- | -------- | ----------- |
| default/without       | 10/16    | 12/16       |
| default/with          | 15/16    | 16/16       |
| nano-banana-3/without | 13/16    | 13/16       |
| nano-banana-3/with    | 10/16    | 13/16       |
| all                   | 48/64    | 54/64       |

Mean absolute score difference from the committed score: decision 0.21, flash again 0.12.

## Spend

| judge    | calls | spend (USD) | calls without request ID |
| -------- | ----- | ----------- | ------------------------ |
| decision | 64    | 0.0298      | 0                        |
| flash    | 64    | 0.2889      | 0                        |

## Disagreements

The decision model's pass or fail against the committed one.

- default/character-with-gardener-c2.png: committed 1.00, decision 0.66, level probabilities 0: 0.04, 1: 0.11, 2: 0.24, 3: 0.39, 4: 0.22
- default/character-without-gardener-c2.png: committed 0.40, decision 0.72, level probabilities 0: 0.03, 1: 0.08, 2: 0.19, 3: 0.38, 4: 0.32
- default/character-without-gardener-c3.png: committed 0.95, decision 0.55, level probabilities 0: 0.07, 1: 0.18, 2: 0.31, 3: 0.34, 4: 0.10
- default/character-without-owl-c3.png: committed 0.40, decision 0.75, level probabilities 0: 0.02, 1: 0.07, 2: 0.16, 3: 0.36, 4: 0.38
- default/prop-without-lantern-c1.png: committed 0.40, decision 0.74, level probabilities 0: 0.02, 1: 0.06, 2: 0.18, 3: 0.43, 4: 0.31
- default/prop-without-lantern-c4.png: committed 0.60, decision 0.84, level probabilities 0: 0.01, 1: 0.02, 2: 0.10, 3: 0.35, 4: 0.52
- default/prop-without-bucket-c1.png: committed 0.50, decision 0.73, level probabilities 0: 0.02, 1: 0.06, 2: 0.19, 3: 0.45, 4: 0.29
- nano-banana-3/character-with-gardener-c4.png: committed 0.95, decision 0.61, level probabilities 0: 0.05, 1: 0.15, 2: 0.28, 3: 0.37, 4: 0.16
- nano-banana-3/character-with-owl-c1.png: committed 0.40, decision 0.74, level probabilities 0: 0.02, 1: 0.06, 2: 0.18, 3: 0.40, 4: 0.34
- nano-banana-3/character-without-gardener-c4.png: committed 0.85, decision 0.69, level probabilities 0: 0.03, 1: 0.09, 2: 0.21, 3: 0.42, 4: 0.25
- nano-banana-3/character-without-owl-c1.png: committed 0.95, decision 0.68, level probabilities 0: 0.03, 1: 0.09, 2: 0.23, 3: 0.43, 4: 0.22
- nano-banana-3/character-without-owl-c4.png: committed 0.80, decision 0.57, level probabilities 0: 0.06, 1: 0.17, 2: 0.32, 3: 0.32, 4: 0.13
- nano-banana-3/prop-with-lantern-c1.png: committed 0.30, decision 0.70, level probabilities 0: 0.02, 1: 0.07, 2: 0.20, 3: 0.48, 4: 0.23
- nano-banana-3/prop-with-lantern-c2.png: committed 0.10, decision 0.75, level probabilities 0: 0.02, 1: 0.06, 2: 0.17, 3: 0.41, 4: 0.34
- nano-banana-3/prop-with-lantern-c4.png: committed 0.40, decision 0.85, level probabilities 0: 0.01, 1: 0.03, 2: 0.08, 3: 0.30, 4: 0.57
- nano-banana-3/prop-with-bucket-c1.png: committed 0.75, decision 0.57, level probabilities 0: 0.07, 1: 0.18, 2: 0.30, 3: 0.32, 4: 0.14

## Candidates

| file                                            | committed flash | decision | agree |
| ----------------------------------------------- | --------------- | -------- | ----- |
| default/character-with-gardener-c1.png          | 1.00            | 0.84     | yes   |
| default/character-with-gardener-c2.png          | 1.00            | 0.66     | no    |
| default/character-with-gardener-c3.png          | 1.00            | 0.83     | yes   |
| default/character-with-gardener-c4.png          | 1.00            | 0.78     | yes   |
| default/character-with-owl-c1.png               | 1.00            | 0.89     | yes   |
| default/character-with-owl-c2.png               | 1.00            | 0.91     | yes   |
| default/character-with-owl-c3.png               | 1.00            | 0.88     | yes   |
| default/character-with-owl-c4.png               | 1.00            | 0.88     | yes   |
| default/character-without-gardener-c1.png       | 0.80            | 0.72     | yes   |
| default/character-without-gardener-c2.png       | 0.40            | 0.72     | no    |
| default/character-without-gardener-c3.png       | 0.95            | 0.55     | no    |
| default/character-without-gardener-c4.png       | 0.40            | 0.62     | yes   |
| default/character-without-owl-c1.png            | 0.40            | 0.60     | yes   |
| default/character-without-owl-c2.png            | 0.40            | 0.56     | yes   |
| default/character-without-owl-c3.png            | 0.40            | 0.75     | no    |
| default/character-without-owl-c4.png            | 0.30            | 0.64     | yes   |
| default/prop-with-lantern-c1.png                | 1.00            | 0.89     | yes   |
| default/prop-with-lantern-c2.png                | 1.00            | 0.91     | yes   |
| default/prop-with-lantern-c3.png                | 1.00            | 0.86     | yes   |
| default/prop-with-lantern-c4.png                | 0.95            | 0.91     | yes   |
| default/prop-with-bucket-c1.png                 | 1.00            | 0.85     | yes   |
| default/prop-with-bucket-c2.png                 | 0.95            | 0.87     | yes   |
| default/prop-with-bucket-c3.png                 | 1.00            | 0.89     | yes   |
| default/prop-with-bucket-c4.png                 | 1.00            | 0.88     | yes   |
| default/prop-without-lantern-c1.png             | 0.40            | 0.74     | no    |
| default/prop-without-lantern-c2.png             | 0.30            | 0.52     | yes   |
| default/prop-without-lantern-c3.png             | 0.40            | 0.53     | yes   |
| default/prop-without-lantern-c4.png             | 0.60            | 0.84     | no    |
| default/prop-without-bucket-c1.png              | 0.50            | 0.73     | no    |
| default/prop-without-bucket-c2.png              | 0.60            | 0.55     | yes   |
| default/prop-without-bucket-c3.png              | 0.50            | 0.57     | yes   |
| default/prop-without-bucket-c4.png              | 0.20            | 0.56     | yes   |
| nano-banana-3/character-with-gardener-c1.png    | 1.00            | 0.82     | yes   |
| nano-banana-3/character-with-gardener-c2.png    | 0.90            | 0.81     | yes   |
| nano-banana-3/character-with-gardener-c3.png    | 0.90            | 0.81     | yes   |
| nano-banana-3/character-with-gardener-c4.png    | 0.95            | 0.61     | no    |
| nano-banana-3/character-with-owl-c1.png         | 0.40            | 0.74     | no    |
| nano-banana-3/character-with-owl-c2.png         | 0.70            | 0.84     | yes   |
| nano-banana-3/character-with-owl-c3.png         | 0.85            | 0.86     | yes   |
| nano-banana-3/character-with-owl-c4.png         | 1.00            | 0.80     | yes   |
| nano-banana-3/character-without-gardener-c1.png | 0.60            | 0.56     | yes   |
| nano-banana-3/character-without-gardener-c2.png | 0.65            | 0.59     | yes   |
| nano-banana-3/character-without-gardener-c3.png | 0.60            | 0.54     | yes   |
| nano-banana-3/character-without-gardener-c4.png | 0.85            | 0.69     | no    |
| nano-banana-3/character-without-owl-c1.png      | 0.95            | 0.68     | no    |
| nano-banana-3/character-without-owl-c2.png      | 0.60            | 0.57     | yes   |
| nano-banana-3/character-without-owl-c3.png      | 0.40            | 0.60     | yes   |
| nano-banana-3/character-without-owl-c4.png      | 0.80            | 0.57     | no    |
| nano-banana-3/prop-with-lantern-c1.png          | 0.30            | 0.70     | no    |
| nano-banana-3/prop-with-lantern-c2.png          | 0.10            | 0.75     | no    |
| nano-banana-3/prop-with-lantern-c3.png          | 0.10            | 0.63     | yes   |
| nano-banana-3/prop-with-lantern-c4.png          | 0.40            | 0.85     | no    |
| nano-banana-3/prop-with-bucket-c1.png           | 0.75            | 0.57     | no    |
| nano-banana-3/prop-with-bucket-c2.png           | 0.60            | 0.64     | yes   |
| nano-banana-3/prop-with-bucket-c3.png           | 0.60            | 0.64     | yes   |
| nano-banana-3/prop-with-bucket-c4.png           | 1.00            | 0.72     | yes   |
| nano-banana-3/prop-without-lantern-c1.png       | 0.20            | 0.50     | yes   |
| nano-banana-3/prop-without-lantern-c2.png       | 0.10            | 0.62     | yes   |
| nano-banana-3/prop-without-lantern-c3.png       | 0.20            | 0.47     | yes   |
| nano-banana-3/prop-without-lantern-c4.png       | 0.30            | 0.59     | yes   |
| nano-banana-3/prop-without-bucket-c1.png        | 0.20            | 0.63     | yes   |
| nano-banana-3/prop-without-bucket-c2.png        | 0.65            | 0.53     | yes   |
| nano-banana-3/prop-without-bucket-c3.png        | 0.40            | 0.49     | yes   |
| nano-banana-3/prop-without-bucket-c4.png        | 0.20            | 0.46     | yes   |
