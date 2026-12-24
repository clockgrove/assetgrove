# Command approval and spend confirmation

## Command approvals are hashed relative to the Git top level; shims are refused

A shared file must never make Assetgrove run code a person did not approve. The gated commands are a target profile's `validator`, its style's `material-compression` and `material-preview` commands, a pack's tools (kind `tool`) and `--provider-script`.

**The hash.** `commandHash` (`src/approvals.ts`) is the sha256 of the canonical JSON `{kind, argv, cwd, files}`; a `tool` identity adds the tool's name. `argv` is the template before placeholders are filled. `cwd` is relative to its Git top level, so one repository checked out at two paths gives one hash. `files` maps each argv element naming a regular file under `cwd` to its sha256, so editing a named file changes the hash.

**Running.** Commands never run through a shell, and start with every key variable removed from the environment. On Windows a bare `argv[0]` is resolved through PATH and PATHEXT only, never the cwd, which no hash covers. A `.cmd` or `.bat` exits 2 `command_refused`: it runs through `cmd.exe`, whose argument parsing a profile could exploit.

## A gated command runs only with an approval of its hash

A gated command runs only when its hash is in `settings.commands.approved`, or an approval record allows it. That record is `<configDir>/approvals/<hex>.json`, and it must list the command's project in `roots`. The project is the real path of the Git top level.

- Otherwise a CLI on a TTY asks (method `tty`), and an MCP client with form elicitation gets a form (method `elicitation`). With no one to ask, the command exits 8 `confirmation_required`, and `assetgrove confirm <hex>` approves it.
- Headless settings honour only `commands.approved`.
- Approval is checked before anything is written or any model called. Provenance records each command step as `{kind, hash, method}`.

## An approved validator can ask once about the picked image

A validator may need a visual judgement to choose its exit status. Assetgrove supplies only the current image and makes one Boolean decision through the settings' `decisions` role under the generating run's remaining cap and the spend ledger. A paid call also needs spend confirmation under the developer's settings. This keeps keys out of the child and bounds spending per invocation. A refusal leaves the verdict to the validator.

The lower of the staged cap and today's run limit applies. Each paid confirmation belongs to one run directory and invocation. Under the run lock, `calls/validator.json` checkpoints prior spend and the call index. A retry can replay an interrupted answer from the journal. Unanswered reservations still count, and a finished invocation cannot lend its answer or confirmation to the next pick.

