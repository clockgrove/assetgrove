# Same character, new poses

Ask: the locked character (a short round lamplighter in a long green coat and a brown cap, holding a tall lantern pole in the right hand, a yellow satchel on the left hip) in the asked new pose or expression, unmistakably the same character, whole, as a game asset

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                         | candidates | passes    | identity | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | -------------------------------------------------------------------------- | ---------- | --------- | -------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 1K, 14 references, labelled layout        | 12         | 12 (100%) | 12       | 6/1/5     | $0.774     | $0.065        | 23.2            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024), 16 references | 12         | 12 (100%) | 12       | 1/6/5     | $0.432     | $0.036        | 13.9            |

Checks:

- identity: the identity score against the character's lock (`scoreIdentity`, score question, threshold 0.68), on perplexity/pplx-decider-v1.2

Notes:

- References, in order: the lamplighter's committed turnaround, its four views cut from it, then frames of #867's committed default walk strips. Nano Banana 3 takes the first 14 (its listed maximum); the default takes the first 16 (OpenAI's image edits take up to 16 images).
