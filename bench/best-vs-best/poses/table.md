# Same character, new poses

Ask: the locked character (a short round lamplighter in a long green coat and a brown cap, holding a tall lantern pole in the right hand, a yellow satchel on the left hip) in the asked new pose or expression, unmistakably the same character, whole, as a game asset

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                       | candidates | passes   | output-settings | identity | pose | reported quality | forced-pick h2h w/l/t | margin h2h w/l/t | ties within margin / orders disagree | total cost | cost per pass | mean s per call |
| ------- | ---------------------------------------------------------------------------------------- | ---------- | -------- | --------------- | -------- | ---- | ---------------- | --------------------- | ---------------- | ------------------------------------ | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 1K, the 14 lock references, labelled layout             | 12         | 11 (92%) | 12              | 12       | 11   | none ×12         | 8/3/1                 | 1/0/11           | 11 / 0                               | $0.774     | $0.070        | 63.3            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024), the same 14 lock references | 12         | 11 (92%) | 12              | 12       | 11   | high ×12         | 3/8/1                 | 0/1/11           | 11 / 0                               | $2.863     | $0.260        | 98.3            |

Margin (#987):

The judge places each pair on a 7-level scale in each order, from much closer (3 steps) through clearly (2) and slightly (1) to about the same (0). Pairs of two candidates of the same arm and settings measure the noise: the margin is the smallest step they reach in at most 5% of comparisons (one per order).

Margin: unmeasured in this test. Each arm has one candidate a subject and no image is made, so it has no pair of two candidates. Its 24 recorded pairs of a candidate against itself show only the judge's repeat noise on identical images and are not measured.

The margin applied here is borrowed: measured from the same judge's same-arm pairs of two candidates pooled over `style`, `style-918`, `style-918-first`, `text`, `walk`, `walk-918` (228 pairs, 456 comparisons):

| step | same-arm comparisons reaching it | same-arm pairs with both orders reaching it |
| ---- | -------------------------------- | ------------------------------------------- |
| 1    | 0.4%                             | 0.0%                                        |
| 2    | 0.0%                             | 0.0%                                        |
| 3    | 0.0%                             | 0.0%                                        |

Borrowed margin: 1 step. The maintainer may decide otherwise for this test.

A pair is a win only when both orders favour the same arm by at least the margin; otherwise a tie, within the margin or with the orders disagreeing (one order favours each arm and one reaches the margin).

Checks:

- output-settings: #915's comparison of the asked output settings with what the provider reported and what came back (size or ratio and tier, quality, background, format); a candidate whose output does not match what was asked fails
- identity: the identity score against the character's lock (`scoreIdentity`, score question, threshold 0.68), on perplexity/pplx-decider-v1.2
- pose: a Boolean decision on perplexity/pplx-decider-v1.2: the candidate shows the asked pose or expression, as one figure with nothing added, passing at 0.5
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record
- forced-pick h2h: each order a forced pick, a win when both orders agree (the committed head-to-head); margin h2h: the graded head-to-head under the margin (#987)

Candidates:

| subject | arm     | reported quality | asked                                                             | returned                                            | result     |
| ------- | ------- | ---------------- | ----------------------------------------------------------------- | --------------------------------------------------- | ---------- |
| pose-1  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-2  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-3  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-4  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-5  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-6  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-7  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | fail: pose |
| pose-8  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-9  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-10 | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-11 | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-12 | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-1  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-2  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-3  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-4  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | fail: pose |
| pose-5  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-6  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-7  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-8  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-9  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-10 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-11 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |
| pose-12 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass       |

Notes:

- Rerun of 2026-12-10's first run, whose identity score could not fail and never asked whether the pose was drawn. References, in order: the lamplighter's committed turnaround, its four views cut from it, then frames of #867's committed default walk strips; both arms get the same first 14, Nano Banana 3's listed maximum.
- The head-to-head judge is shown the character's approved turnaround (image 1) before the two candidates.
