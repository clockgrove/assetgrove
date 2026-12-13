## 2D: pixel sprites, icons, 4-frame animations and seamless tiles, code-made against Nano Banana 3

12 subjects, every arm on each. A candidate passes when every check passes: output-settings, pixel-grid. Cost per pass is the arm's whole spend, failures included, over its passes.

| Arm      | Model                         | Passes | Pass rate | Spend  | Cost per pass | Time per candidate (mean, range s) | Retries used | Reasoning tokens (mean) |
| -------- | ----------------------------- | ------ | --------- | ------ | ------------- | ---------------------------------- | ------------ | ----------------------- |
| nb3      | `google/gemini-nano-banana-3` | 10/12  | 83%       | $1.225 | $0.122        | 65.8 (23.8 to 133.8)               | n/a          | 6122.6                  |
| astra    | `openai/gpt-6.3-astra`        | 3/12   | 25%       | $0.983 | $0.328        | 55.4 (22.3 to 96.7)                | 9            | 569.3                   |
| neon-low | `google/gemini-4-neon`        | 10/12  | 83%       | $0.837 | $0.084        | 55.0 (35.9 to 162.4)               | 1            | 3503.8                  |

Inputs made once for the `nb3` arm (2 Nano Banana 3 call(s), $0.140, 81 s) are not in its candidates' cost. With them its cost per pass is $0.136.

Passes by kind:

| Kind      | nb3 | astra | neon-low |
| --------- | --- | ----- | -------- |
| sprite    | 5/5 | 0/5   | 5/5      |
| icon      | 3/3 | 1/3   | 3/3      |
| animation | 2/2 | 1/2   | 1/2      |
| tile      | 0/2 | 1/2   | 1/2      |

Graded head-to-head (#987): a win needs both orders to favour one arm by at least 1 step (#987's pooled margin (one candidate a subject and arm)). A candidate with no file is no image; one with a file beats it.

| Pair                         | Subjects | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) |
| ---------------------------- | -------- | -------------- | --------------- | ------------------------------------------------- |
| nb3 vs astra                 | 12       | 8              | 1               | 3 (3 / 0 / 0)                                     |
| nb3 vs astra, sprite         | 5        | 5              | 0               | 0 (0 / 0 / 0)                                     |
| nb3 vs astra, icon           | 3        | 2              | 1               | 0 (0 / 0 / 0)                                     |
| nb3 vs astra, animation      | 2        | 1              | 0               | 1 (1 / 0 / 0)                                     |
| nb3 vs astra, tile           | 2        | 0              | 0               | 2 (2 / 0 / 0)                                     |
| nb3 vs neon-low              | 12       | 1              | 2               | 9 (9 / 0 / 0)                                     |
| nb3 vs neon-low, sprite      | 5        | 0              | 0               | 5 (5 / 0 / 0)                                     |
| nb3 vs neon-low, icon        | 3        | 0              | 2               | 1 (1 / 0 / 0)                                     |
| nb3 vs neon-low, animation   | 2        | 1              | 0               | 1 (1 / 0 / 0)                                     |
| nb3 vs neon-low, tile        | 2        | 0              | 0               | 2 (2 / 0 / 0)                                     |
| astra vs neon-low            | 12       | 0              | 7               | 5 (4 / 0 / 1)                                     |
| astra vs neon-low, sprite    | 5        | 0              | 5               | 0 (0 / 0 / 0)                                     |
| astra vs neon-low, icon      | 3        | 0              | 2               | 1 (1 / 0 / 0)                                     |
| astra vs neon-low, animation | 2        | 0              | 0               | 2 (1 / 0 / 1)                                     |
| astra vs neon-low, tile      | 2        | 0              | 0               | 2 (2 / 0 / 0)                                     |

Head-to-head spend: $0.001.
