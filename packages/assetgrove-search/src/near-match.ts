/**
 * The picks closest to a request, by rank: its kind, subject and brief as words, fused with image
 * similarity to its references. Only the kind filters; no similarity cut applies. When the
 * embedder is paid nothing about the request is embedded and nothing is refreshed: the indexes
 * are searched as they stand, by full text and stored vectors only, and reported not fresh.
 */
import type {
  NearMatchQuery,
  SearchContext,
  SearchFindResult,
} from "@clockgrove/assetgrove/extension";
import { type Example, findAcross, toBase64 } from "@clockgrove/groveindex";
import { librarySource, toHit } from "./documents.ts";
import { embedderFor, localKey, Opened, sharedFresh, sharedKey } from "./stores.ts";

export async function nearMatch(q: NearMatchQuery, ctx: SearchContext): Promise<SearchFindResult> {
  const embedder = await embedderFor(ctx);
  const paid = embedder.paid === true;
  const store = ctx.settings.store;
  const opened = new Opened();
  try {
    const source = librarySource(ctx.library, store ? ["candidate", "folder"] : undefined, {
      candidates: ctx.settings.candidates,
    });
    const local = await opened.local(ctx, embedder, { ...(!paid && { source }), guard: true });
    const shared = store ? await opened.shared(ctx, store, embedder, { guard: true }) : undefined;
    const searched = shared ? [local, shared] : [local];

    const words = [q.kind, q.subject, q.brief]
      .map((w) => w?.trim() ?? "")
      .filter((w) => w !== "")
      .join(" ");
    const like: Example[] = [];
    const referenceOf: number[] = [];
    for (const [i, bytes] of q.references.entries()) {
      const image = toBase64(bytes);
      if (!paid) {
        like.push({ image });
        referenceOf.push(i);
        continue;
      }
      for (const index of searched) {
        const vector = await index.exampleVector({ image }, undefined, { embedQuery: false });
        if (vector === null) continue;
        like.push({ vector });
        referenceOf.push(i);
        break;
      }
    }

    const found = await findAcross(searched, {
      ...(words !== "" && { words }),
      ...(like.length > 0 && { like }),
      filter: [
        { field: "source", op: "=", value: "pick" },
        { field: "kind", op: "=", value: q.kind },
      ],
      limit: q.limit,
    });
    const hits = found.hits.map((hit) => ({
      ...toHit(hit),
      why: {
        words: hit.signals.some((s) => s.signal.startsWith("words-") && s.rank <= q.limit),
        references: [
          ...new Set(
            hit.signals.flatMap((s) =>
              s.signal === "example" && s.rank <= q.limit && s.example !== undefined
                ? [referenceOf[s.example] as number]
                : [],
            ),
          ),
        ],
      },
    }));
    const entry = (key: string) => found.indexes.find((i) => i.collection === key);
    if (!shared)
      return {
        hits,
        fresh: !paid && found.fresh,
        builtFrom: entry(localKey(ctx.worktree))?.builtFrom ?? null,
      };
    const built = entry(await sharedKey(ctx))?.builtFrom ?? null;
    const fresh =
      !paid &&
      entry(localKey(ctx.worktree))?.fresh === true &&
      (await sharedFresh(built, ctx.library));
    return { hits, fresh, builtFrom: built };
  } finally {
    opened.close();
  }
}
