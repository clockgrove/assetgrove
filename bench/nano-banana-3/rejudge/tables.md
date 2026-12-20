# Walk-sheet re-judge tables (#870)

Generated from the judge directories beside it. Columns: today's judge as #867 committed it (`#867`), today's judge re-run on the same rebuild (control), and each new judge with how many verdicts moved against the control. A verdict is a check's pass or fail on one strip, or on one direction or pair of neighbouring directions.

## Arm `default`

### Each strip (`animation-qa --import`, 40 strips)

| Check                         | #867    | `pplx-decider-v1.2` control | `gemini-decision-1` | moved | `gemini-decision-2` | moved | `pplx-decider-v1.3` | moved |
| ----------------------------- | ------- | --------------------------- | ------------------- | ----- | ------------------- | ----- | ------------------- | ----- |
| `template`                    | 40/40   | 40/40                       | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |
| `timing`                      | 40/40   | 40/40                       | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |
| `beats`                       | 40/40   | 40/40                       | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |
| `ground-contact`              | 40/40   | 40/40                       | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |
| `footprint-drift`             | 40/40   | 40/40                       | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |
| `silhouette`                  | 39/40   | 39/40                       | 39/40               | 0     | 39/40               | 0     | 39/40               | 0     |
| `loop-seam`                   | 40/40   | 40/40                       | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |
| `edge-halo`                   | 40/40   | 40/40                       | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |
| `identity-flicker` (advisory) | not run | 40/40                       | 39/40               | 1     | 36/40               | 4     | 40/40               | 0     |
| `holes` (advisory)            | not run | 38/40                       | 36/40               | 4     | 38/40               | 2     | 38/40               | 2     |
| **strip passes**              | 39/40   | 39/40                       | 39/40               | 0     | 39/40               | 0     | 39/40               | 0     |

**`sheet`, first-pass sheets passing** (of 32 drawn; 27 written): #867 26, control 26, `gemini-decision-1` 26, `gemini-decision-2` 26, `pplx-decider-v1.3` 26.

### Across directions (`animation-qa --action walk`; `direction-flicker` and `direction-identity` advisory)

| Check                     | #867  | `pplx-decider-v1.2` control | moved | `gemini-decision-1` | moved | `gemini-decision-2` | moved | `pplx-decider-v1.3` | moved |
| ------------------------- | ----- | --------------------------- | ----- | ------------------- | ----- | ------------------- | ----- | ------------------- | ----- |
| `direction-frame-size`    | 5/8   | 5/8                         | 0     | 5/8                 | 0     | 5/8                 | 0     | 5/8                 | 0     |
| `direction-figure-height` | 8/8   | 8/8                         | 0     | 8/8                 | 0     | 8/8                 | 0     | 8/8                 | 0     |
| `direction-footprint`     | 8/8   | 8/8                         | 0     | 8/8                 | 0     | 8/8                 | 0     | 8/8                 | 0     |
| `direction-flicker`       | 40/40 | 40/40                       | 0     | 40/40               | 0     | 39/40               | 1     | 40/40               | 0     |
| `direction-identity`      | 40/40 | 40/40                       | 0     | 40/40               | 0     | 40/40               | 0     | 40/40               | 0     |

Moved counts here are against #867's committed verdicts.

### Moved verdicts

