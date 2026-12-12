# The new lookdev and turnaround default, live (#1020)

One call per operation on the default route with no route settings: `google/gemini-nano-banana-3` at 1024x1024 with `thinkingLevel: "low"`. Each candidate was scored by the checks #1015's bench uses ([README](../nb3-lookdev-turnaround/README.md)). Every paid call reserved against the bench's cap and ledger first (`openBench` in `scripts/best-vs-best-lib.ts`).

    node scripts/nb3-lookdev-turnaround.ts lookdev live
    node scripts/nb3-lookdev-turnaround.ts turnaround live

Both ran on 2026-12-12, and each passed on its first subject:

| Operation    | Subject | Checks                                                   | Reserved  | Settled   | Thinking level | Thinking tokens | Time   |
| ------------ | ------- | -------------------------------------------------------- | --------- | --------- | -------------- | --------------- | ------ |
| `lookdev`    | `fox-1` | `lookdev-markings`, pass (9 markings kept)               | $0.102099 | $0.042914 | `low`          | 686             | 10.6 s |
| `turnaround` | `bowl`  | cells and matte, `turnaround-subject`, `output-settings` | $0.101175 | $0.041974 | `low`          | 566             | 17.1 s |

The bench ledger settled $0.089338 for both runs, check calls included.

- **Reserved.** #1000's rule at the call's own tier (1K) and images (2): the prompt, 1,120 tokens an image, 8,192 thinking tokens and the tier price.
- **Thinking.** The level is the one each call asked (`call.output.requested.thinkingLevel`). The tokens are the provider's reported count (`call.tokens.reasoning`).
- **Stand-ins.** Lookdev repaints a code-drawn render, not a 3D model's render. The turnaround photos are cells of a drawn sheet.

`<op>/results.json` holds each call's settings, cost, tokens and output record, the checks' verdicts, the prompt and the route. `<op>/table.md` is the summary.
