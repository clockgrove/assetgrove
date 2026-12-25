# Codex Sound

## Codex Sound uses one journaled take per audio candidate or speech turn

Sound is available through the installed CLI. The OpenAI API has no Sound endpoint. The Codex TypeScript SDK wraps the CLI but does not expose login status together with generation. Using the installed CLI keeps these checks on the same installation. The installed plugin is read from the Codex plugin folder, because `codex plugin list` also asks OpenAI for every remote plugin and can hang. Node runs the CLI directly and Zod checks the JSON events and resource metadata. Only the matching Sound result supplies a WAV. The child runs read-only in an empty directory with fixed instructions and JSON data. It ignores user configuration and rules. Each invocation enables only its required tool on the installed Sound connector.

A turn that ends without calling the tool made nothing, so it is asked again, up to three times. An intent precedes submission. A private receipt under stateDir holds the signed WAV link until the call journal holds the bytes. An unreadable job record or an uncertain submission without a receipt stops recovery because the CLI cannot deduplicate. Core records plan coverage with a null dollar cost. Only dollar charges count toward dollar budgets.

## Codex Sound direction and timing

Only Sound takes `audioGuidance` (0 to 5). Key and record it when supplied and send it as `sampling.audio_guidance`. Omission leaves the plugin default intact. Save guidance with the auditioned cast to keep each speaker’s performance consistent.

Timed sections share prompt checks and call keys. Overlapping ones are refused at plan, because Sound fails on them only after the request, with an unknown outcome. To send the exact loop duration, Sound mastering reflects at most one loop of samples. Other routes keep their forward overhang.

## Codex Sound speech

A voice is its Sound ID, sent as given. The catalogue lists IDs and descriptions but no names, so there is nothing to look up. Only `extend_audio` is enabled for synthesis. Each turn sends one voice with exact timed text and separate caption directions. For lines under 15 seconds, schedule copies across 30 seconds and keep the requested duration through any quiet tail, extending into the first gap for late speech. Cut only in silence. Limit planned and mastered speech to 30 seconds so recognition can check the result. Record the actual synthesis seed on the master. The private receipt carries the ID and trim window so collection needs no new lookup or take. Mix turns in order before speech mastering to apply loudness once.
