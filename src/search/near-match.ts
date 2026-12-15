/**
 * Near matches before paid generation (design section 7.6): with search loaded and `search.nearMatch`
 * on, the plan step of plan, stage, apply and generate-sheet lists up to three picked assets of the
 * spec's kind, ranked closest to the request by the slot, for the person to judge: no subject
 * filter and no similarity cut. Every plan step reports whether it searched, and why not.
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadBible } from "../bible.ts";
import { searchCall, searchSettings, slotError } from "../commands/search.ts";
import type { RunContext } from "../commands/types.ts";
import type { SearchFindResult, SearchHit } from "../extension/api.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import type { GenerationBrief } from "../planning.ts";
import { decodeHeif, encodeDecodedHeif, isHeif } from "../image/heif-decode.ts";
import { sniffMediaType, subjectOf } from "../request.ts";
import { loadAssets, mediaPath, openProject, projectDir } from "../tree/project.ts";
import type { Project } from "../tree/project.ts";
import type { AssetSpec, StyleBible } from "../types.ts";
import { writeFindSheet } from "./sheet.ts";

/** The most near matches a plan lists. */
export const NEAR_MATCH_LIMIT = 3;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Why the plan step did not search (design section 7.6). */
export type NearMatchReason =
  | "pack-off"
  | "setting-off"
  | "library-empty"
  | "platform"
  | "model-missing";

/** One picked asset ranked close to the request, with the signals that ranked it. */
export interface NearMatch {
  address: string;
  rank: number;
  score: number;
  kind: string;
  subject: string;
  title?: string;
  /** `words`: the request's words ranked it; `references`: the reference images it resembles. */
  why: { words: boolean; references: string[] };
}

/**
 * Whether the plan step searched for near matches, over what, and what it found or why it did not
 * look. `searched: false` always carries `reason`; `platform` names the platform, and
 * `model-missing` gives the `fix`. A search that failed otherwise has `error`, which the plan
 * step reports as its `searchError`; the plan goes on.
 */
export interface NearMatches {
  searched: boolean;
  reason?: NearMatchReason;
  platform?: string;
  fix?: string;
  /** The picked assets in the library. */
  libraryCount: number;
  /** Those of the spec's kind, the ones compared. */
  considered: number;
  matches: NearMatch[];
  /** The contact sheet of `matches`, when there are any. */
  sheet?: string;
  error?: string;
}

/**
 * The picked assets of the project at the working directory's Git top level, and those of `kind`:
 * every carded asset with a media path, as the library reader lists picks. No project counts 0; a
 * library that cannot be read (an invalid `labels.json`) counts 0 with its `error`.
 */
async function pickCounts(
  kind: string | undefined,
  ctx: RunContext,
): Promise<{ libraryCount: number; considered: number; error?: string }> {
  let project: Project;
  try {
    project = await openProject(projectDir(undefined), ctx.settings.stateDir);
  } catch {
    return { libraryCount: 0, considered: 0 };
  }
  let assets: ReturnType<typeof loadAssets>;
  try {
    assets = loadAssets(project);
  } catch (error) {
    return { libraryCount: 0, considered: 0, error: messageOf(error) };
  }
  let libraryCount = 0;
  let considered = 0;
  for (const asset of assets.values()) {
    try {
      mediaPath(project, asset);
    } catch {
      continue;
    }
    libraryCount++;
    if (kind !== undefined && asset.kind === kind) considered++;
  }
  return { libraryCount, considered };
}

/** The plan step's report when it could not even read its request: the library, counted. */
export async function nearMatchFailure(error: unknown, ctx: RunContext): Promise<NearMatches> {
  const { libraryCount, considered } = await pickCounts(undefined, ctx);
  return { searched: true, libraryCount, considered, matches: [], error: messageOf(error) };
}

/**
 * The reference images that show the thing requested: the spec's key pose; when the Markdown
 * bible at `biblePath` locks the spec's subject, its approved turnaround; and the JSON style
 * bible's references tagged with the spec's subject (and its look, when the reference names one),
 * the ones generation itself sends for the subject. The Markdown bible's style anchors (positive
 * and negative), the perspective sample and other subjects' references are left out: they show
 * the look of the whole game, not this asset.
 */
