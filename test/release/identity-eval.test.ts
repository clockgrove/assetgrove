import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { evaluateIdentity } from "../../src/identity-eval.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const roots: string[] = [];
after(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

function png(): Uint8Array {
  const r = createRaster(16, 16);
  setPixel(r, 0, 0, [200, 100, 50, 255]);
  return encodePng(r);
}

/** A bible of the given world with two look-alike characters, `fox` and `kit`. */
async function bibleIn(root: string, folder: string, world: string): Promise<string> {
  const dir = join(root, folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "fox.png"), png());
  await writeFile(join(dir, "kit.png"), png());
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = world;
  const lock = (name: string, scarf: string) => ({
    version: `${name}-1`,
    approved: true as const,
    turnaround: `${name}.png`,
    signatureFeatures: [scarf],
    proportions: "two heads tall",
    palette: ["#c86432"],
  });
  data.identities = { fox: lock("fox", "green scarf"), kit: lock("kit", "blue scarf") };
  const path = join(dir, "BIBLE.md");
  await writeFile(path, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  return path;
}

async function fixture(cases: unknown[]) {
  const root = await mkdtemp(join(tmpdir(), "identity-eval-"));
  roots.push(root);
  await bibleIn(root, "woodland", "Woodland");

  for (const name of ["a"]) await writeFile(join(root, `${name}.png`), png());
  const casesPath = join(root, "cases.json");
  await writeFile(casesPath, JSON.stringify({ cases }));
  return { root, casesPath, woodland: join(root, "woodland", "BIBLE.md") };
}

const castProfile = syntheticProfile({ identity: { question: "cast" } });

test("a candidate left as a Git LFS pointer stops the eval before any provider call", async () => {
  const f = await fixture([
    { image: "a.png", subject: "fox", same: true },
    { image: "b.png", subject: "kit", same: false },
  ]);
  await writeFile(
    join(f.root, "b.png"),
    `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 42\n`,
  );
  const unexpected = (): never => assert.fail("evaluation called a provider");
  const scripted = new ScriptedProvider({ image: unexpected, vision: unexpected });
  await assert.rejects(
    evaluateIdentity({
      biblePath: f.woodland,
      casesPath: f.casesPath,
      profile: castProfile,
      routes: defaultRoutes,
      provider: scripted,
      providerName: "scripted",
      capUsd: 5,
    }),
    { name: "InputError" },
  );
  assert.equal(scripted.calls.length, 0);
});
