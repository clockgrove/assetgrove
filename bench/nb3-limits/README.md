# Does Nano Banana 3 honour a thinking or output limit? (#1000)

Since #991, each Nano Banana 3 call reserves its documented worst case: 65,536 thinking tokens, about $0.53 at 1K and $0.54 at 2K with one reference ([models.md](../../docs/models.md#gemini-image-models)). Measured calls cost $0.04 to $0.18. This probe checks whether any limit the gateway and model accept bounds what a call can cost.

`node scripts/nb3-limits-probe.ts [--work <dir>] [--dry-run]` sends each limit 3 times at each tier the defaults use: 1K (`still`, `edit`) and 2K (`sheet`). The limits are none (the control), `maxOutputTokens` 1,024 and 4,096, `thinkingConfig.thinkingBudget` 1,024, `thinkingConfig.thinkingLevel` `low`, and `low` with `maxOutputTokens` 4,096. That makes 36 calls. Each call reserves its worst case against the probe's own cap ($24) and ledger, and settles at the gateway's reported cost. `--dry-run` prints the plan and its forecast ($19.28) and calls nothing.

`results.json` keeps each call's limits asked, whether they were taken, the reported output, text and thinking tokens, the raw usage, the cost and whether an image came back. It also gives one verdict per tier and limit. A limit is **honoured** when every call that asked it was taken, returned an image, reported thinking and text tokens at or under the limit, and cost no more than the tier price, the prompt and reference, and the limit's tokens at the output price. A `thinkingLevel` alone names no token count, so it is never judged honoured on its own.

Not yet run: this sandbox cannot reach the gateway relay (clockgrove/pendulum#1053).
