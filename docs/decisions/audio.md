# Audio formats and delivery

## WAV is read and written by `wavefile`, plus a short scan for `C2PA` chunks

The WAV master carries the AI mark as XMP in a `_PMX` chunk. `wavefile` 11.0.0 (MIT, no dependencies, no native code) reads and writes the WAV and that chunk.

wavefile drops chunks it does not know, notably a vendor's `C2PA` chunk, and no maintained library keeps unknown WAV chunks. So `src/metadata.ts` scans the input's top-level chunks, appends each `C2PA` chunk after wavefile's write and fixes the RIFF size. The same scan tells the credentials path a source WAV carries a vendor manifest, which becomes a `componentOf` ingredient when signing.

## Sound effects meet the silence limit at the delivered level

Trim the take before fading and setting gain so padding stays out of the loudness measurement. Attenuation can put a quiet decay below the silence floor. If either end of the decoded WAV exceeds the profile limit, record a trim with up to 10 ms of margin within that limit. Trimming can shift the 400 ms loudness windows. If the new level misses tolerance, repeat gain with the same peak ceiling and check the decoded edges again. Each trim shortens the effect. Measure loudness and true peak on the delivered WAV.

## Audio is measured by the `@audio/loudness` family and resampled by libsamplerate

A loudness-only audit measures audio locally. It keeps the project bible in the request digest and includes its text in prompt checks only when the audit also schedules style or identity work.

