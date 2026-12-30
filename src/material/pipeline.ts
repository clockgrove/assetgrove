import { sourceRecords } from "../transform/source.ts";
import { protectInputs } from "../file-identity.ts";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { frameSize } from "../frames.ts";
import { declarer, portablePath, portablePaths, portableText } from "../machine-identity.ts";
import { dirname, join, resolve } from "node:path";
import { concurrentCalls } from "../calls.ts";
import type { Caller } from "../calls.ts";
import { runConcurrently } from "../concurrent.ts";
import {
  DIGITAL_SOURCE_TYPES,
  combineDigitalSourceTypes,
  embedDigitalSourceType,
  readDigitalSourceType,
  metadataStep,
  requireDeclared,
  sourceDeclaration,
} from "../metadata.ts";
import type { DigitalSourceType } from "../metadata.ts";
import { InputError } from "../errors.ts";
import { commandIdentity, defaultGate, requireApproval, resolveProgram } from "../approvals.ts";
import type { ApprovalGate, CommandKind, CommandStep } from "../approvals.ts";
import { licenseFields } from "../license.ts";
import { decodeAs } from "../image/decode.ts";
import { decodeImage, encodePng } from "../image/raster.ts";
import { sentImage } from "../image/sent.ts";
import type { Raster } from "../image/raster.ts";
import { sha256, sniffMediaType } from "../request.ts";
import type { AssetSpec, LoadedReference, QaResult, Reason, TargetProfile } from "../types.ts";
import {
  applyStability,
  MATERIAL_FLICKER_CHECK,
  MATERIAL_LIT_CHECKS,
  mergeFiltering,
} from "../qa/stability.ts";
import type { FilteringState, StabilityEntry } from "../qa/stability.ts";
import { CORE_METHODS, temporalPairs, temporalReason, validateMaterialMap } from "./core.ts";
import { judgeMapFlicker, needsDecision } from "./flicker.ts";
import { checkCompressed } from "./rendition.ts";
import type { MaterialChannel } from "./core.ts";

export type { MaterialProfile } from "./profile.ts";
import { resolveMaterialProfile } from "./profile.ts";
import { targetCommand } from "./engine.ts";
import type { CommandRecord } from "./engine.ts";
import { pixelHash, runRecipeAsync } from "../transform/run.ts";
import type { TransformStep, ImageItem } from "../transform/types.ts";
export interface MaterialDerivation {
  maps: Partial<
    Record<
      MaterialChannel,
      {
        method: "mask-extraction" | "model-assisted-painting" | "height-derived-normal";
        version: string;
        path?: string;
        component?: "red" | "alpha" | "luminance";
        strength?: number;
      }
    >
  >;
  lightSources?: { name: string; mask: string }[];
}

/** Planning, source records and derivation must agree on which maps are used. */
export function materialOrder(channels: MaterialChannel[], derivation: MaterialDerivation) {
  // The serial order: a height-derived normal follows the height it is derived from.
  const order: MaterialChannel[] = [];
  const visit = (channel: MaterialChannel): void => {
    if (order.includes(channel)) return;
    if (channel === "normal" && derivation.maps?.[channel]?.method === "height-derived-normal")
      visit("height");
    order.push(channel);
  };
  for (const channel of channels) visit(channel);
  return order;
}

/** Resolve the pictures read by the pipeline for confirmation and supplier terms. */
export function materialSources(
  albedoPath: string,
  derivation: MaterialDerivation,
  baseDir: string,
  order: MaterialChannel[],
) {
  const reads: Record<string, string> = {};
  for (const channel of order) {
    const input = derivation.maps?.[channel];
    if (input?.method !== "mask-extraction") continue;
    if (typeof input.path !== "string" || input.path === "") continue;
    const path = resolve(baseDir, input.path);
    reads[`derivation/maps/${channel}`] = path;
  }
  (derivation.lightSources ?? []).forEach((source, index) => {
    if (typeof source?.mask !== "string" || source.mask === "") return;
    const path = resolve(baseDir, source.mask);
    reads[`derivation/lightSources/${index}`] = path;
  });
  const pictures = { albedo: resolve(albedoPath), ...reads };
  return { pictures, records: sourceRecords([...new Set(Object.values(pictures))]) };
}

