# Decision models: what one call takes

`scripts/decision-model-probe.ts` asks each model typed questions about images drawn in code (a red disc or a blue square on white), so every answer can be checked. It writes `results.json`; this file is generated from it. A model counts as reading a question type when its answer names the shape drawn: the Boolean is over 0.5 on the disc and under 0.5 on the square, the Choice picks the disc, the Score puts the disc's cover (about 28%) at level 2 of 5.

Images per call: N images, all squares but the last; the model saw image N when a disc there gets a higher probability than a square. The count climbs 1, 8, 9, 16, 32, 64 until a call is refused, then halves the gap. Small images: one disc at each side, sent as drawn.

| model                      | Boolean | Choice | Score | most images taken | refused at    | saw image N at every count | sides refused (px) | sides answered wrong (px) | spend (USD) | measured (UTC) |
| -------------------------- | ------- | ------ | ----- | ----------------- | ------------- | -------------------------- | ------------------ | ------------------------- | ----------- | -------------- |
| `google/gemini-decision-1` | yes     | yes    | yes   | 64                | none up to 64 | yes                        | none               | 16                        | 0.0303      | 2026-12-16     |
| `google/gemini-decision-2` | yes     | yes    | yes   | 64                | none up to 64 | yes                        | none               | none                      | 0.0302      | 2026-12-16     |

## Each call

### `google/gemini-decision-1`

| asked                                | images | answer                                               | value | confidence | cost (USD) | ms   | refused |
| ------------------------------------ | ------ | ---------------------------------------------------- | ----- | ---------- | ---------- | ---- | ------- |
| boolean: red disc? on the disc       | 1      | true                                                 | 0.905 | 0.90       | 0.000123   | 1195 | -       |
| boolean: red disc? on the square     | 1      | false                                                | 0.095 | 0.91       | 0.000123   | 794  | -       |
| choice: which shape? on the disc     | 1      | disc                                                 | 0.994 | 0.99       | 0.000120   | 443  | -       |
| score: how much covered? on the disc | 1      | a fair part: about a quarter to a third of the image | 0.576 | 0.61       | 0.000126   | 533  | -       |
| 1 images, the last a disc            | 1      | true                                                 | 0.902 | 0.90       | 0.000125   | 500  | -       |
| 1 images, the last a square          | 1      | false                                                | 0.105 | 0.89       | 0.000125   | 965  | -       |
| 8 images, the last a disc            | 8      | true                                                 | 0.931 | 0.93       | 0.000888   | 1388 | -       |
| 8 images, the last a square          | 8      | false                                                | 0.087 | 0.91       | 0.000888   | 1734 | -       |
| 9 images, the last a disc            | 9      | true                                                 | 0.934 | 0.93       | 0.000998   | 3464 | -       |
| 9 images, the last a square          | 9      | false                                                | 0.143 | 0.86       | 0.000998   | 1337 | -       |
| 16 images, the last a disc           | 16     | true                                                 | 0.923 | 0.92       | 0.001762   | 2357 | -       |
| 16 images, the last a square         | 16     | false                                                | 0.103 | 0.90       | 0.001762   | 2034 | -       |
| 32 images, the last a disc           | 32     | true                                                 | 0.922 | 0.92       | 0.003507   | 2400 | -       |
| 32 images, the last a square         | 32     | false                                                | 0.117 | 0.88       | 0.003507   | 2009 | -       |
| 64 images, the last a disc           | 64     | true                                                 | 0.915 | 0.91       | 0.006998   | 6196 | -       |
| 64 images, the last a square         | 64     | false                                                | 0.100 | 0.90       | 0.006998   | 3116 | -       |
| one 16 px disc                       | 1      | false                                                | 0.383 | 0.62       | 0.000123   | 471  | -       |
| one 32 px disc                       | 1      | true                                                 | 0.911 | 0.91       | 0.000123   | 629  | -       |
| one 64 px disc                       | 1      | true                                                 | 0.926 | 0.93       | 0.000123   | 1221 | -       |
| one 128 px disc                      | 1      | true                                                 | 0.912 | 0.91       | 0.000123   | 631  | -       |
| one 256 px disc                      | 1      | true                                                 | 0.908 | 0.91       | 0.000123   | 527  | -       |
| one 299 px disc                      | 1      | true                                                 | 0.900 | 0.90       | 0.000123   | 672  | -       |
| one 300 px disc                      | 1      | true                                                 | 0.909 | 0.91       | 0.000123   | 799  | -       |
| one 383 px disc                      | 1      | true                                                 | 0.918 | 0.92       | 0.000123   | 727  | -       |
| one 384 px disc                      | 1      | true                                                 | 0.887 | 0.89       | 0.000123   | 543  | -       |
| one 512 px disc                      | 1      | true                                                 | 0.905 | 0.90       | 0.000123   | 346  | -       |

