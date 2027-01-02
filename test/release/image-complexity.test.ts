import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { gatewayAdapter, openaiAdapter } from "../../src/providers/adapter.ts";
import { defaultRoutes, resolveRoute } from "../../src/routes.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { jobOf } from "../../src/runs/plan.ts";

test("OpenAI complexity enters the plan, sent options, provenance and journal key", async () => {
  for (const adapter of [gatewayAdapter, openaiAdapter]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "complexity-")));
    const model = (adapter === gatewayAdapter ? "openai/" : "") + "gpt-image-2.6-flare";
    const resolve = (complexity: string, name = model) =>
      resolveRoute(
        {
          roles: {
            image: {
              provider: "scripted",
              model: name,
              providerOptions: { openai: { complexity } },
            },
          },
          routes: {},
        },
        "still",
        [{ id: "scripted", adapter }],
      );
    assert.throws(() => resolve("auto"), { code: "route_unavailable" });
    assert.throws(() => resolve("low", model.replace("2.6", "2.5")), { code: "route_unavailable" });
    const sent: unknown[] = [];
    const provider = new ScriptedProvider({
      image: (q) => {
        sent.push(q.providerOptions?.["openai"]?.["complexity"]);
        return { images: [{ mediaType: "image/png", bytes: encodePng(createRaster(2, 2)) }] };
      },
      vision: () => ({ text: "" }),
    });
    for (const complexity of ["low", "medium", "medium"]) {
      const still = resolve(complexity);
      assert.equal(jobOf("still", still).providerOptions?.["openai"]?.["complexity"], complexity);
      const caller = new Caller({
        provider,
        providerName: "scripted",
        budget: new Budget(1),
        routes: { ...defaultRoutes, still },
      });
      await withRunScope({ journal: new Journal(dir, "r-0000000000000000") }, () =>
        caller.image("still", "paint", []),
      );
      assert.equal(caller.records[0]?.output?.requested.complexity, complexity);
    }
    assert.deepEqual(sent, ["low", "medium"]);
  }
});
