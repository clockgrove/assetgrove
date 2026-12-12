# Transparent sprite

Ask: a pixel art game sprite 48 pixels tall (40 to 56), in the game's approved pixel-art look, cut out cleanly from its background, ready to drop into a game

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                                                                        | candidates | passes   | output-settings | art-size | pixel-grid | edge-halo | drawn | cut-out | drawing faults | matte faults | reported quality | forced-pick h2h w/l/t | margin h2h w/l/t | ties within margin / orders disagree | total cost | cost per pass | mean s per call |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------- | --------------- | -------- | ---------- | --------- | ----- | ------- | -------------- | ------------ | ---------------- | --------------------- | ---------------- | ------------------------------------ | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 the `still` route moved to it (1:1, 1K), transparent background asked, 48 px art in a 96 px frame             | 20         | 18 (90%) | 20              | 18       | 18         | 20        | 18    | 18      | 2              | 0            | none ×20         | 15/3/2                | 4/2/14           | 14 / 0                               | $1.735     | $0.096        | 70.1            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024, quality high, opaque), 48 px art in a 96 px frame, stage's background removal | 20         | 18 (90%) | 20              | 19       | 19         | 20        | 19    | 18      | 1              | 1            | high ×20         | 3/15/2                | 2/4/14           | 14 / 0                               | $5.451     | $0.303        | 155.3           |

Margin (#987):

The judge places each pair on a 7-level scale in each order, from much closer (3 steps) through clearly (2) and slightly (1) to about the same (0). Pairs of two candidates of the same arm and settings measure the noise: the margin is the smallest step they reach in at most 5% of comparisons (one per order).

Margin: unmeasured in this test. Each arm has one candidate a subject and no image is made, so it has no pair of two candidates. Its 40 recorded pairs of a candidate against itself show only the judge's repeat noise on identical images and are not measured.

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
- art-size: the delivered art is 40 to 56 px tall, 48 asked (#913's band, one sixth either side), measured as the delivered frame's opaque box
- pixel-grid: the still generator's own pixel-grid check on the delivered frame: one art pixel per frame pixel (#823, #872, #913)
- edge-halo: the still generator's own edge-halo check (#548): the matte left no fringe of the old background; a frame the model made transparent, which stage does not measure, is measured by its soft edge share against `edgeHaloShare`
- drawn: a Boolean decision on perplexity/pplx-decider-v1.2, given the metadata: the model's own last image, before background removal (a transparent one over magenta), shows the whole subject cleanly drawn; a failure is a drawing fault
- cut-out: stage's cut-out question (#364) on perplexity/pplx-decider-v1.2, given the metadata: the delivered frame lost no part of the subject and kept no background; a failure whose drawn decision passed is a matte fault
- drawing faults: candidates whose drawn decision failed; matte faults: candidates whose drawn decision passed but whose cut-out failed
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record
- forced-pick h2h: each order a forced pick, a win when both orders agree (the committed head-to-head); margin h2h: the graded head-to-head under the margin (#987)

Candidates:

| subject                      | arm     | reported quality | asked                                                                   | returned                                            | art size | result                                     |
| ---------------------------- | ------- | ---------------- | ----------------------------------------------------------------------- | --------------------------------------------------- | -------- | ------------------------------------------ |
| an apple                     | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 45x48    | pass                                       |
| an apple                     | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 45x47    | pass                                       |
| a round clay pot             | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 45x48    | pass                                       |
| a wooden barrel              | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 38x48    | pass                                       |
| a stone lantern              | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 24x48    | pass                                       |
| a leafy tree                 | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 40x48    | pass                                       |
| a campfire                   | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 39x48    | pass                                       |
| a wooden chair               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 30x48    | pass                                       |
| a lit candle                 | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 18x48    | pass                                       |
| a wooden barrel              | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 36x48    | pass                                       |
| a red mushroom               | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 35x41    | pass                                       |
| a small green shrub          | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 37x40    | pass                                       |
| a stone lantern              | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 25x48    | pass                                       |
| a treasure chest             | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 53x44    | pass                                       |
| a blue potion bottle         | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 37x51    | fail: cut-out                              |
| a wooden signpost            | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 41x48    | pass                                       |
| a yellow chick               | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 33x44    | pass                                       |
| a grey cat sitting           | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 38x46    | pass                                       |
| a garden gnome hat on a post | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 20x48    | pass                                       |
| a leafy tree                 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 42x48    | pass                                       |
| a brass key                  | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 20x47    | pass                                       |
| a loaf of bread              | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 62x51    | pass                                       |
| a watering can               | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 65x52    | pass                                       |
| a campfire                   | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 96x96    | fail: art-size, pixel-grid, drawn, cut-out |
| a snail                      | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 65x46    | pass                                       |
| a wooden chair               | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 24x48    | pass                                       |
| a lit candle                 | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 19x48    | pass                                       |
| a red mushroom               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 43x47    | pass                                       |
| a small green shrub          | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 96x96    | fail: art-size, pixel-grid, drawn, cut-out |
| a treasure chest             | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 52x41    | pass                                       |
| a blue potion bottle         | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 32x48    | pass                                       |
| a wooden signpost            | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 38x42    | pass                                       |
| a yellow chick               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 37x48    | pass                                       |
| a grey cat sitting           | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 40x48    | pass                                       |
| a garden gnome hat on a post | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 19x48    | pass                                       |
| a brass key                  | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 91x96    | fail: art-size, pixel-grid, drawn, cut-out |
| a loaf of bread              | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 96x56    | pass                                       |
| a watering can               | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 61x48    | pass                                       |
| a snail                      | nb3     | none             | aspectRatio 1:1, imageSize 1K, outputFormat png, background transparent | size 1024x1024, transparent true, outputFormat png  | 57x40    | pass                                       |
| a round clay pot             | default | high             | size 1024x1024, quality high, background opaque, outputFormat png       | size 1024x1024, transparent false, outputFormat png | 46x48    | pass                                       |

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
