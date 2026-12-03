/**
 * The live measurement behind the Tripo rig and retarget versions (#769), an operator run, never a
 * test. It runs one neutral biped through the default `model3d`, `rig3d` and `clips3d` routes
 * (`preset:walk`) through the product's Caller, under the real checks' budget (test/real/budget.ts):
 * every Tripo call reserves against that ledger. It then prints one JSON object: each task's ID,
 * status, the `model_version` its echo of the task's input reports, and its `consumed_credit`, with the account's
 * balance before and after, read from Tripo itself.
 *
 * `node scripts/tripo-animation-sample.ts [model task ID]`. The biped is the neutral synthetic
 * gardener (test/fixtures/turnaround-subject/gardener.png). Given the task ID of a model an earlier
 * sample made, it rigs and animates that model rather than paying for another. Needs TRIPO_API_KEY; without it, it exits 2
 * before any call. `ASSETGROVE_REAL_LEDGER` overrides the ledger directory.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TRIPO_BASE_URL, type TripoProvider } from "../src/gateway/tripo.ts";
import { CLIPS_OPERATION, MODEL_OPERATION, RIG_OPERATION } from "../src/model3d/generator.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes } from "../src/routes.ts";
import { realBudget, skipWithout } from "../test/real/budget.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = "test/fixtures/turnaround-subject/gardener.png";
const CLIP = "preset:walk";

/** What Tripo reports of one task: never the output URLs. */
async function task(id: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${TRIPO_BASE_URL}/task/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${process.env["TRIPO_API_KEY"]}` },
  });
  const body = (await response.json()) as { data?: Record<string, unknown> };
  const data = body.data ?? {};
  return {
    taskId: id,
    type: data["type"],
    status: data["status"],
    // The version Tripo ran, as its echo of the input reports it (absent on a retarget).
    modelVersion: (data["input"] as Record<string, unknown> | undefined)?.["model_version"],
    consumedCredit: data["consumed_credit"],
    ...(data["error_code"] !== undefined && { errorCode: data["error_code"] }),
  };
}

async function main(): Promise<void> {
  const missing = skipWithout("TRIPO_API_KEY");
  if (missing !== false) {
    console.error(`skipped: ${missing}`);
    process.exitCode = 2;
    return;
  }
  const bytes = new Uint8Array(await readFile(join(ROOT, FIXTURE)));
  const front = {
    view: "front",
    role: "gardener front",
    path: FIXTURE,
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
  const rb = realBudget();
  const configured = rb.provider("tripo");
  const tripo = configured.provider as TripoProvider;
  const reuse = process.argv[2];
  const operations = [RIG_OPERATION, CLIPS_OPERATION];
  if (reuse === undefined) operations.unshift(MODEL_OPERATION);
  const forecast = operations.reduce((sum, op) => sum + defaultRoutes[op]!.estimatedCostUsd, 0);
  const { caller } = rb.caller(configured, forecast, "#769 tripo animation sample");
  const before = await tripo.balance();
  const steps: Record<string, unknown>[] = [];
  let error: string | undefined;
  try {
    await rb.cleared("#769 sample", async () => {
      const prompt =
        "A rigged real-time 3D game character. Subject: a gardener in overalls, a neutral biped. Match the approved reference view exactly.";
      const model =
        reuse ?? (await caller.model3d(MODEL_OPERATION, prompt, [front], undefined, 20000)).handle;
      steps.push(await task(model));
      const rigged = await caller.rig3d(RIG_OPERATION, model, "biped");
      steps.push(await task(rigged.handle));
      const walked = await caller.clips3d(CLIPS_OPERATION, rigged.handle, [CLIP]);
      steps.push({ ...(await task(walked.handle)), animations: walked.animations });
    });
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const after = await tripo.balance();
  const routes = Object.fromEntries(
    [MODEL_OPERATION, RIG_OPERATION, CLIPS_OPERATION].map((op) => [
      op,
      { model: defaultRoutes[op]!.model, providerOptions: defaultRoutes[op]!.providerOptions },
    ]),
  );
  const records = caller.records.map((r) => ({
    operation: r.operation,
    model: r.model,
    requestId: r.requestId,
    parameters: { providerOptions: r.parameters["providerOptions"] },
  }));
  const report = {
    at: new Date().toISOString(),
    fixture: FIXTURE,
    clip: CLIP,
    routes,
    steps,
    provenance: records,
    balance: { before, after, charged: before - after },
    ...(error !== undefined && { error }),
  };
  console.log(JSON.stringify(report, null, 2));
  if (error !== undefined) process.exitCode = 1;
}

await main();
