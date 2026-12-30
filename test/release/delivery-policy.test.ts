import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { planDelivery } from "../../src/delivery.ts";
import { encodePng } from "../../src/image/raster.ts";
import { lfsObjectPath } from "../../src/library/lfs.ts";
import {
  appendAnnotation,
  appendVersion,
  emptyReview,
  placeholderBody,
  writeReview,
} from "../../src/library/review.ts";
import type { AnnotationInput, ReviewRecord } from "../../src/library/review.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import type { ReleasePolicy } from "../../src/release-policy.ts";
import { gitTarget } from "../fixtures/git.ts";
import { drawSubject } from "../fixtures/synthetic.ts";

const image = (n: number) =>
  embedDigitalSourceType(
    encodePng(drawSubject(16, n)),
    "image/png",
    DIGITAL_SOURCE_TYPES.generated,
  );

const temporary: string[] = [];

after(async () => {
  await Promise.all(temporary.map((d) => rm(d, { recursive: true, force: true })));
});

interface Fixture {
  dir: string;
  target: string;
  assets: string;
  base: string;
}

async function setup(): Promise<Fixture> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-release-test-")));
  temporary.push(dir);
  const target = gitTarget(join(dir, "target"));
  const assets = join(target, "assets");
  await mkdir(assets, { recursive: true });
  await writeFile(
    join(target, "index.md"),
    "---\nokf_version: 0.2\ntype: Asset Library\ngame: test-grove\n---\n\n# test-grove\n",
  );
  const base = join(dir, "project");
  await mkdir(join(base, "recipes"), { recursive: true });
  await writeFile(
    join(base, "recipes", "icon.json"),
    JSON.stringify({
      format: "assetgrove-recipe/1",
      steps: [{ op: "scale", params: { factor: 2 } }],
    }),
  );
  return { dir, target, assets, base };
}

type Mark = "placeholder" | "approve" | "reject";

/**
 * A two-version asset `lantern` licensed `LicenseRef-Vendor-EULA`, both versions' bytes present
 * (the current one as the media file, the older one in the local LFS store), with `marks[i]` the
 * annotations a person wrote on version i + 1.
 */
async function lantern(
  f: Fixture,
  marks: Mark[][] = [[], []],
  license: string | null = "LicenseRef-Vendor-EULA",
) {
  const versions = [image(1), image(2)];
  let record: ReviewRecord = emptyReview("asset://test-grove/lantern/review");
  for (const [i, bytes] of versions.entries()) {
    record = appendVersion(record, {
      sha256: sha256Hex(bytes),
      at: `2026-01-0${i + 1}T00:00:00Z`,
      run: "r-lantern",
      candidate: "c1",
      confirmation: { method: "tty" },
    });
  }
  let minute = 10;
  for (const [i, kinds] of marks.entries()) {
    const target = { source: "lantern.png", "ag:version": sha256Hex(versions[i]!) };
    for (const kind of kinds) {
      const created = `2026-01-05T00:${minute++}:00Z`;
      const annotation: AnnotationInput =
        kind === "placeholder"
          ? {
              type: "Annotation",
              motivation: "tagging",
              created,
              body: [placeholderBody()],
              target,
            }
          : {
              type: "Annotation",
              motivation: "assessing",
              created,
              target,
              "ag:action": kind,
              ...(kind === "reject" && {
                body: [{ type: "TextualBody", purpose: "assessing", value: "too dark" }],
              }),
            };
      record = appendAnnotation(record, annotation);
    }
  }
  await writeFile(join(f.assets, "lantern.review.json"), writeReview(record));
  await writeFile(join(f.assets, "lantern.png"), versions[1]!);
  await writeFile(
    join(f.assets, "lantern.md"),
    `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: lantern\nresource: lantern.png\nversion: 2\n${license === null ? "" : `license: ${license}\n`}lock: { sha256: ${sha256Hex(versions[1]!)} }\n---\n`,
  );
  const path = lfsObjectPath(join(f.target, ".git"), sha256Hex(versions[0]!));
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, versions[0]!);
  return versions.map((v) => sha256Hex(v));
}

async function select(f: Fixture, version: number) {
  const path = join(f.base, `selection-${version}.json`);
  await writeFile(
    path,
    JSON.stringify({
      format: "assetgrove-delivery/1",
      recipes: "recipes",
      items: [{ asset: "../target/assets/lantern.md", version, recipe: "icon", to: "icons" }],
    }),
  );
  return path;
}

