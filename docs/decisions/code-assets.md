# Code-made assets

## Code-made assets: the bench

24 neutral subjects, 12 per medium, each made by three arms under the same checks (2D: `output-settings`, `pixel-grid`; 3D: validator, core's model checks, size, facing) and the one-step margin. $10.252 went through the bench's own cap and ledger ([README](../../bench/code-assets/README.md), [2D table](../../bench/code-assets/2d/table.md), [3D table](../../bench/code-assets/3d/table.md)).

| 2D arm                          | Passes | Cost per pass | Mean time |
| ------------------------------- | ------ | ------------- | --------- |
| `nb3`, Nano Banana 3            | 10/12  | $0.122        | 66 s      |
| `astra`, `gpt-6.3-astra`        | 3/12   | $0.328        | 55 s      |
| `neon-low`, `gemini-4-neon` low | 10/12  | $0.084        | 55 s      |

| 3D arm           | Passes | Cost per pass | Mean time | Triangles | File size |
| ---------------- | ------ | ------------- | --------- | --------- | --------- |
| `prop-3d`, Tripo | 11/12  | $0.327        | 73 s      | 19,934    | 3,726 KB  |
| `astra`          | 11/12  | $0.142        | 38 s      | 2,304     | 217 KB    |
| `neon-low`       | 11/12  | $0.086        | 61 s      | 1,256     | 119 KB    |

Head-to-heads (first arm wins / second wins / ties). 2D: `nb3` against `neon-low` 1 / 2 / 9, against `astra` 8 / 1 / 3; `astra` against `neon-low` 0 / 7 / 5. 3D: 35 of 36 tie; `prop-3d` beats `neon-low` on the hand cart. Inputs made once are outside these costs: 2 key poses for `nb3` ($0.140) and 12 front references for `prop-3d` ($0.489).

## Code-made assets: pixel sprites, icons and low-poly props fit `neon-low`

By kind of asset, with one candidate per subject and arm:

- **Pixel sprites: `neon-low` fits.** 5/5 pass, as `nb3`, and all 5 head-to-heads tie. $0.053 against $0.066 per pass. It adds an exact pixel size and an editable palette and grid. `astra` passes 0/5: rows of the wrong width after the retry.
- **Inventory icons: `neon-low` fits.** 3/3 pass, as `nb3`; it wins 2 and ties 1. $0.046 against $0.110 per pass.
- **4-frame animations: not enough data.** `neon-low` 1/2, `nb3` 2/2 and one win.
- **Seamless tiles: undecided.** `nb3` 0/2, each code-made arm 1/2, all tie. No seam check ran.
- **Low-poly 3D props: `neon-low` fits, except vehicles.** 11/12 pass, as `prop-3d`, at $0.064 to $0.095 per pass by kind against $0.300 to $0.360, about 16x fewer triangles and 30x smaller files, with no reference image. Its look is flat-coloured. Its one head-to-head loss is the only vehicle.

No operation, default or route uses these arms; `src/` has no `gemini-4-neon` route. A first-class additive operation on `google/gemini-4-neon` at `thinkingLevel: "low"` is the recommended shape for sprites, icons and non-vehicle props. `astra` fails the 2D format and costs more in 3D.
