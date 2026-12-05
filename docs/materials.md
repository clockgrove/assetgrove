# Relightable materials

`assetgrove materials` derives material maps from a painted albedo and stages native-resolution renditions. It runs the target's compression and preview commands, and sends the flat and lit images to vision QA. It never approves an asset. No other command starts it.

```sh
assetgrove materials --albedo painted.png --spec asset.json --profile target.json \
  --derivation derivation.json --out .assetgrove/materials/asset --cap 2 --json
```

`materials` does not remove baked lighting from the albedo. `generate-sheet` asks for albedo under a neutral key light with no baked shadows, highlights or glow. `--provider-script` answers model calls from a scripted module for tests; the developer settings choose the routes.

## World profile

The profile's optional `style.materials` object:

```json
{
  "channels": ["height", "normal", "emissive", "roughness", "wind"],
  "scales": [1, 2],
  "flickerBound": 0.03,
  "lightRig": {
    "dusk-rain": { "direction": [0.5, -0.5, 1], "intensity": 0.4 },
    "night": { "direction": [0, 0, 1], "intensity": 0.1 }
  },
  "compression": {
    "format": "ktx2",
    "version": "target-encoder-1",
    "command": ["target-encode", "--input", "{{input}}", "--output", "{{output}}"]
  },
  "preview": {
    "version": "target-renderer-1",
    "command": [
      "target-preview",
      "--materials",
      "{{materials}}",
      "--scene",
      "{{scene}}",
      "--output",
      "{{output}}"
    ]
  }
}
```

| Field          | Default                                             | Notes                                                                                                  |
| -------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `channels`     | `normal`, `height`, `emissive`, `roughness`, `wind` | list only the channels you want; `[]` gives albedo alone                                               |
| `scales`       | `[1, 2]`                                            | must hold 1 and 2; 4 is optional                                                                       |
| `flickerBound` | 0.03                                                | 0 to 1, or an object with a bound per requested channel                                                |
| `encoding`     | `unorm8`, range `[0, 1]`                            | per channel, for example `"height": { "encoding": "unorm8", "range": [0, 1] }`                         |
| `lightRig`     | none                                                | JSON the target renderer owns, copied into the material report                                         |
| `compression`  | none                                                | `format` `ktx2` (default) or `basis`, both Basis data in a KTX2 container; omit for no GPU compression |
| `preview`      | none                                                | the target's renderer                                                                                  |

Unknown fields, duplicate channels or scales, malformed commands and bad ranges are refused before anything runs.

**Target commands.** The target supplies the compression and preview programs. Commands are argv arrays, run without a shell, with no key variables in their environment and a 120-second timeout.

