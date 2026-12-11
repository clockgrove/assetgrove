# Walk strip

Ask: a walk cycle strip of one game character facing the asked direction, frames in order: a real walk, the same character in every frame, whole, cut out cleanly, on a steady ground line

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                      | candidates | passes   | frames | animation-qa | edge-halo | cut-out | facing | leg-motion | passing-pose | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | --------------------------------------------------------------------------------------- | ---------- | -------- | ------ | ------------ | --------- | ------- | ------ | ---------- | ------------ | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 one transparent row of 6 frames, 8:1 (its widest ratio), 2K | 24         | 12 (50%) | 24     | 19           | 24        | 24      | 20     | 22         | 22           | 22/1/1    | $2.145     | $0.179        | 64.3            |
| default | openai/gpt-image-2 the `sheet` route as shipped (1536x1024, 3 x 2 grid, opaque)         | 24         | 4 (17%)  | 23     | 22           | 23        | 23      | 23     | 17         | 7            | 1/22/1    | $0.914     | $0.228        | 37.8            |

Checks:

- frames: the sheet slices into exactly 6 figures (`sliceSheet`, the import's slicer)
- animation-qa: animation QA of the 128 px strip (`animationQa`, walk template: beats contact, passing, contact, passing; edge halo among its checks)
- edge-halo: animation QA's edge-halo check alone
- cut-out: stage's cut-out decision on the strip's frames (#364), on perplexity/pplx-decider-v1.2
- facing: a choice decision on perplexity/pplx-decider-v1.2: the strip faces the asked direction; any other answer fails
- leg-motion: not a walk when the legs barely change: the largest change of the legs' silhouette (bottom 25% of the figure) between any two frames must be at least 0.25 (the bar)
- passing-pose: not a walk when no frame reaches a passing pose: a Boolean decision on perplexity/pplx-decider-v1.2 that some frame has the feet together, passing at 0.5

Notes:

- Rerun of 2026-12-10's first run, whose results are replaced: both arms get the prompt the shipped `sheet` route sends for a walk (`buildSheetPrompt` with the walk template's `motionLines` and the facing lines) and the same references (the turnaround as subject reference and perspective, the palette swatch). Nano Banana 3's prompt differs only in the layout line (one row of 6 cells) and the background line (transparent).
- The head-to-head is told the character and the asked direction, and sees each staged strip (`*.strip.png`, frames in order left to right) over flat magenta; a sheet that did not slice into 6 figures shows the sheet as made.
- Animation QA re-checked on 2026-12-11 (the `qa` step, no new call) with #912's footprint-drift check, which measures both feet (the bottom 15% of the figure), not the lowest foot. Before it, passes were 4/24 (Nano Banana 3) and 3/24 (default).
