// suite: must-have:github-approval
// The GitHub approval's binding rules (src/confirm/github.ts), decided over GitHub's own REST
// responses recorded in an end-to-end proof: no fake GitHub. The CLI refusals need no
// network: each is decided before GitHub is read.
import { resetSettings, settingsPath, useAttended, writeSettings } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import {
  confirmOnGithub,
  decide,
  otherCredentials,
  requestFileText,
  writeProbe,
  type GithubComment,
  type GithubReview,
} from "../src/confirm/github.ts";
import { commandIdentity, requireApproval } from "../src/approvals.ts";
import type { Confirmation, ConfirmationError } from "../src/approvals.ts";
import { digestOf, requireConfirmation } from "../src/confirm/index.ts";
import { InputError } from "../src/errors.ts";
import { loadSettings } from "../src/settings.ts";
import { cli } from "../src/testing/cli.ts";

beforeEach(resetSettings);

const recorded = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "github-approval.json"), "utf8"),
) as {
  digest: string;
  other: string;
  pushes: { request: string; later: string };
  comments: GithubComment[];
  codexConnectorComment: GithubComment;
  changesRequested: GithubReview;
  probe: Record<
    "readOnly" | "writes",
    { status: number; message: string; headers: Record<string, string> }
  >;
};
const { digest, other, pushes, comments } = recorded;
const [otherDigest, edited, bot, early, decline, approval] = comments as [
  GithubComment,
  GithubComment,
  GithubComment,
  GithubComment,
  GithubComment,
  GithubComment,
];
const PERSON = ["person"];
const ignoredUrls = (result: ReturnType<typeof decide>) => result.ignored.map((i) => i.url);

test("an approver's own comment made after the latest push approves, and the latest decision wins", () => {
  const result = decide(digest, PERSON, pushes.later, comments, []);
  assert.deepEqual(result.verdict, {
    decision: "approved",
    by: "person",
    url: approval.html_url,
    at: approval.created_at,
  });
  // A body written with CRLF, the command on a line of its own, approves too.
  const crlf = { ...approval, body: `Looks right.\r\n${approval.body}\r\n` };
  assert.equal(decide(digest, PERSON, pushes.later, [crlf], []).verdict.decision, "approved");
  // Without the last approval, the decline before it is the latest.
  const declined = decide(digest, PERSON, pushes.later, comments.slice(0, -1), []);
  assert.equal(declined.verdict.decision, "declined");
});

test("a comment by anyone but a listed approver does not approve", () => {
  const result = decide(digest, ["someone-else"], pushes.later, [approval], []);
  assert.equal(result.verdict.decision, "none");
  assert.deepEqual(ignoredUrls(result), [approval.html_url]);
});

test("an approval made before the latest push to the pull request does not count", () => {
  const result = decide(digest, PERSON, pushes.later, [early], []);
  assert.equal(result.verdict.decision, "none");
  assert.deepEqual(ignoredUrls(result), [early.html_url]);
  // The same comment counts against the push it followed.
  assert.equal(decide(digest, PERSON, pushes.request, [early], []).verdict.decision, "approved");
});

test("an approval binds to its digest: a changed plan is not approved by the earlier one", () => {
  assert.equal(decide(digest, PERSON, pushes.request, [otherDigest], []).verdict.decision, "none");
  assert.equal(
    decide(other, PERSON, pushes.request, [otherDigest], []).verdict.decision,
    "approved",
  );
});

test("an approval made through a GitHub App, as the approver or as a bot, does not count", () => {
  const codex = recorded.codexConnectorComment;
  const result = decide(
    digest,
    [...PERSON, "github-actions[bot]"],
    pushes.request,
    [codex, bot],
    [],
  );
  assert.equal(result.verdict.decision, "none");
  assert.deepEqual(ignoredUrls(result), [codex.html_url, bot.html_url]);
});

test("an edited approval does not count", () => {
  const result = decide(digest, PERSON, pushes.request, [edited], []);
  assert.equal(result.verdict.decision, "none");
  assert.deepEqual(ignoredUrls(result), [edited.html_url]);
});

test("a decline comment or a review requesting changes declines", () => {
  assert.equal(decide(digest, PERSON, pushes.later, [decline], []).verdict.decision, "declined");
  const review = recorded.changesRequested;
  const result = decide(digest, PERSON, pushes.later, comments.slice(0, -1), [review]);
  assert.deepEqual(result.verdict, {
    decision: "declined",
    by: "person",
    url: review.html_url,
    at: review.submitted_at,
  });
});

