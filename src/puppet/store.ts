import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { digestOf, type KindRequest } from "../confirm/index.ts";
import { InputError } from "../errors.ts";
import { decodePng, encodePng, type Raster } from "../image/raster.ts";
import { readJson } from "../json.ts";
import { writeAtomic } from "../library/write.ts";
import { targetPaths } from "../machine-identity.ts";
import { puppetPreview } from "../previews.ts";
import { sha256 } from "../request.ts";
import { acquireRunLock } from "../runs/lock.ts";
import { pickProfile, readCurrentProfile } from "../handoff/current-profile.ts";
import { callsSha256 } from "../library/canonical.ts";
import { requireLicensable } from "../license.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../metadata.ts";
import type { ConfirmationRecord, Provenance, TargetProfile } from "../types.ts";
import { names } from "./stage.ts";
import { faultLabels, warningLabel } from "./labels.ts";
import { checks } from "./measure.ts";
import { animation, review } from "./review.ts";
import { browserSource, type Parts, type Rig } from "./runtime.ts";

interface Puppet {
  rig: Rig;
  warnings: string[];
  sideLegFraction: number;
  profile: TargetProfile;
  profilePath: string;
  provenance: Provenance & {
    subject: string;
    version: string;
    side: string;
    sheetSha256: string;
    answers: unknown[];
  };
  held: boolean;
}

export const PUPPET_FILE = "puppet.json";
export const isPuppetRun = (dir: string) => existsSync(join(dir, PUPPET_FILE));

function inspect(dir: string, state: Puppet, parts: Parts<Raster>, side: Raster) {
  const { rig, sideLegFraction } = state;
  // Older runs stored only the joint key and distance.
  const warnings = state.warnings.map((line) => {
    const old = /^(\S+) (\d+\.\d{2}) px$/.exec(line);
    return old ? warningLabel(old[1]!, Number(old[2])) : line;
  });
  const faults = checks(rig, parts, side, sideLegFraction);
  const labels = faultLabels(rig, faults);
  const picture = review(rig, parts, side, [...labels, ...warnings]);
  return {
    picture,
    labels,
    result: {
      faults,
      animation: join(dir, "walk.html"),
      review: join(dir, "review.png"),
      rig,
      warnings,
    },
  };
}

async function save(dir: string, state: Puppet, parts: Parts<Raster>, side: Raster) {
  const { picture, result } = inspect(dir, state, parts, side);
  await Promise.all([
    writeAtomic(result.review, picture),
    writeAtomic(result.animation, animation(state.rig, parts)),
  ]);
  await writeAtomic(
    join(dir, PUPPET_FILE),
    JSON.stringify({ ...state, reviewHash: sha256(picture) }, null, 2),
  );
  return { ...result, previews: [puppetPreview(dir)] };
}

export async function stagePuppet(
  dir: string,
  rig: Rig,
  parts: Parts<Raster>,
  side: Raster,
  sideLegFraction: number,
  warnings: string[],
  profile: TargetProfile,
  profilePath: string,
  provenance: Puppet["provenance"],
) {
  const held = !!parts.held;
  await Promise.all([
    writeAtomic(join(dir, "side.png"), encodePng(side)),
    ...names(held, rig.quadruped).map((key) =>
      writeAtomic(join(dir, key + ".png"), encodePng(parts[key]!)),
    ),
  ]);
  return save(
    dir,
    { rig, warnings, sideLegFraction, held, profile, profilePath, provenance },
    parts,
    side,
  );
}

export async function readPuppet(dir: string) {
  const { value: state } = await readJson<Puppet & { reviewHash: string }>(join(dir, PUPPET_FILE));
  return state;
}

async function load(dir: string) {
  const state = await readPuppet(dir);
  const images = names(state.held, state.rig.quadruped);
  const [side, ...bytes] = await Promise.all(
    ["side", ...images].map((key) => readFile(join(dir, key + ".png"))),
  );
  const parts = Object.fromEntries(
    images.map((key, i) => [key, decodePng(bytes[i]!)]),
  ) as Parts<Raster>;
  return { state, images, bytes, parts, side: decodePng(side!) };
}

