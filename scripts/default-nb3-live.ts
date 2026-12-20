/**
 * The live proof of #991: one call per operation (`still`, `sheet`, `edit`) on the new default,
 * Nano Banana 3, through the product's own commands, run in this process by the CLI runner, under
 * developer settings with no route entries, so every operation takes its default route. The
 * settings carry the bench's own caps and ledger; every paid call reserves against both.
 *
 * 1. `stage` makes one `still` candidate, which runs the still kind's QA; it is picked into a
 *    library.
 * 2. `request-change` edits that still (`edit`), one candidate, which runs the edit's QA.
 * 3. `generate-sheet` draws one walk cycle (`sheet`) and imports it, which runs the import's QA.
 *
 * An attempt whose candidate fails QA is recorded and tried again, at most `ATTEMPTS` times per
 * operation. `bench/default-nb3/results.json` holds each attempt's exit, QA, route and per-call
 * cost read from the spend ledger's settlements; each delivered image is copied beside it.
 *
 *   node scripts/default-nb3-live.ts [--work <dir>] [--dry-run]
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, else PENDULUM_GATEWAY_URL, is the gateway endpoint.
 * `--dry-run` plans each command and spends nothing.
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REFUSED_VARIABLES } from "../src/env.ts";
import { defaultRoutes } from "../src/routes.ts";
import { cli } from "../src/testing/cli.ts";
import { bibleMarkdown } from "../src/testing/samples.ts";
import type { TargetProfile } from "../src/types.ts";
import { gitTarget } from "../test/fixtures/git.ts";
import { requireFetched } from "./lfs-fetched.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "bench/default-nb3");
requireFetched("bench/best-vs-best/poses/default-pose-1.png");
const NB3 = "google/gemini-nano-banana-3";
const DRY = process.argv.includes("--dry-run");
const ATTEMPTS = 3;
const PALETTE = ["#2b2a33", "#3f7a4a", "#8a5a3a", "#e2c04a", "#c2452b", "#3a5a9a", "#f1e6cf"];
const SUBJECT =
  "a short round lamplighter in a long green coat and a brown cap, holding a tall lantern pole";

for (const op of ["still", "sheet", "edit"])
  if (defaultRoutes[op]?.model !== NB3) throw new Error(`the ${op} default is not ${NB3}`);

function workDir(): string {
  const i = process.argv.indexOf("--work");
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1] as string;
  return join(process.env["PENDULUM_STATE_DIR"] ?? tmpdir(), "default-nb3");
}

function gatewayBaseURL(): string | undefined {
  const set = process.env["AI_GATEWAY_BASE_URL"];
  if (set) return set;
  const relay = process.env["PENDULUM_GATEWAY_URL"];
  return relay ? `${relay.replace(/\/$/, "")}/v4/ai` : undefined;
}

interface Attempt {
  operation: string;
  command: string;
  attempt: number;
  exit: number;
  runDir?: string;
  qa: unknown;
  calls: Array<{ route: string; requestId?: string; costUsd: number }>;
  costUsd: number;
  image?: string;
}

const work = workDir();
const state = join(work, "state");
const settingsPath = join(work, "settings.json");
const baseURL = gatewayBaseURL();
await mkdir(work, { recursive: true });
await writeFile(
  settingsPath,
  JSON.stringify(
    {
      format: "assetgrove-settings/2",
      stateDir: state,
      // A Nano Banana 3 call reserves its worst case, about $0.13 to $0.15 (#1000); a run makes a few.
      caps: { runUsd: 4, dailyUsd: 8, workItemUsd: 8 },
      headless: { operator: "default-nb3-live" },
      environment: { allow: REFUSED_VARIABLES.filter((v) => process.env[v] !== undefined) },
      providers: {
        "vercel-ai-gateway": { limit: { kind: "key-budget", usd: 8 }, ...(baseURL && { baseURL }) },
      },
    },
    null,
    2,
  ),
);
process.env["ASSETGROVE_CONFIG"] = settingsPath;

const bibleDir = join(work, "bible");
await mkdir(bibleDir, { recursive: true });
const bible = join(bibleDir, "BIBLE.md");
// The lamplighter's reference and perspective sample: one of #914's test 3 renders of it.
await copyFile(
  join(ROOT, "bench", "best-vs-best", "poses", "default-pose-1.png"),
  join(bibleDir, "lamplighter.png"),
);
await writeFile(
  bible,
  bibleMarkdown({
    version: "default-nb3-1",
    referenceLicense: "NOASSERTION",
    palette: PALETTE,
    references: [{ path: "lamplighter.png", role: "subject", subject: "lamplighter" }],
    perspective: "lamplighter.png",
    subjects: { lamplighter: { description: SUBJECT } },
  }),
);
// Beside the work folder: pick refuses a target inside the settings and state directory.
const target = `${work}-game`;
if (!existsSync(target)) gitTarget(target);
const profile: TargetProfile = {
  format: "assetgrove-target-profile/2",
  name: "default-nb3",
  license: "MIT",
  frames: { width: 128, height: 128, maxEdge: 1024, durationMs: 120 },
  layout: {
    media: "assets/{{spec.assetId}}.{{output.extension}}",
    manifest: "manifests/{{spec.assetId}}.json",
  },
  manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
  review: { path: "review.status", pending: "pending" },
  library: { root: "assets", game: "default-nb3" },
};
const profilePath = join(work, "profile.json");
await writeFile(profilePath, JSON.stringify(profile, null, 2));
// The still and its edit use a full-size 1024x1024 frame, so the edit is checked at the size it comes
// back. A smaller sprite frame's edit is not fitted back to it on any route (#999), which is not what
// this proof measures.
const stillProfile = { ...profile, frames: { ...profile.frames, width: 1024, height: 1024 } };
const stillProfilePath = join(work, "profile-still.json");
await writeFile(stillProfilePath, JSON.stringify(stillProfile, null, 2));
const runs = join(work, "runs");

/** Settled cost per call since `from` lines of the ledger, by request. */
async function settlements(from: number): Promise<{ lines: number; calls: Attempt["calls"] }> {
  const path = join(state, "spend.jsonl");
  const lines = existsSync(path)
    ? (await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean)
    : [];
  const entries = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  // A settle line names its reservation by id; the route is on the reserve line.
  const routes = new Map(
    entries.filter((e) => e["op"] === "reserve").map((e) => [e["id"], String(e["route"] ?? "")]),
  );
  const calls = entries
    .slice(from)
    .filter((e) => e["op"] === "settle")
    .map((e) => ({
      route: routes.get(e["id"]) ?? "",
      ...(typeof e["requestId"] === "string" && { requestId: e["requestId"] }),
      costUsd: Number(e["costUsd"] ?? 0),
    }));
  return { lines: lines.length, calls };
}

