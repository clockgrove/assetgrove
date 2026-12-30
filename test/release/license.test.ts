import "../fixtures/env.ts";

import assert from "node:assert/strict";

import { test } from "node:test";

import {
  combineGrants,
  requireLicensable,
  LicenseError,
  licenseDecision,
} from "../../src/license.ts";

import type { OutputGrant, Provenance, TargetProfile } from "../../src/types.ts";

import { syntheticProfile } from "../fixtures/synthetic.ts";

/** Meshy's free plan: CC BY 4.0, commercial use with credit. */
const CC_BY: OutputGrant = {
  license: "CC-BY-4.0",
  plan: "free",
  commercial: true,
  relabel: false,
  attribution: "Model by Meshy (meshy.ai)",
};
/** Tripo's free plan: Tripo keeps all rights, no commercial use. */
const NON_COMMERCIAL: OutputGrant = {
  license: "LicenseRef-tripo-free",
  plan: "free",
  commercial: false,
  relabel: false,
};
const OWNED: OutputGrant = {
  license: "LicenseRef-meshy-pro",
  plan: "pro",
  commercial: true,
  relabel: true,
};

test("the most restrictive grant wins when calls combine", () => {
  assert.equal(combineGrants([]), undefined);
  assert.deepEqual(combineGrants([OWNED, OWNED]), OWNED);
  assert.deepEqual(combineGrants([OWNED, CC_BY]), {
    license: "CC-BY-4.0",
    plan: "pro + free",
    commercial: true,
    relabel: false,
    attribution: CC_BY.attribution,
  });
  const all = combineGrants([CC_BY, NON_COMMERCIAL, OWNED])!;
  assert.equal(all.license, NON_COMMERCIAL.license);
  assert.equal(all.commercial, false);
  assert.equal(all.relabel, false);
  assert.equal(all.attribution, CC_BY.attribution);
});

test("a non-exclusive grant makes the combined grant non-exclusive; terms that say nothing leave it absent", () => {
  const elevenlabs: OutputGrant = { ...OWNED, plan: "pro", exclusive: false };
  assert.equal(combineGrants([OWNED, elevenlabs])!.exclusive, false);
  assert.equal(combineGrants([elevenlabs, { ...OWNED, exclusive: true }])!.exclusive, false);
  assert.equal(combineGrants([{ ...OWNED, exclusive: true }])!.exclusive, true);
  assert.equal("exclusive" in combineGrants([OWNED, { ...OWNED, exclusive: true }])!, false);
  assert.equal("exclusive" in combineGrants([OWNED, CC_BY])!, false);
  assert.deepEqual(grantProblems({ ...OWNED, exclusive: "no" }), [
    "exclusive is not true or false",
  ]);
});

test("licences of several attribution-only grants are a set, whatever the call order", () => {
  const a: OutputGrant = { ...CC_BY, license: "CC-BY-4.0" };
  const b: OutputGrant = { ...CC_BY, license: "LicenseRef-x" };
  const forward = combineGrants([a, b])!;
  assert.equal(forward.license, "CC-BY-4.0 AND LicenseRef-x");
  assert.equal(combineGrants([b, a])!.license, forward.license);
  const profile = (acceptedLicenses: string[]) =>
    ({ name: "game", license: "MIT", acceptedLicenses }) as unknown as TargetProfile;
  for (const grant of [forward, combineGrants([b, a])!]) {
    assert.deepEqual(licenseDecision(profile(["CC-BY-4.0", "LicenseRef-x"]), grant), {
      license: "CC-BY-4.0 AND LicenseRef-x",
    });
    assert.deepEqual(licenseDecision(profile([forward.license]), grant), {
      license: forward.license,
    });
    const refused = licenseDecision(profile(["CC-BY-4.0"]), grant);
    assert.ok("refused" in refused);
  }
});

test("hand-off takes the licence from recorded grants even when the declared licence was edited", () => {
  const profile = syntheticProfile({ license: "MIT", acceptedLicenses: [] });
  const handoff = (grant?: OutputGrant) =>
    requireLicensable(profile, {
      license: "MIT",
      outputGrant: OWNED,
      calls: [{ operation: "edit", route: "synthetic", outputGrant: grant }],
    } as unknown as Provenance);
  assert.equal(handoff(OWNED).license, "MIT");
  assert.throws(() => handoff(), LicenseError);
  assert.throws(() => handoff(CC_BY), LicenseError);
  profile.acceptedLicenses = [CC_BY.license, NON_COMMERCIAL.license];
  assert.throws(() => handoff(NON_COMMERCIAL), LicenseError);
  const accepted = handoff(CC_BY);
  assert.equal(accepted.license, CC_BY.license);
  assert.equal(accepted.outputGrant?.attribution, CC_BY.attribution);
});
