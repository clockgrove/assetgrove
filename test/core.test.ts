// suite: must-have:reserve-before-call
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../src/budget.ts";
import { Caller } from "../src/calls.ts";
import { ScriptedProvider } from "../src/gateway/scripted.ts";
import { defaultRoutes } from "../src/routes.ts";
import { render, renderString } from "../src/template.ts";

test("the budget reserves against the cap and refuses what would exceed it", () => {
  const budget = new Budget(1);
  const a = budget.reserve(0.6);
  assert.throws(() => budget.reserve(0.5), BudgetExceededError);
  budget.settle(a, 0.2);
  assert.equal(budget.spentUsd, 0.2);
  assert.equal(budget.reservedUsd, 0);
  budget.settle(budget.reserve(0.8), 0.8);
  assert.throws(() => budget.reserve(0.01), /refused/);
  assert.throws(() => budget.settle(a, 0), /already settled/);
});

test("a call is reserved before the provider is called: one the cap refuses never reaches it", async () => {
  let calls = 0;
  const image = () => ({ images: [], costUsd: calls++ });
  const provider = new ScriptedProvider({ image, vision: image } as never, { providerId: "t" });
  const options = { provider, providerName: "t", budget: new Budget(0.01), routes: defaultRoutes };
  await assert.rejects(new Caller(options).image("still", "a fox", []), BudgetExceededError);
  assert.equal(calls, 0);
});

test("templates insert whole values, interpolate text, omit optional holes and refuse required ones", () => {
  const context = { spec: { id: "fern", frames: { count: 6 } } };
  assert.deepEqual(
    render(
      {
        id: "{{spec.id}}",
        frames: "{{spec.frames}}",
        label: "x-{{spec.id}}",
        gone: "{{spec.none?}}",
        list: ["{{spec.none?}}", 1],
      },
      context,
    ),
    { id: "fern", frames: { count: 6 }, label: "x-fern", list: [1] },
  );
  assert.equal(renderString("a/{{spec.frames.count}}.png", context), "a/6.png");
  assert.throws(() => render({ x: "{{spec.none}}" }, context), /"spec.none" is undefined/);
});