const attempts: Attempt[] = [];

async function attempt(
  operation: string,
  args: (n: number) => string[],
  passed: (doc: Record<string, unknown>, code: number) => boolean,
  qa: (doc: Record<string, unknown>) => unknown,
  image: (doc: Record<string, unknown>) => string | undefined,
): Promise<Record<string, unknown>> {
  for (let n = 1; n <= ATTEMPTS; n++) {
    const before = await settlements(0);
    const argv = [...args(n), ...(DRY ? ["--dry-run"] : []), "--json"];
    const r = await cli(argv);
    let doc: Record<string, unknown>;
    try {
      doc = JSON.parse(r.stdout) as Record<string, unknown>;
    } catch {
      throw new Error(`${argv[0]} exited ${r.code}\n${r.stdout}\n${r.stderr}`);
    }
    if (DRY) {
      console.log(JSON.stringify(doc, null, 2).slice(0, 4000));
      return doc;
    }
    const after = await settlements(before.lines);
    const file = image(doc);
    const record: Attempt = {
      operation,
      command: argv[0] as string,
      attempt: n,
      exit: r.code,
      ...(typeof doc["runDir"] === "string" && { runDir: doc["runDir"] }),
      qa: qa(doc),
      calls: after.calls,
      costUsd: Math.round(after.calls.reduce((s, c) => s + c.costUsd, 0) * 1e6) / 1e6,
    };
    if (file !== undefined && existsSync(file)) {
      const name = `${operation}-${n}.png`;
      await copyFile(file, join(OUT, name));
      record.image = name;
    }
    attempts.push(record);
    console.log(`${operation} attempt ${n}: exit ${r.code}, $${record.costUsd}`);
    if (r.code !== 0 && r.code !== 5)
      throw new Error(`${argv[0]} exited ${r.code}\n${r.stdout}\n${r.stderr}`);
    if (passed(doc, r.code)) return doc;
  }
  throw new Error(`${operation}: no attempt passed QA in ${ATTEMPTS}`);
}

