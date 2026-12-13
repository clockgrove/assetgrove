# Code-made assets beside today's 2D and 3D paths (#1033)

Can a language model that writes an asset as data, which Assetgrove's own code builds into the PNG or .glb, be an additional way to make assets? This bench makes 12 neutral subjects per medium with three arms each, one candidate per subject and arm, and puts every candidate through the same checks. No model-written code runs; every model returns JSON only.

`node scripts/code-asset-bench.ts <2d|3d> [selftest|generate|check|graded|report|rebuild|provenance|all]` re-runs it. Each step resumes from `results.json`. Every paid call reserved against the bench's cap and ledger (`openBench`: a work item of its own capped at $15, under the shared per-process ceiling).

## Arms

- **2D** ([`2d/`](2d/)):
  - `nb3`: today's path on `google/gemini-nano-banana-3`. The still generator makes sprites and icons, the sprite-strip generator the 4-frame animations, and the tiles pack's texture request, scaled to the tile, makes tiles.
  - `astra`: `openai/gpt-6.3-astra` writes a pixel grid. No thinking option is sent.
  - `neon-low`: `google/gemini-4-neon` writes a pixel grid at `thinkingLevel: "low"`.
- **3D** ([`3d/`](3d/)):
  - `prop-3d`: the `prop-3d` generator on Tripo `tripo/v2.5-20250123`, from a Nano Banana 3 front reference per subject.
  - `astra` and `neon-low` write a shape list, with the same settings as in 2D.

A code arm gets the subject, the kind, the exact size and the format text. Data that breaks the format is named back to the model once; that retry counts in the candidate's cost and time.

## Subjects

- **2D:** sprites (mushroom, barrel, potion, frog, signpost), icons (key, bread, apple), animations (slime-hop, torch-flicker) and tiles (grass, cobblestone).
- **3D:** geometric (chair, barrel, bookshelf, chest, lamp-post, well), vehicle (hand-cart), weapon (sword) and organic (fox, potted-plant, tree, slime).

## Checks

A candidate passes when every check passes.

- **2D:** `output-settings` (#915's comparison of the asked output with what came back) and `pixel-grid` (#823's reason: one art pixel per image pixel).
- **3D:** `gltf-validator`, `mesh-hierarchy`, `glb-container`, `budget-*` (triangles, texture size, materials, bones, lods), `bounds` and `facing` (the prop facing decision on the delivered model against the front reference).
- **Head-to-head:** #987's graded judge in both orders for each pair of arms on each subject, at its pooled one-step margin. One candidate per subject and arm, so the margin is borrowed, not measured.

## How the data is built

- **2D:** the pixel grid JSON becomes a PNG at the asked size.
- **3D:** the shape list becomes a .glb with one palette-texture material, then `prop-3d`'s own post-steps run on it.

## Files

- `<subject>-<arm>.png` or `.glb`: the delivered candidate.
- `<subject>-<arm>.png.json`, `.glb.json`: the model's data. It is the editable source.
- `<subject>-<arm>.png.answer.txt`: an answer that never parsed, so there is no candidate.
- `<subject>-<arm>.glb.turntable.png`: the turntable render the judge saw.
- `inputs/`: inputs made once, 2D key poses and a perspective image, 3D front references.
- `inputs/<id>-keypose.remeasure.png`: the key pose request sent again (`2d remeasure`) to record its per-call thinking and reasoning tokens; the strips keep the first key pose.
- `results.json`: every call, check and graded pair. `table.md` is the full report.

## Spend

The bench ledger settled $10.252 for both media together.

The recorded costs sum to $9.788: 2D $3.045 in candidates, $0.140 in inputs and $0.001 in graded head-to-heads; 3D $6.108 in candidates, $0.489 in inputs, $0.003 in check spend and $0.002 in graded head-to-heads. The $0.464 between them is the two probe calls (one per code-made model, on one 2D subject) made while the script was built; their output was discarded and is not in `results.json`.

## 3D first check

The first check used a `textureMaxPx` of 1024 and one material per colour. Every `prop-3d` candidate failed `budget-textureMaxPx`, because Tripo returns 2048 px, and the code-made ones failed `budget-materials`. The profile was set to 2048 and the builder to one palette-texture material. The candidates were rebuilt from their saved shape lists and re-checked with no new model call. The graded head-to-heads were kept, because the renders are identical.

## After the run

- **2D re-checked.** The code-made PNGs' asked output now names the background the prompt asked (transparent, opaque for tiles), so `output-settings` compares it as it does on `nb3`. No pass or fail changed.
- **2D judged again.** The first judging gave the judge `nb3`'s provider-level return (1024x1024) beside the code-made arms' delivered file. Every 2D pair was judged again with each candidate's delivered file measured the same way ($0.001). The first tally was `nb3` against `astra` 8 / 3 / 1 and against `neon-low` 1 / 9 / 2; `neon-low`'s sprite wins became ties.
- **Provenance filled** (`provenance`, no provider call): each code-made call's prompt, the tile and front-reference prompts, the thinking each route sends and the generators' seeds. `results.json`'s notes name what the run did not record.

## Results

Full tables: [2D](2d/table.md), [3D](3d/table.md).

### 2D

Cost per pass is the arm's whole spend, failures included, over its passes.

| Arm      | Model                         | Passes | Pass rate | Spend  | Cost per pass | Time per candidate (mean, range s) | Retries used | Reasoning tokens (mean) |
| -------- | ----------------------------- | ------ | --------- | ------ | ------------- | ---------------------------------- | ------------ | ----------------------- |
| nb3      | `google/gemini-nano-banana-3` | 10/12  | 83%       | $1.225 | $0.122        | 65.8 (23.8 to 133.8)               | n/a          | 6122.6                  |
| astra    | `openai/gpt-6.3-astra`        | 3/12   | 25%       | $0.983 | $0.328        | 55.4 (22.3 to 96.7)                | 9            | 569.3                   |
| neon-low | `google/gemini-4-neon`        | 10/12  | 83%       | $0.837 | $0.084        | 55.0 (35.9 to 162.4)               | 1            | 3503.8                  |

Inputs made once for `nb3` (2 Nano Banana 3 calls, $0.140, 81 s) are not in its candidates' cost. With them its cost per pass is $0.136.

| Kind      | nb3 | astra | neon-low |
| --------- | --- | ----- | -------- |
| sprite    | 5/5 | 0/5   | 5/5      |
| icon      | 3/3 | 1/3   | 3/3      |
| animation | 2/2 | 1/2   | 1/2      |
| tile      | 0/2 | 1/2   | 1/2      |

| Pair              | Subjects | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) |
| ----------------- | -------- | -------------- | --------------- | ------------------------------------------------- |
| nb3 vs astra      | 12       | 8              | 1               | 3 (3 / 0 / 0)                                     |
| nb3 vs neon-low   | 12       | 1              | 2               | 9 (9 / 0 / 0)                                     |
| astra vs neon-low | 12       | 0              | 7               | 5 (4 / 0 / 1)                                     |