- Compression gets one PNG and must write GPU-compressed [KTX2](https://registry.khronos.org/KTX/specs/2.0/ktxspec.v2.html), not a renamed PNG. Assetgrove checks the container's dimensions, format and payload bounds; the codec's correctness is the encoder's.
- The preview writes one PNG per `{{scene}}`, `dusk-rain` and `night`, with the target's renderer and light rig. It runs in the material report's directory. `{{materials}}` is the report (`materials.json`) and `{{output}}` the render, both named from there, and the report's own paths are relative to itself.
- A relative resource resolves from the profile's directory: a preview argument naming an existing file there is passed as an absolute path. The program (`argv[0]`) resolves as approved, from `PATH` when bare. A resource inside a longer argument (`--rig=rig.json`) is not rewritten, so pass it as its own argument.

**Scales.** The albedo and every supplied map need enough native pixels for the highest scale on the whole frame grid. Two 32×32 frames at 2× need a native 128×64 strip. Each frame is downsampled on its own. An unsupported scale is refused; nothing is upscaled.

## Per-asset derivation

The spec names its allowed light emitters in `fields.lightSources`, for example `["windows", "lantern"]`. The derivation file gives each channel's source and each emitter's mask, with paths relative to the file:

```json
{
  "maps": {
    "height": {
      "method": "mask-extraction",
      "version": "painted-depth-1",
      "path": "depth.png",
      "component": "red"
    },
    "normal": {
      "method": "height-derived-normal",
      "version": "finite-difference-1",
      "strength": 1
    },
    "emissive": {
      "method": "mask-extraction",
      "version": "painted-glow-1",
      "path": "glow.png",
      "component": "red"
    },
    "roughness": {
      "method": "mask-extraction",
      "version": "painted-roughness-1",
      "path": "roughness.png",
      "component": "red"
    },
    "wind": {
      "method": "mask-extraction",
      "version": "painted-flow-1",
      "path": "wind.png",
      "component": "red"
    }
  },
  "lightSources": [
    { "name": "windows", "mask": "windows-mask.png" },
    { "name": "lantern", "mask": "lantern-mask.png" }
  ]
}
```

| Method                    | What it does                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `mask-extraction`         | takes a `component` (`red`, `alpha` or `luminance`) of a painted or estimated map; it never infers height from albedo |
| `height-derived-normal`   | normals only, from the derived height; `strength` is per base-resolution pixel and holds across scales                |
| `model-assisted-painting` | calls the `material-<channel>` route through the budgeted gateway                                                     |

Each channel records its recipe's method and version, input and output hashes and encoding. Built-in extraction and normal derivation also record their own implementation version.

**Encodings.** Height, emissive, roughness and wind are 8-bit scalars, 0 to 255. Roughness 0 is smooth or wet and 255 rough; wind 0 is static and 255 full motion. Normals encode tangent-space XYZ with positive Y; a flat normal is about `(128, 128, 255)`. Every map shares the albedo's alpha, frame grid and bounds. Emissive pixels must lie inside the masks of emitters the spec names.

## QA and provenance

| Check                                | How                                                                                                                                              | Fails the set               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| alignment, ranges, emissive coverage | deterministic                                                                                                                                    | yes, exit 5                 |
| temporal                             | per frame pair, last-to-first included: the map is compared on pose-matched opaque pixels whose albedo is unchanged (every channel within 8/255) | see below                   |
| lit                                  | one `material-qa` vision call on the flat albedo and both target renders: wrong lighting, inverted normals, misplaced glow                       | only when qualified (below) |

**Temporal.** Frames are aligned by their rounded albedo alpha-centroid. A pair whose largest map change there is within `flickerBound` passes with no call. A pair over the bound, or with under a quarter of its matched pixels unchanged (`MIN_UNCHANGED_SHARE`), gets one `map-flicker` decision: `same`, `follows-pose` or `flickers` ([models.md](models.md)). Only `flickers` fails the channel, naming the frame, the measurement and the answer. Empty frames, or pairs with no matched opaque pixel, fail with no call. There is at most one decision per channel and frame pair, forecast at that bound.

**Model-backed checks.** `flickers` and a failing lit verdict filter only with a qualifying entry for their check and model in `src/qa/stability.json` ([bars](decisions.md#model-backed-checks-advisory-at-01)). Until then they are marked `shadow`, and the report's `filtering` says why. Approval always stays human.

**Disclosure.** Outputs carry the [Digital Source Type](transform.md#digital-source-type-disclosure) in provenance, and PNG renditions and preview PNGs embed it in XMP. Deterministic derivation keeps the source's type; model-assisted painting of human-made inputs gives `compositeWithTrainedAlgorithmicMedia`. Undeclared inputs stay `undeclared`: they stage locally, and hand-off refuses them until `--digital-source-type` declares one. KTX2 files keep the disclosure in their provenance sidecars.

Tests use synthetic shapes, a synthetic light rig and synthetic target commands. They prove the subprocess contract, not a real renderer, GPU codec or model.

## Planning and CLI contract

`--dry-run --json` validates the profile and forecasts the model-assisted derivations (with the height a derived normal needs), the `map-flicker` bound and one lit QA call. It writes nothing, runs no target command and needs no key. Its `plan` holds `channels`, `scales`, `perCall`, `estimateUsd`, `capUsd` and `withinCap`. Target commands cost nothing in the forecast. A forecast over `--cap` exits 3.

**Approval.** The compression and preview commands run only with an approval of their exact `commandHash`, as a profile's validator does ([how approvals work](decisions.md#command-approvals-are-hashed-relative-to-the-git-top-level-shims-are-refused)). The approval kinds are `material-compression` and `material-preview`. Both are checked before any map is derived or model called. With no one to ask, the command exits 8 `confirmation_required`; `assetgrove confirm <hex>` approves it. Changing the command or a file it names asks again. On Windows a `.cmd` or `.bat` program exits 2 `command_refused`.

**Exit codes:** 0 success, 1 internal failure, 2 invalid input, 3 over the cap, 4 provider failure, 5 QA rejected, 8 approval needed.

**Operations.** Derivations and renditions are registered transformation operations; `assetgrove ops --json` lists their schemas for recipes. No operation encodes: target compression runs only inside `materials`, after its approval. The report's `commandResults` records each command's arguments, output, exit status and approval. Each output's provenance records `commands` (each `kind`, `hash` and approval `method`).
