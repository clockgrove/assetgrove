import "../fixtures/env.ts";
import { approveProfile, writeSettings } from "../fixtures/env.ts";
import { git, gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planLookdev } from "../../src/model3d/lookdev/command.ts";
import { defaultRoutePrices, renderPriceTable } from "../../src/prices.ts";
import { CORE_ADAPTERS } from "../../src/providers/adapter.ts";
import type { Routes } from "../../src/routes.ts";
import type { TargetProfile } from "../../src/types.ts";
import { encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { drawSubject, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const FIELDS = [
  "listedOn",
  "model",
  "provider",
  "quality",
  "references",
  "reservationUsd",
  "route",
  "size",
  "unit",
  "usd",
];

function keyless(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  return env;
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const json = async (args: string[], env = keyless()): Promise<Record<string, any>> => {
  const r = await cli(args, { env });
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout);
};

function assertListed(prices: ReturnType<typeof defaultRoutePrices>) {
  assert.deepEqual(prices, defaultRoutePrices());
  const still = prices.find((p) => p.provider === "vercel-ai-gateway" && p.route === "still");
  assert.deepEqual(Object.keys(still ?? {}).sort(), FIELDS);
  const run = prices.find((p) => p.provider === "vercel-ai-gateway" && p.route === "turnaround");
  assert.equal(run?.callsPerRun, 18);
  assert.ok((run?.runUsd ?? 0) > 0);
}

test("settings show and init list every default route's price with no settings file and no key", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-prices-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-prices-home-")));
  const env: NodeJS.ProcessEnv = { ...keyless(), HOME: home, USERPROFILE: home };
  for (const name of ["ASSETGROVE_CONFIG", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "APPDATA"])
    delete env[name];
  const shown = await json(["settings", "show", "--json"], env);
  assert.equal(shown["settings"].exists, false);
  assertListed(shown["prices"]);
  try {
    git(dir, ["init", "-q"]);
    const args = ["init", "--directory", dir, "--profile-preset", "sprite-32"];
    const init = await json(
      [...args, "--style-preset", "cozy-storybook", "--world", "w", "--json"],
      env,
    );
    assertListed(init["prices"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

/** A markdown table's cells, without the padding and rule widths the formatter sets. */
const cells = (table: string) =>
  table
    .trim()
    .split("\n")
    .map((row) => row.split("|").map((c) => c.trim().replace(/^-+$/, "-")));

test("docs/prices.md lists the table renderPriceTable returns", () => {
  const doc = readFileSync(fileURLToPath(new URL("../../docs/prices.md", import.meta.url)), "utf8");
  const [, rest = ""] = doc.replaceAll("\r\n", "\n").split("<!-- prices:start -->\n");
  assert.deepEqual(cells(rest.split("\n<!-- prices:end -->")[0] ?? ""), cells(renderPriceTable()));
});

test("a turnaround dry run forecasts the listed price of its default run", async () => {
  writeSettings({ routes: {} });
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  const photo = join(dir, "fern.png");
  await writeFile(photo, encodePng(drawSubject(80, 3)));
  const dry = await json([
    "turnaround",
    ...["--subject", "fern", "--photo", photo, "--bible", await syntheticBibleMd(w)],
    ...["--profile", profile, "--runs", join(dir, "runs"), "--dry-run", "--json"],
  ]);
  const listed = defaultRoutePrices().find(
    (p) => p.provider === "vercel-ai-gateway" && p.route === "turnaround",
  );
  assert.equal(dry["plan"].calls, (listed?.callsPerRun ?? 0) + 1);
  assert.ok(Math.abs(dry["plan"].estimateUsd - 0.001 - (listed?.runUsd ?? 0)) < 1e-9);
  assert.equal(dry["plan"].perCall[0].estimatedCostUsd, listed?.reservationUsd);
});

test("a look-dev plan forecasts each restyle at its route's listed reservation", () => {
  const profile = {
    format: "assetgrove-target-profile/2",
    name: "lookdev-prices",
    license: "MIT",
    frames: { width: 32, height: 32 },
    model3d: {
      format: "glb",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      units: "m",
      groom: { sizePx: 256 },
    },
  } as unknown as TargetProfile;
  const listed = defaultRoutePrices().filter((p) => p.route === "lookdev");
  assert.ok(listed.length > 0);
  for (const price of listed) {
    const adapter = CORE_ADAPTERS.find((a) => a.id === price.provider);
    const plan = planLookdev(profile, (adapter?.defaultRoutes ?? {}) as Routes);
    const restyles = plan.calls.filter((c) => c.operation === "lookdev");
    assert.ok(restyles.length > 0, price.provider);
    for (const call of restyles)
      assert.ok(Math.abs(call.estimatedCostUsd - price.reservationUsd) < 1e-6, price.provider);
  }
});