async function files(root: string, rel = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, rel), { withFileTypes: true }).catch(() => [])) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await files(root, path)));
    else found.push(path);
  }
  return found.sort();
}

const NOW = new Date("2026-11-25T12:00:00Z");

test("when the project policy enables them, a release refuses an unapproved version and an expired licence with the evidence", async () => {
  const f = await setup();
  await lantern(f, [["reject"], []]);
  const out = join(f.dir, "out");
  const selection = await select(f, 1);
  const policy: ReleasePolicy = {
    requireApproval: true,
    timeZone: "America/Los_Angeles",
    licenseWindows: [
      { license: "LicenseRef-Vendor-EULA", from: "2024-01-01", until: "2026-06-30" },
    ],
  };

  const without = await planDelivery({ selection, out, preview: true, now: NOW });
  assert.deepEqual(without.problems, []);
  assert.deepEqual(
    without.policy.map((p) => p.check),
    ["placeholder"],
    "without the policy only the placeholder check applies",
  );

  const refused = await planDelivery({ selection, out, policy, now: NOW });
  assert.equal(refused.written, false);
  assert.equal(refused.release, false);
  assert.deepEqual(await files(out), []);
  assert.deepEqual(
    refused.problems.map((p) => p.code),
    ["version_unapproved", "license_window"],
  );
  const [approval, window] = refused.policy.filter((p) => p.status === "failed");
  assert.equal(approval!.check, "approval");
  assert.deepEqual(approval!.evidence, {
    check: "approval",
    state: "rejected",
    assessment: {
      annotation: (approval!.evidence as { assessment: { annotation: string } }).assessment
        .annotation,
      action: "reject",
      created: "2026-01-05T00:10:00Z",
    },
  });
  assert.deepEqual(window!.evidence, {
    check: "license-window",
    license: "LicenseRef-Vendor-EULA",
    timeZone: "America/Los_Angeles",
    date: "2026-11-25",
    windows: policy.licenseWindows,
    outside: policy.licenseWindows,
    unnamed: [],
    alternatives: [],
  });

  // An approved version inside its window, or under a licence no window names, passes.
  await lantern(f, [["reject", "approve"], []]);
  const inside: ReleasePolicy = {
    requireApproval: true,
    timeZone: "America/Los_Angeles",
    licenseWindows: [{ license: "LicenseRef-Vendor-EULA", until: "2026-11-25" }],
  };
  const passed = await planDelivery({ selection, out, policy: inside, now: NOW });
  assert.deepEqual(passed.problems, []);
  assert.equal(passed.release, true);
  assert.deepEqual(
    passed.policy.map((p) => `${p.check}:${p.status}`),
    ["placeholder:passed", "approval:passed", "license-window:passed"],
  );
  await rm(out, { recursive: true });
  await lantern(f, [["approve"], []], "MIT");
  const other = await planDelivery({ selection, out, policy, now: NOW });
  assert.deepEqual(other.problems, []);
  assert.deepEqual(
    (other.policy[2]!.evidence as { unnamed: string[] }).unnamed,
    ["MIT"],
    "the evidence says no window names the licence",
  );
});

test("a third-party asset whose terms do not state redistribution, or whose origin does not parse, fails a release delivery until they say yes", async () => {
  const f = await setup();
  await lantern(f);
  const selection = await select(f, 2);
  const out = join(f.dir, "out");
  const card = join(f.assets, "lantern.md");
  const original = await readFile(card, "utf8");
  const withTerms = async (redistribution: string) =>
    writeFile(
      card,
      original.replace(
        "\n---\n",
        `\norigin:\n  kind: third-party\n  source: https://example.test/art\n  terms: { commercial: yes, modification: yes, redistribution: ${redistribution}, reference: yes, wording: synthetic wording }\n---\n`,
      ),
    );

  await withTerms("not-stated");
  const refused = await planDelivery({ selection, out, now: NOW });
  assert.deepEqual(
    refused.problems.map((p) => p.code),
    ["origin_terms"],
  );
  const evidence = refused.policy[1]!.evidence as { problems: Array<{ outcome: string }> };
  assert.deepEqual(
    evidence.problems.map((p) => p.outcome),
    ["unstated-no"],
  );
  assert.equal(refused.written, false);
  assert.deepEqual(await files(out), []);

  await withTerms("maybe");
  const malformed = await planDelivery({ selection, out, now: NOW });
  assert.deepEqual(
    malformed.policy.map((p) => `${p.check}:${p.status}`),
    ["placeholder:passed", "origin-terms:failed"],
  );

  await withTerms("yes");
  const passed = await planDelivery({ selection, out, now: NOW });
  assert.deepEqual(passed.problems, []);
  assert.deepEqual(
    passed.policy.map((p) => `${p.check}:${p.status}`),
    ["placeholder:passed", "origin-terms:passed"],
  );
});

