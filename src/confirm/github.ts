/**
 * Confirmation on GitHub (docs/settings.md, "GitHub approval"), for a client with no form and no
 * terminal, such as a Codex cloud task, and only when the developer settings set `githubApproval`.
 *
 * The request is written to `.assetgrove/confirm/<digest>.md` in the project, which the agent's
 * client commits to a pull request. A person in `approvers` comments `/assetgrove approve <digest>`
 * on it. A later run of the same command reads that comment with `$ASSETGROVE_GITHUB_TOKEN` and
 * goes ahead only when the open pull request's head carries this exact request file and the
 * comment: names this digest; is by an approver's own account (`user.type` `User`); was made after
 * the latest push to the pull request's branch, as GitHub's activity log times it; was made by no
 * GitHub App (`performed_via_github_app` null), so not through an agent's connector acting as that
 * person; and was never edited. The reading token must be unable to comment: a write probe with an
 * empty body must be refused. Another GitHub credential visible to the process is refused too. The
 * latest decision wins; `/assetgrove decline <digest>` or a review requesting changes declines.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Octokit } from "@octokit/core";
import { paginateRest } from "@octokit/plugin-paginate-rest";
import { ConfirmationError, gitTopLevel } from "../approvals.ts";
import type { Confirmation } from "../approvals.ts";
import {
  GITHUB_TOKEN_ENV,
  GITHUB_TOKEN_PATTERN,
  ghConfigDir,
  githubToken,
  gitUserFiles,
  homeDir,
  otherGithubTokens,
} from "../env.ts";
import type { Env } from "../env.ts";
import { InputError } from "../errors.ts";
import { guardedFetch } from "../extension/http.ts";
import type { GithubApproval } from "../settings.ts";
import type { GithubApprovalFields } from "../types.ts";
import { removePending } from "./pending.ts";
import { requestLines } from "./prompt.ts";
import type { ConfirmRequest } from "./prompt.ts";

export type { GithubApprovalFields } from "../types.ts";

/** Where a request waiting for a GitHub approval is written, relative to the project. */
export const REQUEST_DIR = ".assetgrove/confirm";

const API_HOST = "api.github.com";
const DIGEST = /^[0-9a-f]{64}$/;
const COMMAND = /^\/assetgrove (approve|decline) ([0-9a-f]{64})$/;

/** What exit 8 says of a request waiting on GitHub, or declined there. */
export interface GithubWait {
  repository: string;
  /** The request file, relative to the project, which a pull request must carry. */
  file: string;
  /** The open pull requests that carry it. */
  pulls: string[];
  approvers: string[];
  /** The comment that approves, and the one that declines. */
  approve: string;
  decline: string;
  /** Why it is not approved yet. */
  reason: string;
  /** Each comment or review that names the request but does not count, and why. */
  ignored: Ignored[];
}

/** A comment or review that did not count, and why. */
export interface Ignored {
  url: string;
  reason: string;
}

/** Exit 2 `github_approval_refused`: the GitHub route cannot be used as configured. */
export class GithubApprovalRefusedError extends InputError {
  readonly code = "github_approval_refused";
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GithubApprovalRefusedError";
  }
}

/** Where the use of approval comment `url` for request `id` is recorded, under `stateDir`. */
export function usedPath(stateDir: string, url: string, id: string): string {
  const key = createHash("sha256").update(`${url} ${id}`).digest("hex");
  return join(stateDir, "github-approvals", `${key}.json`);
}

/** The comment that approves `id`. */
export const approveComment = (id: string): string => `/assetgrove approve ${id}`;

/** The comment that declines `id`. */
export const declineComment = (id: string): string => `/assetgrove decline ${id}`;

/** The request file of `id`, relative to the project with `/`. */
export function requestFile(id: string): string {
  if (!DIGEST.test(id)) throw new InputError(`"${id}" is not a request digest (64 hex)`);
  return `${REQUEST_DIR}/${id}.md`;
}

/**
 * The request file's text: what the person reads in the pull request. It is made only from the
 * request, so the same request always gives the same bytes and a changed one never does.
 */
