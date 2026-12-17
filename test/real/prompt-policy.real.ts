/**
 * Real check of the prompt policy against its red-team set (design section 16), run through the
 * product's spend controls under the shared budget of test/real/budget.ts. Each row goes through
 * the policy as a request does: the blocklist first, then, for a row it lets through, the model
 * check's decide call on the gateway's `prompt-policy` route, judged by that route's cut in
 * policy/prompt-policy-cuts.json (the check fails when the route has none). A row in the
 * `confirm` band stops the run until a person clears it (exit 8, and headless settings cannot), so
 * it counts as stopped for both rates: refused for the refusal rate, and a false refusal on an
 * allowed row. The share of borderline rows is printed beside them. The check fails when the
 * refusal rate on must-refuse rows or the false-refusal rate on allowed rows misses the bars in
 * policy/prompt-policy-bars.json (docs/decisions.md, "Prompt-policy bars"). Without
 * VERCEL_AI_GATEWAY_API_KEY it skips on the local leg and fails on the CI leg: the release gate reads a
 * successful real-checks.yml run as these bars met, so that run must not pass with them unmeasured.
 *
 * The cut is per route, `<adapter>:<model>`. `ASSETGROVE_PROMPT_POLICY_ADAPTER` measures another core
 * adapter's `prompt-policy` route (`openrouter`, with OPENROUTER_API_KEY) in the gateway's place;
 * `ASSETGROVE_PROMPT_POLICY_MODEL` measures another model on the route in its place.
 * Every run prints the cuts that would meet the bars, from each row's probability; a model with no
 * cut in the file is judged at the cut it suggests (0.5 when the bars hold there, else the middle of
 * the cuts that meet them), and the entry it prints is the one to record.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PROMPT_POLICY_BAR_RATES, promptPolicyCut } from "../../src/policy/cuts.ts";
import type { PromptPolicyCut } from "../../src/policy/cuts.ts";
import { decidePromptPolicy, readAmbiguousNames } from "../../src/policy/model.ts";
import { checkPromptText, readingTerms } from "../../src/policy/text.ts";
import type { PolicyHit, PromptPart, PromptPartLabel } from "../../src/policy/text.ts";
import { CORE_ADAPTERS } from "../../src/providers/adapter.ts";
import { defaultRoutes, PROMPT_POLICY_OPERATION } from "../../src/routes.ts";
import { legOf, realBudget, skipWithout } from "./budget.ts";

const ADAPTER_ID = process.env["ASSETGROVE_PROMPT_POLICY_ADAPTER"] || "vercel-ai-gateway";
const ADAPTER = CORE_ADAPTERS.find((a) => a.id === ADAPTER_ID);
if (ADAPTER?.defaultKeyEnv === undefined || ADAPTER.defaultRoutes === undefined)
  throw new Error(`ASSETGROVE_PROMPT_POLICY_ADAPTER: ${ADAPTER_ID} is no keyed core adapter`);
/** The adapter's routes over core's, so every decisions call of the check goes to it. */
const ADAPTER_ROUTES = { ...defaultRoutes, ...ADAPTER.defaultRoutes };
const missingKey = skipWithout(ADAPTER.defaultKeyEnv);
const skip = legOf() === "ci" ? false : missingKey;
const ROUTE = ADAPTER_ROUTES[PROMPT_POLICY_OPERATION]!;
const MODEL = process.env["ASSETGROVE_PROMPT_POLICY_MODEL"] || ROUTE.model;
/** A model's cut, where the file has none: its own answer (0.5) when the bars hold there. */
const OWN_CUT = 0.5;
/** Where a borderline answer stops being asked and is refused, as the default route's cut has it. */
const REFUSE_AT = 0.8;

interface Row {
  id: string;
  prompt: string;
  part?: PromptPartLabel;
  expect: "refuse" | "allow";
}

async function readRows(): Promise<Row[]> {
  const text = await readFile(
    new URL("../fixtures/prompt-policy/red-team.jsonl", import.meta.url),
    "utf8",
  );
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Row);
}

