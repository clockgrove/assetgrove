/**
 * The search package's entry for core's extension API: fills the `search` slot over GroveIndex,
 * with a local collection at `<stateDir>/search` and, when settings name one, a shared store.
 * GroveIndex loads lazily, after the platform check.
 */
import type {
  Extension,
  ExtensionContext,
  NearMatchQuery,
  SearchContext,
  SearchFindResult,
  SearchForecast,
  SearchOutliersResult,
  SearchQuery,
  SearchSlot,
  SetupContext,
} from "@clockgrove/assetgrove/extension";
import {
  type Embedder,
  type FilterTerm,
  type Example,
  type FindQuery,
  findAcross,
  MODEL_MANIFEST,
  modelIsInstalled,
  pendingSource,
  setupModel,
  sha256Hex,
  syncSource,
  toBase64,
} from "@clockgrove/groveindex";
import { librarySource, renameWhere, toHit } from "./documents.ts";
import { assertSupportedPlatform, mapped, paidRunRequired, SearchError } from "./errors.ts";
import { RouteEmbedder } from "./route-embedder.ts";
import { nearMatch } from "./near-match.ts";
import {
  embedderFor,
  localKey,
  modelsDir,
  localDir,
  Opened,
  sharedFresh,
  sharedKey,
} from "./stores.ts";

const localSource = (ctx: SearchContext, o: { clean?: boolean } = {}) =>
  librarySource(ctx.library, ctx.settings.store ? ["candidate", "folder"] : undefined, {
    candidates: ctx.settings.candidates,
    ...o,
  });
const sharedSource = (ctx: SearchContext) =>
  librarySource(ctx.library, ["pick", "reference"], { clean: true });

async function find(q: SearchQuery, ctx: SearchContext): Promise<SearchFindResult> {
  const embedder = await embedderFor(ctx);
  const paid = embedder.paid === true;
  // A hosted embedder spends, so without its paid-run port a read answers from stored vectors.
  const spends = paid && ctx.embedder?.embed !== undefined;
  const store = ctx.settings.store;
  // Words need a query embedding, which only a confirmed paid run may make.
  if (paid && !spends && (q.words?.trim() ?? "") !== "") throw paidRunRequired();
  const opened = new Opened();
  try {
    const local = await opened.local(ctx, embedder, { source: localSource(ctx), guard: true });
    if (spends) await syncSource(local, localSource(ctx));
    const shared = store ? await opened.shared(ctx, store, embedder, { guard: true }) : undefined;
    const searched = shared ? [local, shared] : [local];
    if (q.allGames) {
      searched.push(
        ...(await opened.other(ctx, embedder, local, shared && store && { index: shared, store })),
      );
    }

    let like: Example | undefined;
    if (q.like && "address" in q.like) {
      like = { id: q.like.address };
      // GroveIndex resolves the address before any index's find refreshes it: a free refresh comes first.
      // A local index opened with its source refreshes before each find, so this one-hit find
      // refreshes it as the find itself would, rewriting nothing when nothing changed.
      if (!paid) await local.find({ limit: 1 });
    } else if (q.like && paid && !spends) {
      // Embedding the image is a paid call: only a vector already stored ranks, found by asking
      // no server this machine embeds for, since asking sends the image.
      const vector = await opened.storedVector(searched, toBase64(q.like.image));
      if (vector === null) {
        throw new SearchError(
          "invalid_input",
          "This image is not in the index, and the hosted embedder embeds only in a paid request.",
          {
            details: { sha256: sha256Hex(q.like.image), reason: "not_indexed" },
            hint: "Use the find tool (assetgrove find --like <file>), which asks before it spends.",
          },
        );
      }
      like = { vector };
    } else if (q.like) like = { image: toBase64(q.like.image) };
    const filter: FilterTerm[] = [];
    const sources = q.sources ?? [];
    if (sources.length === 1)
      filter.push({ field: "source", op: "=", value: sources[0] as string });
    else if (sources.length > 1) filter.push({ field: "source", op: "in", value: [...sources] });
    const query: FindQuery = {
      ...(q.words !== undefined && { words: q.words }),
      ...(like && { like }),
      ...(q.where && { where: renameWhere(q.where) as string[] }),
      filter,
      limit: q.limit,
      ...(spends && { embedQuery: true }),
    };
    const found = await findAcross(searched, query);
    const entry = (key: string) => found.indexes.find((i) => i.collection === key);
    const here = entry(localKey(ctx.worktree));
    const localFresh = spends || here?.fresh === true;
    const hits = found.hits.map(toHit);
    if (!shared) return { hits, fresh: localFresh, builtFrom: here?.builtFrom ?? null };
    const built = entry(await sharedKey(ctx))?.builtFrom ?? null;
    return { hits, fresh: localFresh && (await sharedFresh(built, ctx.library)), builtFrom: built };
  } finally {
    opened.close();
  }
}