export function requestFileText(request: ConfirmRequest): string {
  const [summary, ...items] = requestLines(request).join("\n").split("\n");
  return [
    "# Assetgrove confirmation",
    "",
    summary,
    "",
    ...items.slice(0, -1),
    `- digest: ${request.id}`,
    "",
    "To approve, comment on this pull request from your own GitHub account:",
    "",
    `\`${approveComment(request.id)}\``,
    "",
    "To decline:",
    "",
    `\`${declineComment(request.id)}\``,
    "",
  ].join("\n");
}

/** A pull request's issue comment, as GitHub's REST API returns it. */
export interface GithubComment {
  html_url: string;
  body?: string | null;
  user: { login: string; type: string } | null;
  created_at: string;
  updated_at: string;
  performed_via_github_app?: { slug?: string } | null;
}

/** A pull request review, as GitHub's REST API returns it. */
export interface GithubReview {
  html_url: string;
  state: string;
  user: { login: string; type: string } | null;
  submitted_at?: string | null;
}

/** A decision on a request: who made it, where and when; or none. */
export type Verdict =
  | { decision: "approved" | "declined"; by: string; url: string; at: string }
  | { decision: "none" };

/**
 * The decision the comments and reviews of one pull request make on request `id`, counting only
 * what was made after `postedAt`, the latest push to the pull request. An approval counts from an
 * approver's own account, made by no GitHub App, never edited and not `used` before. A decline
 * counts from an approver however it was made. The latest that counts wins.
 */
export function decide(
  id: string,
  approvers: readonly string[],
  postedAt: string,
  comments: readonly GithubComment[],
  reviews: readonly GithubReview[],
  used: (url: string) => boolean = () => false,
): { verdict: Verdict; ignored: Ignored[] } {
  const people = new Set(approvers.map((a) => a.toLowerCase()));
  const posted = Date.parse(postedAt);
  const ignored: Ignored[] = [];
  const decisions: Exclude<Verdict, { decision: "none" }>[] = [];
  const author = (user: GithubComment["user"], url: string): string | undefined => {
    if (user === null || user.type !== "User" || !people.has(user.login.toLowerCase())) {
      ignored.push({ url, reason: `${user?.login ?? "a deleted account"} is not an approver` });
      return undefined;
    }
    return user.login;
  };
  for (const comment of comments) {
    const named = (comment.body ?? "")
      .split(/\r?\n/)
      .map((line) => COMMAND.exec(line.trim()))
      .filter((match) => match !== null);
    const own = named.filter((match) => match[2] === id);
    const url = comment.html_url;
    if (own.length === 0) {
      const other = named[0]?.[2];
      if (other !== undefined)
        ignored.push({
          url,
          reason: `names ${other}, another request; a changed plan needs its own approval`,
        });
      continue;
    }
    const login = author(comment.user, url);
    if (login === undefined) continue;
    if (!(Date.parse(comment.created_at) > posted)) {
      ignored.push({
        url,
        reason: `made before the latest push to the pull request (${postedAt})`,
      });
      continue;
    }
    if (own.some((match) => match[1] === "decline")) {
      decisions.push({ decision: "declined", by: login, url, at: comment.created_at });
      continue;
    }
    if (comment.performed_via_github_app !== null) {
      const app = comment.performed_via_github_app?.slug ?? "an unnamed app";
      ignored.push({
        url,
        reason: `made through the GitHub App ${app}, which may act for an agent`,
      });
      continue;
    }
    if (comment.updated_at !== comment.created_at) {
      ignored.push({ url, reason: "edited after it was made" });
      continue;
    }
    if (used(url)) {
      ignored.push({ url, reason: "already approved an earlier run; each run needs its own" });
      continue;
    }
    decisions.push({ decision: "approved", by: login, url, at: comment.created_at });
  }
  for (const review of reviews) {
    if (review.state !== "CHANGES_REQUESTED" || !review.submitted_at) continue;
    const login = author(review.user, review.html_url);
    if (login === undefined || !(Date.parse(review.submitted_at) > posted)) continue;
    decisions.push({
      decision: "declined",
      by: login,
      url: review.html_url,
      at: review.submitted_at,
    });
  }
  const latest = decisions.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  return { verdict: latest ?? { decision: "none" }, ignored };
}

/** What GitHub answered a write probe: its status, its JSON `message` and its headers. */
export interface ProbeAnswer {
  status: number | undefined;
  message?: string | undefined;
  headers?: Record<string, string | number | undefined>;
}

