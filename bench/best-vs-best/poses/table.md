# Same character, new poses

Ask: the locked character (a short round lamplighter in a long green coat and a brown cap, holding a tall lantern pole in the right hand, a yellow satchel on the left hip) in the asked new pose or expression, unmistakably the same character, whole, as a game asset

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                       | candidates | passes   | output-settings | identity | pose | reported quality | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | ---------------------------------------------------------------------------------------- | ---------- | -------- | --------------- | -------- | ---- | ---------------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 1K, the 14 lock references, labelled layout             | 12         | 11 (92%) | 12              | 12       | 11   | none ×12         | 8/3/1     | $0.774     | $0.070        | 63.3            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024), the same 14 lock references | 12         | 11 (92%) | 12              | 12       | 11   | high ×12         | 3/8/1     | $2.863     | $0.260        | 98.3            |

Checks:

- output-settings: #915's comparison of the asked output settings with what the provider reported and what came back (size or ratio and tier, quality, background, format); a candidate whose output does not match what was asked fails
- identity: the identity score against the character's lock (`scoreIdentity`, score question, threshold 0.68), on perplexity/pplx-decider-v1.2
- pose: a Boolean decision on perplexity/pplx-decider-v1.2: the candidate shows the asked pose or expression, as one figure with nothing added, passing at 0.5
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record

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
