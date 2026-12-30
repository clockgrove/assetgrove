import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "../../src/errors.ts";
import type { ProviderSettings } from "../../src/settings.ts";
import { TripoProvider } from "../../src/gateway/tripo.ts";
import { createProvider } from "../../src/providers/adapter.ts";
import { GLB, KEY, fake } from "../fixtures/tripo.ts";

function provider(f: { fetch: typeof fetch }, settings: ProviderSettings = {}) {
  return new TripoProvider({
    apiKey: KEY,
    ...(settings.usdPerCredit !== undefined && { usdPerCredit: settings.usdPerCredit }),
    fetch: f.fetch,
    sleep: async () => {},
    polling: { firstMs: 10, maxMs: 10 },
  });
}

const png = (view: string) => ({ view, mediaType: "image/png", bytes: new Uint8Array([1, 2, 3]) });

test("failures become ProviderError without the key", async () => {
  const f = fake({ statuses: ["failed"], errorCode: 2002 });
  await assert.rejects(
    provider(f).rigModel({ model: "tripo", source: "t", rigType: "biped" }),
    (error: Error) => {
      assert.ok(error instanceof ProviderError);
      assert.ok(!error.message.includes(KEY));
      return true;
    },
  );
});

test("the tripo adapter prices credits with the settings' usdPerCredit in its balance reading", async () => {
  const f = fake({});
  // The adapter's provider fetches through the global fetch it captures when it is made.
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.fetch;
  let tripo: TripoProvider;
  try {
    const configured = createProvider(
      "tripo",
      { keyEnv: "ASSETGROVE_TEST_TRIPO_KEY", usdPerCredit: 0.01 },
      { env: { ASSETGROVE_TEST_TRIPO_KEY: KEY } },
    );
    assert.ok(configured.provider instanceof TripoProvider);
    tripo = configured.provider;
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(await tripo.limitReading(), {
    balance: 12.5,
    unit: "credits",
    balanceUsd: 0.125,
    source: "tripo balance",
  });
  assert.equal(tripo.billing.paid, true);
  // The API host, then the host its models download from.
  assert.deepEqual(tripo.billing.hosts, ["openapi.tripo3d.ai", "openapi-dl.data.tripo3d.com"]);
});

test("callCost prices a task by its consumed credits at usdPerCredit, and spends nothing", async () => {
  const f = fake({ credit: 30 });
  const cost = await provider(f, { usdPerCredit: 0.01 }).callCost("task-1");
  assert.ok(Math.abs((cost ?? 0) - 0.3) < 1e-9);
  assert.deepEqual(
    f.calls.map((c) => [c.method, new URL(c.url).pathname]),
    [["GET", "/v3/tasks/task-1"]],
  );
  const billing = provider(f, { usdPerCredit: 0.01 }).billing;
  assert.equal(billing.reconcile, "lookup");
  assert.ok(billing.callCost);
});

test("callCost is undefined while the task runs, and null without a rate", async () => {
  for (const status of ["queued", "running", "unknown"])
    assert.equal(
      await provider(fake({ statuses: [status] }), { usdPerCredit: 0.01 }).callCost("task-1"),
      undefined,
    );
  assert.equal(await provider(fake({})).callCost("task-1"), null);
  assert.equal(
    await provider(fake({ statuses: ["failed"], credit: 0 }), {
      usdPerCredit: 0.01,
    }).callCost("task-1"),
    0,
  );
  assert.equal(await provider(fake({ statuses: ["failed"], credit: 0 })).callCost("task-1"), 0);
});

test("callCost is null for a task ID Tripo rejects, and a transport failure still throws", async () => {
  const f = fake({});
  const tripo = provider(f, { usdPerCredit: 0.01 });
  // The fake answers an unknown task with code 2001, HTTP 404.
  assert.equal(await tripo.callCost("task-gone"), null);
  const down = provider(
    {
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    },

    { usdPerCredit: 0.01 },
  );
  await assert.rejects(down.callCost("task-1"), ProviderError);
  const unauthorised = provider(
    {
      fetch: (async () =>
        new Response(JSON.stringify({ code: 1002, message: "bad key" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    },

    { usdPerCredit: 0.01 },
  );
  await assert.rejects(unauthorised.callCost("task-1"), ProviderError);
});

const modelRequest = { model: "tripo", views: [png("front")] };

test("job result downloads the glb, prices the credits, and carries the seed", async () => {
  const f = fake({});
  const result = await provider(f, { usdPerCredit: 0.01 }).jobs.model!.result("task-1", {
    ...modelRequest,
    seed: 9,
  });
  assert.deepEqual(result.glb, GLB);
  assert.equal(result.handle, "task-1");
  assert.equal(result.requestId, "task-1");
  assert.equal(result.seed, 9);
  assert.ok(Math.abs((result.costUsd ?? 0) - 0.3) < 1e-9);
});