### `google/gemini-decision-2`

| asked                                | images | answer                                               | value | confidence | cost (USD) | ms   | refused |
| ------------------------------------ | ------ | ---------------------------------------------------- | ----- | ---------- | ---------- | ---- | ------- |
| boolean: red disc? on the disc       | 1      | true                                                 | 0.996 | 1.00       | 0.000119   | 1138 | -       |
| boolean: red disc? on the square     | 1      | false                                                | 0.001 | 1.00       | 0.000119   | 637  | -       |
| choice: which shape? on the disc     | 1      | disc                                                 | 0.999 | 1.00       | 0.000119   | 666  | -       |
| score: how much covered? on the disc | 1      | a fair part: about a quarter to a third of the image | 0.515 | 0.93       | 0.000126   | 598  | -       |
| 1 images, the last a disc            | 1      | true                                                 | 0.996 | 1.00       | 0.000121   | 749  | -       |
| 1 images, the last a square          | 1      | false                                                | 0.001 | 1.00       | 0.000121   | 625  | -       |
| 8 images, the last a disc            | 8      | true                                                 | 0.994 | 0.99       | 0.000885   | 1071 | -       |
| 8 images, the last a square          | 8      | false                                                | 0.006 | 0.99       | 0.000885   | 939  | -       |
| 9 images, the last a disc            | 9      | true                                                 | 0.984 | 0.98       | 0.000994   | 1247 | -       |
| 9 images, the last a square          | 9      | false                                                | 0.005 | 1.00       | 0.000994   | 1120 | -       |
| 16 images, the last a disc           | 16     | true                                                 | 0.987 | 0.99       | 0.001758   | 1631 | -       |
| 16 images, the last a square         | 16     | false                                                | 0.004 | 1.00       | 0.001758   | 1598 | -       |
| 32 images, the last a disc           | 32     | true                                                 | 0.990 | 0.99       | 0.003503   | 2173 | -       |
| 32 images, the last a square         | 32     | false                                                | 0.006 | 0.99       | 0.003503   | 2262 | -       |
| 64 images, the last a disc           | 64     | true                                                 | 0.997 | 1.00       | 0.006995   | 3846 | -       |
| 64 images, the last a square         | 64     | false                                                | 0.004 | 1.00       | 0.006995   | 4399 | -       |
| one 16 px disc                       | 1      | true                                                 | 0.923 | 0.92       | 0.000119   | 821  | -       |
| one 32 px disc                       | 1      | true                                                 | 0.944 | 0.94       | 0.000119   | 669  | -       |
| one 64 px disc                       | 1      | true                                                 | 0.989 | 0.99       | 0.000119   | 646  | -       |
| one 128 px disc                      | 1      | true                                                 | 0.994 | 0.99       | 0.000119   | 793  | -       |
| one 256 px disc                      | 1      | true                                                 | 0.995 | 1.00       | 0.000119   | 776  | -       |
| one 299 px disc                      | 1      | true                                                 | 0.995 | 0.99       | 0.000119   | 862  | -       |
| one 300 px disc                      | 1      | true                                                 | 0.994 | 0.99       | 0.000119   | 842  | -       |
| one 383 px disc                      | 1      | true                                                 | 0.997 | 1.00       | 0.000119   | 898  | -       |
| one 384 px disc                      | 1      | true                                                 | 0.995 | 1.00       | 0.000119   | 1098 | -       |
| one 512 px disc                      | 1      | true                                                 | 0.996 | 1.00       | 0.000119   | 729  | -       |
