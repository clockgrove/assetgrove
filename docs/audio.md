# Audio hand-off

A picked sound reaches any engine through its hand-off, not only Godot through its preset. `pick` of an `sfx`, `ambience` or `music` candidate writes the fields below into the hand-off's `output`, which the profile's templates read (`{{output.loop}}`, `{{output.renditions}}`), and writes the renditions the profile asks for beside the master. The design, kinds and checks are in [PRD-audio.md](PRD-audio.md).

## Contract

Targets read the field names below. Fields may be added, never renamed.

**Target profile**

```json
"audio": {
  "loudness": {
    "target": -23,
    "tolerance": 1,
    "truePeakCeiling": -1,
    "encoderHeadroom": 1,
    "music": { "target": -16, "truePeakCeiling": -1 }
  },
  "delivery": { "formats": ["opus", "vorbis"], "masterInSourceOnly": true }
}
```

- `loudness.music`, `loudness.ambience` and `loudness.sfx` (optional) set `target`, `tolerance` and `truePeakCeiling` for that kind; each value the kind does not set is the block's own. `encoderHeadroom` is block-wide. See [target-profile.md](target-profile.md#audio).
- `delivery.formats` lists what the target ships, each at most once: `wav` (the master itself, the default), `vorbis` (Ogg Vorbis), `opus` (Ogg Opus at 48 kHz).
- `delivery.masterInSourceOnly` (default `false`): the master stays in the library and only the renditions are handed off. `formats` may then not list `wav`.
- An invalid `delivery` block is refused at plan, before any spend (exit 2), naming `audio.delivery.<field>`.

**Hand-off outputs**

| Field                                  | Value                                                                                                                                                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `output.path`, `output.sha256`         | the WAV master, as written into the library (marked and signed)                                                                                                                                                      |
| `output.mediaType`                     | `audio/wav`                                                                                                                                                                                                          |
| `output.sampleRate`, `output.channels` | the master's                                                                                                                                                                                                         |
| `output.frames`, `output.durationS`    | the master's length in frames, and in seconds (`frames / sampleRate`)                                                                                                                                                |
| `output.loudness`                      | `{ measure, lufs, truePeak }`: `measure` is `integrated` (ambience, music) or `momentary-max` (sfx); `lufs` in LUFS, or `null` when it is undefined (silence, or an sfx under the 400 ms window); `truePeak` in dBTP |
| `output.loop`                          | a loop only: `{ startFrame, endFrame }` in frames at the master's rate, `endFrame` exclusive; a music loop adds `bpm`, `bars` and `beatsPerBar`                                                                      |
| `output.variantSet`                    | a member of a variant set only: `{ subject, members, target, tolerance, outside }`                                                                                                                                   |
| `output.masterInSourceOnly`            | `true` when the target ships only `output.renditions`                                                                                                                                                                |
| `output.renditions`                    | one entry per rendition, in the order of `delivery.formats`; `[]` when the target ships the master alone                                                                                                             |

Each entry of `output.renditions`:

| Field                                    | Value                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `format`                                 | `vorbis` or `opus`                                                                                  |
| `path`, `sha256`                         | the rendition's file, beside the master as `<assetId>.ogg` or `<assetId>.opus`, and its bytes' hash |
| `mediaType`, `codec`                     | `audio/ogg` with `vorbis`; `audio/ogg` with `opus`                                                  |
| `sampleRate`, `channels`                 | the rendition's: the master's for Vorbis, 48000 for Opus                                            |
| `masterSha256`                           | `output.sha256`: the master it was made from                                                        |
| `paddingStartFrames`, `paddingEndFrames` | frames a decoder must drop from the start and the end, at the rendition's rate                      |
| `recipe`                                 | the steps from the master, each `{ op, params }` with every setting resolved                        |
| `encoder`                                | `{ name, version, vendor, license }`                                                                |

`output.variantSet`:

- `subject`: the set's subject.
- `members`: every member in the library, this one included, ordered by asset id, each `{ assetId, lufs }` with its maximum momentary loudness (`null` under the 400 ms window).
- `target`, `tolerance`: the `sfx` kind's loudness the members are gained to.
- `outside`: the asset ids of the members whose loudness is outside `target ± tolerance`. `pick` names them in a warning; it refuses nothing.

The fields of `output.audio` (the recipe's steps, the requested tempo and the measured figures) stay as they were.

## Padding and loop points

A lossy encoder adds samples a decoder must drop to play the sound gaplessly:

- **Opus** delays its output by a pre-skip, recorded in its `OpusHead`, and pads its last packet; the final page's granule position marks the end (RFC 7845). `paddingStartFrames` is the pre-skip; `paddingEndFrames` is the decoded samples past that end.
- **Vorbis** carries no pre-skip, and its last granule position ends the stream exactly, which decoders apply; both paddings are 0.

Every rendition's padding is read back from the file written, and the tests decode each rendition with an independent decoder: after dropping the padding, the frame count is the master's at the rendition's rate, within one frame.

To loop a rendition, map a master frame `f` to the decoded rendition's frame:

```text
renditionFrame = round(f × rendition.sampleRate / output.sampleRate) + paddingStartFrames
```

A decoder that applies the Ogg Opus pre-skip and end trim itself, as browsers' Web Audio `decodeAudioData` does, returns the master's length at 48 kHz, so the target sets `loopStart = startFrame / output.sampleRate` and `loopEnd = endFrame / output.sampleRate` in seconds on the buffer source. A decoder that returns every decoded sample drops `paddingStartFrames` and `paddingEndFrames` first.

## The master

The master is the version the library keeps, a lossless PCM WAV. A loop's points are also in its RIFF `smpl` chunk (`dwStart` the start, `dwEnd` the loop length, as Godot reads it; see [decisions.md](decisions.md#a-loop-masters-smpl-end-is-the-loop-length-as-godot-reads-it-521)). Renditions are made from it at pick, carry the AI mark in their comment header, and name it by `masterSha256`; they are made again, with the same bytes, from the same master and recipe.

## Engines

The Godot pack's `godot:audio` preset reads the same master and writes the same Godot files as before; see [handoff.md](handoff.md#godot).
