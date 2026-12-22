# GitHub approval

Read this in a ChatGPT Codex cloud task, where no form or terminal can ask the person. When the developer settings set `githubApproval`, they confirm on the pull request instead: a spend, a pick, an approval, a settings change or a gated command. Name the candidate in a pick, since a comment can't choose one. Only the developer sets `githubApproval`, outside the repository; `settings change` cannot write it, and `settings show` shows it. See [docs/github-approval.md](https://github.com/clockgrove/assetgrove/blob/main/docs/github-approval.md).

## Set it up once

Before the first confirmation, ask the developer to set up the Codex environment once: its setup script writes the developer settings with `githubApproval`, the variable `ASSETGROVE_GITHUB_TOKEN` holds a token that can only read this repository, and agent internet reaches `api.github.com`.

## Each confirmation

1. The command exits 8 `github_approval_pending`. Commit the file `error.confirmation.github.file` names to the pull request.
2. Ask the person to update the pull request and comment `error.confirmation.github.approve` on it from their own account.
3. Run the command again. `error.confirmation.github.ignored` says why a comment did not count. Each comment approves one run: another run needs a new one.

Never comment yourself: the approval is theirs, and a comment made through an app never counts. A push after their comment needs a new one. Exit 2 `github_approval_refused` means the token is unset, can write or could not be tested (try again later), or another GitHub credential is visible; tell the developer which, from `error.message`.
