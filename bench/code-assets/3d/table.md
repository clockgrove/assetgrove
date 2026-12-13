## 3D: props, a vehicle, a weapon and organic subjects, code-made against `prop-3d` on Tripo

12 subjects, every arm on each. A candidate passes when every check passes: gltf-validator, mesh-hierarchy, glb-container, budget-*, bounds, facing. Cost per pass is the arm's whole spend, failures included, over its passes; the facing decision's spend is in "check spend" and not in the cost.

| Arm      | Model                  | Passes | Pass rate | Spend  | Cost per pass | Time per candidate (mean, range s) | Retries used | Reasoning tokens (mean) | Triangles (mean, range)  | File size KB (mean, range) | Check spend |
| -------- | ---------------------- | ------ | --------- | ------ | ------------- | ---------------------------------- | ------------ | ----------------------- | ------------------------ | -------------------------- | ----------- |
| prop-3d  | `tripo/v2.5-20250123`  | 0/12   | 0%        | $3.601 | no pass       | 72.9 (52.9 to 117.1)               | n/a          | not reported            | 19933.5 (19657 to 20000) | 3725.8 (2367.0 to 5533.5)  | $0.001      |
| astra    | `openai/gpt-6.3-astra` | 0/12   | 0%        | $1.559 | no pass       | 37.7 (19.0 to 79.0)                | 0            | 171.0                   | 2304.0 (456 to 4124)     | 180.1 (45.7 to 304.1)      | $0.001      |
| neon-low | `google/gemini-4-neon` | 7/12   | 58%       | $0.948 | $0.135        | 60.5 (45.9 to 86.2)                | 0            | 2442.1                  | 1256.2 (304 to 1904)     | 94.0 (24.0 to 136.9)       | $0.001      |

Inputs made once for the `prop-3d` arm (12 Nano Banana 3 call(s), $0.489, 139 s) are not in its candidates' cost. With them its cost per pass is no pass.

Passes by kind:

| Kind      | prop-3d | astra | neon-low |
| --------- | ------- | ----- | -------- |
| geometric | 0/6     | 0/6   | 4/6      |
| vehicle   | 0/1     | 0/1   | 1/1      |
| weapon    | 0/1     | 0/1   | 0/1      |
| organic   | 0/4     | 0/4   | 2/4      |

Graded head-to-head (#987): a win needs both orders to favour one arm by at least 1 step (#987's pooled margin (one candidate a subject and arm)). A candidate with no file is no image; one with a file beats it.

| Pair                           | Subjects | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) |
| ------------------------------ | -------- | -------------- | --------------- | ------------------------------------------------- |
| prop-3d vs astra               | 12       | 0              | 0               | 12 (12 / 0 / 0)                                   |
| prop-3d vs astra, geometric    | 6        | 0              | 0               | 6 (6 / 0 / 0)                                     |
| prop-3d vs astra, vehicle      | 1        | 0              | 0               | 1 (1 / 0 / 0)                                     |
| prop-3d vs astra, weapon       | 1        | 0              | 0               | 1 (1 / 0 / 0)                                     |
| prop-3d vs astra, organic      | 4        | 0              | 0               | 4 (4 / 0 / 0)                                     |
| prop-3d vs neon-low            | 12       | 1              | 0               | 11 (11 / 0 / 0)                                   |
| prop-3d vs neon-low, geometric | 6        | 0              | 0               | 6 (6 / 0 / 0)                                     |
| prop-3d vs neon-low, vehicle   | 1        | 1              | 0               | 0 (0 / 0 / 0)                                     |
| prop-3d vs neon-low, weapon    | 1        | 0              | 0               | 1 (1 / 0 / 0)                                     |
| prop-3d vs neon-low, organic   | 4        | 0              | 0               | 4 (4 / 0 / 0)                                     |
| astra vs neon-low              | 12       | 0              | 0               | 12 (12 / 0 / 0)                                   |
| astra vs neon-low, geometric   | 6        | 0              | 0               | 6 (6 / 0 / 0)                                     |
| astra vs neon-low, vehicle     | 1        | 0              | 0               | 1 (1 / 0 / 0)                                     |
| astra vs neon-low, weapon      | 1        | 0              | 0               | 1 (1 / 0 / 0)                                     |
| astra vs neon-low, organic     | 4        | 0              | 0               | 4 (4 / 0 / 0)                                     |

Head-to-head spend: $0.002.