The exact argument `{{decide}}` opts the command into running before the library commit so its judgement can go into the version record. The command hash covers this choice. The [exchange](../handoff.md#validator-exchange) uses Node's child process streams and built-in JSON. The line prefix distinguishes an Assetgrove request from ordinary output. No external service or protocol library is needed. The write's provenance stores the answer and call under `validatorDecision`, separate from generation calls because the written media already carries their hash.

## One confirmation per request, checked where money is spent

Spend, pick and write each need one confirmation of the request's digest, from, in order:

1. Headless settings (`headless.operator`, method `headless`). A headless pick must name `--candidate`.
2. A record at `<configDir>/confirmations/<hex>.json`, named by the digest; a spend record pays for one run.
3. For one default-round `apply`, its plan's record, while every confirmed input hash matches and the forecast is at or under the confirmed one.
4. The developer's `delegation`, for a listed scope (method `delegated`).
5. Over MCP, a form if the client declares form elicitation (method `elicitation`).
6. The inline prompt if stdin and stderr are a TTY (method `tty`).
7. With `githubApproval` set, approval on GitHub (method `github`); a pick must name its candidate. Until an approval counts, exit 8 `github_approval_pending`.
8. Otherwise exit 8 `confirmation_required` (`error.confirmation`: `kind`, `id`, `summary`, `confirmCommand`), the request saved to `<stateDir>/pending/<id>.json`.

A decline exits 8 `confirmation_declined`, the request saved too. `assetgrove confirm <id>` (CLI only) completes a pending request (method `terminal`). Every record is plain JSON, copied into `run.json` and the pick's provenance, marked `selfReported: true`: reported, not proof.

**Checked where money is spent.** The run executor verifies the confirmation before the first reservation and on every resume, building the only clearance; `Caller` refuses a paid call without it (exit 8). A forecast of 0 on free providers needs none.

No plan field or argument approves spend: a plan carrying `approved` exits 2 `plan_changed`, and a grouping's `status: "confirmed"` grants nothing.

## One spend confirmation may cover a named list of runs

Without a list, a developer who agrees to several runs answers one form per run.

`spend batch` plans each listed run with its own plan step and asks one spend confirmation whose digest covers each run's command, arguments, request digest, forecast and cap, their order and the total. Accepting writes each run the spend record a single confirmation writes, naming the batch. Where money is spent is unchanged: a run finds, binds and consumes its digest's record.

- **Exact.** A request differing from the listed one (inputs, options, price, forecast up or down, cap) has another digest and no record: it asks on its own. Nothing open-ended can be listed.
- **No headroom.** The total is a sum, not a budget. Confirming reserves nothing; every cap and limit applies per run.
- **Independent runs only.** A run needing a pick or another run's result is listed once its request exists. A turnaround pick rewrites the bible, so listed runs start before any pick.
- **No expiry**, as for a single confirmation.
- **Never replaced.** A listed run already confirmed, started or finished refuses the list.
- **Once.** A list whose records are written asks again.
- **Standing answers.** Headless settings and a spend delegation confirm each run as it runs; a list records nothing ahead.

Not offered: a `batch` argument on every paid command; running the runs inside the batch call.

## Delegation answers by the agent's own call

Delegation answers a confirmation by the agent's own call, for the scopes in `delegation.scopes` (`pick`, `spend`, `command`; [settings.md](../settings.md#delegation)).

- The record has `delegatedBy`, `scope` and `client`; `tty` and `elicitation` are recorded only when a prompt or form answered.
- It never answers `approve`, `library adopt`, `card accept`, a write, a borderline prompt-policy clearance or `settings change`. `spend` leaves every cap in force.
- `command` approves a gated command's exact hash for one run, recorded under `<stateDir>/delegated/`. The risk: the agent can change a validator or script and it runs unseen.

## The MCP confirmation form

The MCP form uses the SDK's multi-round-trip flow: the tool returns `inputRequired` with a `requestState` sealed by `createRequestStateCodec`. On re-entry the command runs again from its free plan; another digest or other arguments exit 2 `plan_changed`.

- On connections of the older protocol version the server sends `elicitation/create` itself and waits at most `FORM_WAIT_MS` (`src/mcp.ts`), 5 minutes. On connections of the newer version `FORM_TTL_SECONDS` (24 hours) bounds the sealed state.
- With no answer in time, the call runs again with no form channel and exits 8 `confirmation_required`, `form: "unanswered"`. An unanswered form is never recorded.
- Five minutes lets a person read a contact sheet without a client that never shows the form stalling. The SDK's legacy shim would end a timed-out call with untyped error text, not exit 8.

## A confirmation form shows typed fields whole

The form is built from the request's typed fields: `question`, `facts`, `terms`, `points` and each preview's caption and file name. Builders fill them with words a person reads, omitting ids, hashes, paths and URIs unless needed for the choice, as with the file a replacement may lose. Text is only control-character-escaped, never cut or filtered: filtering free text deletes real words ("Labels: pose:idle, facing left" would lose "pose:idle").

- `formLines` shows whole lines only, in the order question, facts, terms, points, previews, within `FORM_MAX_LINES` (6) and `FORM_MAX_CHARS` (480) so it reads on a phone. The question is never cut.
- Lines that do not fit are neither folded nor truncated. The form's last line says how many more there are and that the tool's result lists them, and the result carries `formUnshown: string[]` with those lines.
- A form too big for the budget is still asked. `form: "unavailable"` means only a client without form elicitation; a form left unanswered past the wait is `form: "unanswered"`. The omitted lines are sealed when the form is sent, so every ending lists them.
- Choices use MCP's titled single-select schema (`oneOf` of `{ const, title }`), not `enumNames`. One formatter, `dollars`, writes every USD amount.

## A confirmation on GitHub counts only an approver's own comment

A Codex cloud task has no form and no terminal. With one GitHub account, the person and the connector share a login, so the approval must be one Codex can't give ([github-approval.md](../github-approval.md)).

- **A comment, not a review or reaction.** GitHub records `performed_via_github_app` on a comment, and a comment made through any GitHub App, as an agent's connector does, is ignored. So is an edited comment, or one that already approved an earlier run. A review or reaction shows no app, and a pull request's author can't approve it.
- **Not a deployment approval.** It needs a workflow and a protected environment, and with "Prevent self-review" on, the person who triggered it can't approve.
- **The reading token must fail to write.** Before it reads a decision, Assetgrove posts an empty comment with the token. A read-only Actions token gets 403; a token that can write gets 422 and writes nothing. Comparing the token's user with the approver can't work: with one account they are the same.
- **After the latest push.** GitHub's activity log times each push. An approval made before the branch's latest push doesn't count, so a request that ran and then got a push needs a new approval. Commit dates are the agent's, so not used.
- **Octokit.** `@octokit/core` with `@octokit/plugin-paginate-rest`, GitHub's own SDK, sent through the guarded `fetch` to `api.github.com` only. It adds about 6.7 MB, 5.2 MB of it types.
