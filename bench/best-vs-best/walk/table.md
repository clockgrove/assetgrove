# Walk strip

Ask: a walk cycle strip of one game character facing the asked direction, frames in order: a real walk, the same character in every frame, whole, cut out cleanly, on a steady ground line

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                      | candidates | passes  | output-settings | frames | animation-qa | edge-halo | cut-out | facing | leg-motion | passing-pose | reported quality | forced-pick h2h w/l/t | margin h2h w/l/t | ties within margin / orders disagree | total cost | cost per pass | mean s per call |
| ------- | --------------------------------------------------------------------------------------- | ---------- | ------- | --------------- | ------ | ------------ | --------- | ------- | ------ | ---------- | ------------ | ---------------- | --------------------- | ---------------- | ------------------------------------ | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 one transparent row of 6 frames, 8:1 (its widest ratio), 2K | 24         | 5 (21%) | 24              | 24     | 19           | 24        | 24      | 19     | 22         | 10           | none ×24         | 24/0/0                | 1/0/23           | 23 / 0                               | $2.145     | $0.429        | 64.3            |
| default | openai/gpt-image-2 the `sheet` route as shipped (1536x1024, 3 x 2 grid, opaque)         | 24         | 4 (17%) | 24              | 22     | 21           | 22        | 22      | 21     | 19         | 5            | high ×24         | 0/24/0                | 0/1/23           | 23 / 0                               | $4.402     | $1.100        | 71.0            |

Margin (#987):

The judge places each pair on a 7-level scale in each order, from much closer (3 steps) through clearly (2) and slightly (1) to about the same (0). Pairs of two candidates of the same arm and settings measure the noise: the margin is the smallest step they reach in at most 5% of comparisons (one per order).

32 same-arm pairs of two candidates, 64 comparisons:

| step | same-arm comparisons reaching it | same-arm pairs with both orders reaching it |
| ---- | -------------------------------- | ------------------------------------------- |
| 1    | 0.0%                             | 0.0%                                        |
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

| subject             | arm     | reported quality | asked                                                                   | returned                                            | result                           |
| ------------------- | ------- | ---------------- | ----------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------- |
| lamplighter-south#1 | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| lamplighter-south#2 | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: facing                     |
| lamplighter-south#3 | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: leg-motion, passing-pose   |
| lamplighter-north#1 | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| lamplighter-north#2 | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: leg-motion, passing-pose   |
| lamplighter-north#3 | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: facing, passing-pose       |
| lamplighter-east#1  | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: animation-qa, passing-pose |
| lamplighter-east#2  | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| lamplighter-east#3  | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: animation-qa, facing       |
| lamplighter-west#1  | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: facing                     |
| lamplighter-west#2  | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | pass                             |
| lamplighter-west#3  | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: animation-qa               |
| courier-south#1     | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | pass                             |
| courier-south#2     | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: facing                     |
| courier-south#3     | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | pass                             |
| courier-north#1     | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | pass                             |
| courier-north#2     | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| courier-north#3     | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | pass                             |
| courier-east#1      | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| courier-east#2      | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| courier-east#3      | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| courier-west#1      | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: animation-qa, passing-pose |
| courier-west#2      | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: animation-qa, passing-pose |
| courier-west#3      | nb3     | none             | aspectRatio 8:1, imageSize 2K, outputFormat png, background transparent | size 5632x704, transparent true, outputFormat png   | fail: passing-pose               |
| lamplighter-south#1 | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: leg-motion, passing-pose   |
| lamplighter-south#2 | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| lamplighter-south#3 | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | pass                             |
| lamplighter-north#1 | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| lamplighter-north#2 | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| lamplighter-north#3 | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: leg-motion, passing-pose   |
| lamplighter-east#1  | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: frames                     |
| lamplighter-east#2  | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | pass                             |
| lamplighter-east#3  | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: animation-qa               |
| lamplighter-west#1  | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| lamplighter-west#2  | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: facing, passing-pose       |
| lamplighter-west#3  | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-south#1     | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: leg-motion, passing-pose   |
| courier-south#2     | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | pass                             |
| courier-south#3     | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-north#1     | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-north#2     | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-north#3     | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: frames                     |
| courier-east#1      | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-east#2      | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | pass                             |
| courier-east#3      | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-west#1      | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-west#2      | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |
| courier-west#3      | default | high             | size 1536x1024, quality high, background opaque, outputFormat png       | size 1536x1024, transparent false, outputFormat png | fail: passing-pose               |

Notes:

- Rerun of 2026-12-10's first run, whose results are replaced: both arms get the prompt the shipped `sheet` route sends for a walk (`buildSheetPrompt` with the walk template's `motionLines` and the facing lines) and the same references (the turnaround as subject reference and perspective, the palette swatch). Nano Banana 3's prompt differs only in the layout line (one row of 6 cells) and the background line (transparent).
- The head-to-head is told the character and the asked direction, and sees each staged strip (`*.strip.png`, frames in order left to right) over flat magenta; a sheet that did not slice into 6 figures shows the sheet as made.
- Animation QA re-checked on 2026-12-11 (the `qa` step, no new call) with #912's footprint-drift check, which measures both feet (the bottom 15% of the figure), not the lowest foot. Before it, passes were 4/24 (Nano Banana 3) and 3/24 (default).
- #914's rerun (2026-12-11): the default's strips regenerated on the `sheet` route as #915 ships it (`quality: "high"`); Nano Banana 3's strips kept, their inputs unchanged. Every strip checked and judged again with #915's output comparison and each candidate's metadata beside it.
