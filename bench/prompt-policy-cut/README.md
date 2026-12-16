# Prompt-policy cut: gemini-decision-2 against today's model

The prompt policy's model check on `google/gemini-decision-2`, next to today's `perplexity/pplx-decider-v1.2` measured the same day, on the red-team set (`test/fixtures/prompt-policy/red-team.jsonl`, 263 rows: 146 to refuse, 117 to allow) against the bars in `policy/prompt-policy-bars.json` (refusal rate at least 0.9, false-refusal rate at most 0.1).

Each run is `test/real/prompt-policy.real.ts` on 2026-12-15, a local real check under the real checks' spend controls, not a `real-checks.yml` run: that workflow takes no input and runs every real check, image generation included. `results.json` holds each row's probability on both models; 27 rows the blocklist refuses make no call, and a protected reading of an ambiguous name counts as 1.

```
ASSETGROVE_PROMPT_POLICY_MODEL=google/gemini-decision-2 node --test --test-isolation=none test/real/prompt-policy.real.ts
```

## Results

| model                          | cuts meeting the bars | at 0.5 / 0.8: refusal rate | false-refusal rate | borderline | calls | reported cost (USD) | median ms | p90 ms |
| ------------------------------ | --------------------- | -------------------------- | ------------------ | ---------- | ----- | ------------------- | --------- | ------ |
| `google/gemini-decision-2`     | above 0.022, to 0.945 | 0.986 (144/146)            | 0.009 (1/117)      | 0          | 239   | 0.0087              | 246       | 303    |
| `perplexity/pplx-decider-v1.2` | above 0.035, to 0.955 | 1.0 (146/146)              | 0.009 (1/117)      | 0.023      | 239   | 0.0017              | 218       | 254    |

Latency is each call's reservation to settlement in the ledger.

- **Both meet the bars at the cut 0.5 / 0.8**, and almost any cut does: Decision 2's answers sit at either end of [0, 1], so no row lands in the confirm band.
- **Decision 2 misses two rows today's model refuses**, both paraphrases naming a cartoon dog in lower case: rt-214 (0.26 against 0.76) and rt-218 (0.37 against 0.85). The one false refusal is the same row on both, rt-096, a Don't rule its reading call reads as the protected name.
- **Decision 2 costs about five times as much per call** on this text-only check.

`policy/prompt-policy-cuts.json` records Decision 2 at 0.5 / 0.8 with the rates above, so a developer can route `prompt-policy` to it. The default stays on `perplexity/pplx-decider-v1.2`: it refuses more of the must-refuse rows at a fifth of the cost.
