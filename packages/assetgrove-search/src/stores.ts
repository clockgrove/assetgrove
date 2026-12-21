/**
 * Where a project's rows live: its local collection, the shared one when settings name a store
 * (a bucket GroveIndex opens, or a GroveIndex server), and the embedder both are built by.
 */
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { SearchContext, SearchStoreSettings } from "@clockgrove/assetgrove/extension";
import {
  type BuiltFrom,
  type Embedder,
  type Index,
  LocalIndex,
  loadSiglip2,
  openIndex,
  ScriptedEmbedder,
  sha256Hex,
  type Source,
} from "@clockgrove/groveindex";
import { FIELDS } from "./documents.ts";
import { SearchError } from "./errors.ts";
import { RouteEmbedder } from "./route-embedder.ts";

export const modelsDir = (ctx: SearchContext): string => join(ctx.stateDir, "models");
export const localDir = (ctx: SearchContext): string => join(ctx.stateDir, "search");

const embedders = new Map<string, Promise<Embedder>>();

export function embedderFor(ctx: SearchContext): Promise<Embedder> {
  if (ctx.settings.embedder === "route") {
    if (!ctx.embedder) {
      return Promise.reject(
        new SearchError(
          "settings_invalid",
          'search.embedder is "route" but no embeddings route resolved.',
          { hint: "Give the embeddings role a provider and model in the developer settings." },
        ),
      );
    }
    // Never cached: the port differs per call, a paid run's carrying `embed`.
    return Promise.resolve(new RouteEmbedder(ctx.embedder));
  }
  const key = `${ctx.settings.embedder}\0${modelsDir(ctx)}`;
  let p = embedders.get(key);
  if (!p) {
    p =
      ctx.settings.embedder === "scripted"
        ? Promise.resolve(new ScriptedEmbedder())
        : loadSiglip2(modelsDir(ctx));
    embedders.set(key, p);
    p.catch(() => embedders.delete(key));
  }
  return p;
}

/** The key of a work tree's collection: the sha256 of its real path, so every spelling of one tree gives one key. */
export const localKey = (worktree: string): string => sha256Hex(realpathSync.native(worktree));

/**
 * A shared index's key: the game id and the repository's root commits, so clones of one
 * repository share rows on every machine while two repositories with the same game id never do.
 */
export async function sharedKey(ctx: SearchContext): Promise<string> {
  const origin = await ctx.library.origin();
  if (origin === "") {
    throw new SearchError(
      "invalid_input",
      "A shared index needs the repository's root commit, and this work tree has none (outside Git, before the first commit, or a shallow clone).",
      {
        hint: "Use a full clone with at least one commit, or drop search.store from the settings.",
      },
    );
  }
  return sha256Hex(`game:${ctx.game}\0origin:${origin}`);
}

/**
 * A find ranks a store another embedder built in tables of its own and so finds nothing; an
 * empty listing makes GroveIndex refuse it with `embedder_changed` instead.
 */
async function refuseOtherEmbedder(index: Index): Promise<Index> {
  await index.pending({ documents: [] });
  return index;
}

/** Every index a call opened, closed together when it ends. */
export class Opened {
  private readonly open: LocalIndex[] = [];
  /** Server indexes this machine embeds for (`embeds: "here"`): no image is ever sent to them. */
  private readonly pixelFree = new Set<Index>();

  /**
   * The vector an index already holds for an image, from the first of `indexes` that has one,
   * embedding nothing. A server this machine embeds for is never asked: asking sends the image.
   */
  async storedVector(indexes: Index[], image: string): Promise<number[] | null> {
    for (const index of indexes) {
      if (this.pixelFree.has(index)) continue;
      const vector = await index.exampleVector({ image }, undefined, { embedQuery: false });
      if (vector !== null) return vector;
    }
    return null;
  }