export async function editPuppet(dir: string, change: (rig: Rig, parts: Parts<Raster>) => void) {
  if (!isPuppetRun(dir)) throw new InputError("Expected a staged puppet");
  const lock = acquireRunLock(dir);
  try {
    const { state, parts, side } = await load(dir);
    const { rig } = state;
    if (!rig.quadruped && !rig.walk) {
      // Older runs used the readers' far shoulder. Align before applying the
      // edit so an explicit correction still wins.
      rig.joints.farShoulder = { ...rig.joints.shoulder };
      state.warnings = state.warnings.filter(
        (line) =>
          !line.startsWith("farShoulder ") &&
          !line.startsWith("Warning - readers place the far shoulder joint "),
      );
    }
    change(rig, parts);
    return await save(dir, state, parts, side);
  } finally {
    lock.release();
  }
}

async function checked(run: string) {
  const { state, images, bytes, parts, side } = await load(run);
  const { result, labels, picture } = inspect(run, state, parts, side);
  const staged = await readFile(result.review).catch(() => undefined);
  if (!staged || sha256(staged) !== state.reviewHash || state.reviewHash !== sha256(picture))
    throw new InputError("Puppet review missing or stale. Regenerate with puppet-edit");
  return { state, images, bytes, result, labels };
}

export async function currentPuppet(run: string) {
  return (await checked(run)).result;
}

export async function puppetPick(args: {
  run: string;
  target?: string;
  candidate?: string;
  acceptFault?: string[];
}) {
  const run = resolve(args.run);
  if (!args.target) throw new InputError("Name a new puppet directory with --target");
  if (args.candidate !== undefined && args.candidate !== "c1")
    throw new InputError("The puppet candidate is c1");
  const target = resolve(args.target);
  if (existsSync(target)) throw new InputError("Use a new directory for the puppet");
  const { state, images, bytes, result, labels } = await checked(run);
  const current = await readCurrentProfile(state.profilePath, target, undefined);
  const { profile, record } = pickProfile(state.profile, current, run);
  const licensed = requireLicensable(profile, state.provenance);
  if (record) licensed.currentProfile = record;
  const provenance = targetPaths(licensed, target, target);
  const acceptFault = args.acceptFault ?? [];
  const faults = result.faults.map((f) => f.name);
  if (acceptFault.some((name) => !faults.includes(name)))
    throw new InputError("Only current faults can be accepted");
  if (faults.some((name) => !acceptFault.includes(name)))
    throw new InputError(
      "Correct the puppet or use --accept-fault for each fault: " + labels.join(", "),
    );
  const source = browserSource();
  const body = {
    command: "pick",
    run,
    target,
    candidate: args.candidate ?? null,
    acceptFault,
    puppet: digestOf(state),
    profile: current?.sha256,
    parts: bytes.map((b) => sha256(b)),
    module: digestOf(source),
  };
  const id = digestOf(body);
  const request: KindRequest = {
    kind: "pick",
    id,
    body,
    choices: ["c1"],
    question: "Pick this puppet for the browser?",
    summary: "Pick puppet c1 from " + run + " into " + target,
    facts: ["Write a new puppet folder", ...labels.map((l) => "Accept fault " + l)],
    points: result.warnings,
    details: {
      run,
      target,
      digest: id,
      contactSheet: result.review,
      previews: [puppetPreview(run)],
      candidates: ["c1"],
      faults: result.faults,
      warnings: result.warnings,
    },
  };
  return {
    request,
    async write(confirmation: ConfirmationRecord) {
      const bundle = {
        ...state.rig,
        images: Object.fromEntries(images.map((key) => [key, key + ".png"])),
        provenance,
        acceptedFaults: result.faults,
        confirmation,
      };
      const mark = { models: provenance.models, callsSha256: callsSha256(provenance) };
      const parts = bytes.map((b) =>
        embedDigitalSourceType(b, "image/png", DIGITAL_SOURCE_TYPES.generated, mark),
      );
      await mkdir(dirname(target), { recursive: true });
      await mkdir(target);
      await Promise.all([
        writeFile(join(target, "rig.json"), JSON.stringify(bundle, null, 2)),
        writeFile(join(target, "puppet.js"), source),
        ...images.map((key, i) => writeFile(join(target, key + ".png"), parts[i]!)),
      ]);
      return { target, candidate: "c1", confirmation };
    },
  };
}