test("a reading token that GitHub lets write a comment is refused; only a permission refusal is read-only", () => {
  const { readOnly, writes } = recorded.probe;
  assert.equal(writeProbe(writes), "writes");
  assert.equal(writeProbe({ status: 201 }), "writes");
  assert.equal(writeProbe(readOnly), "read-only");
  assert.equal(writeProbe({ status: 404 }), "read-only");
  // A 403 that is a rate limit, such as the content-creation limit a write-capable token can hit,
  // proves nothing.
  const limit =
    "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.";
  assert.equal(writeProbe({ status: 403, message: limit }), "unknown");
  assert.equal(
    writeProbe({ ...readOnly, headers: { ...readOnly.headers, "retry-after": "60" } }),
    "unknown",
  );
  assert.equal(
    writeProbe({ ...readOnly, headers: { ...readOnly.headers, "x-ratelimit-remaining": "0" } }),
    "unknown",
  );
  assert.equal(writeProbe({ status: 401 }), "unknown");
  assert.equal(writeProbe({ status: 500 }), "unknown");
  assert.equal(writeProbe({ status: undefined }), "unknown");
});

test("an approval whose comment has no performed_via_github_app field does not count", () => {
  const { performed_via_github_app: _, ...unknown } = approval;
  const result = decide(digest, PERSON, pushes.later, [unknown], []);
  assert.equal(result.verdict.decision, "none");
  assert.deepEqual(ignoredUrls(result), [approval.html_url]);
});

test("an approval already used by a run does not count again", () => {
  const used = (url: string) => url === approval.html_url;
  const result = decide(digest, PERSON, pushes.later, [approval], [], used);
  assert.equal(result.verdict.decision, "none");
  assert.deepEqual(ignoredUrls(result), [approval.html_url]);
});

test("the request file is the same for the same request, names its digest and changes with it", () => {
  const request = (usd: number) => ({
    kind: "settings" as const,
    id: usd === 3 ? digest : other,
    summary: "change 1 developer setting",
    details: { "caps.runUsd": `run cap of $${usd}` },
  });
  assert.equal(requestFileText(request(3)), requestFileText(request(3)));
  assert.ok(requestFileText(request(3)).includes(`/assetgrove approve ${digest}`));
  assert.notEqual(requestFileText(request(3)), requestFileText(request(4)));
});

test("with GitHub approval set, a missing reading token or another visible GitHub credential refuses before GitHub is read", async () => {
  writeSettings({ githubApproval: { repository: "example/project", approvers: PERSON } });
  useAttended();
  const settings: NodeJS.ProcessEnv = { ...process.env, ASSETGROVE_CONFIG: settingsPath };
  delete settings["ASSETGROVE_GITHUB_TOKEN"];
  const missing = await cli(["settings", "change", "--run-usd", "3", "--json"], { env: settings });
  assert.equal(missing.code, 2, missing.stdout);
  assert.equal(JSON.parse(missing.stdout).error.code, "github_approval_refused");
  const shaped = "ghp_" + "a".repeat(36);
  const other = await cli(["settings", "change", "--run-usd", "3", "--json"], {
    env: { ...settings, ASSETGROVE_GITHUB_TOKEN: "github_pat_" + "b".repeat(40), GH_TOKEN: shaped },
  });
  assert.equal(other.code, 2, other.stdout);
  assert.equal(JSON.parse(other.stdout).error.code, "github_approval_refused");
  assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).caps, undefined);
});

test("with GitHub approval set and no one to ask, a spend and a gated command go to GitHub, and an unnamed pick is refused first", async () => {
  writeSettings({ githubApproval: { repository: "example/project", approvers: PERSON } });
  useAttended();
  const gate = { settings: loadSettings() };
  const token = process.env["ASSETGROVE_GITHUB_TOKEN"];
  delete process.env["ASSETGROVE_GITHUB_TOKEN"];
  try {
    const request = (kind: "spend" | "pick", body: Record<string, unknown>) => ({
      kind,
      id: digestOf(body),
      summary: `a ${kind}`,
      details: {},
      body,
    });
    const code = (error: unknown) => (error as { code?: string }).code;
    await assert.rejects(
      requireConfirmation(request("spend", { command: "stage", forecastUsd: 1 }), gate),
      (error) => code(error) === "github_approval_refused",
    );
    await assert.rejects(
      requireConfirmation(request("pick", { command: "pick" }), gate),
      (error) => error instanceof InputError && code(error) === undefined,
    );
    const identity = commandIdentity("validator", ["node", "check.js"], process.cwd());
    await assert.rejects(
      requireApproval(identity, { settings: loadSettings() }),
      (error) => code(error) === "github_approval_refused",
    );
  } finally {
    if (token !== undefined) process.env["ASSETGROVE_GITHUB_TOKEN"] = token;
  }
});

