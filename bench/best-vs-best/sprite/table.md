# Transparent sprite

Ask: a pixel art game sprite 48 pixels tall (40 to 56), in the game's approved pixel-art look, cut out cleanly from its background, ready to drop into a game

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                                                                        | candidates | passes | output-settings | art-size | pixel-grid | edge-halo | drawn | cut-out | drawing faults | matte faults | reported quality | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ | --------------- | -------- | ---------- | --------- | ----- | ------- | -------------- | ------------ | ---------------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 the `still` route moved to it (1:1, 1K), transparent background asked, 48 px art in a 96 px frame             | 20         | 1 (5%) | 1               | 1        | 1          | 1         | 1     | 1       | 0              | 0            | none ×20         | 0/0/0     | $1.595     | $1.595        | 83.2            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024, quality high, opaque), 48 px art in a 96 px frame, stage's background removal | 17         | 1 (6%) | 1               | 1        | 1          | 1         | 1     | 1       | 0              | 0            | high ×17         | 0/0/0     | $4.674     | $4.674        | 161.6           |

Checks:

- output-settings: #915's comparison of the asked output settings with what the provider reported and what came back (size or ratio and tier, quality, background, format); a candidate whose output does not match what was asked fails
- art-size: the delivered art is 40 to 56 px tall, 48 asked (#913's band, one sixth either side), measured as the delivered frame's opaque box
- pixel-grid: the still generator's own pixel-grid check on the delivered frame: one art pixel per frame pixel (#823, #872, #913)
- edge-halo: the still generator's own edge-halo check (#548): the matte left no fringe of the old background
- drawn: a Boolean decision on perplexity/pplx-decider-v1.2, given the metadata: the model's own last image, before background removal (a transparent one over magenta), shows the whole subject cleanly drawn; a failure is a drawing fault
- cut-out: stage's cut-out question (#364) on perplexity/pplx-decider-v1.2, given the metadata: the delivered frame lost no part of the subject and kept no background; a failure whose drawn decision passed is a matte fault
- drawing faults: candidates whose drawn decision failed; matte faults: candidates whose drawn decision passed but whose cut-out failed
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record

Candidates:

| subject                      | arm     | reported quality | asked                                                             | returned                                            | art size | result      |
| ---------------------------- | ------- | ---------------- | ----------------------------------------------------------------- | --------------------------------------------------- | -------- | ----------- |
| an apple                     | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | 45x48    | pass        |
| an apple                     | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | 45x47    | pass        |
| a round clay pot             | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a wooden barrel              | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a red mushroom               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a small green shrub          | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a stone lantern              | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a treasure chest             | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a blue potion bottle         | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a wooden signpost            | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a yellow chick               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a grey cat sitting           | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a garden gnome hat on a post | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a leafy tree                 | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a brass key                  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a loaf of bread              | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a watering can               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a campfire                   | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a snail                      | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a wooden chair               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a lit candle                 | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent true, outputFormat png  | -        | not checked |
| a round clay pot             | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a wooden barrel              | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a red mushroom               | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a small green shrub          | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a stone lantern              | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a treasure chest             | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a blue potion bottle         | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a wooden signpost            | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a yellow chick               | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a grey cat sitting           | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a garden gnome hat on a post | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a leafy tree                 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a brass key                  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a loaf of bread              | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a watering can               | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |
| a campfire                   | default | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | -        | not checked |

Other calls:

- probe: a transparent background asked of openai/gpt-image-2: refused, gateway image: Transparent background is not supported for this model. (HTTP 400, code internal_server_error): openai/gpt-image-2, $0.000, 0.6 s
- probe: a transparent background asked of google/gemini-nano-banana-3: honoured, a 1024x1024 PNG with 77% of its pixels not opaque (`probe-nb3.png`): google/gemini-nano-banana-3, $0.046, 15.3 s
- pixel-art style anchor `anchors/nb3-1.png` (as made: `anchors/nb3-1.made.png`): a wooden crate, art 68x64: google/gemini-nano-banana-3, $0.039, 7.3 s
- pixel-art style anchor `anchors/nb3-2.png` (as made: `anchors/nb3-2.made.png`): a green frog, art 41x40: google/gemini-nano-banana-3, $0.041, 8.8 s
- pixel-art style anchor `anchors/default-1.png` (as made: `anchors/default-1.made.png`): a wooden crate, art 55x63: openai/gpt-image-2, $0.211, 99.3 s
- pixel-art style anchor `anchors/default-2.png` (as made: `anchors/default-2.made.png`): a green frog, art 34x34: openai/gpt-image-2, $0.211, 98.3 s

Notes:

- #914's rerun: both arms regenerated through the shipped `still` generator with #913's pixel-art sizing (`frames.artHeight` 48 in a 96 px frame, art drawn finer resampled onto the grid, art drawn coarser redrawn finer at most twice) and #913's bible inputs (`bench/pixel-size/`: each subject's smoothed reference, the palette, a neutral perspective). Each candidate is the delivered frame; the model's own last image is beside it (`*.made.png`).
- Style references: each model drew the same two objects once as pixel art (`anchors/`), fitted 1:1 and enlarged on white; both arms send all four, alternating the models (the still route's count of 4), so neither model's own look is the target.
- Every decision and the head-to-head read each candidate's metadata as text: the asked, reported and returned settings and the asked and measured art size, and treat an off-spec candidate as failing the ask.
- Head-to-head: each arm's delivered frame, one art pixel per frame pixel, both scaled up by the same whole factor (5) and laid over flat magenta, so holes and halos show.