### 3D

| Arm      | Model                  | Passes | Pass rate | Spend  | Cost per pass | Time per candidate (mean, range s) | Retries used | Reasoning tokens (mean) | Triangles (mean, range)  | File size KB (mean, range) | Check spend |
| -------- | ---------------------- | ------ | --------- | ------ | ------------- | ---------------------------------- | ------------ | ----------------------- | ------------------------ | -------------------------- | ----------- |
| prop-3d  | `tripo/v2.5-20250123`  | 11/12  | 92%       | $3.601 | $0.327        | 72.9 (52.9 to 117.1)               | n/a          | not reported            | 19933.5 (19657 to 20000) | 3725.8 (2367.0 to 5533.5)  | $0.001      |
| astra    | `openai/gpt-6.3-astra` | 11/12  | 92%       | $1.559 | $0.142        | 37.7 (19.0 to 79.0)                | 0            | 171.0                   | 2304.0 (456 to 4124)     | 217.4 (44.2 to 388.1)      | $0.001      |
| neon-low | `google/gemini-4-neon` | 11/12  | 92%       | $0.948 | $0.086        | 60.5 (45.9 to 86.2)                | 0            | 2442.1                  | 1256.2 (304 to 1904)     | 119.1 (29.8 to 179.8)      | $0.001      |

Inputs made once for `prop-3d` (12 Nano Banana 3 calls, $0.489, 139 s) are not in its candidates' cost. With them its cost per pass is $0.372.

| Kind      | prop-3d | astra | neon-low |
| --------- | ------- | ----- | -------- |
| geometric | 5/6     | 5/6   | 5/6      |
| vehicle   | 1/1     | 1/1   | 1/1      |
| weapon    | 1/1     | 1/1   | 1/1      |
| organic   | 4/4     | 4/4   | 4/4      |

| Pair                | Subjects | First arm wins | Second arm wins | Ties (within margin / orders disagree / no image) |
| ------------------- | -------- | -------------- | --------------- | ------------------------------------------------- |
| prop-3d vs astra    | 12       | 0              | 0               | 12 (12 / 0 / 0)                                   |
| prop-3d vs neon-low | 12       | 1              | 0               | 11 (11 / 0 / 0)                                   |
| astra vs neon-low   | 12       | 0              | 0               | 12 (12 / 0 / 0)                                   |