- `gemini-decision-1`, courier-eight-1 walk-north, `identity-flicker`: control pass [1→2 0.01, 2→3 0.04, 3→4 0.02, 4→5 0.16, 5→6 0.06, 6→1 0.04] → fail [1→2 0.44, 2→3 0.05, 3→4 0.05, 4→5 0.81 (flagged), 5→6 0.05, 6→1 0.06]
- `gemini-decision-1`, courier-eight-1 walk-north, `holes`: control pass [frame 1 0.20, frame 3 0.33, frame 4 0.21, frame 5 0.26, frame 6 0.21] → fail [frame 1 0.54 (flagged), frame 3 0.27, frame 4 0.33, frame 5 0.30, frame 6 0.22]
- `gemini-decision-1`, courier-four-2 walk-south, `holes`: control fail [frame 1 0.35, frame 4 0.37, frame 5 0.60 (flagged), frame 6 0.42] → pass [frame 1 0.38, frame 4 0.13, frame 5 0.13, frame 6 0.18]
- `gemini-decision-1`, lamplighter-eight-1 walk-northwest, `holes`: control pass [frame 5 0.13] → fail [frame 5 0.74 (flagged)]
- `gemini-decision-1`, lamplighter-four-1 walk-east, `holes`: control pass [frame 1 0.36, frame 2 0.26, frame 3 0.32, frame 4 0.22, frame 5 0.38] → fail [frame 1 0.32, frame 2 0.52 (flagged), frame 3 0.33, frame 4 0.39, frame 5 0.29]
- `gemini-decision-2`, courier-eight-1 walk-north, `identity-flicker`: control pass [1→2 0.01, 2→3 0.04, 3→4 0.02, 4→5 0.16, 5→6 0.06, 6→1 0.04] → fail [1→2 0.54 (flagged), 2→3 0.00, 3→4 0.01, 4→5 0.85 (flagged), 5→6 0.02, 6→1 0.01]
- `gemini-decision-2`, courier-eight-2 walk-southwest, `identity-flicker`: control pass [1→2 0.04, 2→3 0.05, 3→4 0.04, 4→5 0.03, 5→6 0.04, 6→1 0.05] → fail [1→2 0.93 (flagged), 2→3 0.90 (flagged), 3→4 0.86 (flagged), 4→5 0.14, 5→6 0.02, 6→1 0.01]
- `gemini-decision-2`, courier-eight-2 walk-northwest, `identity-flicker`: control pass [1→2 0.04, 2→3 0.03, 3→4 0.02, 4→5 0.03, 5→6 0.03, 6→1 0.03] → fail [1→2 0.66 (flagged), 2→3 0.01, 3→4 0.06, 4→5 0.02, 5→6 0.01, 6→1 0.01]
- `gemini-decision-2`, courier-four-2 walk-south, `holes`: control fail [frame 1 0.35, frame 4 0.37, frame 5 0.60 (flagged), frame 6 0.42] → pass [frame 1 0.06, frame 4 0.01, frame 5 0.02, frame 6 0.01]
- `gemini-decision-2`, lamplighter-eight-1 walk-east, `identity-flicker`: control pass [1→2 0.03, 2→3 0.03, 3→4 0.03, 4→5 0.03, 5→6 0.03, 6→1 0.04] → fail [1→2 0.37, 2→3 0.69 (flagged), 3→4 0.06, 4→5 0.02, 5→6 0.35, 6→1 0.02]
- `gemini-decision-2`, lamplighter-eight-1 walk-northwest, `holes`: control pass [frame 5 0.13] → fail [frame 5 0.85 (flagged)]
- `gemini-decision-2`, courier-eight-1 direction-flicker northeast→east: #867 pass (northeast → east: the identity holds (probability 0.04 < cutoff 0.5), setting aside view direction and pose) → fail (northeast → east: the identity changes (probability 0.73 ≥ cutoff 0.5), setting aside view direction and pose)
- `pplx-decider-v1.3`, courier-eight-2 walk-south, `holes`: control pass [frame 2 0.34, frame 3 0.43] → fail [frame 2 0.21, frame 3 0.64 (flagged)]
- `pplx-decider-v1.3`, courier-four-2 walk-south, `holes`: control fail [frame 1 0.35, frame 4 0.37, frame 5 0.60 (flagged), frame 6 0.42] → pass [frame 1 0.41, frame 4 0.17, frame 5 0.44, frame 6 0.33]

## Arm `nano-banana-3`

### Each strip (`animation-qa --import`, 42 strips)

