# GitHub approval

A ChatGPT Codex cloud task has no MCP form and no terminal. With `githubApproval` set in the developer settings, the person confirms by commenting on the pull request from their own GitHub account. This covers a spend, a pick, an approval, a settings change and a gated command.

Claude's apps keep their forms; a terminal keeps its prompt. Only the developer sets `githubApproval`, outside the repository. `settings change` can't write it.

## Set it up once in Codex

1. Make a fine-grained personal access token for this one repository. Give it read access to Pull requests and Contents (Metadata comes with them), and nothing else.
2. In the Codex environment's settings:
   - Add the token as the environment variable `ASSETGROVE_GITHUB_TOKEN`. Use a variable, not a secret: Codex gives secrets only to the setup script.
   - Have the setup script write the developer settings. Add the `environment.allow` list that Assetgrove's refusal names for Codex's proxy ([Environment](settings.md#environment)):

     ```sh
     mkdir -p ~/.config/assetgrove
     echo '{"format":"assetgrove-settings/2","githubApproval":{"repository":"owner/game","approvers":["your-login"]}}' > ~/.config/assetgrove/settings.json
     ```

   - Turn agent internet access on, and allow `api.github.com` and each provider's host.
3. Give the environment no GitHub token that can write, and no other GitHub credential.

## The flow

1. A command that needs a person exits 8 `github_approval_pending`. It writes `.assetgrove/confirm/<digest>.md`: what the command does, its costs and the full digest.
2. The agent commits the file, and the person creates or updates the pull request.
3. In the GitHub app, the person comments `/assetgrove approve <digest>`. To decline, they comment `/assetgrove decline <digest>` or submit a review that requests changes.
4. The person asks Codex to run the command again. An approved request goes ahead and its file is removed. A declined one exits 8 `confirmation_declined` and spends nothing.

`error.confirmation.github` gives `file`, `pulls`, `approve`, `decline` and `reason`. Its `ignored` lists each comment that didn't count, with the reason.

## What counts

A comment approves only when all of these hold:

- The head of an open pull request carries the request file, byte for byte as Assetgrove writes it for this request.
- It names this digest. A changed plan has a new digest, so it needs a new comment.
- Its author is in `approvers` and is a `User` account.
- It came after the latest push to the pull request's branch, as GitHub's activity log times that push. A later push, such as a run's results, needs a new approval.
- No GitHub App made it (`performed_via_github_app` is null), and it was never edited.
- No earlier run used it: each approval pays for one run.

The latest decision that counts wins. The record's method is `github`, with `github: {approver, url, at}`. A settings change's `confirmedBy` entry names the approver and the comment's URL.

## The reading token

Before it reads a decision, Assetgrove posts an empty comment with the token. GitHub checks permission before the body, so nothing is written. A token that can comment gets 422 and is refused with exit 2 `github_approval_refused`. Only a 404, or a 403 saying "Resource not accessible by …", counts as read-only.

Exit 2 also comes when:

- the variable is unset;
- another variable holds a GitHub token;
- GitHub CLI's `hosts.yml`, a `.netrc`, or Git's credential files or configuration (user or checkout) holds a GitHub credential.

## What it does and doesn't protect against

With one GitHub account, the person and Codex act as the same login. Codex writes through its GitHub App, so GitHub marks those comments `performed_via_github_app`. The GitHub app and website add no such mark. Review approvals don't count: GitHub records no app on a review, and an author can't approve their own pull request.

It stops an agent approving through Codex's connector, the reading token or a GitHub credential Assetgrove can see. It doesn't stop:

- a write-capable credential Assetgrove can't see, such as a secret that Codex's proxy adds to requests to `api.github.com`;
- a workflow the agent pushes that comments with a repository or organization secret holding the person's token;
- an agent that changes Assetgrove, its settings or its records on the task's machine, which the agent controls. A record there is self-reported (`selfReported: true`), as with every method.