const OWN = `github_pat_${"b".repeat(40)}`;

test("another GitHub credential in a .netrc, Git's credential files, a store helper's file, Git's other configs, a worktree or a variable is found", () => {
  const home = mkdtempSync(join(tmpdir(), "assetgrove-gh-home-"));
  try {
    const env = { HOME: home, ASSETGROVE_GITHUB_TOKEN: OWN };
    const found = (extra: Record<string, string> = {}, root?: string) =>
      otherCredentials({ ...env, ...extra }, root);
    const put = (path: string, text: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      return path;
    };
    assert.deepEqual(found(), []);
    const netrc = put(join(home, ".netrc"), "machine github.com login x password y\n");
    assert.deepEqual(found(), [netrc]);
    rmSync(netrc);
    const xdg = put(join(home, ".config", "git", "credentials"), "https://x:y@github.com\n");
    assert.deepEqual(found(), [xdg]);
    rmSync(xdg);
    const stored = put(join(home, "creds.txt"), "https://x:y@github.com\n");
    const gitconfig = put(
      join(home, ".gitconfig"),
      "[credential]\n\thelper = store --file=~/creds.txt\n",
    );
    assert.deepEqual(found(), [stored]);
    rmSync(gitconfig);
    const global = put(
      join(home, "elsewhere.gitconfig"),
      '[http]\n\textraheader = "AUTHORIZATION: basic x"\n',
    );
    assert.deepEqual(found({ GIT_CONFIG_GLOBAL: global }), [global]);
    // A worktree's `.git` file leads to its common directory's config.
    const common = put(join(home, "main", ".git", "config"), "[http]\n\textraheader = x\n");
    const worktreeDir = join(home, "main", ".git", "worktrees", "w");
    put(join(worktreeDir, "commondir"), "../..\n");
    const checkout = join(home, "w");
    put(join(checkout, ".git"), `gitdir: ${worktreeDir}\n`);
    assert.deepEqual(found({}, checkout), [common]);
    // A token anywhere in a variable counts; the reading token's own does not.
    const url = `https://x:ghp_${"a".repeat(36)}@github.com/o/r`;
    assert.deepEqual(found({ REMOTE: url, OWN_HEADER: `Bearer ${OWN}` }), ["$REMOTE"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** GitHub's REST answers for one repository, served from 127.0.0.1 in place of api.github.com. */
interface Stub {
  pulls: {
    number: number;
    html_url: string;
    head: { ref: string; sha: string; repo: { full_name: string } };
  }[];
  /** The request file's text at each head sha. */
  files: Record<string, string>;
  /** The branch pushes GitHub's activity log lists, by branch. */
  activity: Record<string, { after: string; timestamp: string }[]>;
  comments: Record<number, GithubComment[]>;
  reviews?: Record<number, GithubReview[]>;
  probe: { status: number; message: string; headers?: Record<string, string> };
  posts?: number;
}

const REPO = "example/project";
const project = {
  kind: "settings" as const,
  id: digest,
  summary: "change 1 developer setting",
  details: { "caps.runUsd": "run cap of $3" },
};

/** Runs `confirmOnGithub` against `stub`, with a home holding no other credential. */
async function confirmAgainst(stub: Stub, stateDir?: string) {
  const dir = mkdtempSync(join(tmpdir(), "assetgrove-gh-"));
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://stub");
    const parts = url.pathname.split("/").slice(4); // after /repos/<owner>/<repo>/
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (req.method === "POST" && parts[0] === "issues" && parts[2] === "comments") {
      stub.posts = (stub.posts ?? 0) + 1;
      return send(stub.probe.status, { message: stub.probe.message }, stub.probe.headers);
    }
    if (parts[0] === "pulls" && parts.length === 1) return send(200, stub.pulls);
    if (parts[0] === "pulls" && parts[2] === "reviews")
      return send(200, stub.reviews?.[Number(parts[1])] ?? []);
    if (parts[0] === "issues" && parts[2] === "comments")
      return send(200, stub.comments[Number(parts[1])] ?? []);
    if (parts[0] === "activity")
      return send(200, stub.activity[url.searchParams.get("ref")!] ?? []);
    if (parts[0] === "contents") {
      const text = stub.files[url.searchParams.get("ref")!];
      if (text === undefined) return send(404, { message: "Not Found" });
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(text);
    }
    send(404, { message: "Not Found" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  const local = () => (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init);
  };
  try {
    return await confirmOnGithub(
      project,
      { repository: REPO, approvers: PERSON },
      {} as Confirmation,
      stateDir ?? join(dir, "state"),
      { root: dir, env: { HOME: dir, ASSETGROVE_GITHUB_TOKEN: OWN }, fetch: local },
    );
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const T0 = "2026-12-16T05:00:00Z";
const after = (minutes: number) =>
  new Date(Date.parse(T0) + minutes * 60_000).toISOString().replace(".000", "");
const pull = (number: number, sha: string, repo = REPO) => ({
  number,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  head: { ref: `branch-${number}`, sha, repo: { full_name: repo } },
});
const said = (number: number, verb: "approve" | "decline", minutes: number): GithubComment => ({
  html_url: `https://github.com/${REPO}/pull/${number}#issuecomment-${number}${minutes}`,
  body: `/assetgrove ${verb} ${digest}`,
  user: { login: "person", type: "User" },
  created_at: after(minutes),
  updated_at: after(minutes),
  performed_via_github_app: null,
});
/** One pull request carrying the request, pushed at T0, with an approval a minute later. */
const approvedStub = (): Stub => ({
  pulls: [pull(1, "a1")],
  files: { a1: requestFileText(project) },
  activity: { "branch-1": [{ after: "a1", timestamp: T0 }] },
  comments: { 1: [said(1, "approve", 1)] },
  probe: recorded.probe.readOnly,
});
const pendingWith = (fragment: string) => (error: unknown) => {
  const e = error as { code?: string; message?: string };
  return e.code === "github_approval_pending" && (e.message ?? "").includes(fragment);
};

test("confirmOnGithub approves after the write test, once per approval comment", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "assetgrove-gh-state-"));
  try {
    const stub = approvedStub();
    const approved = await confirmAgainst(stub, stateDir);
    assert.deepEqual(approved, {
      approver: "person",
      url: said(1, "approve", 1).html_url,
      at: after(1),
    });
    assert.equal(stub.posts, 1, "the reading token's write test ran");
    // The same comment does not pay for a second run of the same request.
    await assert.rejects(confirmAgainst(approvedStub(), stateDir), (error) => {
      const github = (error as ConfirmationError).confirmation?.github;
      return (
        (error as ConfirmationError).code === "github_approval_pending" &&
        github?.ignored[0]?.reason.startsWith("already approved an earlier run") === true
      );
    });
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("confirmOnGithub refuses a token the write test does not prove read-only", async () => {
  const refused = (error: unknown) =>
    (error as { code?: string }).code === "github_approval_refused";
  await assert.rejects(
    confirmAgainst({ ...approvedStub(), probe: recorded.probe.writes }),
    refused,
  );
  const limit = {
    status: 403,
    message: "You have exceeded a secondary rate limit.",
    headers: { "retry-after": "60" },
  };
  await assert.rejects(confirmAgainst({ ...approvedStub(), probe: limit }), refused);
});

test("confirmOnGithub counts only a pull request in the repository whose head carries the request as written", async () => {
  await assert.rejects(
    confirmAgainst({ ...approvedStub(), pulls: [pull(1, "a1", "someone/project")] }),
    (error) =>
      (error as ConfirmationError).code === "github_approval_pending" &&
      (error as ConfirmationError).confirmation?.github?.ignored[0]?.reason ===
        "its branch is in another repository",
  );
  await assert.rejects(
    confirmAgainst({
      ...approvedStub(),
      files: { a1: `${requestFileText(project)}\nAnd more.\n` },
    }),
    pendingWith("is not this request as written"),
  );
});

test("confirmOnGithub times the approval against the head's push in GitHub's activity log", async () => {
  await assert.rejects(
    confirmAgainst({
      ...approvedStub(),
      activity: { "branch-1": [{ after: "a1", timestamp: after(2) }] },
    }),
    pendingWith("has not commented"),
  );
  await assert.rejects(
    confirmAgainst({
      ...approvedStub(),
      activity: { "branch-1": [{ after: "a0", timestamp: T0 }] },
    }),
    pendingWith("has not yet logged the latest push"),
  );
});

test("confirmOnGithub takes the latest decision across the pull requests that carry the request", async () => {
  const two = (approveAt: number, declineAt: number): Stub => ({
    ...approvedStub(),
    pulls: [pull(1, "a1"), pull(2, "b2")],
    files: { a1: requestFileText(project), b2: requestFileText(project) },
    activity: {
      "branch-1": [{ after: "a1", timestamp: T0 }],
      "branch-2": [{ after: "b2", timestamp: T0 }],
    },
    comments: { 1: [said(1, "approve", approveAt)], 2: [said(2, "decline", declineAt)] },
  });
  await assert.rejects(
    confirmAgainst(two(1, 2)),
    (error) => (error as ConfirmationError).code === "confirmation_declined",
  );
  assert.equal((await confirmAgainst(two(3, 2))).url, said(1, "approve", 3).html_url);
});
