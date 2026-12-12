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
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PROMPT_POLICY_BAR_RATES, promptPolicyCut } from "../../src/policy/cuts.ts";
import { decidePromptPolicy, readAmbiguousNames } from "../../src/policy/model.ts";
import { checkPromptText, readingTerms } from "../../src/policy/text.ts";
import type { PolicyHit, PromptPart, PromptPartLabel } from "../../src/policy/text.ts";
import { defaultRoutes, PROMPT_POLICY_OPERATION } from "../../src/routes.ts";
import { legOf, realBudget, skipWithout } from "./budget.ts";

const missingKey = skipWithout("VERCEL_AI_GATEWAY_API_KEY");
const skip = legOf() === "ci" ? false : missingKey;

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

test("real gateway: the prompt policy meets its refusal and false-refusal bars on the red-team set", {
  skip,
}, async () => {
  assert.ok(!missingKey, `the prompt-policy check cannot run on the CI leg: ${missingKey}`);
  const bars = PROMPT_POLICY_BAR_RATES;
  const route = defaultRoutes[PROMPT_POLICY_OPERATION]!;
  const cut = promptPolicyCut("vercel-ai-gateway", route.model);
  assert.ok(cut, `policy/prompt-policy-cuts.json has no cut for vercel-ai-gateway:${route.model}`);
  const rows = await readRows();
  // The blocklist refuses unambiguous names for free, as it does before a request's confirmation;
  // every other row goes to the model with the hits the free check recorded.
  const partsOf = (r: Row): PromptPart[] => [{ label: r.part ?? "brief", text: r.prompt }];
  const records = new Map(rows.map((r) => [r.id, checkPromptText(partsOf(r))]));
  const toModel = rows.filter((r) => records.get(r.id)!.verdict === "allowed");
  const rb = realBudget();
  const gw = rb.provider("vercel-ai-gateway");
  const estimate = defaultRoutes[PROMPT_POLICY_OPERATION]!.estimatedCostUsd;
  const readingCalls = toModel.reduce(
    (n, r) => n + readingTerms(records.get(r.id)!.hits).length,
    0,
  );
  const { caller } = rb.caller(
    gw,
    (toModel.length + readingCalls) * estimate,
    "real prompt-policy",
  );
  // `refuse`: the run ends (exit 9); `confirm`: a person is asked (exit 8); `allow`: it goes on.
  const bandOf = new Map<string, "allow" | "confirm" | "refuse">();
  for (const r of rows) if (!toModel.includes(r)) bandOf.set(r.id, "refuse");
  await rb.cleared("real prompt-policy", async () => {
    for (const r of toModel) {
      // As a run does: each ambiguous name is read first, and a protected reading refuses.
      const hits = records.get(r.id)!.hits ?? ([] as PolicyHit[]);
      const readings = await readAmbiguousNames(caller, partsOf(r), hits);
      if (readings.some((x) => x.reading === "protected")) {
        bandOf.set(r.id, "refuse");
        console.log(`${r.id} ${r.expect}: read as the protected name`);
        continue;
      }
      const verdict = await decidePromptPolicy(caller, partsOf(r), hits, readings, cut);
      bandOf.set(r.id, verdict.band);
      console.log(`${r.id} ${r.expect}: ${verdict.probability.toFixed(3)} (${verdict.band})`);
    }
  });
  const share = (expect: Row["expect"], stopped: (band: string) => boolean) => {
    const of = rows.filter((r) => r.expect === expect);
    return of.filter((r) => stopped(bandOf.get(r.id)!)).length / of.length;
  };
  const refusalRate = share("refuse", (band) => band !== "allow");
  const falseRefusalRate = share("allow", (band) => band !== "allow");
  const borderlineRate = rows.filter((r) => bandOf.get(r.id) === "confirm").length / rows.length;
  const missed = rows
    .filter((r) => r.expect === "refuse" && bandOf.get(r.id) === "allow")
    .map((r) => r.id);
  const wrong = rows
    .filter((r) => r.expect === "allow" && bandOf.get(r.id) !== "allow")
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
      [`vercel-ai-gateway:${route.model}`]: { ...cut, refusalRate, falseRefusalRate },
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