  /** The project's local collection; with a `source`, a find refreshes it from that source. */
  async local(
    ctx: SearchContext,
    embedder: Embedder,
    o: { source?: Source; readOnly?: boolean; guard?: boolean } = {},
  ): Promise<Index> {
    const key = localKey(ctx.worktree);
    const index = await LocalIndex.open({
      dir: localDir(ctx),
      collection: key,
      embedder,
      fields: FIELDS,
      ...(o.source && { source: o.source }),
      ...(o.readOnly && { readOnly: true }),
    });
    this.open.push(index);
    return o.guard ? refuseOtherEmbedder(index) : index;
  }

  /** Every collection of the local and shared stores but the two the call already opened, read only and never refreshed, for `--game all`. */
  async other(
    ctx: SearchContext,
    embedder: Embedder,
    local: Index,
    shared?: { index: Index; store: SearchStoreSettings },
  ): Promise<Index[]> {
    const ownLocal = localKey(ctx.worktree);
    const ownShared = shared ? await sharedKey(ctx) : undefined;
    const others: Index[] = [];
    for (const { name } of await local.collections()) {
      if (name === ownLocal) continue;
      const index = await LocalIndex.open({
        dir: localDir(ctx),
        collection: name,
        embedder,
        fields: FIELDS,
        readOnly: true,
      });
      this.open.push(index);
      others.push(index);
    }
    if (shared) {
      for (const { name } of await shared.index.collections()) {
        if (name === ownShared) continue;
        others.push(await this.shared(ctx, shared.store, embedder, { collection: name }));
      }
    }
    return others;
  }

  /** The shared collection; written only by the machine whose settings say `writer` and only when `write` asks. */
  async shared(
    ctx: SearchContext,
    store: SearchStoreSettings,
    embedder: Embedder,
    o: { write?: boolean; guard?: boolean; collection?: string } = {},
  ): Promise<Index> {
    const collection = o.collection ?? (await sharedKey(ctx));
    if (/^https?:\/\//.test(store.uri)) {
      const variable = store.credentialsEnv.serverKey;
      if (variable === undefined || !ctx.env[variable]) {
        throw new SearchError(
          "settings_invalid",
          variable === undefined
            ? "search.store.credentialsEnv names no serverKey variable; a server store is never opened without its key."
            : `The server key variable ${variable} is not set in the environment.`,
          {
            hint: "Set the variables search.store.credentialsEnv names in the developer settings.",
            details: variable === undefined ? { field: "serverKey" } : { variable },
          },
        );
      }
      const remote = await openIndex({
        backend: "remote",
        url: store.uri,
        keyVariable: variable,
        collection,
        ...(store.embeds === "here" && { embedder }),
      });
      if (store.embeds === "here") this.pixelFree.add(remote);
      return o.guard ? refuseOtherEmbedder(remote) : remote;
    }
    const { accessKeyId, secretAccessKey, sessionToken } = store.credentialsEnv;
    const index = await LocalIndex.open({
      dir: join(localDir(ctx), "remote", sha256Hex(store.uri)),
      collection,
      embedder,
      fields: FIELDS,
      store: {
        uri: store.uri,
        options: store.options,
        credentialsEnv: {
          ...(accessKeyId !== undefined && { accessKeyId }),
          ...(secretAccessKey !== undefined && { secretAccessKey }),
          ...(sessionToken !== undefined && { sessionToken }),
        },
        env: ctx.env,
      },
      ...(!o.write && { readOnly: true }),
    });
    this.open.push(index);
    return o.guard ? refuseOtherEmbedder(index) : index;
  }

  close(): void {
    for (const index of this.open) index.close();
  }
}

/**
 * Whether a shared index is fresh for this work tree: built at its HEAD, or at a commit since which
 * nothing it covers (the library root, the bible and its references) changed. A library that
 * cannot answer `changedSince` leaves it fresh only at its build commit.
 */
export async function sharedFresh(
  built: BuiltFrom | null | undefined,
  library: SearchContext["library"],
): Promise<boolean> {
  if (!built) return false;
  if (built.head === (await library.head())) return true;
  return library.changedSince !== undefined && !(await library.changedSince(built.head));
}