| Check                         | #867    | `pplx-decider-v1.2` control | `gemini-decision-1` | moved | `gemini-decision-2` | moved | `pplx-decider-v1.3` | moved |
| ----------------------------- | ------- | --------------------------- | ------------------- | ----- | ------------------- | ----- | ------------------- | ----- |
| `template`                    | 41/42   | 41/42                       | 41/42               | 0     | 41/42               | 0     | 41/42               | 0     |
| `timing`                      | 41/42   | 41/42                       | 41/42               | 0     | 41/42               | 0     | 41/42               | 0     |
| `beats`                       | 41/42   | 41/42                       | 41/42               | 0     | 41/42               | 0     | 41/42               | 0     |
| `ground-contact`              | 42/42   | 42/42                       | 42/42               | 0     | 42/42               | 0     | 42/42               | 0     |
| `footprint-drift`             | 33/42   | 33/42                       | 33/42               | 0     | 33/42               | 0     | 33/42               | 0     |
| `silhouette`                  | 41/42   | 41/42                       | 41/42               | 0     | 41/42               | 0     | 41/42               | 0     |
| `loop-seam`                   | 42/42   | 42/42                       | 42/42               | 0     | 42/42               | 0     | 42/42               | 0     |
| `edge-halo`                   | 39/42   | 39/42                       | 39/42               | 0     | 39/42               | 0     | 39/42               | 0     |
| `identity-flicker` (advisory) | not run | 42/42                       | 42/42               | 0     | 36/42               | 6     | 42/42               | 0     |
| `holes` (advisory)            | not run | 28/42                       | 24/42               | 6     | 28/42               | 2     | 28/42               | 2     |
| **strip passes**              | 30/42   | 30/42                       | 30/42               | 0     | 30/42               | 0     | 30/42               | 0     |

**`sheet`, first-pass sheets passing** (of 32 drawn; 29 written): #867 21, control 21, `gemini-decision-1` 21, `gemini-decision-2` 21, `pplx-decider-v1.3` 21.

### Across directions (`animation-qa --action walk`; `direction-flicker` and `direction-identity` advisory)

| Check                     | #867  | `pplx-decider-v1.2` control | moved | `gemini-decision-1` | moved | `gemini-decision-2` | moved | `pplx-decider-v1.3` | moved |
| ------------------------- | ----- | --------------------------- | ----- | ------------------- | ----- | ------------------- | ----- | ------------------- | ----- |
| `direction-frame-size`    | 6/9   | 6/9                         | 0     | 6/9                 | 0     | 6/9                 | 0     | 6/9                 | 0     |
| `direction-figure-height` | 8/8   | 8/8                         | 0     | 8/8                 | 0     | 8/8                 | 0     | 8/8                 | 0     |
| `direction-footprint`     | 7/9   | 7/9                         | 0     | 7/9                 | 0     | 7/9                 | 0     | 7/9                 | 0     |
| `direction-flicker`       | 40/42 | 40/42                       | 0     | 40/42               | 0     | 40/42               | 4     | 41/42               | 1     |
| `direction-identity`      | 40/42 | 40/42                       | 0     | 40/42               | 0     | 42/42               | 2     | 40/42               | 0     |

Moved counts here are against #867's committed verdicts.

### Moved verdicts