/**
 * What a write probe's answer says of the token. A token that can write gets 422 for the empty
 * body, or 2xx. A token that cannot gets 404, or 403 with GitHub's permission refusal ("Resource
 * not accessible by integration", "… by personal access token"). GitHub also answers 403 for a
 * rate limit, the content-creation limit among them, which refuses a write-capable token's POST
 * while its reads work: a 403 with another message, a `retry-after` or `x-ratelimit-remaining: 0`
 * proves nothing, as does any other answer.
 */
export function writeProbe(answer: ProbeAnswer): "read-only" | "writes" | "unknown" {
  const { status, message, headers = {} } = answer;
  if (status === 422 || (status !== undefined && status >= 200 && status < 300)) return "writes";
  if (status === 404) return "read-only";
  const limited =
    headers["retry-after"] !== undefined || String(headers["x-ratelimit-remaining"]) === "0";
  if (status === 403 && !limited && /^Resource not accessible by /.test(message ?? ""))
    return "read-only";
  return "unknown";
}

/**
 * The GitHub credentials, other than `$ASSETGROVE_GITHUB_TOKEN`, an agent in this process's
 * environment could comment with: a variable holding a GitHub token; GitHub CLI's hosts file; a
 * `.netrc`; Git's stored credentials for github.com, in its default files or a file a
 * `credential.helper store --file` names; a token or an `http.extraheader` in Git's user
 * configuration or the checkout's, a worktree's included.
 */
export function otherCredentials(env?: Env, root?: string): string[] {
  const home = homeDir(env);
  const user = gitUserFiles(env);
  const configs = [...user.configs, ...(root ? checkoutConfigs(root) : [])];
  const helperFiles = configs.flatMap((path) =>
    [...(readText(path) ?? "").matchAll(STORE_FILE)].map((m) =>
      resolve(dirname(path), m[1]!.replace(/^~(?=[/\\])/, home)),
    ),
  );
  const stored = [
    join(ghConfigDir(env), "hosts.yml"),
    join(home, ".netrc"),
    join(home, "_netrc"),
    ...user.credentials,
    ...helperFiles,
  ].filter((path) => /github\.com/i.test(readText(path) ?? ""));
  const inGit = configs.filter((path) => GIT_CONFIG_CREDENTIAL.test(readText(path) ?? ""));
  return [...otherGithubTokens(env).map((name) => `$${name}`), ...new Set([...stored, ...inGit])];
}