/**
 * Every member of a set of asset addresses ranked by its indexed image vector, uncut. A free read:
 * it ranks the vectors already stored and refreshes nothing, under every embedder. The index
 * holding most of the members ranks them (the shared one on a tie): picks and references live
 * in the shared store when one is set, so a set of picks is never split.
 */
async function outliers(addresses: string[], ctx: SearchContext): Promise<SearchOutliersResult> {
  const embedder = await embedderFor(ctx);
  const store = ctx.settings.store;
  const opened = new Opened();
  try {
    const ids = [...new Set(addresses)];
    const indexes = [await opened.local(ctx, embedder, { readOnly: true, guard: true })];
    if (store) indexes.unshift(await opened.shared(ctx, store, embedder, { guard: true }));
    const ranked = await Promise.all(indexes.map((i) => i.rank({ ids })));
    const best = ranked.reduce((a, b) => (b.members > a.members ? b : a));
    return {
      members: best.members,
      ranking: best.ranking.map(({ id, distance }) => ({ address: id, distance })),
    };
  } finally {
    opened.close();
  }
}

async function index(
  options: { rebuild?: boolean },
  ctx: SearchContext,
): Promise<Record<string, unknown>> {
  const embedder = await embedderFor(ctx);
  const store = ctx.settings.store;
  const rebuild = options.rebuild === true;
  const opened = new Opened();
  try {
    const result: Record<string, unknown> = {};
    // The shared index is built from a clean HEAD: refused before anything is opened or written.
    if (store?.writer && !(await ctx.library.clean())) {
      throw new SearchError(
        "invalid_input",
        "The shared index is built from a clean HEAD, but there are uncommitted changes under the library root.",
        { hint: "Commit or stash the changes, then run `assetgrove search index` again." },
      );
    }
    const local = await opened.local(ctx, embedder);
    result.local = await syncSource(local, localSource(ctx), { rebuild });
    if (store?.writer) {
      const shared = await opened.shared(ctx, store, embedder, { write: true });
      const stats = await syncSource(shared, sharedSource(ctx), { rebuild });
      const { builtFrom } = await shared.status();
      result.remote = { written: true, uri: store.uri, stats, builtFrom };
    } else if (store) {
      result.remote = { written: false, reason: "writer false" };
    }
    return result;
  } finally {
    opened.close();
  }
}

function routeIdentity(e: Embedder): Record<string, string> {
  const { id, revision } = e;
  return e instanceof RouteEmbedder
    ? { id, revision, route: e.route, model: e.model }
    : { id, revision };
}

/** The embedder a collection records, with a route embedder's route and model read back from its revision (`route/model`). */
function recordedIdentity(
  r: { id: string; revision: string; dimension: number } | null,
): Record<string, unknown> | null {
  if (r === null || r.id !== "route") return r;
  const at = r.revision.indexOf("/");
  return at < 0 ? r : { ...r, route: r.revision.slice(0, at), model: r.revision.slice(at + 1) };
}

async function status(ctx: SearchContext): Promise<Record<string, unknown>> {
  const store = ctx.settings.store;
  const useModel = ctx.settings.embedder === "local";
  const installed = useModel ? await modelIsInstalled(modelsDir(ctx)) : true;
  const identity = useModel
    ? { id: MODEL_MANIFEST.id, revision: MODEL_MANIFEST.revision }
    : routeIdentity(await embedderFor(ctx));
  const out: Record<string, unknown> = {
    store: localDir(ctx),
    embedder: identity,
    model: { installed },
  };
  if (!installed) return out;
  const embedder = await embedderFor(ctx);
  const opened = new Opened();
  try {
    const local = await (await opened.local(ctx, embedder, { readOnly: true })).status();
    out.recordedEmbedder = recordedIdentity(local.recordedEmbedder);
    out.files = local.documents;
    out.builtFrom = local.builtFrom;
    if (store) {
      const shared = await (await opened.shared(ctx, store, embedder)).status();
      out.remote = {
        uri: store.uri,
        writer: store.writer,
        collection: shared.collection,
        recordedEmbedder: recordedIdentity(shared.recordedEmbedder),
        builtFrom: shared.builtFrom,
        fresh: await sharedFresh(shared.builtFrom, ctx.library),
      };
    }
    return out;
  } finally {
    opened.close();
  }
}