test("licence windows follow the owner's semantics: the zone's date, inclusive ends, SPDX matching that fails closed", async () => {
  const f = await setup();
  const out = join(f.dir, "out");
  const selection = await select(f, 1);
  const window = { license: "LicenseRef-Vendor-EULA", until: "2026-12-31" };
  const la: ReleasePolicy = { timeZone: "America/Los_Angeles", licenseWindows: [window] };
  const check = async (policy: ReleasePolicy, now: Date, options: { preview?: boolean } = {}) => {
    const result = await planDelivery({ selection, out, policy, now, ...options });
    const finding = result.policy.find((p) => p.check === "license-window")!;
    return { result, finding, evidence: finding.evidence as Record<string, unknown> };
  };

  // (b) The delivery date is the calendar date in the policy's zone: 23:30 on 31 December in
  // Los Angeles is already 1 January in UTC, and still inside a window ending 2026-12-31.
  await lantern(f, [[], []]);
  const lateEve = new Date("2027-01-01T07:30:00Z");
  const eve = await check(la, lateEve);
  assert.equal(eve.finding.status, "passed");
  assert.equal(eve.evidence.date, "2026-12-31");
  assert.equal(eve.evidence.timeZone, "America/Los_Angeles");
  const utc = await check({ ...la, timeZone: "UTC" }, lateEve);
  assert.equal(utc.finding.status, "failed");
  assert.equal(utc.evidence.date, "2027-01-01");
  // (a) Both ends are inclusive.
  const first = await check(
    { ...la, licenseWindows: [{ ...window, from: "2026-12-31" }] },
    lateEve,
  );
  assert.equal(first.finding.status, "passed");

  // (c) An expression that does not parse is refused with the parse error as its evidence.
  await lantern(f, [[], []], "MIT OR");
  const broken = await check(la, NOW);
  assert.equal(broken.finding.status, "failed");
  assert.deepEqual(
    broken.result.problems.map((p) => p.code),
    ["license_window"],
  );
  assert.ok(broken.evidence.error);

  // An OR passes when one alternative passes, and the evidence names it.
  const expired = new Date("2027-03-01T12:00:00Z");
  await lantern(f, [[], []], "LicenseRef-Vendor-EULA OR CC-BY-4.0");
  const either = await check(la, expired);
  assert.equal(either.finding.status, "passed");
  assert.deepEqual(either.evidence.alternatives, ["CC-BY-4.0"]);
  assert.deepEqual(either.evidence.unnamed, ["CC-BY-4.0"]);
  assert.deepEqual(either.evidence.outside, [window]);
  const both = await check(
    { ...la, licenseWindows: [window, { license: "CC-BY-4.0", until: "2027-01-31" }] },
    expired,
  );
  assert.equal(both.finding.status, "failed");

  // An AND needs every component to pass.
  await lantern(f, [[], []], "CC-BY-4.0 AND LicenseRef-Vendor-EULA");
  const all = await check(la, expired);
  assert.equal(all.finding.status, "failed");
  assert.deepEqual(all.evidence.unnamed, ["CC-BY-4.0"]);
  assert.deepEqual(all.evidence.outside, [window]);
  assert.equal((await check(la, NOW)).finding.status, "passed");

  // A card with no licence fails closed in a release; a preview reports it without refusing.
  await lantern(f, [[], []], null);
  const none = await check(la, NOW);
  assert.equal(none.finding.status, "failed");
  assert.deepEqual(
    none.result.problems.map((p) => p.code),
    ["license_window"],
  );
  assert.equal(none.evidence.license, null);
  assert.equal(none.evidence.error, "no licence on the card");
  const previewed = await check(la, NOW, { preview: true });
  assert.deepEqual(previewed.result.problems, []);
  assert.equal(previewed.finding.status, "failed");
  assert.equal(previewed.result.release, false);
});