The audio operations ([transform.md](../transform.md#audio)) use libraries for every format and measurement, all MIT, pure JavaScript or WebAssembly, with no install script.

- **WAV:** `wavefile`. Its float-to-integer conversion truncates, so `src/audio/engine.ts` scales integers by a power of two itself, rounding to the nearest step, which keeps the sample hash exact.
- **Loudness:** `@audio/loudness-lufs` 1.2.0 for integrated loudness and `@audio/loudness-truepeak` 1.1.7 for true peak. No package exposes maximum momentary loudness, which is BS.1770 block loudness without gating. `src/audio/loudness.ts` runs `@audio/weighting-k` 1.3.1 in 100 ms steps and takes the loudest 400 ms window.
- All three are trusted because `test/release/audio-loudness.test.ts` passes the EBU Tech 3341 vectors (cases 1-6, 12 and 15-23) within tolerance, generated in the test (the EBU's files are not ours to publish).
- **Resampling:** `@alexanderolsen/libsamplerate-js` 2.1.2, libsamplerate (BSD-2-Clause) compiled to WebAssembly.

## Ogg Vorbis renditions: libvorbis through `@audio/encode-ogg`, the mark in Vorbis comments, a C2PA sidecar

- **Encoder: `@audio/encode-ogg`** 1.3.2 (MIT). Its WebAssembly is libvorbis and libogg (BSD-3-Clause), recorded as `OGG_ENCODER_LICENSE` and on each Ogg's `encodedBy`. It carries no LGPL code; `wasm-media-encoders` also ships an LGPL MP3 build. libvorbis picks a random stream serial. So `src/audio/ogg.ts` sets it from the sample hash and recomputes the page CRCs, keeping renditions deterministic.
- **Vorbis comments are hand-written.** `@audio/encode-ogg/meta` writes only a fixed tag set and drops other fields, `music-metadata` only reads, and `node-taglib-sharp` is LGPL. So `src/audio/vorbis-comments.ts` replaces the comment packet (keeping the vendor string and other fields), re-laces the headers and re-CRCs the audio pages (RFC 3533, Vorbis I). The tests decode every Ogg with `@wasm-audio-decoders/ogg-vorbis` 0.1.20.
- **C2PA sidecar.** c2pa-rs has no Ogg handler, so configured signing produces a sidecar signed with `no_embed`. It binds the Ogg through Assetgrove's signed assertion `org.clockgrove.assetgrove.input`, whose sha256 must equal the Ogg's (`readSidecarCredentials`).
- Core never decodes an Ogg it writes: checks judge the master.

## Audio hand-off contract and web renditions: Opus through `@audio/encode-opus`, AAC through a pinned tool

- **Opus: `@audio/encode-opus`** 1.3.3 (MIT; libopus, BSD-3-Clause). A master is resampled to 48 kHz by libsamplerate first. `src/audio/opus.ts` sets the stream serial from the sample hash, and reads pre-skip and end padding back from the bytes (RFC 7845). Decoders that depend on the LGPL `codec-parser` are not taken.
- **OpusTags.** `src/audio/vorbis-comments.ts` also rewrites the `OpusTags` packet, so Opus carries the AI mark.
- **AAC has no JavaScript encoder this package can take.** The FDK AAC WebAssembly build grants no patent licence, FFmpeg's encoder in WebAssembly is LGPL, and `@ffmpeg/core` is GPL.
- **So AAC-LC is FFmpeg's native encoder as the core tool `audio:ffmpeg`.** Core runs the executable `audio.ffmpeg` names (unset: `ffmpeg` on PATH) through the tool runner (`src/extension/tools.ts`), tying the approval to its sha256. Assetgrove ships and downloads no binary, and never uses `libfdk_aac`.
- The master reaches FFmpeg on stdin, so one approval holds for every sound. `-fflags +bitexact`, `-map_metadata -1` and `-movie_timescale 48000` make the bytes repeatable.
- **AAC padding** is read with `mp4box` 2.6.0 from the edit list.
- **AAC mark.** The XMP packet goes in a top-level `uuid` box appended after the audio. An earlier packet becomes a `free` box of the same size, so chunk offsets hold. When signing is enabled, `@contentauth/c2pa-wasm` embeds the C2PA manifest.
- The FFmpeg tests skip without `ffmpeg` on PATH.
- **Rendition sidecars** are `<file name>.c2pa` (`theme.ogg.c2pa`): two renditions never share one.

## A sound without an animation family is filed under its asset id

Sprite layouts name `{{spec.animationFamily}}`, which a sound has no use for. For the three audio kinds, `layoutFor` puts `spec.assetId` in its place in `media`, `manifest` and `provenance` when the spec sets none. The checks before a paid call and the hand-off read the same layout, so neither accepts a path the other refuses.

- **Why not a layout per audio kind in the starter profile.** Its folders were fixed, so moving `library.root` or `layout.media` made every command refuse.
- **Scope.** Only audio, and only the layout. A still without an animation family is still refused, and manifest templates are not changed.

## An audio variant set is one file beside the master

Each variant member's pick rewrites `<subject>.variant-set.json` beside the master, listing every member so far, and each member's `output.variantSet.file` names it.

## Local voice groups

A voice group uses picked speech or SFX masters through `stage-source`. The shared record lookup follows the pick because a target can store provenance outside the library. Review hashes and provenance bind the takes to the mix. A local mark on any take restricts the whole mix. Provider records are inherited for the normal grant checks and AI mark. An unchecked external grant stays flagged even alongside provider calls. Group handoff requires the manifest preset so every mix names its takes. The mix itself spends nothing. A group uses one supplier agreement so the handoff can carry its terms.

SoundTouchJS core (MPL-2.0) shifts pitch offline, compensating for the playback rate of each whole take. Shuffled unequal frame gaps spread starts within a tenth of the longest take so a small pace change fits each complete copy. The SFX seed makes playback repeatable. SFX mastering fades and measures the mix without trimming it. The normal silence check still applies. At most 64 voices and 64 million voice frames bound local work.

## Groups of separate events

Only explicitly selected SFX can be sliced. Picked groups inherit speech restrictions from their takes to preserve word order. Cut at valleys in smoothed short-term power relative to both neighbouring peaks so grit and unequal levels leave steps whole. Fade 5 ms at each edge and match RMS before gain changes. Each walker draws a nominal pace in range. Variation spreads intervals around it with occasional pauses to avoid a beat. Dense groups can advance pending steps and adjust following intervals to cover shared pauses. Sparse groups keep their rests. A final step can move within its timing limits to cover the ending. Each member skips its previous event and varies playback rate and level until the requested SFX duration. Linear interpolation changes pitch and duration together to preserve short attacks. A 50 ms minimum nominal interval bounds scheduling and overlapping playback counts against the voice frame limit.

## Local audio scenes

The CLI and runtime share one stereo mixer. Times resolve in resampled frames so dependencies meet exactly. Equal-power pan and inverse distance set relative levels. Stereo pan moves the opposite channel across so hard pans retain both inputs. Speech intervals control one bed envelope so overlapping lines never double attenuation. Only supplied labels enter the transcript. The gain operation refuses an unsafe target because limiting would change the mix.

Share reflections and tremolo across channels for mono playback. Distinct pulse rates distinguish steady tones where reflections only shift phase. Front and omission preserve existing audio. Match integrated loudness after stereo summation and before distance attenuation, using ungated K-weighted power for unmeasurable clips. Shorten delays for impacts and stop reflections at part boundaries to preserve timing.

Scenes use composite AI disclosure, part hashes and caller-supplied provenance. WAV, Ogg and MP4 reuse the metadata writer. MP3 uses the encoder's ID3 comment with the same DigitalSourceType URI. The external dependency `@audio/encode-mp3` bundles LAME WebAssembly (LGPL-2.0-or-later), keeping FFmpeg optional. `@audio/decode-opus` and `@audio/decode-vorbis` decode Ogg inputs in memory. Lossy outputs must pass the profile again after decoding because codecs change levels. The CLI records approved AAC steps including verification. Its shared provenance maps each output path in `binding` to the marked media digest and the common record digest. The runtime takes its FFmpeg path only from the host program and pipes fragmented MP4 to avoid scratch files.

## Sounds you already have: Ogg and M4A are decoded by the approved FFmpeg

`stage-source` takes a sound as a WAV, Ogg or M4A. Core decodes WAV (`wavefile`).

- The JavaScript Vorbis decoders depend on the LGPL `codec-parser`, and the AAC decoders are GPL.
- So Ogg and M4A are decoded by the developer's FFmpeg (`audio.ffmpeg`, unset: `ffmpeg` on PATH) through the tool runner with a fixed argv (`src/audio/ffmpeg-decode.ts`). The file sits in scratch as `file:in`, seekable, outside the hashed paths: one approval holds for every sound. FFmpeg writes a 32-bit float WAV that core reads.
- The decoded sound then goes through the kind's default recipe and exact checks (`masterOf`, `src/audio/kinds.ts`), as a generated master does.

## Lyria's MP3: decoded by mpg123-decoder, its stream read by eventsource-parser

Lyria 4 answers only as a streamed chat completion, and only with an MP3 (a `wav` request is ignored). The MP3 is kept as received; its samples make the kind's master at the profile's rate.

- **Decoder: `mpg123-decoder`** 1.0.3, pinned exactly: mpg123 compiled to WebAssembly by the maintainer of `@wasm-audio-decoders`, with no install script or native binary. Its wrapper is MIT; mpg123 is LGPL-2.1. As with `libheif-js`, core's build bundles no dependency, so it stays a separate, replaceable package, imported only when an MP3 is decoded.
- **Format from the frames.** mpg123 gives two channels at the last frame's rate, and `music-metadata` reads only the first frame, so every frame header is read here; frames that disagree are refused. mpg123's console errors go into that refusal. Samples are copied to the engine's 64-bit planes: about 0.5 GB at peak for 307 s of stereo.
- **Not taken:** `@audio/decode-mp3` wraps the same decoder; `minimp3-wasm` (Apache-2.0) has a fixed browser loader; `@modplayjs/stream-audio` is a tracker player's port; `minimp3` is a native binding; FFmpeg would make every Lyria call need an approved `audio.ffmpeg`.
- **Stream: `eventsource-parser`** 3.1.1 (MIT, no dependencies), already under the AI SDK, parses the server-sent events. The chat request itself is written here (`src/gateway/openrouter.ts`): `@ai-sdk/openai-compatible` reads no `delta.audio`.

## Check the requested length before spend

Planning counts loop overlap and the overhang margin. Both planning and direct calls check the route's output range before reserving, so an impossible request costs no policy or generation call. Adapters check the same ranges for callers outside core. A duration limit alone says nothing about accepted kinds, seeds, input audio or trimming, so routes can declare it independently of `audioModel`. Codex Sound also requires tenths of a second.

A music edit takes its length from the picked parent and the operation, even when the spec still carries `durationS`. Generation checks the resulting request against model bounds and records `targetDurationS`. Adoption keeps only this target from the original audio fields so the same tolerance applies to the new WAV without reusing old measurements or refusals. Plain tracks use `durationS` and loops require exact frames.

## Audio adapters: ElevenLabs through its SDK, Stability over REST

- **ElevenLabs** uses its official SDK, `@elevenlabs/elevenlabs-js` 2.81.0, with core's guarded `fetch` and retries off: it never repeats a paid call.
- **The SDK is an optional peer dependency.** It is about 30,000 files, 83% of a cold install's files. As a dependency it made a cold `npx` start of `assetgrove mcp` take 27 s on a WSL2 box (6 s without), against Claude Code's 30 s MCP startup limit. Only the direct `elevenlabs` adapter uses it. Without it, a call exits 2 `not_ready` and `doctor` reports the install line, both before any request.
- **Stability** publishes no JavaScript SDK for its REST API; its Python SDK targets the retired gRPC API. So `src/gateway/stability.ts` speaks the documented REST API over the guarded `fetch`. Stable Audio 2.5 is one multipart POST; 3.0 a POST returning a job id, then a GET of `/v2beta/results/{id}`.

## A loop master's `smpl` end is the loop length, as Godot reads it

The ambience and music-loop kinds write one forward loop into the master's RIFF `smpl` chunk (`encodeWav`'s `loop` option, `src/audio/engine.ts`). `dwStart` is 0 and `dwEnd` is the loop length in frames. `readWavLoop`, `wavLoop` and `godot:audio`'s check read it back as written.

- Godot's WAV importer (loop mode Detect From WAV) takes `dwEnd` as `loop_end`, and its playback treats it as exclusive. So with the length, Godot loops every frame. The pack's CI asserts `loop_end` is the frame count on the pinned Godot.
- The RIFF convention reads `dwEnd` as the last frame, inclusive; so written, Godot would drop each cycle's last frame: a click, and drift against the tempo. A reader following the convention sees an end one frame past the data, and must stop at the data's end.
- Changing it means rewriting `dwEnd` in every loop master and `godot:audio`'s check together.
