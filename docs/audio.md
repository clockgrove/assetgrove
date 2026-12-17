# Audio hand-off

`pick` of an `sfx`, `ambience` or `music` candidate, and `library adopt` of a hand-edited WAV master, write the fields below into the hand-off's `output`. Profile templates read them (`{{output.loop}}`, `{{output.renditions}}`). The renditions the profile asks for are written beside the master. The Godot pack's `godot:audio` preset reads the master and writes the Godot files ([handoff.md](handoff.md#godot)). The kinds' specs and checks are in [target-profile.md](target-profile.md#audio).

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
  "delivery": { "formats": ["opus", "aac"], "masterInSourceOnly": true }
}
```

- `loudness.music`, `loudness.ambience` and `loudness.sfx` (optional) override `target`, `tolerance` and `truePeakCeiling` for that kind. `encoderHeadroom` is block-wide.
- `delivery.formats` lists what the target ships, each at most once:

  | Format   | Rendition                                                                 |
  | -------- | ------------------------------------------------------------------------- |
  | `wav`    | the master itself (the default)                                           |
  | `vorbis` | Ogg Vorbis at the master's rate                                           |
  | `opus`   | Ogg Opus at 48 kHz                                                        |
  | `aac`    | AAC-LC in `.m4a` at 48 kHz, made by FFmpeg ([below](#aac-through-ffmpeg)) |

  For the web, list `opus` first and `aac` as the fallback for browsers that cannot decode Ogg.
- `delivery.masterInSourceOnly` (default `false`) keeps the master in the library and hands off only the renditions. `formats` may then not list `wav`.

**Hand-off outputs**

| Field                                  | Value                                                                                                                                                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `output.path`, `output.sha256`         | the WAV master, as written into the library (marked and signed)                                                                                                                                                      |
| `output.mediaType`                     | `audio/wav`                                                                                                                                                                                                          |
| `output.sampleRate`, `output.channels` | the master's                                                                                                                                                                                                         |
| `output.frames`, `output.durationS`    | the master's length in frames, and in seconds (`frames / sampleRate`)                                                                                                                                                |
| `output.loudness`                      | `{ measure, lufs, truePeak }`: `measure` is `integrated` (ambience, music) or `momentary-max` (sfx); `lufs` in LUFS, or `null` when it is undefined (silence, or an sfx under the 400 ms window); `truePeak` in dBTP |
| `output.loop`                          | a loop only: `{ startFrame, endFrame }` in frames at the master's rate, `endFrame` exclusive; a music loop adds `bpm`, `bars` and `beatsPerBar`                                                                      |
| `output.variantSet`                    | a member of a variant set only: `{ subject, members, target, tolerance, outside, unmeasured, file }`                                                                                                                 |
| `output.masterInSourceOnly`            | `true` when the target ships only `output.renditions`                                                                                                                                                                |
| `output.renditions`                    | one entry per rendition, in the order of `delivery.formats`; `[]` when the target ships the master alone                                                                                                             |

Each entry of `output.renditions`:

| Field                                    | Value                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `format`                                 | `vorbis`, `opus` or `aac`                                                                                            |
| `path`, `sha256`                         | the rendition's file, beside the master as `<assetId>.ogg`, `<assetId>.opus` or `<assetId>.m4a`, and its bytes' hash |
| `mediaType`, `codec`                     | `audio/ogg` with `vorbis`; `audio/ogg` with `opus`; `audio/mp4` with `aac` (AAC-LC, `mp4a.40.2`)                     |
| `sampleRate`, `channels`                 | the rendition's: the master's for Vorbis, 48000 for Opus and AAC                                                     |
| `masterSha256`                           | `output.sha256`: the master it was made from                                                                         |
| `paddingStartFrames`, `paddingEndFrames` | frames a decoder must drop from the start and the end, at the rendition's rate                                       |
| `recipe`                                 | the steps from the master, each `{ op, params }` with every setting resolved                                         |
| `encoder`                                | `{ name, version, vendor, license }`; AAC adds `sha256`, the FFmpeg executable's                                     |
| `tool`                                   | AAC only: the approved FFmpeg run, `{ kind: "tool", tool: "audio:ffmpeg", hash, method }`                            |
| `contentCredentials`                     | Ogg renditions: the rendition's C2PA sidecar manifest, beside it as `<file name>.c2pa` (`theme.opus.c2pa`)           |

The hand-off's provenance lists the same entries under `renditions`, whether or not the manifest names `output.renditions`.

`output.variantSet`:

- `subject`: the set's subject.
- `members`: every member handed off so far, this one included, ordered by asset id, each `{ assetId, lufs }` with its maximum momentary loudness. `lufs` is `null` under the 400 ms window or when the member is in `unmeasured`. A member is an `sfx` whose asset id is `<subject>-NN`.
- `target`, `tolerance`: the `sfx` kind's loudness the members are gained to.
- `outside`: the asset ids of the members whose loudness is outside `target ± tolerance`. `pick` names them in a warning; it refuses nothing.
- `unmeasured`: the asset ids of the members whose WAV could not be read or decoded, such as a Git LFS pointer. `pick` names each in a warning, with the reason.
- `file`: `{ path, sha256 }` of `<subject>.variant-set.json` beside the master. Every member's hand-off rewrites it, so it always describes the whole set. An earlier member's own `members` list the set as it was at that member's pick.

`output.layerSet`, on a `music` master that belongs to a layer set: a picked music master (the root) and every picked music master whose card records a stem edit (`remove-stem`, `add-stem`, `swap-stem`) of a member's current version, read from the cards alone.

- `root`: the asset id of the root.
- `members`: the root first, then the stem edits ordered by asset id, each `{ assetId, path, frames }`: the member's WAV relative to the target directory, with `/`, and its frame count. `frames` is `null` when the WAV could not be read or decoded, such as a Git LFS pointer.
- `unmeasured`: the asset ids of the members whose `frames` is `null`. `pick` names each in a warning, with the reason.

Members must have equal frames so the layers stay in step: `pick` warns for each member whose frames differ from the root's, and `library check` refuses the set (`layer_set_length`). A root's hand-off names its set only when it is handed off at the version its stem edits were made from, so the root's first pick, which predates any edit, has no `layerSet`.

## Padding and loop points

A lossy encoder adds samples a decoder must drop to play the sound gaplessly:

- **Opus** delays its output by a pre-skip, recorded in its `OpusHead`, and pads its last packet. The final page's granule position marks the end (RFC 7845). `paddingStartFrames` is the pre-skip; `paddingEndFrames` is the decoded samples past that end.
- **AAC** delays its output by the encoder's priming (1024 samples for FFmpeg's encoder) and pads its last 1024-sample frame. The `.m4a`'s edit list records both: its `media_time` is the priming and its `segment_duration` the sound's length. `paddingStartFrames` is `media_time`; `paddingEndFrames` is the frames' decoded samples past the end of the edit.
- **Vorbis** carries no pre-skip, and its last granule position ends the stream exactly, which decoders apply; both paddings are 0.

Padding is read back from the written file. After dropping it, a rendition's frame count is the master's at the rendition's rate, within one frame.

To loop a rendition, map a master frame `f` to the decoded rendition's frame:

```text
renditionFrame = round(f × rendition.sampleRate / output.sampleRate) + paddingStartFrames
```

A decoder that applies the Opus pre-skip and end trim or the MP4 edit list itself, as Web Audio's `decodeAudioData` does, returns the master's length. Set `loopStart = startFrame / output.sampleRate` and `loopEnd = endFrame / output.sampleRate`, in seconds, on the buffer source. With a decoder that returns every sample, drop `paddingStartFrames` and `paddingEndFrames` first.

## The master

The library keeps the master, a lossless PCM WAV. A loop's points are also in its RIFF `smpl` chunk: `dwStart` is the start and `dwEnd` the loop length, as Godot reads it ([decisions.md](decisions.md#a-loop-masters-smpl-end-is-the-loop-length-as-godot-reads-it-521)).

Renditions are made from the master at pick and name it by `masterSha256`. The same master and recipe give the same bytes. Each rendition carries the AI mark ([disclosure.md](disclosure.md#the-marks)):

- an Ogg in its comment header, with a C2PA sidecar;
- an `.m4a` in an XMP `uuid` box, with an embedded C2PA manifest.

## AAC through FFmpeg

An `aac` rendition is made by the developer's FFmpeg, named by absolute path as `audio.ffmpeg` in the [developer settings](settings.md). No AAC encoder in JavaScript or WebAssembly has a licence this repository takes ([decisions.md](decisions.md#audio-hand-off-contract-and-web-renditions-opus-through-audioencode-opus-aac-through-a-pinned-tool-553)).

- Core runs it as the tool `audio:ffmpeg`, as a pack runs its tools ([extensions.md](extensions.md#tools)). It runs once approved, in scratch outside the project, with the key-free environment.
- The approval covers the executable's sha256 and the fixed argv. It lapses when the binary changes.
- The master goes in on standard input, so one approval holds for every sound.
- Fixed settings: the native `aac` encoder, profile LC, 128 kbps, bit-exact, no metadata. A master at another rate is resampled to 48 kHz with libsamplerate first.
- The rendition records FFmpeg's version from its banner, the executable's sha256 and its licence: `GPL-2.0-or-later` for a build with `--enable-gpl`, else `LGPL-2.1-or-later`.

## Decoding a sound you already have

`stage-source` takes a WAV, Ogg or M4A you already have for an `sfx`, `ambience` or `music` spec ([sheet-import.md](sheet-import.md#a-sound-you-already-have)). Core decodes a WAV. An Ogg or M4A needs `audio.ffmpeg`:

- It runs as the tool `audio:ffmpeg` with its own fixed argv: `-i file:in -vn -map_metadata -1 -fflags +bitexact -flags:a +bitexact -c:a pcm_f32le -f wav out.wav`.
- The file is copied into scratch as `in`, because an M4A's `moov` box can follow its audio and FFmpeg must seek. The argv names no asset path, so one approval holds for every sound.
- It is a separate approval from the AAC encode.
- The candidate's `provenance.parameters` records `decodedBy` (FFmpeg's version) and the approved `tool` run.

## Edits and references

A music spec may carry one `edit` of a picked Lyria master, or a `reference`, not both. `edit` is `{ parent, op, ... }`: `extend`/`intro` with `seconds`; `regenerate` with `from`, `to` (`M:SS`); `remove-stem`/`add-stem`/`swap-stem` with `stem` (`with` for a swap). The parent has a card matching its hash; a `regenerate` window ends within it. `audio:duration` judges an edit against the length it makes (`fields.audio.targetDurationS`). A stem edit is fitted to its parent's frames. The card records the parent's hash and the edit. A `reference` needs `referenceInstrumental: true` (Lyria takes no vocals). The parent or reference is sent as library audio; its bytes are in the plan's digest, a `request-change` round's too. `edit-track` stages such a spec from a picked master and one edit flag, given once. Each edit's call is journaled with the parent's hash and the edit, so a resumed run never pays for it twice.
