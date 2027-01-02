# Planning and running paid work

## Every paid command has a free plan step; its request digest names the run

Confirmation, the run journal, estimates and the gate need a request's work and cost before anything is spent. So every paid command has a plan step (`CommandSpec.plan`) that spends nothing, adds no ledger entry and writes nothing. Its only provider calls are free account readings (`checkAccounts`: an ElevenLabs tier); one refuses a route the account lacks, exit 2 `route_unavailable`.

- It returns a WorkPlan (`src/runs/plan.ts`): the jobs covering every call the request can make, `forecastUsd`, the cap, `paid`, each input file's sha256, every other option with schema defaults, the digest and the run directory. Stage records the resolved candidate count per model so omitting the count hashes like giving it explicitly, including one per auditioned voice or one for a saved cast or conversation.
- It runs the prompt policy's blocklist on the request's prompt text. A request with prompt text plans one `prompt-policy` job, so the forecast counts the model check.
- Dry-run plan totals, call counts and cap lines use the whole WorkPlan so they agree with refusal. Command estimates cover only their own steps. Policy belongs to the request, even when it spans multiple models. Ledger limits are separate from the run cap.
- The digest is the sha256 of the canonical JSON of `{command, round, inputs, options, jobs, forecastUsd, capUsd, policyTextSha256}`. `canonicalJson` is hand-written: it must be byte-for-byte deterministic, and for plain JSON, sorted keys and ECMAScript number form are what RFC 8785 prescribes.
- The run directory is `<runs>/r-<first 16 hex>/` (`--runs`, default `.assetgrove/runs`; `apply`'s is `--out`), and its `request.json` holds the WorkPlan. The same request run again uses the same directory.
- `--dry-run` and `estimate {command, args}` return the WorkPlan.

The digest covers input files' bytes, including files a material profile's commands name, but not the settings: a changed grant is the same request. A new `--round` runs it again.

For requested gaits, character staging and 3D view changes hash each reference frame under its filename. Names determine comparison order, so renaming a frame also starts a new run. Look-dev skips these inputs because it renders no gait comparison.

For a 3D view change with a declared rig, `request-change` hashes the template and shipped gaits with `rigReads`, as `stage` and `look-dev` do. It resolves the template from the source run’s profile directory so a local skeleton edit invalidates the finished run even though no provider receives the file.

## 2D plans check the subject and perspective before confirmation

Plans that need 2D bible inputs select the same subject references and perspective sample as generation. A missing picture refuses the plan before anyone confirms a spend. A person can confirm a new subject, add a positive anchor for it and select that anchor as the perspective sample, so one picture can provide both identity and camera angle.

## Paid runs resume from their journal and never pay twice

A dropped connection or a killed process must not lose paid work or pay for it again. Every paid run goes through the executor (`src/runs/execute.ts`) in the receiving process.

**Still changes.** Resolve a palette rule before spending, using the profile palette first and the bible otherwise. Check the edit against that same palette so a different bible cannot reject a valid edit. Fit resized framed edits as usual. For other palette edits, composite at the original size and apply the style before QA. Keep the original pixels outside the requested region even when the provider lacks masks, so colour mapping cannot repaint unrelated work.

**Missing pictures.** When an image answer is empty and the finish reason permits another try, Caller repeats that request once. Each attempt reserves and settles separately so both costs count against the run and ledger limits. The journal keeps the empty attempt alongside a successful retry for provenance. Only the success counts as answered spend because the ledger already covers the empty attempt. Optional failures retain the empty-picture reason so resuming cannot trigger a writing correction. A policy refusal gets no retry. A missing picture rejects only its candidate so completed siblings still reach QA and review.

**Empty rounds.** `stage`, `apply` and `request-change` succeed if any candidate can be picked. Otherwise report the first spend stop, an all-candidate crash, a missing answer, failure to generate every candidate, or completed QA rejection, in that order. Show the rejected candidates and name the filtering checks so a person can change the request instead of repeating it unchanged. Keep shared bible prose in `sharedText` so agents can distinguish it from ordinary result text, including in rejected candidates’ prompts. Preserve the original provenance on disk.

**Candidate crashes.** When every candidate crashes locally, report the processing step with `candidate_error` (exit 1). Use completed calls to name saved pictures or audio. Explain journal reuse only on failure because a partial success normally returns its cached result. A partial success with missing checks resumes instead and retains any human pick across checkpoints. A restaged scene piece keeps a pick only if the same candidate ID still has the picked SHA-256 hash. A repair can change the drawing or its scale. Each replacement reads its own pick because a model comparison shares one journal across several child runs. Keep redacted stacks in separate run files so a report can identify the line without exposing frames in command results. Provider failures and refusals keep their own classification. A failed picture check records a missing answer so the run can reuse the paid picture and retry the check.

**Reuse and resume.** Exit 0 replays with `reused: true`, without calls or ledger entries. Sheet imports recheck legacy frame failures against transparency, correcting stale matte results in place to preserve grouping edits. Missing import directories and other exits trigger resume, restoring outputs using journalled calls. Changing `--round` changes the digest and starts a new run.

**The journal** is `calls/<callKey>.json`, with result bytes as `calls/<sha256>.bin`. The callKey hashes the call's operation, provider, model, prompt, reference hashes, seed and candidate index, plus a count of identical earlier calls. Model-input images are hashed as sent (`encodeModelPng`). A hit reserves nothing and returns the stored result. An answer is written before it is returned; a failed call is not journaled.

**The paying project.** The work plan supplies the same profile to the dry run, reconciliation caps and prompt check so the full forecast must fit before the first paid call. A profile used only to locate cards does not pay. Staged runs reread the project limit. Sheet imports save the profile’s real path alongside the snapshot so later animation checks charge the same target.

**The ledger.** Reservations name `provider`, `runId` and `callKey`, and a settlement records the provider's own `requestId`. A reservation a killed call left unsettled keeps its estimate: the provider may have billed it. A retry makes its own reservation, checked against the limits now.

**Progress.** Over MCP, a tool call with a `progressToken` gets `notifications/progress` at the start, per answered call and per job left at the end. If the client drops, the run goes on.

## Returning to a run

`status` uses the same verified previews as the run result so a new session can show the candidates. It reports a pick's recorded destination even when that folder differs from the project. After exit 5, `next` is `change-spec` because replaying the journal repeats the failed candidates. A changed spec or new round starts fresh.

An agent may initiate a pick. Only a person answers the prompt. For a terminal request, `confirmCommand` names the running Node executable and this package’s CLI by full path, quoted for the shell. On Windows it runs in both PowerShell and Command Prompt. A development dependency works outside package scripts without trusting an executable from the working directory.

## A paid run holds its lock by exclusive create

The executor (`src/runs/execute.ts`) writes `request.json` and takes `lock` (`src/runs/lock.ts`) by exclusive create. It holds the pid, plus the boot ID and start time on Linux (the start time elsewhere). So a reused pid is told apart.

- A live holder's lock exits 2 `run_in_progress`, naming the lock file. A dead holder's lock is taken over by the one claimant that creates `lock.takeover`.
- `state.json` records the run's status, pid, times, exit code and attempts.

## Queued jobs are journaled before they are answered

A process dying mid-job does not lose the job, because it is journaled before it is answered.

- A provider may serve a kind of call as a job (`GenerationProvider.jobs`, `src/gateway/provider.ts`): `submit`, `status`, `result`, optionally `cancel` and `find(key)`, and `dedupesByKey`.
- The `Caller` reserves, journals the intent (`calls/<callKey>.job.json`), submits, journals the handle, and polls every 1 to 3 s until a 15-minute deadline.
- A resumed run adopts a journaled job's open reservation and collects it without a new cap check. A run under a spend hold may still collect its jobs.
- An intent with no handle is resubmitted with the same key where the adapter dedupes, or looked up with `find`. Otherwise the run stops for a person, naming the call, key and job record.
- Neither Ctrl-C nor the deadline cancels a job; repeating the request collects it. These stops are a `JobStoppedError` (exit 4 `provider_error`).
- A failed job settles at its looked-up cost (Tripo: credits × `usdPerCredit`), else keeps its reservation, and is retried with the next attempt's key, up to three attempts. A rate-limited submit (429) waits its `Retry-After` and resubmits, up to 5 minutes; refused still, it settles at $0.

One window remains: a crash after a provider accepted a job and before its handle is journaled, on a provider with neither `dedupesByKey` nor `find`. The resumed run then stops for a person instead of paying twice. Tripo is such a provider.

## A saved plan holds no money, route or grant; apply re-resolves them

A saved plan is a file a person can edit, so it must not steer spend or what the output may become.

- A plan (`assetgrove-plan/1`) holds the operations `apply` runs, the compiled prompts and the brief decisions (`choices`). It also holds each input file's path and sha256, the plan command's `requestDigest`, `resolutionSha256` and an integrity `digest`. It holds no cap, route, estimate or grant.
- `resolutionSha256` covers each operation's resolved provider, model, estimate, seed support, output grant and provider terms, and the run cap.
- `apply` re-reads every input (a changed one exits 2) and re-resolves routes, estimates, grants and the cap from the settings. It exits 2 `plan_changed` when the operations or resolution differ, or when the plan carries a field outside its format.
- The run-options file (`--run-options`) holds `candidates`, `seed`, `strictness`, `exploration` and `capUsd` only. `capUsd` may lower `caps.runUsd`, never raise it.