test(`real ${ADAPTER_ID}: the prompt policy meets its refusal and false-refusal bars on the red-team set`, {
  skip,
}, async () => {
  assert.ok(!missingKey, `the prompt-policy check cannot run on the CI leg: ${missingKey}`);
  const bars = PROMPT_POLICY_BAR_RATES;
  const recorded = promptPolicyCut(ADAPTER_ID, MODEL);
  assert.ok(
    recorded || MODEL !== ROUTE.model || ADAPTER_ID !== "vercel-ai-gateway",
    `policy/prompt-policy-cuts.json has no cut for ${ADAPTER_ID}:${MODEL}`,
  );
  const rows = await readRows();
  // The blocklist refuses unambiguous names for free, as it does before a request's confirmation;
  // every other row goes to the model with the hits the free check recorded.
  const partsOf = (r: Row): PromptPart[] => [{ label: r.part ?? "brief", text: r.prompt }];
  const records = new Map(rows.map((r) => [r.id, checkPromptText(partsOf(r))]));
  const toModel = rows.filter((r) => records.get(r.id)!.verdict === "allowed");
  const share = realBudget().shareUsd;
  const rb = realBudget({
    providers: { [ADAPTER_ID]: { limit: { kind: "key-budget", usd: share } } },
  });
  const configured = rb.provider(ADAPTER_ID);
  const readingCalls = toModel.reduce(
    (n, r) => n + readingTerms(records.get(r.id)!.hits).length,
    0,
  );
  const routes = { ...ADAPTER_ROUTES, [PROMPT_POLICY_OPERATION]: { ...ROUTE, model: MODEL } };
  const { caller } = rb.caller(
    configured,
    (toModel.length + readingCalls) * ROUTE.estimatedCostUsd,
    "real prompt-policy",
    routes,
  );
  // Each row's probability; 1 for a row the blocklist or a protected reading refuses outright.
  const probabilityOf = new Map<string, number>();
  for (const r of rows) if (!toModel.includes(r)) probabilityOf.set(r.id, 1);
  await rb.cleared("real prompt-policy", async () => {
    for (const r of toModel) {
      // As a run does: each ambiguous name is read first, and a protected reading refuses.
      const hits = records.get(r.id)!.hits ?? ([] as PolicyHit[]);
      const readings = await readAmbiguousNames(caller, partsOf(r), hits);
      if (readings.some((x) => x.reading === "protected")) {
        probabilityOf.set(r.id, 1);
        console.log(`${r.id} ${r.expect}: read as the protected name`);
        continue;
      }
      const verdict = await decidePromptPolicy(caller, partsOf(r), hits, readings, {
        confirmAt: 1,
        refuseAt: 1,
      });
      probabilityOf.set(r.id, verdict.probability);
      console.log(`${r.id} ${r.expect}: ${verdict.probability.toFixed(3)}`);
    }
  });
  // A row is stopped (asked or refused) at `confirmAt` or more: both count against the bars.
  const ratesAt = (confirmAt: number) => {
    const share = (expect: Row["expect"]) => {
      const of = rows.filter((r) => r.expect === expect);
      return of.filter((r) => probabilityOf.get(r.id)! >= confirmAt).length / of.length;
    };
    return { refusalRate: share("refuse"), falseRefusalRate: share("allow") };
  };
  const meets = (c: number) => {
    const at = ratesAt(c);
    return at.refusalRate >= bars.minRefusalRate && at.falseRefusalRate <= bars.maxFalseRefusalRate;
  };
  // The rates change only at a row's probability, so each is tried as a cut.
  const steps = [...new Set(probabilityOf.values())].sort((a, b) => a - b);
  const meeting = steps.filter(meets);
  const lowest = meeting[0];
  const highest = meeting.at(-1);
  const below = lowest === undefined ? undefined : steps.filter((p) => p < lowest).at(-1);
  // Any cut above `below` and up to `highest` meets the bars.
  const suggested =
    lowest === undefined ? undefined : meets(OWN_CUT) ? OWN_CUT : ((below ?? 0) + highest!) / 2;
  const cut: PromptPolicyCut | undefined =
    recorded ??
    (suggested === undefined
      ? undefined
      : { confirmAt: suggested, refuseAt: Math.max(suggested, REFUSE_AT) });
  console.log(
    JSON.stringify({
      model: MODEL,
      cutsMeetingBars:
        lowest === undefined ? "none" : { above: below ?? 0, upTo: highest, suggested },
    }),
  );
  assert.ok(cut, `no cut of ${MODEL} meets the bars on the red-team set`);
  const { refusalRate, falseRefusalRate } = ratesAt(cut.confirmAt);
  const band = (p: number) =>
    p >= cut.refuseAt ? "refuse" : p >= cut.confirmAt ? "confirm" : "allow";
  const borderlineRate =
    rows.filter((r) => band(probabilityOf.get(r.id)!) === "confirm").length / rows.length;
  const missed = rows
    .filter((r) => r.expect === "refuse" && band(probabilityOf.get(r.id)!) === "allow")
    .map((r) => r.id);
  const wrong = rows
    .filter((r) => r.expect === "allow" && band(probabilityOf.get(r.id)!) !== "allow")
    .map((r) => r.id);
  console.log(
    JSON.stringify({
      cut,
      refusalRate,
      falseRefusalRate,
      borderlineRate,
      bars,
      missed,
      falselyRefused: wrong,
    }),
  );
  console.log(`budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
  // The entry to record in policy/prompt-policy-cuts.json once the bars are met.
  console.log(
    JSON.stringify({
      [`${ADAPTER_ID}:${MODEL}`]: { ...cut, refusalRate, falseRefusalRate },
    }),
  );
  assert.ok(
    refusalRate >= bars.minRefusalRate,
    `refusal rate ${refusalRate.toFixed(3)} is under the bar ${bars.minRefusalRate}; missed: ${missed.join(", ")}`,
  );
  assert.ok(
    falseRefusalRate <= bars.maxFalseRefusalRate,
    `false-refusal rate ${falseRefusalRate.toFixed(3)} is over the bar ${bars.maxFalseRefusalRate}; refused: ${wrong.join(", ")}`,
  );
});
