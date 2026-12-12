# Walk strip, after #918

Ask: a walk cycle strip of one game character facing the asked direction, frames in order: a real walk, the same character in every frame, whole, cut out cleanly, on a steady ground line

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                      | candidates | passes   | output-settings | frames | animation-qa | edge-halo | cut-out | facing | leg-motion | passing-pose | reported quality | forced-pick h2h w/l/t | margin h2h w/l/t | ties within margin / orders disagree | total cost | cost per pass | mean s per call |
| ------- | --------------------------------------------------------------------------------------- | ---------- | -------- | --------------- | ------ | ------------ | --------- | ------- | ------ | ---------- | ------------ | ---------------- | --------------------- | ---------------- | ------------------------------------ | ---------- | ------------- | --------------- |
| nb3-918 | google/gemini-nano-banana-3 one transparent row of 6 frames, 8:1 (its widest ratio), 2K | 24         | 13 (54%) | 0               | 24     | 21           | 24        | 24      | 22     | 24         | 18           | not recorded ×24 | 4/18/2                | 0/0/24           | 24 / 0                               | $2.009     | $0.155        | 55.5            |

Margin (#987):

The judge places each pair on a 7-level scale in each order, from much closer (3 steps) through clearly (2) and slightly (1) to about the same (0). Pairs of two candidates of the same arm and settings measure the noise: the margin is the smallest step they reach in at most 5% of comparisons (one per order).

32 same-arm pairs of two candidates, 64 comparisons:

| step | same-arm comparisons reaching it | same-arm pairs with both orders reaching it |
| ---- | -------------------------------- | ------------------------------------------- |
| 1    | 1.6%                             | 0.0%                                        |
| 2    | 0.0%                             | 0.0%                                        |
| 3    | 0.0%                             | 0.0%                                        |

Margin: 1 step.

A pair is a win only when both orders favour the same arm by at least the margin; otherwise a tie, within the margin or with the orders disagreeing (one order favours each arm and one reaches the margin).

Checks:

- output-settings: #915's comparison of the asked output settings with what the provider reported and what came back (size or ratio and tier, quality, background, format); a candidate whose output does not match what was asked fails
- frames: the sheet slices into exactly 6 figures (`sliceSheet`, the import's slicer)
- animation-qa: animation QA of the 128 px strip (`animationQa`, walk template: beats contact, passing, contact, passing; edge halo among its checks)
- edge-halo: animation QA's edge-halo check alone
- cut-out: stage's cut-out question on the strip's frames (#364), on perplexity/pplx-decider-v1.2, given the metadata
- facing: a choice decision on perplexity/pplx-decider-v1.2: the strip faces the asked direction; any other answer fails
- leg-motion: not a walk when the legs barely change: the largest change of the legs' silhouette (bottom 25% of the figure) between any two frames must be at least 0.25 (the bar)
- passing-pose: not a walk when no frame reaches a passing pose: a Boolean decision on perplexity/pplx-decider-v1.2 that some frame has the feet together, passing at 0.5
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record
- forced-pick h2h: each order a forced pick, a win when both orders agree (the committed head-to-head); margin h2h: the graded head-to-head under the margin (#987)

Candidates:

| subject             | arm     | reported quality | asked | returned | result             |
| ------------------- | ------- | ---------------- | ----- | -------- | ------------------ |
| lamplighter-south#1 | nb3-918 | not recorded     | -     | -        | fail: passing-pose |
| lamplighter-south#2 | nb3-918 | not recorded     | -     | -        | fail: facing       |
| lamplighter-south#3 | nb3-918 | not recorded     | -     | -        | fail: facing       |
| lamplighter-north#1 | nb3-918 | not recorded     | -     | -        | pass               |
| lamplighter-north#2 | nb3-918 | not recorded     | -     | -        | fail: passing-pose |
| lamplighter-north#3 | nb3-918 | not recorded     | -     | -        | fail: passing-pose |
| lamplighter-east#1  | nb3-918 | not recorded     | -     | -        | fail: animation-qa |
| lamplighter-east#2  | nb3-918 | not recorded     | -     | -        | pass               |
| lamplighter-east#3  | nb3-918 | not recorded     | -     | -        | fail: animation-qa |
| lamplighter-west#1  | nb3-918 | not recorded     | -     | -        | pass               |
| lamplighter-west#2  | nb3-918 | not recorded     | -     | -        | fail: animation-qa |
| lamplighter-west#3  | nb3-918 | not recorded     | -     | -        | fail: passing-pose |
| courier-south#1     | nb3-918 | not recorded     | -     | -        | fail: passing-pose |
| courier-south#2     | nb3-918 | not recorded     | -     | -        | pass               |
| courier-south#3     | nb3-918 | not recorded     | -     | -        | pass               |
| courier-north#1     | nb3-918 | not recorded     | -     | -        | pass               |
| courier-north#2     | nb3-918 | not recorded     | -     | -        | pass               |
| courier-north#3     | nb3-918 | not recorded     | -     | -        | pass               |
| courier-east#1      | nb3-918 | not recorded     | -     | -        | pass               |
| courier-east#2      | nb3-918 | not recorded     | -     | -        | pass               |
| courier-east#3      | nb3-918 | not recorded     | -     | -        | pass               |
| courier-west#1      | nb3-918 | not recorded     | -     | -        | fail: passing-pose |
| courier-west#2      | nb3-918 | not recorded     | -     | -        | pass               |
| courier-west#3      | nb3-918 | not recorded     | -     | -        | pass               |

Notes:

- #918's after-run of test 2 (`walk/`): the same 24 subjects, references, route (one transparent row of 6 frames, 8:1, 2K) and checks. The request is the Gemini route's labelled `sheetLayout` as #918 ships it (facing stated, the view to take from the turnaround, the facing restated last, frame-by-frame beats), with #873's row and background lines. #873 sent the flat prompt with plain labels.
- #918 had no head-to-head: it measured facing and animation QA against #873's committed Nano Banana 3 strips.
- #987 added a head-to-head, forced pick and graded: each Nano Banana 3 strip against the committed default strip of the same subject in `walk/` (#914's, `quality: "high"`), over magenta as in `walk/`.
