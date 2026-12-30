/**
 * The style references of one request (docs/style-references.md): the bible's approved art that
 * steers a new-image generation. The plan step resolves and refuses entries, orders the ones that
 * match the request's look, groups them by kind, and
 * hands the loaded files to the `Caller` and the choice to the WorkPlan.
 */
import { sourceRecord } from "./image/region.ts";
import { existsSync } from "node:fs";
import { BIBLE_PATH } from "./init.ts";
import { loadStyleBible } from "./inputs.ts";
import { loadBible } from "./bible.ts";
import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { StillInputs } from "./still-inputs.ts";
import { InputError } from "./errors.ts";
import { termsProblems } from "./origin.ts";
import type { LibraryOrigin } from "./origin.ts";
import {
  LocalImageRefusedError,
  currentCommand,
  localAssetMark,
  noteLocalImage,
} from "./local-use.ts";
import type { ImageSend, LocalImage } from "./local-use.ts";
import { loadReference, sha256, subjectOf } from "./request.ts";
import { routesOf } from "./runs/plan.ts";
import { CHARACTER_3D_KIND, PROP_3D_KIND } from "./model3d/profile.ts";
import { subjectBibleReferences } from "./model3d/views.ts";
import type { PlanJob } from "./runs/plan.ts";

import { routeName } from "./routes.ts";
import type { Route } from "./routes.ts";
import { loadAssets, mediaPath, openProject, projectDir } from "./tree/project.ts";
import type { Project } from "./tree/project.ts";
import type { AssetSpec, LoadedReference, StyleBible, StyleReference } from "./types.ts";

export interface PlannedStyleReference {
  source: "anchor" | "asset";
  /** absolute path */
  path: string;
  /** asset id, for an asset */
  asset?: string;
  kind?: string;
  /** Hash of the bytes sent to the provider, as in the call record. */
  sha256: string;
}

export interface StyleReferencePlan {
  /** Entries matching the request's look (all usable ones). */
  matched: number;
  ranking: "listed";
  /** Ranked; at most the largest `sends`. */
  references: PlannedStyleReference[];
  /** Per image operation: min(route.styleReferences ?? 0, references.length). */
  calls: Array<{ operation: string; model: string; sends: number }>;
  /** Image operations whose route takes none, listed only when something matched. */
  unsupported: Array<{ operation: string; model: string }>;
}

export interface StyleReferenceChoice {
  plan?: StyleReferencePlan;
  references: LoadedReference[];
  /** `styleReference/<n>` to the chosen file, for the request digest. */
  reads: Record<string, string>;
  /** The chosen files, each to the routes that take style references, for the plan step's `sends`. */
  sends?: ImageSend[];
}

interface Resolved {
  entry: StyleReference;
  planned: PlannedStyleReference;
  loaded: LoadedReference;
}

export function takesEditStyle(route: Route | undefined): boolean {
  return route?.imagePricing !== undefined && (route.styleReferences ?? 0) > 0;
}

/** Resolve only opted-in edits. A standalone edit may have no project bible. */
export async function editStyleReferences(input: {
  route: Route | undefined;
  spec: AssetSpec;
  stateDir: string;
  biblePath: string | undefined;
  projectFrom: string;
  ownPaths: string[];
}): Promise<StyleReferenceChoice> {
  const none = { references: [], reads: {} };
  if (!input.route || !takesEditStyle(input.route)) return none;
  const path = input.biblePath ?? resolve(projectDir(undefined, input.projectFrom), BIBLE_PATH);
  if (input.biblePath === undefined && !existsSync(path)) return none;
  const bible = await loadStyleBible(path);
  const choice = await chooseStyleReferences({
    bible: bible.value,
    bibleDir: bible.dir,
    spec: input.spec,
    stateDir: input.stateDir,
    routes: { edit: input.route },
    operations: ["edit"],
    own: await sentReferenceHashes(bible.value, input.ownPaths),
  });
  if (!input.biblePath) choice.reads["bible"] = path;
  return choice;
}

