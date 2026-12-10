# Walk strip

Ask: a walk cycle strip of one game character facing the asked direction: the same character in every frame, whole, cut out cleanly, on a steady ground line

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                      | candidates | passes   | frames | animation-qa | edge-halo | cut-out | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | --------------------------------------------------------------------------------------- | ---------- | -------- | ------ | ------------ | --------- | ------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 one transparent row of 6 frames, 8:1 (its widest ratio), 2K | 24         | 13 (54%) | 24     | 13           | 24        | 24      | 13/2/9    | $1.923     | $0.148        | 44.2            |
| default | openai/gpt-image-2 the `sheet` route as shipped (1536x1024, 3 x 2 grid, opaque)         | 24         | 22 (92%) | 24     | 22           | 24        | 24      | 2/13/9    | $0.852     | $0.039        | 20.3            |

Checks:

- frames: the sheet slices into exactly 6 figures (`sliceSheet`, the import's slicer)
- animation-qa: animation QA of the 128 px strip (`animationQa`, walk template; edge halo among its checks)
- edge-halo: animation QA's edge-halo check alone
- cut-out: stage's cut-out decision on the strip's frames (#364), on perplexity/pplx-decider-v1.2

Notes:

- The head-to-head and the contact sheet show each candidate's styled strip (`*.strip.png`); a sheet that did not slice into 6 figures shows the sheet as made.
