// suite: contract
/**
 * A confirmation form as a phone shows it, and how it ended: the message reads in a
 * narrow plain-text card, and every tool result says whether the person accepted, declined or
 * cancelled the form, or that none could be shown.
 */
import "./fixtures/env.ts";
import { approve, approveProfile, settingsPath, useAttended, useHeadless } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { entryConfirmation } from "../src/commands/pick-batch.ts";
import { pickApproval } from "../src/commands/review.ts";
import { formOutcome } from "../src/confirm/mcp.ts";
import type { TargetWriteResult } from "../src/handoff.ts";
import { recordHead } from "../src/library/review.ts";
import { libraryConfig, readOwnReview } from "../src/library/write.ts";
import type { LibraryPlan } from "../src/library/write.ts";
import type { ConfirmationRecord, TargetProfile } from "../src/types.ts";
import { shownId } from "../src/confirm/prompt.ts";
import { connectMcp } from "../src/testing/mcp.ts";
import type { McpServerOptions } from "../src/testing/mcp.ts";
import { gitTarget } from "./fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Form = ElicitRequest["params"];
type Answer = (form: Form) => ElicitResult;

const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
});

/** The in-process server; with `answer` the client declares form elicitation and answers so. */
async function connect(
  answer?: Answer,
  server?: McpServerOptions,
): Promise<{ client: Client; forms: Form[] }> {
  const forms: Form[] = [];
  const client = new Client(
    { name: "forms-test", version: "0" },
    {
      ...(answer && { capabilities: { elicitation: { form: {} } } }),
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    },
  );
  if (answer)
    client.setRequestHandler("elicitation/create", (request) => {
      forms.push(request.params);
      return answer(request.params);
    });
  await connectMcp(client, server);
  clients.push(client);
  return { client, forms };
}

/** The phone check's change: a $20 monthly key-budget limit on the gateway. */
const LIMIT = { provider: "vercel-ai-gateway", kind: "key-budget", usd: 20, period: "monthly" };

async function change(client: Client): Promise<Doc> {
  const result = await client.callTool({ name: "settings_change", arguments: { limits: [LIMIT] } });
  return result.structuredContent as Doc;
}

/** Submits the form with every field at its default. */
const accept: Answer = (form) => ({
  action: "accept",
  content: Object.fromEntries(
    Object.entries(
      (form as unknown as { requestedSchema: { properties: Record<string, Doc> } }).requestedSchema
        .properties,
    ).map(([k, v]) => [k, v["default"]]),
  ),
});

test("a settings form's message is one line per change, names the file once and shortens the digest; accepting it says form accepted", async () => {
  useAttended();
  const { client, forms } = await connect(accept);
  const done = await change(client);
  assert.equal(done["exitCode"], 0, JSON.stringify(done["error"]));
  assert.equal(done["method"], "elicitation");
  assert.equal(done["form"], "accepted");
  assert.deepEqual(done["written"], ["providers.vercel-ai-gateway.limit"]);
  const id = done["id"] as string;
  assert.match(id, /^[0-9a-f]{64}$/);

  assert.equal(forms.length, 1);
  const message = forms[0]!.message;
  const lines = message.split("\n");
  // The question, then the one change as one point; no settings file, no digest.
  assert.equal(lines.length, 2, message);
  assert.ok(lines[0]!.endsWith("?"));
  assert.ok(lines[1]!.startsWith("- "));
  assert.ok(!message.includes(settingsPath));
  assert.ok(!message.includes(shownId(id).slice(0, -1)), "no digest is shown");
});