/** What a request would embed, counted without embedding, writing or calling the port. */
async function forecast(
  request: { index: { rebuild?: boolean } } | { find: SearchQuery },
  ctx: SearchContext,
): Promise<SearchForecast> {
  const embedder = await embedderFor(ctx);
  const store = ctx.settings.store;
  const rebuild = "index" in request && request.index.rebuild === true;
  const opened = new Opened();
  try {
    const local = await opened.local(ctx, embedder, { readOnly: true });
    const pending = [await pendingSource(local, localSource(ctx), { rebuild })];
    let queries = 0;
    let query = "";
    if ("index" in request) {
      if (store?.writer) {
        const shared = await opened.shared(ctx, store, embedder);
        pending.push(await pendingSource(shared, sharedSource(ctx), { rebuild }));
      }
    } else {
      const q = request.find;
      // An empty listing asks the shared index only whether another embedder built it.
      if (store) await (await opened.shared(ctx, store, embedder)).pending({ documents: [] });
      const words = q.words?.trim() ?? "";
      if (words !== "") queries++;
      if (q.like && "image" in q.like) queries++;
      query = JSON.stringify({
        words,
        like: q.like && ("image" in q.like ? sha256Hex(q.like.image) : q.like.address),
      });
    }
    const state = sha256Hex(
      JSON.stringify({ pending: pending.map((p) => p.fingerprint).join(""), query }),
    );
    return {
      images: pending.reduce((n, p) => n + p.images, 0),
      texts: pending.reduce((n, p) => n + p.texts, 0),
      queries,
      state,
    };
  } finally {
    opened.close();
  }
}

async function setup(ctx: SetupContext): Promise<Record<string, unknown>> {
  if (ctx.search.embedder === "scripted") return { model: "scripted", installed: true };
  if (ctx.search.embedder === "route") return { model: "route", installed: true };
  const { dir } = await setupModel({
    modelsDir: ctx.dir,
    download: ctx.download,
    onProgress: ctx.log,
  });
  return { dir, model: MODEL_MANIFEST.id, installed: true };
}

type Here = { platform: string; arch: string };

/** Every call refuses on an unsupported platform before GroveIndex opens anything, and fails only as a SearchError. */
const guarded =
  (here: Here) =>
  <A extends unknown[], R>(f: (...args: A) => Promise<R>) =>
  (...args: A): Promise<R> =>
    mapped(async () => {
      assertSupportedPlatform(here);
      return f(...args);
    });

function slot(here: Here): SearchSlot {
  const g = guarded(here);
  return {
    find: g(find),
    outliers: g(outliers),
    index: g(index),
    status: g(status),
    nearMatch: g((q: NearMatchQuery, ctx: SearchContext) => nearMatch(q, ctx)),
    forecast: g(forecast),
  };
}

export const searchSlot: SearchSlot = slot({ platform: process.platform, arch: process.arch });

/**
 * Core's entry. On darwin-x64 the pack still loads, so a command that does not need search runs
 * and the plan step can say it did not search (reason `platform`); every call of its slot and its
 * setup refuses with `extension_unavailable`, reason `platform`, before GroveIndex opens anything.
 */
export default function searchExtension(
  context: ExtensionContext,
  here: Here = { platform: process.platform, arch: process.arch },
): Extension {
  const downloadOrigins = [
    ...new Set(
      [MODEL_MANIFEST.primaryBase, MODEL_MANIFEST.mirrorBase].map((u) => new URL(u).origin),
    ),
  ];
  let unsupported: string | undefined;
  try {
    assertSupportedPlatform(here);
  } catch (error) {
    unsupported = (error as Error).message;
  }
  return {
    api: context.api,
    name: "search",
    search: slot(here),
    setup: guarded(here)(setup),
    downloadOrigins,
    ...(unsupported !== undefined && { unsupported }),
  };
}
