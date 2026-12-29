/**
 * `import --spec`: a file made elsewhere (a bought or hand-drawn tile sheet) taken in by the kind
 * the spec names, its bytes as given, and staged as a run's one candidate with its origin on
 * record, so `pick` takes it as it takes any staged candidate. Makes no model call.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { RefusingCaller } from "../calls.ts";
import type { Caller } from "../calls.ts";
import { InputError } from "../errors.ts";
import type { ExtensionRegistry } from "../extensions/registry.ts";
import { runKindChecks } from "../generators/generator.ts";
import type { KindRead } from "../generators/generator.ts";
import { validateKindProfile, validateKindSpec } from "../kind-schemas.ts";
import { licenseFields } from "../license.ts";
import { writeRun } from "../loop.ts";
import type { RunRecord, StagedCandidate } from "../loop.ts";
import { declarer } from "../machine-identity.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType, sourceDeclaration } from "../metadata.ts";
import type { DigitalSourceType } from "../metadata.ts";
import type { OriginRecord } from "../origin.ts";
import { sha256, sniffMediaType } from "../request.ts";
import type {
  AssetSpec,
  Provenance,
  SourceRegion,
  Reason,
  StyleBible,
  TargetProfile,
} from "../types.ts";
import { sourceRecord } from "../image/region.ts";

export interface MediaImportOptions {
  spec: AssetSpec;
  specDir: string;
  profile: TargetProfile;
  sheet: Uint8Array;
  sheetPath: string;
  /** Set when `sheet` is a region of the file at `sheetPath`. */
  sheetRegion?: SourceRegion;
  /** The sheet is marked local. */
  local?: boolean;
  tool: string;
  origin: OriginRecord | undefined;
  digitalSourceType?: DigitalSourceType;
  registry: ExtensionRegistry;
  /** The project's tile kinds, handed to the kind, which calls it only when it needs them. */
  tileKinds(): readonly string[];
  /** Given: the kind proposes from the file once it passes its checks, and nothing is staged. */
  propose?: Caller;
  /** The run directory the runner opened for the request, `<runs>/r-<16 hex>/`. */
  runDir: string;
  now?: () => Date;
}

/** Staged: the run and its one candidate. */
export interface MediaImportStaged {
  run: RunRecord;
  runDir: string;
  candidate: StagedCandidate;
}

/** Not staged: what the kind read from the file, for a person to confirm in the spec. */
export type MediaImportRead = KindRead & {
  /** A model proposed it (`propose`), rather than the kind reading what the spec left out. */
  proposed?: true;
};

/** Not staged: the kind's exact checks the file failed. */
export interface MediaImportRefused {
  failed: Reason[];
}

/** An import reads no style bible: its checks see none, so no palette. */
const NO_BIBLE: StyleBible = { version: "none", palette: [], references: [] };

export async function importMedia(
  options: MediaImportOptions,
): Promise<MediaImportStaged | MediaImportRead | MediaImportRefused> {
  const { spec, profile, registry } = options;
  registry.requireKind(spec.kind);
  const kind = registry.kinds.find((k) => k.kind === spec.kind);
  if (kind?.importMedia === undefined)
    throw new InputError(
      `kind ${spec.kind} is generated, not imported; import --spec takes a kind that imports a file (such as tiles:sheet)`,
    );
  validateKindSpec(kind, spec);
  validateKindProfile(kind, profile);
  const origin = options.origin;
  if (origin === undefined)
    throw new InputError(
      'import --spec needs --origin <origin.json> with kind "human-made" or "third-party" and evidence of origin',
    );
  if (origin.kind === "third-party" && origin.terms === undefined)
    throw new InputError(
      'A third-party import needs the supplier as "source", proof of purchase as "evidence" and the licence "terms" in --origin',
    );
  const bytes = options.sheet;
  const mediaType = sniffMediaType(bytes);
  // The file's own signature names its type, so a misnamed file is staged under its real one.
  const extension =
    mediaType === "application/octet-stream"
      ? extname(options.sheetPath).slice(1).toLowerCase() || "bin"
      : (mediaType.split("/")[1] as string);
  const taken = kind.importMedia({
    spec,
    profile,
    bytes,
    mediaType,
    extension,
    tileKinds: options.tileKinds,
  });
  if ("read" in taken) return taken;
  const output = { ...taken.output, bytes, mediaType, extension };

  // The kind's exact checks, as stage runs them on a generated candidate; they make no call.
  const refusing = () =>
    new RefusingCaller(`an exact check of ${kind.kind} makes no provider call`);
  const reasons = await runKindChecks(
    (kind.checks ?? []).filter((c) => c.mode === "exact"),
    { spec, profile, bible: NO_BIBLE, output },
    refusing(),
    refusing,
  );
  const failed = reasons.filter((r) => !r.passed);
  if (failed.length > 0) return { failed };
  if (options.propose !== undefined) {
    if (kind.proposeImport === undefined)
      throw new InputError(`kind ${kind.kind} proposes nothing from an imported file`);
    const proposal = await kind.proposeImport(
      { spec, profile, bytes, mediaType, extension, tileKinds: options.tileKinds, output },
      options.propose,
    );
    return { ...proposal, proposed: true };
  }

  const sheetSha = sha256(bytes);
  const declaration =
    options.digitalSourceType === undefined
      ? undefined
      : sourceDeclaration(options.digitalSourceType, declarer());
  // A crop carries no metadata: a region's embedded source type is the whole file's.
  const digitalSourceType =
    (options.sheetRegion
      ? options.sheetRegion.digitalSourceType
      : readDigitalSourceType(bytes, mediaType)) ??
    declaration?.value ??
    DIGITAL_SOURCE_TYPES.undeclared;
  const runDir = resolve(options.runDir);
  const runId = basename(runDir);
  await mkdir(runDir, { recursive: true });
  const at = (options.now ?? (() => new Date()))().toISOString();
  const provenance: Provenance = {
    origin,
    digitalSourceType,
    ...(declaration && { sourceDeclaration: declaration }),
    generator: "import",
    route: `import:${kind.kind}`,
    models: [],
    prompt: `Imported from ${basename(options.sheetPath)} (${options.tool}) with its bytes as given; no model call.`,
    parameters: taken.parameters,
    requestIds: [],
    referenceHashes: [],
    bibleVersion: "none",
    ...licenseFields(profile, []),
    providerTerms: [],
    startedAt: at,
    finishedAt: at,
    costUsd: 0,
    calls: [],
    sheet: {
      path: options.sheetPath,
      ...sourceRecord({ sha256: sheetSha, mediaType, region: options.sheetRegion }),
      ...(options.local && { use: "local" as const }),
      tool: options.tool,
    },
  };
  const candidate: StagedCandidate = {
    id: "c1",
    file: `c1.${extension}`,
    mediaType,
    extension,
    sha256: sheetSha,
    reasons,
    fields: output.fields,
    provenance,
  };
  const run: RunRecord = {
    runId,
    runDir,
    createdAt: at,
    spec,
    specDir: options.specDir,
    profile,
    bibleVersion: "none",
    capUsd: 0,
    estimateUsd: 0,
    spentUsd: 0,
    requested: 1,
    candidates: [candidate],
    filtered: 0,
    errors: [],
  };
  await writeFile(join(runDir, candidate.file), bytes);
  await writeRun(runDir, run);
  return { run, runDir, candidate };
}
