# Audio hand-off

`pick` of an `sfx`, `ambience`, `music` or `speech` candidate, and `library adopt` of a hand-edited WAV master, write the fields below into the hand-off's `output`. Profile templates read them (`{{output.loop}}`, `{{output.renditions}}`). The profile's renditions are written beside the master, and the Godot pack's `godot:audio` preset writes the Godot files from it ([handoff.md](handoff.md#godot)). The kinds' specs and checks are in [target-profile.md](target-profile.md#audio).

## Cast a voice

Set `routes.speech` in developer settings with your provider ID, model, `estimatedCostUsd` ceiling, provider terms and output grant. Use the [Make stock voices and prices](../packages/assetgrove-make/README.md) for that gateway. For example, use `openai/tts-1` on the Vercel AI Gateway with a $0.07 ceiling. The profile needs `audio.loudness`. Speech defaults to mono and uses integrated loudness, with optional `audio.loudness.speech` overrides.

Save this audition as `voices.json`.

```json
{
  "kind": "speech",
  "assetId": "guide",
  "transcript": "Look up.\nCan you see the moon?",
  "voices": [
    { "id": "echo", "settings": { "speed": 1.1 } },
    { "id": "nova", "settings": {} }
  ]
}
```

Run `assetgrove stage --spec voices.json --bible BIBLE.md --profile profile.json --dry-run` to see the total, including policy checks. Omit `--dry-run` to stage one WAV per voice in list order. Listen to the staged files. To select the second, run `assetgrove pick --run <runDir> --candidate c2 --target <project>`.

### Keep the pick

In the speech profile’s manifest template, include `"cast": "{{output.cast}}"` and `"transcript": "{{output.transcript}}"`. The cast carries the settings provider ID, gateway, model ID and voice with its resolved speed. Keep it with the character.

Stage a new asset ID and transcript with `"cast"` copied from the manifest in place of `"voices"`. A changed route is refused. In Make, pass `kind: "speech"`, the transcript as `prompt`, `voice: cast.voice` and `route: { gateway: cast.gateway, model: cast.modelId, maxCostUsd }`. No sample, cloning option or direction is accepted.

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
- `delivery.formats` lists what the target ships, each at most once: `wav`, the master itself (the default); `vorbis`, Ogg Vorbis at the master's rate; `opus`, Ogg Opus at 48 kHz; `aac`, AAC-LC in `.m4a` at 48 kHz, made by FFmpeg ([below](#aac-through-ffmpeg)). For the web, list `opus` first, then `aac` for browsers that cannot decode Ogg.
- `delivery.masterInSourceOnly` (default `false`) keeps the master in the library and hands off only the renditions, so `formats` may not list `wav`.

**Hand-off outputs**

| Field                                  | Value                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `output.path`, `output.sha256`         | the WAV master, as written into the library (marked, optionally signed)                                                                                                                                |
| `output.mediaType`                     | `audio/wav`                                                                                                                                                                                            |
| `output.sampleRate`, `output.channels` | the master's                                                                                                                                                                                           |
| `output.frames`, `output.durationS`    | the master's length in frames, and in seconds (`frames / sampleRate`)                                                                                                                                  |
| `output.loudness`                      | `{ measure, lufs, truePeak }`: `measure` is `integrated` (ambience, music) or `momentary-max` (sfx); `lufs`, or `null` when undefined (silence, or an sfx under the 400 ms window); `truePeak` in dBTP |
| `output.loop`                          | a loop only: `{ startFrame, endFrame }` in frames at the master's rate, `endFrame` exclusive; a music loop adds `bpm`, `bars` and `beatsPerBar`                                                        |
| `output.variantSet`                    | a member of a variant set only: `{ subject, members, target, tolerance, outside, unmeasured, file }`                                                                                                   |
| `output.masterInSourceOnly`            | `true` when the target ships only `output.renditions`                                                                                                                                                  |
| `output.renditions`                    | one entry per rendition, in the order of `delivery.formats`; `[]` when the target ships the master alone                                                                                               |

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
| `contentCredentials`                     | Signed Ogg renditions: the C2PA sidecar manifest, beside it as `<file name>.c2pa` (`theme.opus.c2pa`)                |

The hand-off's provenance lists the same entries under `renditions`, whether or not the manifest names `output.renditions`.

`output.variantSet`:

- `subject`: the set's subject.
- `members`: every member handed off so far, this one included, by asset id, each `{ assetId, lufs }` with its maximum momentary loudness. `lufs` is `null` under the 400 ms window or when the member is in `unmeasured`. A member is an `sfx` whose asset id is `<subject>-NN`.
- `target`, `tolerance`: the `sfx` kind's loudness the members are gained to.
- `outside`: the members whose loudness is outside `target ± tolerance`. `pick` warns; it refuses nothing.
- `unmeasured`: the members whose WAV could not be decoded, such as a Git LFS pointer. `pick` warns, with the reason.
- `file`: `{ path, sha256 }` of `<subject>.variant-set.json` beside the master, rewritten by each member's hand-off to describe the whole set. An earlier member's `members` list the set as of its pick.

`output.layerSet`: a picked music master (the root) and every picked master whose card records a stem edit of a member's current version (its on-disk hash).

- `root`: the root's asset id.
- `members`: the root, then the edits by asset id, each `{ assetId, path, frames }`, `path` target-relative; `frames` is `null`, and the id in `unmeasured`, for an undecodable WAV. Earlier `pick --batch` entries count; an earlier member lists the set as of its pick.

`pick` warns for an unmeasured member or frames unlike the root's; `library check` refuses the set (`layer_set_length`). The root's first pick, before its edits, has no `layerSet`.

## Padding and loop points

A lossy encoder adds samples a decoder must drop to play the sound gaplessly:

- **Opus** delays its output by a pre-skip, recorded in its `OpusHead`, and pads its last packet. The final page's granule position marks the end (RFC 7845). `paddingStartFrames` is the pre-skip; `paddingEndFrames` is the decoded samples past that end.
- **AAC** delays its output by the encoder's priming (1024 samples for FFmpeg's) and pads its last 1024-sample frame. The `.m4a`'s edit list records both: `media_time` is the priming, `segment_duration` the sound's length. `paddingStartFrames` is `media_time`; `paddingEndFrames` is the frames' decoded samples past the edit's end.
- **Vorbis** carries no pre-skip, and its last granule position ends the stream exactly, which decoders apply; both paddings are 0.

