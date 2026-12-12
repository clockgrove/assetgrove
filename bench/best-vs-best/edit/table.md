# Targeted edit

Ask: the source game sprite with exactly the one asked change made and everything else left as it was

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                          | candidates | passes   | change-made | identity | outside-change | at asked size | reported quality | forced-pick h2h w/l/t | margin h2h w/l/t | ties within margin / orders disagree | total cost | cost per pass | mean s per call |
| ------- | --------------------------------------------------------------------------- | ---------- | -------- | ----------- | -------- | -------------- | ------------- | ---------------- | --------------------- | ---------------- | ------------------------------------ | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1K, the edit route moved to it, labelled layout | 20         | 15 (75%) | 20          | 19       | 16             | 7             | not recorded ×20 | 20/0/0                | 10/0/10          | 10 / 0                               | $0.827     | $0.055        | 25.4            |
| default | bfl/flux-kontext-pro the `edit` route as shipped                            | 20         | 0 (0%)   | 18          | 19       | 1              | 9             | not recorded ×20 | 0/20/0                | 0/10/10          | 10 / 0                               | $0.800     | none          | 6.1             |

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

- change-made: a Boolean decision on perplexity/pplx-decider-v1.2: the asked change was made
- identity: the identity score against the source as the approved reference (`scoreIdentity`, threshold 0.68), on perplexity/pplx-decider-v1.2
- outside-change: the share of the figure's pixels changed outside the edited detail's box (`compareRasters`), passing at or under 5% (compare's `changed_outside_region` limit)
- at asked size (#872): the recovered art is 40 to 56 px tall; a column of its own, not part of the pass
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record
- forced-pick h2h: each order a forced pick, a win when both orders agree (the committed head-to-head); margin h2h: the graded head-to-head under the margin (#987)

Candidates:

| subject                    | arm     | reported quality | asked | returned | art size | result                            |
| -------------------------- | ------- | ---------------- | ----- | -------- | -------- | --------------------------------- |
| apple                      | nb3     | not recorded     | -     | -        | 31x34    | pass                              |
| apple                      | default | not recorded     | -     | -        | 33x34    | fail: change-made, outside-change |
| blue-potion-bottle         | nb3     | not recorded     | -     | -        | 59x85    | pass                              |
| blue-potion-bottle         | default | not recorded     | -     | -        | 29x42    | fail: outside-change              |
| brass-key                  | nb3     | not recorded     | -     | -        | 16x34    | pass                              |
| brass-key                  | default | not recorded     | -     | -        | 32x66    | fail: outside-change              |
| campfire                   | nb3     | not recorded     | -     | -        | 48x58    | fail: outside-change              |
| campfire                   | default | not recorded     | -     | -        | 87x101   | fail: outside-change              |
| garden-gnome-hat-on-a-post | nb3     | not recorded     | -     | -        | 29x73    | pass                              |
| garden-gnome-hat-on-a-post | default | not recorded     | -     | -        | 28x77    | fail: outside-change              |
| grey-cat-sitting           | nb3     | not recorded     | -     | -        | 78x97    | pass                              |
| grey-cat-sitting           | default | not recorded     | -     | -        | 39x45    | fail: outside-change              |
| leafy-tree                 | nb3     | not recorded     | -     | -        | 46x53    | pass                              |
| leafy-tree                 | default | not recorded     | -     | -        | 47x51    | fail: outside-change              |
| lit-candle                 | nb3     | not recorded     | -     | -        | 22x58    | pass                              |
| lit-candle                 | default | not recorded     | -     | -        | 21x54    | fail: outside-change              |
| loaf-of-bread              | nb3     | not recorded     | -     | -        | 49x43    | pass                              |
| loaf-of-bread              | default | not recorded     | -     | -        | 47x42    | fail: outside-change              |
| red-mushroom               | nb3     | not recorded     | -     | -        | 39x41    | fail: identity                    |
| red-mushroom               | default | not recorded     | -     | -        | 40x39    | fail: identity, outside-change    |
| round-clay-pot             | nb3     | not recorded     | -     | -        | 49x55    | fail: outside-change              |
| round-clay-pot             | default | not recorded     | -     | -        | 48x53    | fail: outside-change              |
| small-green-shrub          | nb3     | not recorded     | -     | -        | 67x66    | pass                              |
| small-green-shrub          | default | not recorded     | -     | -        | 34x39    | fail: change-made                 |
| snail                      | nb3     | not recorded     | -     | -        | 47x33    | pass                              |
| snail                      | default | not recorded     | -     | -        | 49x31    | fail: outside-change              |
| stone-lantern              | nb3     | not recorded     | -     | -        | 39x75    | pass                              |
| stone-lantern              | default | not recorded     | -     | -        | 39x69    | fail: outside-change              |
| treasure-chest             | nb3     | not recorded     | -     | -        | 48x36    | pass                              |
| treasure-chest             | default | not recorded     | -     | -        | 50x42    | fail: outside-change              |
| watering-can               | nb3     | not recorded     | -     | -        | 52x39    | pass                              |
| watering-can               | default | not recorded     | -     | -        | 51x38    | fail: outside-change              |
| wooden-barrel              | nb3     | not recorded     | -     | -        | 39x52    | pass                              |
| wooden-barrel              | default | not recorded     | -     | -        | 85x105   | fail: outside-change              |
| wooden-chair               | nb3     | not recorded     | -     | -        | 41x69    | fail: outside-change              |
| wooden-chair               | default | not recorded     | -     | -        | 48x64    | fail: outside-change              |
| wooden-signpost            | nb3     | not recorded     | -     | -        | 43x45    | fail: outside-change              |
| wooden-signpost            | default | not recorded     | -     | -        | 41x42    | fail: outside-change              |
| yellow-chick               | nb3     | not recorded     | -     | -        | 31x42    | pass                              |
| yellow-chick               | default | not recorded     | -     | -        | 32x44    | fail: outside-change              |

Notes:

- Sources: #873's test 1 default stills (`sources/default-*.png`, moved from `../sprite/` when #914 reran test 1), opaque as made. Each edit's box was set by hand around the detail on the source before any edit was made.
- Head-to-head: the judge is shown the source sprite (image 1) before the candidates and given the edit's own asked change.
