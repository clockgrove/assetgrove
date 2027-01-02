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
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  type DigitalSourceType,
} from "../metadata.ts";
import type { ConfirmationRecord, Provenance, TargetProfile } from "../types.ts";
import { rootPrefix, rootWarnings } from "./roots.ts";
import { attachmentPrefix, attachmentWarnings } from "./attachments.ts";
import { rememberSplit, type SplitReport } from "./split.ts";
import type { Match, PartEdges } from "./fit.ts";
import { animation, review } from "./review.ts";
import { browserSource, validate, type Parts, type Rig } from "./runtime.ts";

interface Puppet {
  rig: Rig;
  warnings: string[];
  reviewNotes?: string[];
  matches?: Match[];
  partEdges?: PartEdges;
  split?: SplitReport;
  profile: TargetProfile;
  profilePath: string;
  provenance: Provenance & {
    subject: string;
    version: string;
    side: string;
    editHashes: Record<string, string>;
    answers: unknown[];
    pictureSources: Record<string, DigitalSourceType>;
  };
}

type State = Omit<Puppet, "rig"> & { images: string[]; digest: string };
export const PUPPET_FILE = "puppet.json";
export const isPuppetRun = (dir: string) => existsSync(join(dir, PUPPET_FILE));

function checkPictures(rig: Rig, parts: Parts<Raster>) {
  try {
    validate(rig, parts);
  } catch (error) {
    throw new InputError("Invalid puppet rig: " + (error as Error).message);
  }
  if (Object.keys(parts).some((id) => !Object.hasOwn(rig.images, id)))
    throw new InputError("Expected the staged picture IDs in the rig");
}

function inspect(
  dir: string,
  rig: Rig,
  parts: Parts<Raster>,
  side: Raster,
  {
    warnings,
    reviewNotes = warnings,
    matches = [],
    partEdges,
    split,
  }: Pick<Puppet, "warnings" | "reviewNotes" | "matches" | "partEdges" | "split">,
) {
  const labels = [...reviewNotes];
  if (matches.length) {
    const rounds = matches.map((m) =>
      "skipped" in m ? "skipped-ground" : m.after.toFixed(3) + " " + m.overlap.toFixed(3),
    );
    labels.unshift("Match overlap by round " + rounds.join("  "));
  }
  const picture = review(rig, parts, side, labels);
  const page = animation(rig, parts);
  return {
    picture,
    page,
    digest: digestOf({
      rig,
      warnings,
      ...(split && { split }),
      ...(matches.length && { matches }),
      ...(partEdges && { partEdges }),
      picture: sha256(picture),
      page: sha256(Buffer.from(page)),
      side: sha256(encodePng(side)),
    }),
    result: {
      animation: join(dir, "walk.html"),
      review: join(dir, "review.png"),
      matches,
      ...(split && { split }),
      rig,
      warnings,
    },
  };
}

export async function stagePuppet(
  dir: string,
  { rig, ...state }: Puppet,
  parts: Parts<Raster>,
  side: Raster,
  edited = false,
) {
  checkPictures(rig, parts);
  if (edited) {
    delete state.partEdges;
    state.warnings = state.warnings.filter(
      (line) => !line.startsWith(attachmentPrefix) && !line.startsWith(rootPrefix),
    );
    state.warnings.push(...attachmentWarnings(rig, parts), ...rootWarnings(rig, parts));
  }
  const { picture, page, digest, result } = inspect(dir, rig, parts, side, state);
  const images = Object.keys(parts);
  const folder = join(dir, "parts");
  await mkdir(folder, { recursive: true });
  await Promise.all([
    ...images.map((id) => writeAtomic(join(folder, id + ".png"), encodePng(parts[id]!))),
    writeAtomic(join(dir, "side.png"), encodePng(side)),
    writeAtomic(join(folder, "rig.json"), JSON.stringify(rig, null, 2)),
    writeAtomic(result.review, picture),
    writeAtomic(result.animation, page),
  ]);
  await writeAtomic(join(dir, PUPPET_FILE), JSON.stringify({ ...state, images, digest }, null, 2));
  return { ...result, previews: [puppetPreview(dir)] };
}

export async function readPuppet(dir: string) {
  return (await readJson<State>(join(dir, PUPPET_FILE))).value;
}