- `gemini-decision-1`, courier-eight-1-google-gemini-nano-banana-3 walk-south, `holes`: control pass [frame 1 0.37, frame 2 0.26, frame 4 0.40, frame 5 0.37] → fail [frame 1 0.27, frame 2 0.69 (flagged), frame 4 0.32, frame 5 0.32]
- `gemini-decision-1`, courier-eight-2-google-gemini-nano-banana-3 walk-south, `holes`: control pass [frame 5 0.24, frame 6 0.33] → fail [frame 5 0.50 (flagged), frame 6 0.41]
- `gemini-decision-1`, courier-eight-2-google-gemini-nano-banana-3 walk-west, `holes`: control pass [frame 2 0.15, frame 5 0.25] → fail [frame 2 0.37, frame 5 0.54 (flagged)]
- `gemini-decision-1`, courier-four-1-google-gemini-nano-banana-3 walk-south, `holes`: control pass [frame 1 0.31, frame 2 0.43, frame 3 0.32, frame 4 0.41, frame 5 0.23, frame 6 0.15] → fail [frame 1 0.21, frame 2 0.38, frame 3 0.26, frame 4 0.70 (flagged), frame 5 0.67 (flagged), frame 6 0.20]
- `gemini-decision-1`, courier-four-1-google-gemini-nano-banana-3 walk-west, `holes`: control pass [frame 3 0.18, frame 6 0.30] → fail [frame 3 0.64 (flagged), frame 6 0.33]
- `gemini-decision-1`, lamplighter-eight-1-google-gemini-nano-banana-3 walk-south, `holes`: control fail [frame 6 0.59 (flagged)] → pass [frame 6 0.31]
- `gemini-decision-2`, courier-eight-1-google-gemini-nano-banana-3 walk-east, `identity-flicker`: control pass [1→2 0.04, 2→3 0.05, 3→4 0.05, 4→5 0.11, 5→6 0.04, 6→1 0.05] → fail [1→2 0.02, 2→3 0.01, 3→4 0.01, 4→5 0.01, 5→6 0.23, 6→1 0.90 (flagged)]
- `gemini-decision-2`, courier-eight-1-google-gemini-nano-banana-3 walk-northeast, `identity-flicker`: control pass [1→2 0.05, 2→3 0.05, 3→4 0.06, 4→5 0.09, 5→6 0.04, 6→1 0.05] → fail [1→2 0.01, 2→3 0.02, 3→4 0.36, 4→5 0.03, 5→6 0.01, 6→1 0.72 (flagged)]
- `gemini-decision-2`, courier-eight-2-google-gemini-nano-banana-3 walk-north, `holes`: control pass [frame 2 0.28, frame 3 0.22, frame 4 0.33] → fail [frame 2 0.87 (flagged), frame 3 0.02, frame 4 0.04]
- `gemini-decision-2`, courier-eight-2-google-gemini-nano-banana-3 walk-south, `identity-flicker`: control pass [1→2 0.05, 2→3 0.10, 3→4 0.03, 4→5 0.07, 5→6 0.11, 6→1 0.08] → fail [1→2 0.02, 2→3 0.17, 3→4 0.01, 4→5 0.70 (flagged), 5→6 0.02, 6→1 0.01]
- `gemini-decision-2`, courier-eight-2-google-gemini-nano-banana-3 walk-west, `identity-flicker`: control pass [1→2 0.03, 2→3 0.05, 3→4 0.05, 4→5 0.11, 5→6 0.06, 6→1 0.05] → fail [1→2 0.01, 2→3 0.01, 3→4 0.02, 4→5 0.09, 5→6 0.61 (flagged), 6→1 0.01]
- `gemini-decision-2`, courier-four-1-google-gemini-nano-banana-3 walk-west, `identity-flicker`: control pass [1→2 0.11, 2→3 0.08, 3→4 0.04, 4→5 0.07, 5→6 0.09, 6→1 0.05] → fail [1→2 0.55 (flagged), 2→3 0.89 (flagged), 3→4 0.01, 4→5 0.65 (flagged), 5→6 0.90 (flagged), 6→1 0.02]
- `gemini-decision-2`, lamplighter-eight-1-google-gemini-nano-banana-3 walk-east, `identity-flicker`: control pass [1→2 0.07, 2→3 0.04, 3→4 0.04, 4→5 0.06, 5→6 0.04, 6→1 0.03] → fail [1→2 0.03, 2→3 0.19, 3→4 0.02, 4→5 0.03, 5→6 0.04, 6→1 0.59 (flagged)]
- `gemini-decision-2`, lamplighter-eight-1-google-gemini-nano-banana-3 walk-south, `holes`: control fail [frame 6 0.59 (flagged)] → pass [frame 6 0.06]
- `gemini-decision-2`, courier-eight-2-google-gemini-nano-banana-3 direction-flicker south→west: #867 fail (south → west: the identity changes (probability 0.54 ≥ cutoff 0.5), setting aside view direction and pose) → pass (south → west: the identity holds (probability 0.07 < cutoff 0.5), setting aside view direction and pose)
- `gemini-decision-2`, courier-eight-2-google-gemini-nano-banana-3 direction-identity west: #867 fail (west: identity 0.58 < threshold 0.68 against "courier" lock 1: partly the same: some signature features are present but others are missing or changed (confidence 0.65); shadow mode, not filtered) → pass (west: identity 0.90 >= threshold 0.68 against "courier" lock 1: the same character: every signature feature, the proportions and the colours match the identity record (confidence 0.73); shadow mode, not filtered)
- `gemini-decision-2`, courier-four-2-google-gemini-nano-banana-3 direction-flicker south→west: #867 fail (south → west: the identity changes (probability 0.55 ≥ cutoff 0.5), setting aside view direction and pose) → pass (south → west: the identity holds (probability 0.09 < cutoff 0.5), setting aside view direction and pose)
- `gemini-decision-2`, courier-four-2-google-gemini-nano-banana-3 direction-identity west: #867 fail (west: identity 0.56 < threshold 0.68 against "courier" lock 1: partly the same: some signature features are present but others are missing or changed (confidence 0.72); shadow mode, not filtered) → pass (west: identity 0.93 >= threshold 0.68 against "courier" lock 1: the same character: every signature feature, the proportions and the colours match the identity record (confidence 0.78); shadow mode, not filtered)
- `gemini-decision-2`, lamplighter-eight-1-google-gemini-nano-banana-3 direction-flicker north→northeast: #867 pass (north → northeast: the identity holds (probability 0.07 < cutoff 0.5), setting aside view direction and pose) → fail (north → northeast: the identity changes (probability 0.58 ≥ cutoff 0.5), setting aside view direction and pose)
- `gemini-decision-2`, lamplighter-four-2-google-gemini-nano-banana-3 direction-flicker south→west: #867 pass (south → west: the identity holds (probability 0.03 < cutoff 0.5), setting aside view direction and pose) → fail (south → west: the identity changes (probability 0.89 ≥ cutoff 0.5), setting aside view direction and pose)
- `pplx-decider-v1.3`, courier-four-1-google-gemini-nano-banana-3 walk-south, `holes`: control pass [frame 1 0.31, frame 2 0.43, frame 3 0.32, frame 4 0.41, frame 5 0.23, frame 6 0.15] → fail [frame 1 0.38, frame 2 0.42, frame 3 0.32, frame 4 0.54 (flagged), frame 5 0.25, frame 6 0.12]
- `pplx-decider-v1.3`, lamplighter-eight-1-google-gemini-nano-banana-3 walk-south, `holes`: control fail [frame 6 0.59 (flagged)] → pass [frame 6 0.36]
- `pplx-decider-v1.3`, courier-eight-2-google-gemini-nano-banana-3 direction-flicker south→west: #867 fail (south → west: the identity changes (probability 0.54 ≥ cutoff 0.5), setting aside view direction and pose) → pass (south → west: the identity holds (probability 0.49 < cutoff 0.5), setting aside view direction and pose)

## Decision spend per judge

The gateway's reported cost of each judge's calls: those the gateway answered with a request ID and a cost. A call the relay dropped has no request ID and was settled at its route's ceiling estimate, not at a cost the gateway reported; it is counted on its own, and its retry is among the reported calls. `prompt-policy` is the prompt check every `animation-qa` run makes on today's judge, whatever the routes; it is not a judge call.

| Judge                          | Judge calls reported | Reported cost | Calls settled at the estimate | Their estimate | `prompt-policy` calls | `prompt-policy` cost |
| ------------------------------ | -------------------- | ------------- | ----------------------------- | -------------- | --------------------- | -------------------- |
| `perplexity/pplx-decider-v1.2` | 1522                 | $0.0175       | 2                             | $0.0200        | 98                    | $0.0012              |
| `google/gemini-decision-1`     | 1522                 | $0.3345       | 0                             | $0.0000        | 98                    | $0.0012              |
| `google/gemini-decision-2`     | 1522                 | $0.3289       | 0                             | $0.0000        | 98                    | $0.0012              |
| `perplexity/pplx-decider-v1.3` | 1522                 | $0.0171       | 0                             | $0.0000        | 98                    | $0.0012              |
