# Audio hand-off

A picked sound reaches any engine through its hand-off, not only Godot through its preset. `pick` of an `sfx`, `ambience` or `music` candidate, and `library adopt` of a hand-edited WAV master, writes the fields below into the hand-off's `output`, which the profile's templates read (`{{output.loop}}`, `{{output.renditions}}`), and writes the renditions the profile asks for beside the master. The design, kinds and checks are in [PRD-audio.md](PRD-audio.md).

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

- `loudness.music`, `loudness.ambience` and `loudness.sfx` (optional) set `target`, `tolerance` and `truePeakCeiling` for that kind; each value the kind does not set is the block's own. `encoderHeadroom` is block-wide. See [target-profile.md](target-profile.md#audio).
- `delivery.formats` lists what the target ships, each at most once: `wav` (the master itself, the default), `vorbis` (Ogg Vorbis), `opus` (Ogg Opus at 48 kHz), `aac` (AAC-LC in an MP4 audio container, `.m4a`, at 48 kHz; made by FFmpeg, see [below](#aac-through-ffmpeg)). For the web, list `opus` first and `aac` as the fallback for browsers that cannot decode Ogg.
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

The hand-off's provenance (its own file, or the manifest that embeds it) lists the same entries under `renditions`, so a rendition's recipe, encoder version and master are recorded whether or not the profile's manifest names `output.renditions`.

`output.variantSet`:

- `subject`: the set's subject.
- `members`: every member handed off so far, this one included, ordered by asset id, each `{ assetId, lufs }` with its maximum momentary loudness. `lufs` is `null` under the 400 ms window, or when the member could not be measured (then it is in `unmeasured`). A member is an `sfx` in the library whose asset id is `<subject>-NN`, the id a variant's spec fixes; a plain `sfx` whose id or subject is the subject is none.
- `target`, `tolerance`: the `sfx` kind's loudness the members are gained to.
- `outside`: the asset ids of the members whose loudness is outside `target ± tolerance`. `pick` names them in a warning; it refuses nothing.
- `unmeasured`: the asset ids of the members whose WAV could not be read or decoded (a Git LFS pointer in a clone without `git lfs pull`, say), so their loudness was not judged. `pick` names each in a warning, with the reason.
- `file`: `{ path, sha256 }` of the set file, `<subject>.variant-set.json` beside the master. Every member's hand-off writes it again, so it holds the other fields above for the whole set handed off so far, whichever member's hand-off an engine starts from; the `members` of an earlier member's own hand-off list the set as it was at that member's pick.

The fields of `output.audio` (the recipe's steps, the requested tempo and the measured figures) stay as they were.

## Padding and loop points

A lossy encoder adds samples a decoder must drop to play the sound gaplessly:

- **Opus** delays its output by a pre-skip, recorded in its `OpusHead`, and pads its last packet; the final page's granule position marks the end (RFC 7845). `paddingStartFrames` is the pre-skip; `paddingEndFrames` is the decoded samples past that end.
- **AAC** delays its output by the encoder's priming (1024 samples for FFmpeg's encoder) and pads its last 1024-sample frame. The `.m4a`'s edit list records both: its `media_time` is the priming and its `segment_duration` the sound's length. `paddingStartFrames` is `media_time`; `paddingEndFrames` is the frames' decoded samples past the end of the edit.
- **Vorbis** carries no pre-skip, and its last granule position ends the stream exactly, which decoders apply; both paddings are 0.

Every rendition's padding is read back from the file written, and the tests decode each rendition with an independent decoder: after dropping the padding, the frame count is the master's at the rendition's rate, within one frame.

To loop a rendition, map a master frame `f` to the decoded rendition's frame:

```text
renditionFrame = round(f × rendition.sampleRate / output.sampleRate) + paddingStartFrames
```

A decoder that applies the Ogg Opus pre-skip and end trim, or the MP4 edit list, itself, as browsers' Web Audio `decodeAudioData` does, returns the master's length at 48 kHz, so the target sets `loopStart = startFrame / output.sampleRate` and `loopEnd = endFrame / output.sampleRate` in seconds on the buffer source. A decoder that returns every decoded sample drops `paddingStartFrames` and `paddingEndFrames` first.

## The master

The master is the version the library keeps, a lossless PCM WAV. A loop's points are also in its RIFF `smpl` chunk (`dwStart` the start, `dwEnd` the loop length, as Godot reads it; see [decisions.md](decisions.md#a-loop-masters-smpl-end-is-the-loop-length-as-godot-reads-it-521)). Renditions are made from it at pick and name it by `masterSha256`; every rendition carries the AI mark: an Ogg in its comment header, with a C2PA sidecar, and an `.m4a` in an XMP `uuid` box, with an embedded C2PA manifest ([disclosure.md](disclosure.md#the-marks)); they are made again, with the same bytes, from the same master and recipe.

## AAC through FFmpeg

No WebAssembly or JavaScript AAC encoder has a licence this repository takes ([decisions.md](decisions.md#audio-hand-off-contract-and-web-renditions-opus-through-audioencode-opus-aac-through-a-pinned-tool-553)), so an `aac` rendition is made by FFmpeg, which the developer installs and names in the [developer settings](settings.md) as `audio.ffmpeg` (an absolute path). A profile that lists `aac` without it is refused at pick, naming the setting. Core runs it as the tool `audio:ffmpeg` the way a pack runs its tools ([extensions.md](extensions.md#tools)): in a scratch directory outside the project, with the key-free environment, only once the run is approved. The approval covers the executable's sha256 and the fixed argv, so it lapses when the binary changes; the master reaches FFmpeg on standard input, so the argv names no file of the asset and one approval holds for every sound. Its settings are fixed: FFmpeg's native `aac` encoder, profile LC, 128 kbps, bit-exact, without metadata, the master resampled to 48 kHz by libsamplerate first. The rendition records FFmpeg's version from the run's own banner, its licence (`GPL-2.0-or-later` for a build configured with `--enable-gpl`, else `LGPL-2.1-or-later`) and the executable's sha256. Assetgrove then marks the `.m4a` and signs it, as it does every hand-off file ([disclosure.md](disclosure.md#the-marks)).

## Decoding a sound you already have

`stage-source` takes a WAV, Ogg or M4A the developer already has for an `sfx`, `ambience` or `music` spec ([sheet-import.md](sheet-import.md#a-sound-you-already-have)). A WAV is decoded by core. An Ogg or M4A is decoded by the same FFmpeg as AAC renditions, `audio.ffmpeg`, run as the tool `audio:ffmpeg` with its own fixed argv (`-i file:in -vn -map_metadata -1 -fflags +bitexact -flags:a +bitexact -c:a pcm_f32le -f wav out.wav`): the file written into scratch as `in`, a 32-bit float WAV left in scratch. The input is a file, not standard input, because an M4A's `moov` box often follows its audio and FFmpeg must seek to it; `file:in` names no path the approval hashes, so the data stays out of the identity as standard input kept it. A decode that yields no samples exits 2 naming FFmpeg. It is a different command from the AAC encode, so it is approved separately, once for every sound. The candidate's `provenance.parameters` records `decodedBy` (FFmpeg's version from the run's banner) and the approved `tool` run. Without `audio.ffmpeg`, an Ogg or M4A exits 2 naming the setting; a WAV needs nothing.

## Engines

The Godot pack's `godot:audio` preset reads the same master and writes the same Godot files as before; see [handoff.md](handoff.md#godot).
