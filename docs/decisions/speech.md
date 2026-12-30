# Speech and casting

## Stock speech in Make

A speech request binds a stock voice ID to a gateway and model. Keep delivery separate from the transcript. Only Gemini Flash TTS takes instructions and non-English language tags. Check the model as well as the voice ID so a retired cast gets the current choices before any spend. Refuse unsupported delivery before dispatch and exclude samples, cloning and provider overrides. Use the AI SDK Gateway speech model directly to avoid global warning logs. Aura uses short names and speed on Vercel. Decode its MP3 with the existing mpg123 decoder for the WAV master. Resolve the adapter before matching the model because OpenRouter uses the same model ID with full voice names. OpenRouter and Cloudflare use the guarded requests described below. Reserve the declared ceiling for token-priced Gemini because audio length varies. Character-priced models use the catalog price times UTF-8 bytes. Rebuilding the WAV from decoded samples removes provider metadata before applying the AI source mark.

## Checking spoken words

[Speech checking](../speech-check.md) is an explicit operation on a WAV master. GroveConvert’s local Parakeet v3 is the default because it accepted no altered scripts in 24 synthetic clips and costs nothing. Load GroveConvert and sherpa-onnx-node as optional peers only for local recognition so other callers need neither the native runtime nor the 673 MB model.

Send the script as escaped data alongside fresh 16 kHz audio in one Gemini 3.8 Flash call. Transcribing first and judging by sound reduced false refusals on invented names in the measured sets. Pin the model because cheaper listeners accepted changed words. Require a complete verdict and a reason for a mismatch. Make and the settings route reserve for the fixed instruction, encoded script bytes, rounded-up audio duration and full output including thinking.

The local comparator uses `to-words` (MIT) and `cmu-pronouncing-dictionary` (ISC) before unit-cost word alignment. Equal pronunciation costs zero and a substitution costs one so a changed word stays paired. Missing or unclear recognition cannot pass. No check approves a line.

## Make’s speech check uses guarded fetch

The official Vercel AI Gateway SDK reads deployment variables and can attach an OIDC token even with a supplied key. Filtering its headers would still read the environment. No independent client for the same v4 language-model endpoint with explicit credentials was available in our dependencies. The Vercel adapter writes just this non-streaming JSON request and parses the reply with Zod. Make’s transport enforces cancellation, one submission and no redirects.

## Casting speech

Only the developer routes speech and declares its grant. A saved cast pins the provider, gateway and model so changing settings cannot silently recast a character. Stage preflights Make voices against its catalog and resolves Codex Sound voices at submission, then reserves once per turn. Voice, speed, language and delivery enter the call journal key. The exact transcript and delivery go through prompt policy and stays with the cast in provenance and hand-off fields. Speech uses integrated loudness and the audio master checks. After resampling, shorter lines get trailing silence to complete the 400 ms block needed for integrated gain. Keep audition languages on the cast so reuse can warn about untested languages.

## Conversation timing

Preflight the complete list and call one pinned voice at a time to preserve speaker identity. Make’s built-in transport requires one gateway per conversation to keep its key on one gateway. Stage joins the clips before mastering and maps validated clip marks onto the resampled intervals. Make returns the individual clips for consecutive playback. Prefer ordered provider marks matching the transcript and audio bounds. Stock routes supply no word marks. Align phrases locally at the audio silence floor to keep recordings private. Split on punctuation outside numbers or line breaks only when their count agrees with pauses of at least 120 ms, avoiding guessed word lengths.