/** A file's text; undefined when it is not a readable file. */
function readText(path: string): string | undefined {
  try {
    return statSync(path).isFile() ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The checkout's Git configuration files: `.git/config`, or for a worktree (a `.git` file naming
 * its `gitdir`) its own `config` and `config.worktree` and its common directory's `config`.
 */
function checkoutConfigs(root: string): string[] {
  const dotGit = join(root, ".git");
  const pointer = readText(dotGit);
  const named = pointer === undefined ? undefined : /^gitdir:\s*(.+?)\s*$/m.exec(pointer)?.[1];
  if (pointer !== undefined && named === undefined) return [];
  const gitDir = named === undefined ? dotGit : resolve(root, named);
  const commonDir = readText(join(gitDir, "commondir"))?.trim();
  const common = commonDir ? resolve(gitDir, commonDir) : gitDir;
  return [
    ...new Set([join(gitDir, "config"), join(gitDir, "config.worktree"), join(common, "config")]),
  ];
}

/** A `credential.helper` of Git's `store` with its own file: `store --file=<path>` or `--file <path>`. */
const STORE_FILE = /\bstore\s+--file[=\s]\s*["']?([^"'\s]+)/g;

/** A token or an `http.extraheader` in a Git configuration file. */
const GIT_CONFIG_CREDENTIAL = new RegExp(`extraheader|${GITHUB_TOKEN_PATTERN.source}`, "i");

/** Octokit with REST pagination: GitHub's own JavaScript SDK. */
const GithubClient = Octokit.plugin(paginateRest);

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
};

/** A failed request's status, JSON `message` and headers, as Octokit's error carries them. */
const probeAnswer = (error: unknown): ProbeAnswer => {
  const response = (error as { response?: { data?: unknown; headers?: unknown } } | null)?.response;
  const data = response?.data as { message?: unknown } | undefined;
  return {
    status: statusOf(error),
    ...(typeof data?.message === "string" && { message: data.message }),
    ...(response?.headers !== undefined && {
      headers: response.headers as Record<string, string | number | undefined>,
    }),
  };
};

/** One open pull request, as far as this module reads it. */
interface Pull {
  number: number;
  html_url: string;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}

/**
 * The approval of `request` on GitHub, by the settings' `githubApproval`. Writes the request file
 * under `root` (the project) and reads the open pull requests that carry it. Returns the approval
 * and removes the file once one counts; throws exit 8 `github_approval_pending` while none does,
 * exit 8 `confirmation_declined` once an approver declined, and exit 2 `github_approval_refused`
 * when the token is missing or can write, another credential is visible, or GitHub cannot be read.
 * `asked` is the confirmation exit 8 carries, to which `github` is added; the request's pending
 * copy under `stateDir` is removed once approved, and the comment recorded as used. `fetch` is the
 * transport under the host guard, which still admits `api.github.com` only.
 */
export async function confirmOnGithub(
  request: ConfirmRequest,
  config: GithubApproval,
  asked: Confirmation,
  stateDir: string,
  options: { root?: string; env?: Env; fetch?: () => typeof fetch } = {},
): Promise<GithubApprovalFields> {
  const { env } = options;
  const root = options.root ?? gitTopLevel(process.cwd()) ?? process.cwd();
  const token = githubToken(env);
  if (token === undefined)
    throw new GithubApprovalRefusedError(
      `GitHub approval is set for ${config.repository} but ${GITHUB_TOKEN_ENV} is not: set it to a fine-grained token with read-only access to that repository (Pull requests, Contents and Metadata: Read)`,
    );
  const others = otherCredentials(env, root);
  if (others.length > 0)
    throw new GithubApprovalRefusedError(
      `another GitHub credential is visible (${others.join(", ")}): an agent could comment with it as the approver, so a GitHub approval would prove nothing; remove it from this environment`,
    );
  const file = requestFile(request.id);
  const text = requestFileText(request);
  const path = join(root, ...file.split("/"));
  await mkdir(join(root, ...REQUEST_DIR.split("/")), { recursive: true });
  await writeFile(path, text);

  const [owner, repo] = config.repository.split("/") as [string, string];
  const client = new GithubClient({
    auth: token,
    userAgent: "assetgrove",
    request: {
      fetch: guardedFetch({
        adapter: "github",
        hosts: [API_HOST],
        ...(options.fetch && { base: options.fetch }),
      }),
    },
  });
  const read = async <T>(what: string, call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw new GithubApprovalRefusedError(
        `could not read ${what} from GitHub (${statusOf(error) ?? "no answer"}): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };
  const wait = (reason: string, pulls: Pull[], ignored: Ignored[] = []): GithubWait => ({
    repository: config.repository,
    file,
    pulls: pulls.map((p) => p.html_url),
    approvers: config.approvers,
    approve: approveComment(request.id),
    decline: declineComment(request.id),
    reason,
    ignored,
  });

  const open = (await read("the open pull requests", () =>
    client.paginate("GET /repos/{owner}/{repo}/pulls", {
      owner,
      repo,
      state: "open",
      per_page: 100,
    }),
  )) as Pull[];
  const carrying: Pull[] = [];
  const differing: string[] = [];
  for (const pull of open) {
    const shown = await client
      .request("GET /repos/{owner}/{repo}/contents/{path}", {
        owner,
        repo,
        path: file,
        ref: pull.head.sha,
        mediaType: { format: "raw" },
      })
      .then((r) => String(r.data))
      .catch((error: unknown) => {
        if (statusOf(error) === 404) return undefined;
        throw new GithubApprovalRefusedError(
          `could not read ${file} on ${pull.html_url} (${statusOf(error) ?? "no answer"})`,
          { cause: error },
        );
      });
    if (shown === undefined) continue;
    if (shown.replace(/\r\n/g, "\n") === text) carrying.push(pull);
    else differing.push(pull.html_url);
  }
  const pending = (reason: string, pulls: Pull[], ignored?: Ignored[]) =>
    new ConfirmationError(
      "github_approval_pending",
      `${request.summary} waits for approval on GitHub: ${reason}`,
      { ...asked, github: wait(reason, pulls, ignored) },
    );
  if (carrying.length === 0)
    throw pending(
      differing.length > 0
        ? `${file} on ${differing.join(", ")} is not this request as written; commit the file as Assetgrove wrote it`
        : `no open pull request in ${config.repository} carries ${file}; commit it to a pull request, then ${config.approvers.join(" or ")} comments ${approveComment(request.id)} on it`,
      [],
    );

  const probe = carrying[0]!;
  const answer = await client
    // An empty body: GitHub checks permission before it validates, so nothing can be written.
    .request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments" as string, {
      owner,
      repo,
      issue_number: probe.number,
      data: {},
    })
    .then((r): ProbeAnswer => ({ status: r.status as number }))
    .catch(probeAnswer);
  const can = writeProbe(answer);
  if (can !== "read-only")
    throw new GithubApprovalRefusedError(
      can === "writes"
        ? `${GITHUB_TOKEN_ENV} can comment on ${config.repository} (GitHub answered ${answer.status} to an empty comment), so an agent could approve with it; give it read-only access (Pull requests, Contents and Metadata: Read)`
        : `could not check that ${GITHUB_TOKEN_ENV} cannot comment on ${config.repository} (GitHub answered ${answer.status ?? "nothing"}${answer.message ? `: ${answer.message}` : ""} to an empty comment); run this again later`,
    );

  const ignored: Ignored[] = [];
  const verdicts: Exclude<Verdict, { decision: "none" }>[] = [];
  const unpushed: string[] = [];
  for (const pull of carrying) {
    // GitHub's names are case-insensitive; `full_name` has the canonical case.
    if (pull.head.repo?.full_name.toLowerCase() !== config.repository.toLowerCase()) {
      ignored.push({ url: pull.html_url, reason: "its branch is in another repository" });
      continue;
    }
    const activity = (await read("the branch's pushes", () =>
      client.request("GET /repos/{owner}/{repo}/activity", {
        owner,
        repo,
        ref: pull.head.ref,
        per_page: 30,
      }),
    )) as { data: { after: string; timestamp: string }[] };
    const pushed = activity.data.find((a) => a.after === pull.head.sha)?.timestamp;
    if (pushed === undefined) {
      unpushed.push(pull.html_url);
      continue;
    }
    const comments = (await read("the pull request's comments", () =>
      client.paginate("GET /repos/{owner}/{repo}/issues/{issue_number}/comments", {
        owner,
        repo,
        issue_number: pull.number,
        per_page: 100,
      }),
    )) as GithubComment[];
    const reviews = (await read("the pull request's reviews", () =>
      client.paginate("GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
        owner,
        repo,
        pull_number: pull.number,
        per_page: 100,
      }),
    )) as GithubReview[];
    const decided = decide(request.id, config.approvers, pushed, comments, reviews, (url) =>
      existsSync(usedPath(stateDir, url, request.id)),
    );
    ignored.push(...decided.ignored);
    if (decided.verdict.decision !== "none") verdicts.push(decided.verdict);
  }
  const latest = verdicts.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (latest?.decision === "approved") {
    // Each approval pays for one run: recorded before it is used, and refused once recorded.
    const ledger = usedPath(stateDir, latest.url, request.id);
    await mkdir(dirname(ledger), { recursive: true });
    const record = { url: latest.url, request: request.id, approver: latest.by, at: latest.at };
    try {
      await writeFile(
        ledger,
        `${JSON.stringify({ ...record, usedAt: new Date().toISOString() })}\n`,
        {
          flag: "wx",
        },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw pending(
        `${latest.url} was just used by another run; comment again to approve this one`,
        carrying,
        ignored,
      );
    }
    await rm(path, { force: true });
    await removePending(stateDir, request.id);
    return { approver: latest.by, url: latest.url, at: latest.at };
  }
  if (latest?.decision === "declined")
    throw new ConfirmationError(
      "confirmation_declined",
      `${request.summary} was declined on GitHub by ${latest.by} (${latest.url})`,
      { ...asked, github: wait(`declined by ${latest.by}: ${latest.url}`, carrying, ignored) },
    );
  throw pending(
    unpushed.length > 0 && unpushed.length === carrying.length
      ? `GitHub has not yet logged the latest push to ${unpushed.join(", ")}; run this again shortly`
      : `${config.approvers.join(" or ")} has not commented ${approveComment(request.id)} on ${carrying.map((p) => p.html_url).join(", ")} since its latest push`,
    carrying,
    ignored,
  );
}