test("a declined, a cancelled or an unshowable form says so in the result's form", async () => {
  const cases: [Answer | undefined, string, string][] = [
    [() => ({ action: "decline" }), "declined", "confirmation_declined"],
    [() => ({ action: "cancel" }), "cancelled", "confirmation_declined"],
    [undefined, "unavailable", "confirmation_required"],
  ];
  for (const [answer, form, code] of cases) {
    useAttended();
    const { client } = await connect(answer);
    const done = await change(client);
    assert.equal(done["exitCode"], 8, form);
    assert.equal(done["error"].code, code, form);
    assert.equal(done["form"], form);
  }
  // Headless settings refuse before any form: a client that supports forms reads no `form`.
  useHeadless();
  const headless = await connect(accept);
  const refused = await change(headless.client);
  assert.equal(refused["error"].code, "confirmation_required");
  assert.equal(refused["form"], undefined);
  assert.equal(headless.forms.length, 0);
  assert.equal(formOutcome(undefined, "confirmation_required", true), undefined);
  // A form submitted without confirming (approve false, candidate none) declines.
  assert.equal(formOutcome({ action: "accept" }, "confirmation_declined"), "declined");
  assert.equal(formOutcome(undefined, undefined), undefined);
});

const script = fileURLToPath(new URL("./fixtures/script.ts", import.meta.url));
approve(script);

/** Stages one run over MCP; the form answers c1 with the current `final`. */
async function pickSetup() {
  const world = await syntheticWorld();
  after(() => rm(world.dir, { recursive: true, force: true }));
  gitTarget(world.targetDir);
  approveProfile(world.profile, { targetDir: world.targetDir, profileDir: world.dir });
  const [spec, bible, profile] = ["spec.json", "BIBLE.md", "profile.json"].map((f) =>
    join(f === "BIBLE.md" ? world.bibleDir : world.dir, f),
  ) as [string, string, string];
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const answer = { final: true };
  const { client, forms } = await connect(
    () => ({ action: "accept", content: { candidate: "c1", final: answer.final } }),
    { target: world.targetDir, providerScript: script },
  );
  const staged = (
    await client.callTool({
      name: "stage",
      arguments: { spec, bible, profile, runs: world.runsDir, candidates: 2, round: 1 },
    })
  ).structuredContent as Doc;
  assert.equal(staged["exitCode"], 0, JSON.stringify(staged["error"]));
  const runDir = staged["runDir"] as string;
  useAttended();
  const pick = async () => {
    const done = (
      await client.callTool({
        name: "pick",
        arguments: { run: runDir, target: world.targetDir, candidate: "c1" },
      })
    ).structuredContent as Doc;
    assert.equal(done["exitCode"], 0, JSON.stringify(done["error"]));
    return done;
  };
  const review = async (done: Doc) => {
    const files = done["approval"]["files"] as string[];
    const file = files.find((f) => f.endsWith(".review.json"))!;
    const { first } = JSON.parse(await readFile(file, "utf8")) as { first: { items: Doc[] } };
    return { files, items: first.items };
  };
  return { client, forms, answer, runDir, pick, review, world };
}

test("one pick form keeps a candidate and approves it", async () => {
  const { forms, runDir, pick, review } = await pickSetup();
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  const done = await pick();
  assert.equal(forms.length, 1);
  assert.ok("final" in (forms[0] as Doc)["requestedSchema"].properties);
  const record = done["confirmation"] as Doc;
  assert.equal(record["choice"], "c1");
  assert.equal(record["method"], "elicitation");
  assert.equal(record["approved"], true);
  assert.equal(done["approval"]["state"], "approved");
  assert.equal(done["candidate"].sha256, run.candidates.find((c: Doc) => c.id === "c1").sha256);
  const approved = (await review(done)).items.find((a) => a["ag:action"] === "approve")!;
  assert.deepEqual(approved["ag:confirmation"], {
    method: "elicitation",
    digest: record["digest"],
  });
});

test("final off keeps the pick pending", async () => {
  const { answer, pick } = await pickSetup();
  answer.final = false;
  const done = await pick();
  assert.equal(done["confirmation"].approved, false);
  assert.equal(done["approval"], undefined);
  assert.notEqual(done["library"].state, "approved");
});