Padding is read back from the written file; without it, a rendition has the master's frame count at its rate, within one frame.

To loop a rendition, map a master frame `f` to the decoded rendition's frame:

```text
renditionFrame = round(f × rendition.sampleRate / output.sampleRate) + paddingStartFrames
```

A decoder that applies the Opus pre-skip and end trim or the MP4 edit list, as Web Audio's `decodeAudioData` does, returns the master's length: set `loopStart = startFrame / output.sampleRate` and `loopEnd = endFrame / output.sampleRate` on the buffer source. With one that returns every sample, drop the padding first.

## The master

The library keeps the master, a lossless PCM WAV. A loop's points are also in its RIFF `smpl` chunk: `dwStart` is the start and `dwEnd` the loop length, as Godot reads it ([decisions.md](decisions.md#a-loop-masters-smpl-end-is-the-loop-length-as-godot-reads-it)).

Renditions are made from the master at pick, naming it by `masterSha256`. The same master and recipe give the same bytes. Ogg carries the [AI mark](disclosure.md#the-marks) in its comment header and `.m4a` in an XMP `uuid` box. With `contentCredentials` configured, Ogg gets a C2PA sidecar and `.m4a` an embedded manifest.

## AAC through FFmpeg

An `aac` rendition is made by the developer's FFmpeg, named by absolute path as `audio.ffmpeg` in the [developer settings](settings.md), else the `ffmpeg` on PATH. No AAC encoder in JavaScript or WebAssembly has a licence this repository takes ([decisions.md](decisions.md#audio-hand-off-contract-and-web-renditions-opus-through-audioencode-opus-aac-through-a-pinned-tool)).

- Core runs it as the tool `audio:ffmpeg` ([extensions.md](extensions.md#tools)) once approved, in scratch outside the project, with the key-free environment.
- The approval covers the executable's sha256 and the fixed argv, and lapses when the binary changes.
- The master goes in on standard input, so one approval holds for every sound. Fixed settings: the native `aac` encoder, profile LC, 128 kbps, bit-exact, no metadata. A master at another rate is first resampled to 48 kHz with libsamplerate.
- The rendition records FFmpeg's version from its banner, the executable's sha256 and its licence: `GPL-2.0-or-later` for a build with `--enable-gpl`, else `LGPL-2.1-or-later`.

## Decoding a sound you already have

`stage-source` takes your own WAV, Ogg or M4A for an `sfx`, `ambience` or `music` spec ([sheet-import.md](sheet-import.md#a-sound-you-already-have)). Core decodes a WAV. An Ogg or M4A needs FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH):

- It runs as the tool `audio:ffmpeg` with its own fixed argv: `-i file:in -vn -map_metadata -1 -fflags +bitexact -flags:a +bitexact -c:a pcm_f32le -f wav out.wav`.
- The file is copied into scratch as `in`, since FFmpeg must seek when an M4A's `moov` box follows its audio. The argv names no asset path, so one approval, separate from the AAC encode's, holds for every sound.
- The candidate's `provenance.parameters` records `decodedBy` (FFmpeg's version) and the approved `tool` run.

## Edits and references

A music spec may carry one `edit` of a picked Lyria master, or a `reference`, not both. `edit` is `{ parent, op, ... }`: `extend`/`intro` with `seconds`; `regenerate` with `from`, `to` (`M:SS`); `remove-stem`/`add-stem`/`swap-stem` with `stem` (`with` for a swap). The parent has a card matching its hash; a `regenerate` window ends within it. `audio:duration` judges an edit against the length it makes (`fields.audio.targetDurationS`). A stem edit is fitted to its parent's frames. The card records the parent's hash and the edit. A `reference` needs `referenceInstrumental: true` (Lyria takes no vocals). The parent or reference is sent as library audio; its bytes are in the plan's digest, a `request-change` round's too. `edit-track` stages such a spec from a picked master and one edit flag, given once. A resumed run never pays twice for an edit's journaled call.
