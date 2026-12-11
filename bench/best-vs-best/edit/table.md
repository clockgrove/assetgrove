# Targeted edit

Ask: the source game sprite with exactly the one asked change made and everything else left as it was

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                          | candidates | passes   | change-made | identity | outside-change | at asked size | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | --------------------------------------------------------------------------- | ---------- | -------- | ----------- | -------- | -------------- | ------------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1K, the edit route moved to it, labelled layout | 20         | 15 (75%) | 20          | 19       | 16             | 7             | 20/0/0    | $0.827     | $0.055        | 25.4            |
| default | bfl/flux-kontext-pro the `edit` route as shipped                            | 20         | 0 (0%)   | 18          | 19       | 1              | 9             | 0/20/0    | $0.800     | none          | 6.1             |

Checks:

- change-made: a Boolean decision on perplexity/pplx-decider-v1.2: the asked change was made
- identity: the identity score against the source as the approved reference (`scoreIdentity`, threshold 0.68), on perplexity/pplx-decider-v1.2
- outside-change: the share of the figure's pixels changed outside the edited detail's box (`compareRasters`), passing at or under 5% (compare's `changed_outside_region` limit)
- at asked size (#872): the recovered art is 40 to 56 px tall; a column of its own, not part of the pass

Notes:

- Sources: #873's test 1 default stills (`sources/default-*.png`, moved from `../sprite/` when #914 reran test 1), opaque as made. Each edit's box was set by hand around the detail on the source before any edit was made.
- Head-to-head: the judge is shown the source sprite (image 1) before the candidates and given the edit's own asked change.