export interface MaterialOutput {
  digitalSourceType: DigitalSourceType;
  channel: MaterialChannel | "albedo";
  scale: number;
  path: string;
  sha256: string;
  mediaType: string;
  width: number;
  height: number;
}

const LIT_CHECKS = MATERIAL_LIT_CHECKS.map((c) => c.id);

function imageReference(bytes: Uint8Array, role: string, path: string): LoadedReference {
  return { bytes, mediaType: "image/png", role, path, sha256: sha256(bytes) };
}

function parseLit(text: string): Reason[] {
  let checks: unknown;
  try {
    checks = (JSON.parse(text) as { checks?: unknown }).checks;
  } catch {
    checks = undefined;
  }
  return LIT_CHECKS.map((check) => {
    const matches = Array.isArray(checks)
      ? checks.filter((c: { check?: unknown }) => c?.check === check)
      : [];
    const c =
      matches.length === 1 ? (matches[0] as { passed?: unknown; reason?: unknown }) : undefined;
    return {
      check,
      passed: c?.passed === true,
      reason: typeof c?.reason === "string" ? c.reason : "missing or unreadable lit QA verdict",
      source: "vision",
    };
  });
}

export async function runMaterials(options: {
  albedoPath: string;
  /** Input files already loaded by the command. */
  inputFiles?: string[];
  digitalSourceType?: DigitalSourceType;
  spec: AssetSpec;
  profile: TargetProfile;
  derivation: MaterialDerivation;
  baseDir: string;
  profileDir?: string;
  outDir: string;
  call: Caller;
  /** How the profile style's commands are approved; the developer settings with no prompt when absent. */
  gate?: ApprovalGate;
  /** The stability entries the lit checks filter by (src/qa/stability.json by default). */
  stability?: readonly StabilityEntry[];
}): Promise<{
  passed: boolean;
  reportPath: string;
  outputs: MaterialOutput[];
  qa: QaResult;
  filtering?: FilteringState[];
}> {
  const startedAt = new Date().toISOString();
  const outDir = resolve(options.outDir);
  const reportPath = join(outDir, "materials.json");
  const { spec, profile, derivation, call } = options;
  const config = resolveMaterialProfile(profile.style?.materials);
  const scenes = ["dusk-rain", "night"];
  const htmlPath = join(outDir, "preview.html");
  const renditions = (["albedo", ...config.channels] as const).map((channel) =>
    config.scales.map((scale) => {
      const stem = join(outDir, `${channel}@${scale}x`);
      return { channel, scale, path: stem + ".png", compressed: stem + ".ktx2" };
    }),
  );
  const products = [
    ...renditions
      .flat()
      .flatMap(({ path, compressed }) => (config.compression ? [path, compressed] : [path])),
    ...scenes.map((scene) => join(outDir, `${scene}.png`)),
    htmlPath,
  ];
  const order = materialOrder(config.channels, derivation);
  const { records } = materialSources(options.albedoPath, derivation, options.baseDir, order);
  const inputs = new Set([...records.inputs, ...(options.inputFiles ?? [])]);
  // Even maps unused by this run may hold hand-edited work.
  for (const map of Object.values(derivation.maps ?? {})) {
    if (typeof map?.path === "string" && map.path) inputs.add(resolve(options.baseDir, map.path));
  }
  await protectInputs(
    [...inputs],
    [reportPath, ...products.flatMap((path) => [path, `${path}.provenance.json`])],
  );
  await mkdir(outDir, { recursive: true });
  await rm(reportPath, { force: true });
  // Before any paid call: every command the profile style names runs only with an approval.
  const commandDir = options.profileDir ?? options.baseDir;
  const gate = options.gate ?? defaultGate();
  const approve = async (kind: CommandKind, argv: string[]): Promise<CommandStep> => {
    if (argv[0]) resolveProgram(argv[0], commandDir);
    return requireApproval(commandIdentity(kind, argv, commandDir), gate);
  };
  const compressionStep = config.compression
    ? await approve("material-compression", config.compression.command)
    : undefined;
  const previewStep = config.preview
    ? await approve("material-preview", config.preview.command)
    : undefined;
  const commands = [compressionStep, previewStep].filter((s) => s !== undefined);
  const steps: TransformStep[] = [];
  const commandResults: unknown[] = [];
  // A command's record names its directory and paths from the report's directory, in its
  // arguments, output and failure message alike, wherever a path is embedded in the text.
  const portable = (text: string): string =>
    portableText(text, outDir, [resolve(outDir), resolve(commandDir)]);
  const portableCommand = <T extends CommandRecord>(record: T): T => ({
    ...record,
    argv: record.argv.map((arg) => portable(portablePath(arg, outDir))),
    cwd: portablePath(record.cwd, outDir),
    stdout: portable(record.stdout),
    stderr: portable(record.stderr),
  });
  const origins = new WeakMap<Raster, DigitalSourceType>();
  const recipeItem = (raster: Raster, name: string): ImageItem => ({
    name,
    raster,
    mediaType: "image/png",
    meta: {},
    digitalSourceType: origins.get(raster) ?? DIGITAL_SOURCE_TYPES.undeclared,
  });
  const recipe = async (
    op: string,
    params: Record<string, unknown>,
    raster: Raster,
    into: TransformStep[] = steps,
  ) => {
    const result = await runRecipeAsync({ steps: [{ op, params }] }, [recipeItem(raster, op)], {
      materialCall: call,
      ...(options.digitalSourceType !== undefined && {
        digitalSourceType: options.digitalSourceType,
      }),
    });
    into.push(...result.steps);
    const item = result.items[0]!;
    origins.set(item.raster, item.digitalSourceType ?? DIGITAL_SOURCE_TYPES.undeclared);
    return item.raster;
  };
  if (!derivation || !derivation.maps)
    throw new InputError("material derivation maps are required");
  const grid = {
    ...frameSize(spec, profile),
    count: spec.frames?.count ?? 1,
  };
  if (Object.values(grid).some((n) => !Number.isInteger(n) || n < 1))
    throw new InputError("invalid material frame grid");
  const albedoBytes = new Uint8Array(await readFile(options.albedoPath));
  const albedoType = sniffMediaType(albedoBytes);
  // As displayed, like the copy `material-qa` is sent.
  const albedo = await decodeAs(albedoBytes, albedoType, options.albedoPath);
  origins.set(
    albedo,
    readDigitalSourceType(albedoBytes, albedoType) ??
      options.digitalSourceType ??
      DIGITAL_SOURCE_TYPES.undeclared,
  );
  const native = albedo.height / grid.height;
  if (
    !Number.isInteger(native) ||
    albedo.width !== grid.width * grid.count * native ||
    native < Math.max(...config.scales)
  )
    throw new InputError(
      "albedo native resolution cannot support requested renditions without upscaling",
    );
  const nativeGrid = {
    width: grid.width * native,
    height: grid.height * native,
    count: grid.count,
  };
  const mapSources = new Map<
    MaterialChannel,
    {
      raster: Raster;
      method: string;
      version: string;
      inputHash: string;
      parameters: Record<string, unknown>;
    }
  >();
  const sent = await sentImage(albedoBytes, options.albedoPath);
  const ref: LoadedReference = {
    role: "neutral-key-light albedo",
    path: resolve(options.albedoPath),
    ...sent,
    sha256: sha256(sent.bytes),
  };
  const sources = await Promise.all(
    (derivation.lightSources ?? []).map(async (s) => ({
      name: s.name,
      mask: decodeImage(new Uint8Array(await readFile(resolve(options.baseDir, s.mask)))),
    })),
  );
  const names = spec.fields?.["lightSources"];
  if (names !== undefined && (!Array.isArray(names) || names.some((n) => typeof n !== "string")))
    throw new InputError("spec.fields.lightSources must be source names");
  const namedLightSources = (names ?? []) as string[];
  for (const source of sources)
    if (!namedLightSources.includes(source.name))
      throw new InputError(`emissive source is not named in the spec: ${source.name}`);
  type Derived = typeof mapSources extends Map<unknown, infer V> ? V : never;
  // The free checks run, in the serial order, before any paid call.
  for (const channel of order) {
    const input = derivation.maps[channel];
    if (!input || !input.version?.trim())
      throw new InputError(`missing declared method/version for ${channel}`);
    if (input.method === "height-derived-normal" && channel !== "normal")
      throw new InputError("height-derived-normal is only valid for normals");
  }
  type Flight = Promise<{ derived: Derived; steps: TransformStep[] }>;
  const flights = new Map<MaterialChannel, Flight>();
  const derive = (channel: MaterialChannel): Flight => {
    const started = flights.get(channel);
    if (started) return started;
    const flight = deriveOnce(channel);
    flights.set(channel, flight);
    return flight;
  };
  const deriveOnce = async (channel: MaterialChannel) => {
    const input = derivation.maps[channel]!;
    const source =
      input.method === "height-derived-normal" ? (await derive("height")).derived.raster : albedo;
    const params = {
      grid: nativeGrid,
      method: input.method,
      version: input.version,
      component: input.component ?? "red",
      strength: (input.strength ?? 1) * native,
      lightSources: namedLightSources,
      ...(input.path ? { path: resolve(options.baseDir, input.path) } : {}),
    };
    const own: TransformStep[] = [];
    const raster = await recipe(`material-${channel}`, params, source, own);
    const derived: Derived = {
      raster,
      method: input.method,
      version: input.version,
      inputHash: own.at(-1)!.report!["inputHash"] as string,
      parameters: {
        component: input.component ?? "red",
        strength: input.strength ?? 1,
        strengthUnits: "per-base-pixel",
        nativeStrength: (input.strength ?? 1) * native,
      },
    };
    return { derived, steps: own };
  };
  // Each task keeps its own failure, so the one thrown is the first in the serial order.
  const derivedChannels = await concurrentCalls(
    order.map((channel) => () => derive(channel).catch((error: unknown) => ({ error }))),
  );
  for (const [i, channel] of order.entries()) {
    const result = derivedChannels[i]!;
    if ("error" in result) throw result.error;
    steps.push(...result.steps);
    mapSources.set(channel, result.derived);
  }
  const reasons: Reason[] = [];
  for (const channel of config.channels) {
    const map = mapSources.get(channel)!.raster;
    const encoding = config.encoding?.[channel];
    if (encoding && encoding.encoding !== "unorm8")
      throw new InputError(`unsupported material encoding for ${channel}`);
    const bound =
      typeof config.flickerBound === "number"
        ? config.flickerBound
        : config.flickerBound?.[channel];
    if (bound === undefined) throw new InputError(`missing flicker bound for ${channel}`);
    // Pixels clear each frame pair whose map holds still where the albedo is unchanged; a pair they
    // cannot clear is judged by one map-flicker decision, and only "flickers" fails.
    const temporal: Reason[] = [];
    for (const pair of temporalPairs(albedo, map, nativeGrid, bound)) {
      temporal.push(
        needsDecision(pair)
          ? await judgeMapFlicker(call, {
              albedo,
              map,
              grid: nativeGrid,
              channel,
              pair,
              bound,
              subject: spec.subject ?? spec.assetId,
            })
          : temporalReason(pair, bound),
      );
    }
    reasons.push(
      ...[
        ...validateMaterialMap(albedo, map, nativeGrid, channel, {
          range: encoding?.range,
          emissiveSources: sources,
          namedLightSources,
        }),
        ...temporal,
      ].map((r) => ({ ...r, reason: `${channel}: ${r.reason}` })),
    );
  }
  // A flicker decision filters only where the map-flicker model is measured stable; otherwise advisory.
  const judged = applyStability(
    reasons,
    reasons.some((r) => r.source === "decision")
      ? { "map-flicker": call.route("map-flicker") }
      : {},
    { checks: [MATERIAL_FLICKER_CHECK], ...(options.stability && { entries: options.stability }) },
  );
  reasons.splice(0, reasons.length, ...judged.reasons);
  const flickerFiltering = judged.filtering;
  const outputs: MaterialOutput[] = [];
  const sidecars = new Map<string, Record<string, unknown>>();
  let litComplete = false;
  let filtering: FilteringState[] | undefined = flickerFiltering.length
    ? flickerFiltering
    : undefined;
  const common = {
    ...(records.origin && { origin: records.origin }),
    ...(records.provenance.size && { provenanceInputs: [...records.provenance.values()].flat() }),
    startedAt,
    profileHash: sha256(Buffer.from(JSON.stringify(profile))),
    specHash: sha256(Buffer.from(JSON.stringify(spec))),
    derivationHash: sha256(Buffer.from(JSON.stringify(derivation))),
    lightSources: sources.map((s) => ({ name: s.name, sha256: sha256(encodePng(s.mask)) })),
    generator: "assetgrove-materials",
    ...(options.digitalSourceType !== undefined && {
      sourceDeclaration: sourceDeclaration(options.digitalSourceType, declarer()),
    }),
    version: "1",
    assetId: spec.assetId,
    source: { path: resolve(options.albedoPath), sha256: sha256(albedoBytes), nativeScale: native },
    grid,
    upscalerUsed: false,
    review: "pending",
    calls: call.records,
    commands,
  };
  const writeReport = async () => {
    const qa = {
      passed:
        litComplete && reasons.some((r) => !r.shadow) && reasons.every((r) => r.passed || r.shadow),
      reasons,
    };
    const finishedAt = new Date().toISOString();
    const costUsd = call.records.reduce((sum, c) => sum + (c.costUsd ?? 0), 0);
    // The licence is derived once every call (including material-qa) has been recorded.
    const licensing = licenseFields(profile, call.records);
    for (const [path, record] of sidecars)
      await writeFile(
        path,
        JSON.stringify(
          portablePaths(
            { ...record, ...licensing, calls: call.records, finishedAt, costUsd },
            dirname(path),
          ),
          null,
          2,
        ) + "\n",
      );
    await writeFile(
      reportPath,
      JSON.stringify(
        portablePaths(
          {
            ...common,
            ...licensing,
            finishedAt,
            costUsd,
            derivations: Object.fromEntries(
              [...mapSources].map(([channel, m]) => [
                channel,
                {
                  method: m.method,
                  version: m.version,
                  inputHash: m.inputHash,
                  parameters: m.parameters,
                  engine:
                    channel === "normal" && m.method === "height-derived-normal"
                      ? CORE_METHODS.normals
                      : m.method === "mask-extraction"
                        ? CORE_METHODS.extraction
                        : { method: "gateway-model", version: m.version },
                },
              ]),
            ),
            outputs,
            steps,
            commandResults,
            lightRig: config.lightRig,
            qa,
            ...(filtering && { filtering }),
          },
          outDir,
        ),
        null,
        2,
      ) + "\n",
    );
    return { passed: qa.passed, reportPath, outputs, qa, ...(filtering && { filtering }) };
  };
  if (reasons.some((r) => !r.passed && !r.shadow)) return writeReport();
  type Job = {
    path: string;
    compressed: string;
    output: MaterialOutput;
    sidecar: Record<string, unknown>;
    steps: TransformStep[];
    /** How many reasons a serial run had when it ran this command. */
    reasons: number;
  };
  type Entry = {
    output: MaterialOutput;
    sidecarPath: string;
    sidecar: Record<string, unknown>;
    job?: Job;
  };
  const entries: Entry[] = [];
  // Runs the queued compression commands together, then records the entries as a serial loop
  // would have: up to the first failed command, whose error is thrown.
  const flush = async () => {
    const queued = entries.splice(0);
    const jobs = queued.flatMap((e) => (e.job ? [e.job] : []));
    const settled = await runConcurrently(
      jobs.map((job) => async () => {
        try {
          const execution = await targetCommand(
            config.compression!.command,
            { input: job.path, output: job.compressed },
            commandDir,
          );
          const packed = new Uint8Array(await readFile(job.compressed));
          checkCompressed(packed, job.output.width, job.output.height);
          return { execution, packed };
        } catch (error) {
          return { error };
        }
      }),
    );
    let next = 0;
    for (const [i, entry] of queued.entries()) {
      outputs.push(entry.output);
      sidecars.set(entry.sidecarPath, entry.sidecar);
      const { job } = entry;
      if (!job) continue;
      const result = settled[next++]!;
      if ("error" in result) {
        // What a serial run never made goes, with any sidecar an earlier run left beside it; so
        // does the failed command's output, which gets no provenance (the command cleared it first).
        const unmade = [
          ...queued.slice(i + 1).map((later) => later.output.path),
          ...jobs.slice(next - 1).map((later) => later.compressed),
        ];
        for (const path of unmade)
          for (const file of [path, `${path}.provenance.json`]) await rm(file, { force: true });
        steps.splice(job.steps.length);
        reasons.splice(job.reasons);
        throw result.error;
      }
      const { execution, packed } = result;
      commandResults.push({
        ...portableCommand(execution),
        version: config.compression!.version,
        sha256: sha256(packed),
        path: job.compressed,
        mediaType: "image/ktx2",
        approval: compressionStep,
      });
      const compressedOutput = {
        ...job.output,
        path: job.compressed,
        sha256: sha256(packed),
        mediaType: "image/ktx2",
      };
      outputs.push(compressedOutput);
      sidecars.set(`${job.compressed}.provenance.json`, {
        ...job.sidecar,
        ...compressedOutput,
        steps: job.steps,
        compression: {
          version: config.compression!.version,
          command: config.compression!.command,
          hash: compressionStep!.hash,
          method: compressionStep!.method,
        },
      });
    }
  };
  try {
    try {
      for (const scales of renditions)
        for (const { channel, scale, path, compressed } of scales) {
          const source = channel === "albedo" ? albedo : mapSources.get(channel)!.raster;
          const rendition = await recipe(
            "material-rendition",
            { grid, scale, native, normal: channel === "normal" },
            source,
          );
          if (channel !== "albedo") {
            const checks = validateMaterialMap(
              rendition,
              rendition,
              { width: grid.width * scale, height: grid.height * scale, count: grid.count },
              channel,
              { range: config.encoding?.[channel]?.range },
            ).filter((r) => r.check === "material-range");
            reasons.push(
              ...checks.map((r) => ({ ...r, reason: `${channel}@${scale}x: ${r.reason}` })),
            );
            if (checks.some((r) => !r.passed)) {
              await flush();
              return writeReport();
            }
          }
          const digitalSourceType = origins.get(rendition) ?? DIGITAL_SOURCE_TYPES.undeclared;
          const bytes = embedDigitalSourceType(
            encodePng(rendition),
            "image/png",
            digitalSourceType,
          );
          steps.push(metadataStep(digitalSourceType, [pixelHash(rendition)]));
          await writeFile(path, bytes);
          const output = {
            digitalSourceType,
            channel,
            scale,
            path,
            sha256: sha256(bytes),
            mediaType: "image/png",
            width: rendition.width,
            height: rendition.height,
          };
          const derived =
            channel === "albedo"
              ? { method: "native-albedo", version: "1", inputHash: sha256(albedoBytes) }
              : mapSources.get(channel)!;
          const provenance = {
            ...common,
            ...output,
            steps: [...steps],
            derivation: {
              method: derived.method,
              version: derived.version,
              inputHash: derived.inputHash,
              parameters: "parameters" in derived ? derived.parameters : {},
            },
            encoding: channel === "normal" ? "tangent-space-positive-y-unorm8" : "unorm8",
            range: channel === "albedo" ? [0, 1] : (config.encoding?.[channel]?.range ?? [0, 1]),
          };
          const sidecar = {
            ...provenance,
            engine:
              channel === "normal" && derived.method === "height-derived-normal"
                ? CORE_METHODS.normals
                : derived.method === "mask-extraction"
                  ? CORE_METHODS.extraction
                  : { method: derived.method, version: derived.version },
          };
          const entry: Entry = { output, sidecarPath: `${path}.provenance.json`, sidecar };
          entries.push(entry);
          if (config.compression && compressionStep) {
            if (!config.compression.version?.trim())
              throw new InputError("compression version required");
            requireDeclared(digitalSourceType);
            entry.job = {
              path,
              compressed,
              output,
              sidecar,
              steps: [...steps],
              reasons: reasons.length,
            };
          }
        }
    } catch (error) {
      await flush();
      throw error;
    }
    await flush();
    await writeReport();
    if (!config.preview?.version?.trim() || !previewStep)
      throw new InputError("target preview command and version are required");
    const previews: LoadedReference[] = [ref];
    for (const scene of scenes) {
      const path = join(outDir, `${scene}.png`);
      // The preview runs in the report's directory, so the report's relative paths resolve.
      const execution = portableCommand(
        await targetCommand(
          config.preview.command,
          {
            materials: "materials.json",
            output: `${scene}.png`,
            scene,
            lightRig: JSON.stringify(config.lightRig ?? {}),
          },
          commandDir,
          outDir,
        ),
      );
      commandResults.push({ ...execution, approval: previewStep });
      const sourceBytes = new Uint8Array(await readFile(path));
      const raster = decodeImage(sourceBytes);
      const digitalSourceType = combineDigitalSourceTypes(outputs.map((o) => o.digitalSourceType));
      const bytes = embedDigitalSourceType(sourceBytes, "image/png", digitalSourceType);
      await writeFile(path, bytes);
      const step = metadataStep(digitalSourceType, [pixelHash(raster)]);
      steps.push(step);
      if (raster.width < 1 || raster.height < 1)
        throw new InputError("target preview returned an empty image");
      previews.push(imageReference(bytes, `target render ${scene}`, path));
      sidecars.set(`${path}.provenance.json`, {
        ...common,
        digitalSourceType,
        steps: [...steps],
        path,
        sha256: sha256(bytes),
        preview: {
          scene,
          version: config.preview.version,
          command: config.preview.command,
          hash: previewStep.hash,
          method: previewStep.method,
          lightRig: config.lightRig,
          execution,
        },
      });
    }
    const text = await call.vision(
      "material-qa",
      `Image 1 is the flat albedo under neutral key light; image 2 is the target renderer at dusk in rain; image 3 is the target renderer at night. Compare all frames and reject inverted normals, misaligned edges, incorrect wetness/flow response and misplaced glow. Only these spec-named sources may emit: ${namedLightSources.join(", ") || "none"}. Return ONLY JSON {"checks":[{"check":"flat-albedo","passed":true,"reason":"..."},...]} with exactly one verdict for each: ${LIT_CHECKS.join(", ")}.`,
      previews,
    );
    // A lit verdict filters only where the material-qa model is measured stable; otherwise advisory.
    const lit = applyStability(
      parseLit(text),
      { "material-qa": call.route("material-qa") },
      {
        checks: MATERIAL_LIT_CHECKS,
        ...(options.stability && { entries: options.stability }),
      },
    );
    filtering = mergeFiltering(flickerFiltering, lit.filtering);
    reasons.push(...lit.reasons);
    litComplete = true;
    await writeFile(
      htmlPath,
      '<!doctype html><meta charset="utf-8"><title>Material review</title><p>Review pending</p><div style="display:flex;gap:1em">' +
        ["albedo@1x.png", "dusk-rain.png", "night.png"]
          .map((name) => `<figure><img src="${name}"><figcaption>${name}</figcaption></figure>`)
          .join("") +
        "</div>",
    );
    sidecars.set(`${htmlPath}.provenance.json`, {
      ...common,
      path: htmlPath,
      sha256: sha256(new Uint8Array(await readFile(htmlPath))),
      method: "material-review-html",
      version: "1",
    });
  } catch (error) {
    if (error && typeof error === "object" && "commandRecord" in error)
      commandResults.push(portableCommand(error.commandRecord as CommandRecord));
    reasons.push({
      check: "material-delivery",
      passed: false,
      reason: portable(error instanceof Error ? error.message : String(error)),
      source: "deterministic",
    });
    await writeReport();
    throw error;
  }
  return writeReport();
}