await mkdir(OUT, { recursive: true });
const candidates = (doc: Record<string, unknown>) =>
  (doc["candidates"] ?? []) as Array<Record<string, unknown>>;
const firstImage = (doc: Record<string, unknown>) => {
  const c = candidates(doc)[0];
  const runDir = doc["runDir"];
  return c && typeof runDir === "string" ? join(runDir, String(c["file"] ?? "c1.png")) : undefined;
};

// 1. still
const stillSpec = join(work, "still.json");
await writeFile(
  stillSpec,
  JSON.stringify({
    kind: "still",
    assetId: "lamplighter",
    subject: "lamplighter",
  }),
);
const still = await attempt(
  "still",
  (n) => [
    ...["stage", "--spec", stillSpec, "--bible", bible, "--profile", stillProfilePath],
    ...["--runs", runs, "--candidates", "1", "--round", String(n)],
  ],
  (doc) => candidates(doc).length > 0,
  (doc) => ({ candidates: candidates(doc), rejections: doc["rejections"] ?? [] }),
  firstImage,
);
const card = join(target, "assets", "lamplighter.md");
if (!DRY) {
  const picked = await cli([
    ...["pick", "--run", String(still["runDir"]), "--candidate", "c1", "--target", target],
    "--json",
  ]);
  if (picked.code !== 0) throw new Error(`pick exited ${picked.code}\n${picked.stdout}`);
}

// 2. edit
if (!DRY || existsSync(card))
  await attempt(
    "edit",
    (n) => [
      ...["request-change", card, "--region", "0%,0%,100%,40% : make the cap red"],
      ...["--runs", runs, "--candidates", "1", "--round", String(n)],
    ],
    (doc) => candidates(doc).length > 0,
    (doc) => ({
      job: doc["job"],
      candidates: candidates(doc),
      rejections: doc["rejections"] ?? [],
    }),
    firstImage,
  );

// 3. sheet
const sheetSpec = join(work, "walk.json");
await writeFile(
  sheetSpec,
  JSON.stringify({
    kind: "sprite-strip",
    assetId: "lamplighter",
    subject: "lamplighter",
    animationFamily: "walk",
    template: "walk",
    frames: { count: 6 },
  }),
);
await attempt(
  "sheet",
  (n) => [
    ...["generate-sheet", "--spec", sheetSpec, "--bible", bible, "--profile", profilePath],
    ...["--imports", join(work, "imports"), "--runs", runs, "--round", String(n)],
  ],
  (_doc, code) => code === 0,
  (doc) => ({ qa: doc["qa"] ?? doc["checks"] ?? null, failed: doc["failed"] ?? null }),
  // The imported sheet's contact sheet: its frames in a numbered row.
  (doc) =>
    typeof doc["importDir"] === "string" ? join(doc["importDir"], "contact.png") : undefined,
);

if (!DRY) {
  const total = Math.round(attempts.reduce((s, a) => s + a.costUsd, 0) * 1e6) / 1e6;
  await writeFile(
    join(OUT, "results.json"),
    `${JSON.stringify({ model: NB3, date: new Date().toISOString().slice(0, 10), totalUsd: total, attempts }, null, 2)}\n`,
  );
  console.log(`total $${total}`);
}