test("after a review action the same pick asks a new form and never reuses its confirmation", async () => {
  const { client, forms, pick, review } = await pickSetup();
  const first = await pick();
  const { files } = await review(first);
  const card =
    files.find((f) => f.endsWith(".card.json")) ?? files.find((f) => f.endsWith(".review.json"))!;
  const rejected = await client.callTool({
    name: "review",
    arguments: { address: card, reject: "not this one" },
  });
  assert.equal((rejected.structuredContent as Doc)["exitCode"], 0);
  forms.length = 0;
  const second = await pick();
  assert.equal(forms.length, 1);
  assert.notEqual(second["confirmation"].digest, first["confirmation"].digest);
  const { items } = await review(second);
  assert.ok(items.some((a) => a["ag:action"] === "reject"));
  assert.deepEqual(items.at(-1)!["ag:confirmation"], {
    method: "elicitation",
    digest: second["confirmation"].digest,
  });
});

/** A kept-pending pick (final off) and the library plan of the asset it wrote. */
async function pendingPick() {
  const setup = await pickSetup();
  setup.answer.final = false;
  const done = await setup.pick();
  const config = libraryConfig(setup.world.profile as TargetProfile, setup.world.targetDir);
  const assetId = done["library"].assetId as string;
  const dir = dirname(done["mediaPath"] as string);
  const plan: LibraryPlan = {
    config,
    assetId,
    dir,
    mediaPath: done["mediaPath"],
    cardPath: join(dir, `${assetId}.md`),
    reviewPath: join(dir, `${assetId}.review.json`),
    cards: [],
    expects: {},
  } as LibraryPlan;
  const record = (await readOwnReview(plan.reviewPath, config.root, dir, undefined))!;
  const confirmation = { ...done["confirmation"], approved: true } as ConfirmationRecord;
  return { ...setup, done, plan, config, head: recordHead(record), confirmation };
}

test("the pick-time approval checks the confirmed head under the pick's write lock", async () => {
  const { plan, head, confirmation } = await pendingPick();
  const stale = pickApproval(confirmation, { ...head, items: "0".repeat(64) }).underLock;
  await assert.rejects(stale.before!(plan), { code: "plan_changed" });
  await pickApproval(confirmation, head).underLock.before!(plan);
});

test("the pick-time approval lands on the asset the pick wrote, not another card of its media", async () => {
  const { plan, done, confirmation, head } = await pendingPick();
  // A second card in the folder naming the same media, sorted ahead of the asset's own.
  const other = join(plan.dir, "aaa-other.review.json");
  await copyFile(plan.cardPath, join(plan.dir, "aaa-other.md"));
  await copyFile(plan.reviewPath, other);
  const before = await readFile(other, "utf8");
  const approving = pickApproval(confirmation, head);
  const result = { mediaPath: plan.mediaPath, library: done["library"] } as TargetWriteResult;
  await approving.underLock.after!(plan, result);
  assert.equal(approving.approval()?.asset, plan.assetId);
  assert.equal(approving.approval()?.state, "approved");
  assert.equal(await readFile(other, "utf8"), before);
});

test("a pick repeated after an interrupted first pick left no root index still asks one form", async () => {
  const { config, forms, pick, answer } = await pendingPick();
  await rm(join(config.root, "index.md"));
  forms.length = 0;
  answer.final = true;
  const again = await pick();
  assert.equal(forms.length, 1);
  assert.equal(again["approval"]["state"], "approved");
});

test("a batch entry records the form's final answer only when its pick offered final", () => {
  const batch = { method: "elicitation", digest: "d", approved: true } as ConfirmationRecord;
  assert.equal(entryConfirmation(batch, "c1", "offered").approved, true);
  assert.equal("approved" in entryConfirmation(batch, "c1", "turnaround"), false);
  assert.equal("approved" in entryConfirmation(batch, "c1", "existing-version"), false);
  assert.equal(entryConfirmation(batch, "c2", "turnaround").choice, "c2");
});
