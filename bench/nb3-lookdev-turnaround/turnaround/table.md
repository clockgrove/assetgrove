## turnaround: a four-view sheet redrawn from two photos

| Arm     | Model                               | Passes | Image spend | Cost per pass | Mean time per call | Total time | `turnaround-subject` | Check spend |
| ------- | ----------------------------------- | ------ | ----------- | ------------- | ------------------ | ---------- | -------------------- | ----------- |
| default | `openai/gpt-image-2`                | 11/12  | $2.752      | $0.250        | 90.2 s             | 18.0 min   | 12/12                | $0.001      |
| nb3     | `google/gemini-nano-banana-3`       | 11/12  | $0.649      | $0.059        | 15.8 s             | 3.2 min    | 12/12                | $0.001      |
| nb3-low | `google/gemini-nano-banana-3` (low) | 11/12  | $0.520      | $0.047        | 10.9 s             | 2.2 min    | 12/12                | $0.001      |

Graded head-to-head (#987), win needs both orders to favour one arm by at least 1 step (#987's pooled margin (one candidate a subject and arm)); forced pick in brackets (both orders' sign agree):

| Pair               | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) | Forced: first / second / split |
| ------------------ | -------------- | --------------- | ------------------------------------------------- | ------------------------------ |
| default vs nb3     | 1              | 0               | 11 (11 / 0 / 0)                                   | 5 / 2 / 5                      |
| default vs nb3-low | 0              | 0               | 12 (12 / 0 / 0)                                   | 7 / 2 / 3                      |
| nb3 vs nb3-low     | 0              | 0               | 12 (12 / 0 / 0)                                   | 1 / 3 / 8                      |

Head-to-head spend: $0.005.