async function load(dir: string, replacement?: Rig) {
  const state = await readPuppet(dir);
  const { images } = state;
  if (
    !Array.isArray(images) ||
    new Set(images).size !== images.length ||
    images.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id))
  )
    throw new InputError("Expected a painted puppet run");
  const folder = join(dir, "parts");
  const rig = replacement ?? (await readJson<Rig>(join(folder, "rig.json"))).value;
  const [side, ...bytes] = await Promise.all([
    readFile(join(dir, "side.png")),
    ...images.map((id) => readFile(join(folder, id + ".png"))),
  ]);
  const parts = Object.fromEntries(images.map((id, i) => [id, decodePng(bytes[i]!)]));
  return { state, rig, side: decodePng(side!), parts, bytes };
}

export async function editPuppet(dir: string, change: Rig | ((rig: Rig) => void)) {
  if (!isPuppetRun(dir)) throw new InputError("Expected a staged puppet");
  const lock = acquireRunLock(dir);
  try {
    const { state, rig, parts, side } = await load(
      dir,
      typeof change === "function" ? undefined : change,
    );
    if (typeof change === "function") change(rig);
    return await stagePuppet(dir, { ...state, matches: [], rig }, parts, side, true);
  } finally {
    lock.release();
  }
}

async function checked(run: string) {
  const { state, rig, side, parts, bytes } = await load(run);
  checkPictures(rig, parts);
  const { result, digest, picture, page } = inspect(run, rig, parts, side, state);
  const [preview, html] = await Promise.all([
    readFile(result.review).catch(() => undefined),
    readFile(result.animation, "utf8").catch(() => undefined),
  ]);
  if (digest !== state.digest || !preview?.equals(picture) || html !== page)
    throw new InputError("Puppet review missing or stale. Regenerate with puppet-edit");
  return { state, images: state.images, bytes, result };
}

export async function currentPuppet(run: string) {
  return { ...(await checked(run)).result, previews: [puppetPreview(run)] };
}

export async function puppetPick(args: { run: string; target?: string; candidate?: string }) {
  const run = resolve(args.run);
  if (!args.target) throw new InputError("Name a new puppet directory with --target");
  if (args.candidate !== undefined && args.candidate !== "c1")
    throw new InputError("The puppet candidate is c1");
  const target = resolve(args.target);
  if (existsSync(target)) throw new InputError("Use a new directory for the puppet");
  const { state, images, bytes, result } = await checked(run);
  const current = await readCurrentProfile(state.profilePath, target, undefined);
  const { profile, record } = pickProfile(state.profile, current, run);
  const licensed = requireLicensable(profile, state.provenance);
  if (record) licensed.currentProfile = record;
  const provenance = targetPaths(licensed, target, target);
  const source = browserSource();
  const body = {
    command: "pick",
    run,
    target,
    candidate: args.candidate ?? null,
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
    facts: ["Write a new puppet folder"],
    points: result.warnings,
    details: {
      run,
      target,
      digest: id,
      contactSheet: result.review,
      previews: [puppetPreview(run)],
      candidates: ["c1"],
      warnings: result.warnings,
    },
  };
  return {
    request,
    async write(confirmation: ConfirmationRecord, stateDir: string) {
      const bundle = {
        ...result.rig,
        provenance,
        confirmation,
      };
      const mark = { models: provenance.models, callsSha256: callsSha256(provenance) };
      const parts = bytes.map((b, i) => {
        const source = state.provenance.pictureSources[images[i]!]!;
        const generated =
          source === DIGITAL_SOURCE_TYPES.generated || source === DIGITAL_SOURCE_TYPES.composite;
        return embedDigitalSourceType(b, "image/png", source, generated ? mark : {});
      });
      await mkdir(dirname(target), { recursive: true });
      await mkdir(target);
      await Promise.all([
        writeFile(join(target, "rig.json"), JSON.stringify(bundle, null, 2)),
        writeFile(join(target, "puppet.js"), source),
        ...images.map((key, i) => writeFile(join(target, key + ".png"), parts[i]!)),
      ]);
      if (["tty", "terminal", "elicitation", "github"].includes(confirmation.method)) {
        await rememberSplit(stateDir, run, state.provenance);
      }
      return { target, candidate: "c1", confirmation };
    },
  };
}
