# Same character, new poses

Ask: the locked character (a short round lamplighter in a long green coat and a brown cap, holding a tall lantern pole in the right hand, a yellow satchel on the left hip) in the asked new pose or expression, unmistakably the same character, whole, as a game asset

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                       | candidates | passes    | identity | pose | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | ---------------------------------------------------------------------------------------- | ---------- | --------- | -------- | ---- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 1K, the 14 lock references, labelled layout             | 12         | 11 (92%)  | 12       | 11   | 6/4/2     | $0.774     | $0.070        | 63.3            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024), the same 14 lock references | 12         | 12 (100%) | 12       | 12   | 4/6/2     | $0.412     | $0.034        | 71.4            |

Checks:

- identity: the identity score against the character's lock (`scoreIdentity`, score question, threshold 0.68), on perplexity/pplx-decider-v1.2
- pose: a Boolean decision on perplexity/pplx-decider-v1.2: the candidate shows the asked pose or expression, as one figure with nothing added, passing at 0.5

Notes:

- Rerun of 2026-12-10's first run, whose identity score could not fail and never asked whether the pose was drawn. References, in order: the lamplighter's committed turnaround, its four views cut from it, then frames of #867's committed default walk strips; both arms get the same first 14, Nano Banana 3's listed maximum.
- The head-to-head judge is shown the character's approved turnaround (image 1) before the two candidates.
