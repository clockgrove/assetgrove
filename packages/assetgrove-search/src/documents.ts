/**
 * How a library is a GroveIndex collection: the declared fields, each library item as a source
 * document, and each hit back as core's SearchHit.
 */
import type {
  SearchHit,
  SearchLibrary,
  SearchLibraryItem,
  SearchSource,
} from "@clockgrove/assetgrove/extension";
import type { Fields, FieldValue, IndexHit, Source, SourceDocument } from "@clockgrove/groveindex";

export const FIELDS = {
  source: "string",
  game: "string",
  kind: "string",
  subject: "string",
  state: "string",
  license: "string",
  origin: "string",
  declaredOrigin: "string",
  originEvidence: "string",
  originSource: "string",
  originLicense: "string",
  digitalSourceType: "string",
  title: "string",
  description: "string",
  form: "string",
  mediaType: "string",
  mediaSha256: "string",
  mediaStatus: "string",
  mediaReason: "string",
  assetId: "string",
  file: "string",
  address: "string",
  tags: "strings",
  bible: "version",
  width: "number",
  height: "number",
  durationS: "number",
  tempo: "number",
} as const satisfies Fields;

/** What a hit carries back as `SearchHit.fields`. */
const HIT_FIELDS = [
  "game",
  "kind",
  "subject",
  "tags",
  "state",
  "bible",
  "license",
  "origin",
  "declaredOrigin",
  "originEvidence",
  "originSource",
  "originLicense",
  "digitalSourceType",
  "width",
  "height",
  "durationS",
  "form",
  "tempo",
  "mediaType",
  "mediaSha256",
  "mediaStatus",
  "mediaReason",
] as const;

const defined = (o: Record<string, FieldValue | undefined>): Record<string, FieldValue> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Record<
    string,
    FieldValue
  >;

/** The text an item is full-text indexed and embedded by. */
const itemText = (item: SearchLibraryItem): string =>
  item.text ??
  [item.title, item.subject, item.kind, ...(item.tags ?? []), item.description]
    .filter((s): s is string => typeof s === "string" && s !== "")
    .join("\n");

function documentOf(item: SearchLibraryItem): SourceDocument {
  const { source, game, kind, subject, tags, state, bible, license, origin } = item;
  return {
    id: item.address,
    uri: item.address,
    path: item.address,
    version: `${item.size}:${item.mtimeMs}`,
    text: itemText(item),
    fields: defined({
      source,
      game,
      kind,
      subject,
      tags,
      state,
      bible,
      license,
      origin,
      declaredOrigin: item.declaredOrigin,
      originEvidence: item.originEvidence,
      originSource: item.originSource,
      originLicense: item.originLicense,
      digitalSourceType: item.digitalSourceType,
      title: item.title,
      description: item.description,
      form: item.form,
      mediaType: item.mediaType,
      mediaSha256: item.mediaSha256,
      mediaStatus: item.mediaStatus,
      mediaReason: item.mediaReason,
      assetId: item.id,
      file: item.path,
      address: item.address,
      width: item.width,
      height: item.height,
      durationS: item.durationS,
      tempo: item.tempo,
    }),
  };
}

/** The library's items of these sources as one GroveIndex source; candidates are left out when `candidates` is false. */
export function librarySource(
  library: SearchLibrary,
  sources: readonly SearchSource[] | undefined,
  options: { candidates?: boolean; clean?: boolean } = {},
): Source {
  const listed = new Map<string, SearchLibraryItem>();
  return {
    async list() {
      const items = await library.list(sources);
      listed.clear();
      const kept =
        options.candidates === false ? items.filter((i) => i.source !== "candidate") : items;
      for (const item of kept) listed.set(item.address, item);
      return kept.map(documentOf);
    },
    async load(doc) {
      const item = listed.get(doc.id);
      if (item === undefined) throw new Error(`The library did not list ${doc.id}.`);
      const { bytes, views } = await library.load(item);
      return { bytes, views: views.map((v) => ({ view: v.view, kind: "image", image: v.image })) };
    },
    head: () => library.head(),
    ...(library.changedSince && { changedSince: (commit) => library.changedSince!(commit) }),
    ...(options.clean && { clean: () => library.clean() }),
  };
}

const WHERE_FIELDS: Record<string, string> = {
  id: "assetId",
  path: "file",
  tag: "tags",
  address: "id",
};

/** Each term's field under the name the collection declares it by; the rest of the term is untouched. */
export function renameWhere(where: readonly string[] | undefined): string[] | undefined {
  return where?.map((term) => {
    const at = term.search(/[=<>!]/);
    if (at < 0) return term;
    const field = term.slice(0, at).trim();
    return `${WHERE_FIELDS[field] ?? field}${term.slice(at)}`;
  });
}

export function toHit(hit: IndexHit): SearchHit {
  const own = hit.fields;
  const text = defined({ title: own.title, description: own.description, text: hit.text });
  return {
    address: hit.id,
    rank: hit.rank,
    score: hit.score,
    source: own.source as SearchSource,
    path: own.file as string,
    view: hit.view,
    fields: defined(Object.fromEntries(HIT_FIELDS.map((name) => [name, own[name]]))),
    sharedText: text as SearchHit["sharedText"],
  };
}
