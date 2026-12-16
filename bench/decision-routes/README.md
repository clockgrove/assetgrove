# Decision routes: gemini-decision-2 on the labelled sets

`google/gemini-decision-2` next to today's `perplexity/pplx-decider-v1.2` on each committed labelled set of a `decisions` route that no other bench covers. Both models were measured on 2026-12-15, through the real checks' spend controls. [`results.json`](results.json) holds each set's stability entry per model, with its calls, the gateway's reported cost and the latency per call (nearest rank), and each identity eval's summary. The other routes are in their own benches: the prompt policy in [`prompt-policy-cut/`](../prompt-policy-cut/README.md), the style check in [`style-decision/`](../style-decision/README.md), and the walk-sheet judges in [`nano-banana-3/rejudge/`](../nano-banana-3/rejudge/README.md).

## Results

| route and set                                                                   | model               | result                                                                                           | qualifies   | calls | cost (USD) | median ms | p90 ms |
| ------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------ | ----------- | ----- | ---------- | --------- | ------ |
| `turnaround-subject`, `test/fixtures/turnaround-subject/` (50 cases, 3 repeats) | `pplx-decider-v1.2` | no false passes, no false fails                                                                  | yes         | 588   | 0.0047     | 439       | 528    |
|                                                                                 | `gemini-decision-2` | no false passes, 3 of 24 false fails                                                             | no          | 588   | 0.0835     | 790       | 1256   |
| `handedness`, `bench/handedness/` (72 cases, 3 repeats)                         | `pplx-decider-v1.2` | 9 of 36 false passes, 9 of 36 false fails                                                        | no          | 216   | 0.0024     | 731       | 864    |
|                                                                                 | `gemini-decision-2` | 22 of 36 false passes, 7 of 36 false fails                                                       | no          | 216   | 0.0512     | 985       | 1416   |
| `model3d-facing`, `bench/prop-facing/` (36 props, 3 repeats)                    | `pplx-decider-v1.2` | no false passes, no false fails                                                                  | yes         | 108   | 0.0021     | 806       | 952    |
|                                                                                 | `gemini-decision-2` | no false passes, no false fails                                                                  | yes         | 108   | 0.0632     | 1292      | 1959   |
| `identity`, the bird set (189 2D cases of trusted records)                      | `pplx-decider-v1.2` | AUC 0.911; at its recommended 0.919, 4 of 120 negatives accepted and 41 of 69 positives rejected | bar not met | 193   | 0.0031     | 5266      | 5527   |
|                                                                                 | `gemini-decision-2` | AUC 0.935; at its recommended 0.949, 4 of 120 negatives accepted and 31 of 69 positives rejected | bar not met | 193   | 0.0707     | 4892      | 5696   |

No call failed or was refused. Each set's answers agreed across all three repeats.

- **Decision 2 wins no set.** It ties on prop facing at about 30 times the cost. It fails 3 of the 24 turnaround cases that should pass, where today's model fails none. On handedness it passes 22 wrong-sided cases where today's model passes 9.
- **On identity it separates better and still misses the bar.** Its AUC is 0.935 against 0.911 (0.921 against 0.893 on drift), and at its recommended threshold it rejects 10 fewer positives, at about 22 times the cost. Neither model meets the enforce bar (AUC at least 0.95, false rejects at most 10%), so neither could record a threshold. The run used the whole set, not a held-out cut, so it could not have recorded one anyway.
- **Today's model repeats its committed entries.** Turnaround subject and prop facing match their 2026-11-29 entries, and handedness gives the same 9 and 9 as its 2026-12-05 `results.json`.

Decision 2's per-case handedness answers are in [`../handedness/results-google-gemini-decision-2.json`](../handedness/results-google-gemini-decision-2.json). Each identity run's total also includes its four record checks on `identity-check` (`openai/gpt-6.1-terra`).

## Re-measure

```
node scripts/turnaround-subject-set.ts measure --decider <model>
node scripts/handedness-set.ts measure --decider <model>
node scripts/prop-facing-set.ts measure --decider <model>
node test/fixtures/identity-set/build.ts <dir>
assetgrove identity-eval --cases <dir>/cases.json --log <file>   # with routes.identity on <model>
```

Each needs VERCEL_AI_GATEWAY_API_KEY. Without `--decider`, each set script measures the route's default model.
