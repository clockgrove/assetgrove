// The GitHub approval's binding rules (src/confirm/github.ts), decided over GitHub's own REST
// responses recorded in assetgrove#1120's end-to-end proof: no fake GitHub. The CLI refusals need no
// network: each is decided before GitHub is read.
import { resetSettings, settingsPath, useAttended, writeSettings } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import {
  decide,
  requestFileText,
  writeProbe,
  type GithubComment,
  type GithubReview,
} from "../src/confirm/github.ts";
import { commandIdentity, requireApproval } from "../src/approvals.ts";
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
  probe: { readOnly: number; writes: number };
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

test("a reading token that GitHub lets write a comment is refused; one it refuses is read-only", () => {
  assert.equal(writeProbe(recorded.probe.writes), "writes");
  assert.equal(writeProbe(201), "writes");
  assert.equal(writeProbe(recorded.probe.readOnly), "read-only");
  assert.equal(writeProbe(500), "unknown");
  assert.equal(writeProbe(undefined), "unknown");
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
