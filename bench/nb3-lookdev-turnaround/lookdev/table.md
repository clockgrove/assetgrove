## lookdev: repaint a flat render in its reference's identity markings

| Arm     | Model                               | Passes | Image spend | Cost per pass | Mean time per call | Total time | Markings kept | Check spend |
| ------- | ----------------------------------- | ------ | ----------- | ------------- | ------------------ | ---------- | ------------- | ----------- |
| default | `openai/gpt-image-2`                | 11/12  | $2.755      | $0.250        | 82.6 s             | 16.5 min   | 46/47         | $0.041      |
| nb3     | `google/gemini-nano-banana-3`       | 11/12  | $0.700      | $0.064        | 16.4 s             | 3.3 min    | 60/61         | $0.053      |
| nb3-low | `google/gemini-nano-banana-3` (low) | 12/12  | $0.514      | $0.043        | 9.9 s              | 2.0 min    | 52/52         | $0.034      |

Graded head-to-head (#987), win needs both orders to favour one arm by at least 1 step (#987's pooled margin (one candidate a subject and arm)); forced pick in brackets (both orders' sign agree):

| Pair               | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) | Forced: first / second / split |
| ------------------ | -------------- | --------------- | ------------------------------------------------- | ------------------------------ |
| default vs nb3     | 0              | 0               | 12 (12 / 0 / 0)                                   | 9 / 1 / 2                      |
| default vs nb3-low | 0              | 0               | 12 (12 / 0 / 0)                                   | 11 / 0 / 1                     |
| nb3 vs nb3-low     | 0              | 0               | 12 (12 / 0 / 0)                                   | 4 / 2 / 6                      |

Head-to-head spend: $0.007.