/** Resolve all declared sources before ranking, so missing art can be reported with the other still inputs. */
export async function resolveStyleReferences(
  bible: StyleBible,
  bibleDir: string,
  stateDir: string,
  missing?: StillInputs,
) {
  let project: Project | undefined;
  let assets: ReturnType<typeof loadAssets> | undefined;
  const resolved: Resolved[] = [];
  const resolveEntry = async (entry: StyleReference) => {
    if (entry.source === "anchor") {
      const path = resolve(bibleDir, entry.ref);
      // The path as the bible names it, so provenance records no local directory.
      const loaded = await loadReference(
        entry.ref,
        `style reference: anchor ${entry.ref}`,
        bibleDir,
      );
      resolved.push({
        entry,
        loaded,
        planned: {
          source: "anchor",
          path,
          ...(entry.kind !== undefined && { kind: entry.kind }),
          sha256: loaded.sha256,
        },
      });
      return;
    }
    if (project === undefined) {
      try {
        project = await openProject(projectDir(undefined, bibleDir), stateDir);
      } catch (error) {
        throw new InputError(
          `style reference asset ${entry.ref}: the project cannot be opened: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      assets = loadAssets(project);
    }
    const asset = assets!.get(entry.ref);
    if (asset === undefined)
      throw new InputError(`style reference asset ${entry.ref} is not in the library`);
    if (asset.state !== "approved")
      throw new InputError(
        `style reference asset ${entry.ref} is ${asset.state ?? "without a state"}; only an approved asset may be one`,
      );
    const problems = termsProblems(asset.card.data["origin"] as LibraryOrigin | undefined, [
      "reference",
    ]);
    if (problems.length > 0)
      throw new InputError(
        `style reference asset ${entry.ref} cannot be used: ${problems[0]!.reason}`,
      );
    const path = mediaPath(project, asset);
    const loaded = await loadReference(
      relative(project.dir, path).split(sep).join("/"),
      `style reference: asset ${entry.ref}`,
      project.dir,
    );
    const kind = entry.kind ?? asset.kind;
    const mark = localAssetMark(entry.ref);
    if (mark !== undefined)
      noteLocalImage(
        (loaded.local = {
          path: mark.path,
          sha256: sourceRecord(loaded).sha256,
          use: "local",
          from: mark.from,
        }),
      );
    resolved.push({
      entry,
      loaded,
      planned: {
        source: "asset",
        path,
        asset: entry.ref,
        ...(kind !== undefined && { kind }),
        sha256: loaded.sha256,
      },
    });
  };

  for (const [index, entry] of (bible.styleReferences ?? []).entries()) {
    if (missing)
      await missing.read(
        `styleReferences.${index}.${entry.source}`,
        "Set styleReferences to available, approved art.",
        () => resolveEntry(entry),
      );
    else await resolveEntry(entry);
  }
  return resolved;
}

export async function chooseStyleReferences(input: {
  resolved?: Resolved[];
  bible: StyleBible;
  bibleDir: string;
  spec: AssetSpec;
  /** The request's image operations. */
  operations: readonly string[];
  routes: Readonly<Record<string, Route>>;
  /** To open the project for assets. */
  stateDir: string;
  /**
   * Sent hashes of the request's own references (anchors, subject
   * references, key pose): such an entry is left out before the cut, so the recorded choice is what
   * the calls send and a library asset takes its place.
   */
  own?: readonly string[];
}): Promise<StyleReferenceChoice> {
  const entries = input.bible.styleReferences ?? [];
  if (entries.length === 0 || input.operations.length === 0) return { references: [], reads: {} };

  const resolved =
    input.resolved ?? (await resolveStyleReferences(input.bible, input.bibleDir, input.stateDir));
  const look = input.spec.look;
  // Strict: an entry with no look goes only to a spec with none, never to a declared look.
  const matching = resolved.filter((r) => r.entry.look === look);
  const own = new Set(input.own ?? []);
  const sendable = matching.filter((r) => !own.has(r.planned.sha256));
  const subjectKind = input.bible.subjects?.[subjectOf(input.spec)]?.kind ?? "character";
  const group = (r: Resolved): number => {
    const kind = r.planned.kind;
    if (kind === undefined) return 1;
    return kind === input.spec.kind || kind === subjectKind ? 0 : 2;
  };
  const grouped = [0, 1, 2].map((g) => sendable.filter((r) => group(r) === g));

  const limit = Math.max(
    0,
    ...input.operations.map((op) => input.routes[op]?.styleReferences ?? 0),
  );
  const chosen = grouped.flat().slice(0, limit);
  const plan: StyleReferencePlan = {
    matched: matching.length,
    ranking: "listed",
    references: chosen.map((r) => r.planned),
    calls: input.operations.map((operation) => ({
      operation,
      model: input.routes[operation]?.model ?? "",
      sends: Math.min(input.routes[operation]?.styleReferences ?? 0, chosen.length),
    })),
    unsupported:
      matching.length > 0
        ? input.operations
            .filter((op) => (input.routes[op]?.styleReferences ?? 0) === 0)
            .map((operation) => ({ operation, model: input.routes[operation]?.model ?? "" }))
        : [],
  };
  const taking = input.operations.filter((op) => (input.routes[op]?.styleReferences ?? 0) > 0);
  const routeNames = taking.map((op) =>
    routeName(input.routes[op]?.provider ?? "", op, input.routes[op]?.model ?? ""),
  );
  // A library asset's mark is by id, not by file, so it is refused here, before any reservation.
  const local = chosen.filter((r) => r.loaded.local !== undefined && r.planned.source === "asset");
  if (local.length > 0 && routeNames.length > 0)
    throw new LocalImageRefusedError(
      local.map((r) => ({
        ...r.loaded.local!,
        command: currentCommand() ?? "",
        route: routeNames.join(", "),
      })),
    );
  return {
    plan,
    sends: chosen.map((r) => ({
      path: r.planned.path,
      ...(routeNames.length > 0 && { routes: routeNames }),
    })),
    references: chosen.map((r) => r.loaded),
    reads: Object.fromEntries(chosen.map((r, i) => [`styleReference/${i + 1}`, r.planned.path])),
  };
}

/** Compare the same bytes as Caller. The plan step reports unreadable subject files. */
export async function sentReferenceHashes(
  bible: StyleBible,
  paths: readonly string[],
): Promise<string[]> {
  if (!bible.styleReferences?.length) return [];
  const hashes: string[] = [];
  for (const path of paths) {
    try {
      hashes.push((await loadReference(path, "subject", ".")).sha256);
    } catch {
      // Leave the refusal to the command so it can report all missing inputs together.
    }
  }
  return hashes;
}

/**
 * What a still's request sends to its image operations: the subject's references, the perspective
 * sample, the spec's key pose and composition image, and the chosen style references. A bible
 * reference of another subject is not sent. Kinds with no image operation name no route.
 */
export function stillSends(input: {
  spec: { value: AssetSpec; dir: string };
  bible: { value: StyleBible; dir: string };
  jobs: readonly PlanJob[];
  operations: readonly string[];
  choice?: StyleReferenceChoice;
}): ImageSend[] {
  const { spec, bible } = input;
  const routes = routesFor(input.jobs, input.operations);
  const subject = subjectOf(spec.value);
  // The 3D generators send every reference of the subject, whatever its look.
  const refs = [CHARACTER_3D_KIND, PROP_3D_KIND].includes(spec.value.kind)
    ? subjectBibleReferences(spec.value, bible.value)
    : (Array.isArray(bible.value.references) ? bible.value.references : []).filter(
        (r) =>
          r.subject === subject &&
          r.role !== "perspective" &&
          (r.look === undefined || r.look === spec.value.look),
      );
  const image = (spec.value.composition as { image?: unknown } | undefined)?.image;
  return [
    ...refs.map((r) => ({ path: r.path, baseDir: bible.dir, ...routes })),
    ...(typeof bible.value.perspective === "string"
      ? [{ path: bible.value.perspective, baseDir: bible.dir, ...routes }]
      : []),
    ...(typeof spec.value.keyPose === "string"
      ? [{ path: spec.value.keyPose, baseDir: spec.dir, ...routes }]
      : []),
    ...(typeof image === "string" ? [{ path: image, baseDir: spec.dir, ...routes }] : []),
    ...(input.choice?.sends ?? []),
  ];
}

/** `{ routes }` naming the jobs' routes of `operations`, or `{}` (every route) when none matches. */
export function routesFor(
  jobs: readonly PlanJob[],
  operations: readonly string[],
): { routes?: string[] } {
  const named = routesOf(jobs.filter((j) => operations.includes(j.operation)));
  return named.length > 0 ? { routes: named } : {};
}

/**
 * The library assets a bible's style references mark `use: local`, each as the local image
 * it is (the asset id as its path, the sha256 of its file): what planning leaves out and lists.
 * An asset that cannot be found is skipped; choosing references reports it.
 */
export async function localStyleAssets(
  bible: StyleBible,
  bibleDir: string,
  stateDir: string,
): Promise<LocalImage[]> {
  const local = (bible.styleReferences ?? []).filter(
    (e) => e.source === "asset" && localAssetMark(e.ref) !== undefined,
  );
  if (local.length === 0) return [];
  const project = await openProject(projectDir(undefined, bibleDir), stateDir);
  const assets = loadAssets(project);
  const images: LocalImage[] = [];
  for (const entry of local) {
    const asset = assets.get(entry.ref);
    if (asset === undefined) continue;
    const bytes = await readFile(mediaPath(project, asset));
    const mark = localAssetMark(entry.ref)!;
    images.push({ path: mark.path, sha256: sha256(bytes), use: "local", from: mark.from });
  }
  return images;
}

/** Subject files already sent by the request, excluded from its style references. */
export async function subjectReferencePaths(
  spec: { value: AssetSpec; dir: string },
  styleBible: { value: StyleBible; dir: string },
  inputs: { perspective: boolean; composition: boolean },
  biblePath?: string,
): Promise<string[]> {
  const paths: string[] = [];
  const subject = subjectOf(spec.value);
  for (const r of Array.isArray(styleBible.value.references) ? styleBible.value.references : []) {
    if (
      r.subject === subject &&
      r.role !== "perspective" &&
      (r.look === undefined || r.look === spec.value.look)
    )
      paths.push(resolve(styleBible.dir, r.path));
  }
  if (inputs.perspective && typeof styleBible.value.perspective === "string")
    paths.push(resolve(styleBible.dir, styleBible.value.perspective));
  if (inputs.composition) {
    const image = spec.value.composition?.image;
    if (typeof image === "string") paths.push(resolve(spec.dir, image));
  }
  if (biblePath !== undefined) {
    try {
      const doc = await loadBible(biblePath);
      const lock = doc.data.identities[subject];
      if (lock) paths.push(resolve(doc.dir, lock.turnaround));
    } catch {
      // A bible that does not load has no identity to compare; the plan step reports it itself.
    }
  }
  if (typeof spec.value.keyPose === "string") paths.push(resolve(spec.dir, spec.value.keyPose));
  return paths;
}
