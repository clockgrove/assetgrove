/**
 * The style references of one request (docs/style-references.md): the bible's approved art that
 * steers a new-image generation. The plan step resolves and refuses entries, orders the ones that
 * match the request's look, ranks them by image search when more match than a route takes, and
 * hands the loaded files to the `Caller` and the choice to the WorkPlan.
 */
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { calling, searchCall } from "./commands/search.ts";
import type { RunContext } from "./commands/types.ts";
import { InputError } from "./errors.ts";
import { CORE_REGISTRY } from "./extensions/registry.ts";
import { termsProblems } from "./origin.ts";
import type { LibraryOrigin } from "./origin.ts";
import { loadReference, sha256, subjectOf } from "./request.ts";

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
  sha256: string;
}

export interface StyleReferencePlan {
  /** Entries matching the request's look (all usable ones). */
  matched: number;
  ranking: "nearest" | "listed";
  searchError?: string;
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
}

interface Resolved {
  entry: StyleReference;
  planned: PlannedStyleReference;
  loaded: LoadedReference;
}

export async function chooseStyleReferences(input: {
  bible: StyleBible;
  bibleDir: string;
  spec: AssetSpec;
  /** The request's image operations. */
  operations: readonly string[];
  routes: Readonly<Record<string, Route>>;
  /** To open the project for assets. */
  stateDir: string;
  /** The subject's reference images (absolute), for ranking. */
  queryPaths?: readonly string[];
  /** For the search slot; absent, the listed order. */
  ctx?: RunContext;
  /**
   * The sha256 of each reference the request's calls already send as their own (anchors, subject
   * references, key pose): such an entry is left out before the cut, so the recorded choice is what
   * the calls send and a library asset takes its place.
   */
  own?: readonly string[];
}): Promise<StyleReferenceChoice> {
  const entries = input.bible.styleReferences ?? [];
  if (entries.length === 0 || input.operations.length === 0) return { references: [], reads: {} };

  let project: Project | undefined;
  let assets: ReturnType<typeof loadAssets> | undefined;
  const resolved: Resolved[] = [];
  for (const entry of entries) {
    if (entry.source === "anchor") {
      const path = resolve(input.bibleDir, entry.ref);
      // The path as the bible names it, so provenance records no local directory.
      const loaded = await loadReference(
        entry.ref,
        `style reference: anchor ${entry.ref}`,
        input.bibleDir,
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
      continue;
    }
    if (project === undefined) {
      try {
        project = await openProject(projectDir(undefined, input.bibleDir), input.stateDir);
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
  }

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
  let ranking: "nearest" | "listed" = "listed";
  let searchError: string | undefined;
  let ordered = grouped.flat();
  const slot = (input.ctx?.extensions ?? CORE_REGISTRY).search;
  const queryPath = input.queryPaths?.[0];
  if (
    sendable.length > limit &&
    limit > 0 &&
    input.ctx !== undefined &&
    slot?.find !== undefined &&
    queryPath !== undefined
  ) {
    try {
      const { context } = await searchCall("find", undefined, input.ctx);
      const image = new Uint8Array(await readFile(queryPath));
      const result = await calling(() =>
        slot.find({ like: { image }, sources: ["pick", "reference"], limit: 100 }, context),
      );
      const root = projectDir(undefined);
      const rank = new Map<string, number>();
      for (const hit of result.hits) {
        const real = realOf(resolve(root, hit.path));
        if (real !== undefined && !rank.has(real)) rank.set(real, rank.size);
      }
      const position = (r: Resolved): number => rank.get(realOf(r.planned.path) ?? "") ?? Infinity;
      ordered = grouped.flatMap((g) =>
        g
          .map((r, i) => ({ r, i }))
          .sort((a, b) => position(a.r) - position(b.r) || a.i - b.i)
          .map((x) => x.r),
      );
      ranking = "nearest";
    } catch (error) {
      searchError = error instanceof Error ? error.message : String(error);
    }
  }

  const chosen = ordered.slice(0, limit);
  const plan: StyleReferencePlan = {
    matched: matching.length,
    ranking,
    ...(searchError !== undefined && { searchError }),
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
  return {
    plan,
    references: chosen.map((r) => r.loaded),
    reads: Object.fromEntries(chosen.map((r, i) => [`styleReference/${i + 1}`, r.planned.path])),
  };
}

/** The sha256 of each file, for `chooseStyleReferences`' `own`; a file that cannot be read is skipped. */
export async function fileHashes(paths: readonly string[]): Promise<string[]> {
  const hashes: string[] = [];
  for (const path of paths) {
    try {
      hashes.push(sha256(new Uint8Array(await readFile(path))));
    } catch {
      // A missing subject file is the plan step's own refusal, reported where it is loaded.
    }
  }
  return hashes;
}

function realOf(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
