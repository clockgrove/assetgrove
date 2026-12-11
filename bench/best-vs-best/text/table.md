# Text in the image

Ask: a game prop sign or label that reads exactly the asked words, legible, with no other text

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                          | candidates | passes    | output-settings | exact-words | reported quality | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | ----------------------------------------------------------- | ---------- | --------- | --------------- | ----------- | ---------------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 2K (2048x2048)             | 20         | 20 (100%) | 20              | 20          | none ×20         | 7/5/8     | $1.179     | $0.059        | 20.4            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024) | 20         | 20 (100%) | 20              | 20          | high ×20         | 5/7/8     | $4.221     | $0.211        | 99.1            |

Checks:

- output-settings: #915's comparison of the asked output settings with what the provider reported and what came back (size or ratio and tier, quality, background, format); a candidate whose output does not match what was asked fails
- exact-words: a Boolean decision on perplexity/pplx-decider-v1.2: the image reads exactly the asked words, no other words, nothing misspelt
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record

Candidates:

| subject   | arm     | reported quality | asked                                                             | returned                                            | result |
| --------- | ------- | ---------------- | ----------------------------------------------------------------- | --------------------------------------------------- | ------ |
| bakery#1  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| bakery#2  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| inn#1     | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| inn#2     | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| exit#1    | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| exit#2    | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| danger#1  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| danger#2  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| potion#1  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| potion#2  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| mine#1    | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| mine#2    | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| market#1  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| market#2  | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| ferry#1   | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| ferry#2   | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| keep#1    | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| keep#2    | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| library#1 | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| library#2 | nb3     | none             | aspectRatio 1:1, imageSize 2K, outputFormat png                   | size 2048x2048, transparent false, outputFormat png | pass   |
| bakery#1  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bakery#2  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| inn#1     | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| inn#2     | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| exit#1    | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| exit#2    | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| danger#1  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| danger#2  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| potion#1  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| potion#2  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| mine#1    | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| mine#2    | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| market#1  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| market#2  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| ferry#1   | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| ferry#2   | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| keep#1    | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| keep#2    | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| library#1 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| library#2 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |

Notes:

- Head-to-head: the judge is given each sign's own ask, its exact words included.