export async function subjectReferencePaths(
  spec: { value: AssetSpec; dir: string },
  biblePath?: string,
  styleBible?: { value: StyleBible; dir: string },
): Promise<string[]> {
  const paths: string[] = [];
  const subject = subjectOf(spec.value);
  for (const r of Array.isArray(styleBible?.value.references) ? styleBible.value.references : []) {
    if (
      r.subject === subject &&
      r.role !== "perspective" &&
      (r.look === undefined || r.look === spec.value.look)
    )
      paths.push(resolve(styleBible!.dir, r.path));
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

/**
 * The near matches of one spec. Not searched, with its reason: no loaded slot searches near matches
 * (`pack-off`), `search.nearMatch` is false (`setting-off`), or no pick of the spec's kind exists
 * (`library-empty`, before the slot is called, so no model loads); the slot's own refusals map to
 * `platform` and `model-missing`. Any other failure, a library that cannot be read included, is
 * recorded in `error`.
 */
export async function nearMatchesFor(
  spec: Pick<AssetSpec, "kind" | "assetId" | "subject">,
  referencePaths: readonly string[],
  ctx: RunContext,
  brief?: GenerationBrief,
): Promise<NearMatches> {
  const { error: unreadable, ...counts } = await pickCounts(spec.kind, ctx);
  const not = (reason: NearMatchReason, more: Partial<NearMatches> = {}): NearMatches => ({
    searched: false,
    reason,
    ...more,
    ...counts,
    matches: [],
  });
  const slot = (ctx.extensions ?? CORE_REGISTRY).search;
  if (slot?.nearMatch === undefined) return not("pack-off");
  if (searchSettings(ctx.settings).nearMatch === false) return not("setting-off");
  const searched = { searched: true, ...counts };
  if (unreadable !== undefined) return { ...searched, matches: [], error: unreadable };
  if (counts.considered === 0) return not("library-empty");
  try {
    const { context, reader } = await searchCall("find", undefined, ctx);
    const references: Uint8Array[] = [];
    const referenceFiles: string[] = [];
    for (const path of new Set(referencePaths)) {
      const bytes = new Uint8Array(await readFile(path));
      const type = sniffMediaType(bytes);
      if (!type.startsWith("image/")) continue;
      // A HEIC or HEIF goes to the slot as it goes to a model (`loadReference`).
      references.push(
        isHeif(type) ? encodeDecodedHeif(await decodeHeif(bytes, path)).bytes : bytes,
      );
      referenceFiles.push(path);
    }
    const words = [brief?.purpose, brief?.appearsIn, brief?.mood, brief?.context]
      .filter((v): v is string => typeof v === "string" && v.trim() !== "")
      .join(" ");
    let result: SearchFindResult;
    try {
      result = await slot.nearMatch(
        {
          kind: spec.kind,
          subject: spec.subject ?? spec.assetId,
          ...(words !== "" && { brief: words }),
          references,
          limit: NEAR_MATCH_LIMIT,
        },
        context,
      );
    } catch (error) {
      const refusal = slotRefusal(error);
      if (refusal) return not(refusal.reason, refusal.more);
      throw slotError(error);
    }
    const hits = result.hits.slice(0, NEAR_MATCH_LIMIT);
    if (hits.length === 0) return { ...searched, matches: [] };
    const images = await Promise.all(hits.map((hit) => reader.loadImageByPath(hit.path)));
    const sheet = await writeFindSheet(
      hits,
      images,
      join(ctx.settings.stateDir, "search", "sheets"),
    );
    return { ...searched, matches: hits.map((hit) => nearMatchOf(hit, referenceFiles)), sheet };
  } catch (error) {
    return { ...searched, matches: [], error: messageOf(error) };
  }
}

/** A slot's refusal that is a reason not to search: the platform, or a model setup has not downloaded. */
function slotRefusal(
  error: unknown,
): { reason: NearMatchReason; more: Partial<NearMatches> } | undefined {
  const e = error as { code?: unknown; hint?: unknown; details?: Record<string, unknown> } | null;
  if (e?.code === "model_missing") {
    const fix = typeof e.hint === "string" ? e.hint : "Run `assetgrove extensions setup search`.";
    return { reason: "model-missing", more: { fix } };
  }
  if (e?.code === "extension_unavailable" && e.details?.["reason"] === "platform") {
    const { platform, arch } = e.details;
    const named = [platform, arch].filter((v) => typeof v === "string").join("-");
    return { reason: "platform", more: { platform: named === "" ? process.platform : named } };
  }
  return undefined;
}

function nearMatchOf(hit: SearchHit, referenceFiles: readonly string[]): NearMatch {
  const field = (name: string) =>
    typeof hit.fields[name] === "string" ? (hit.fields[name] as string) : "";
  return {
    address: hit.address,
    rank: hit.rank,
    score: hit.score,
    kind: field("kind"),
    subject: field("subject"),
    ...(hit.sharedText.title && { title: hit.sharedText.title }),
    why: {
      words: hit.why?.words === true,
      references: (hit.why?.references ?? []).flatMap((i) =>
        referenceFiles[i] === undefined ? [] : [referenceFiles[i]],
      ),
    },
  };
}

/** The plan step's near matches in one line for a person. */
export function nearMatchLine(near: NearMatches): string {
  const pool = `${near.considered} picks of the kind, ${near.libraryCount} in the library`;
  if (!near.searched) {
    const detail = near.platform ?? near.fix;
    return `near matches: not searched (${near.reason}${detail ? `: ${detail}` : ""}; ${pool})`;
  }
  if (near.error !== undefined) return `near matches: the search failed (${near.error}; ${pool})`;
  if (near.matches.length === 0) return `near matches: none ranked (${pool})`;
  const listed = near.matches
    .map((m) => `${m.rank}. ${m.address}${m.title ? ` "${m.title}"` : ""}`)
    .join(", ");
  return `near matches: ${listed} (${pool}); contact sheet ${near.sheet}`;
}
