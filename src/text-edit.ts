/**
 * Format-keeping edits to YAML and JSON text. A change is computed as a list of range edits, so
 * every byte it does not touch (comments, quoting, blank lines, indentation, line endings) stays.
 * YAML is parsed by `yaml` and JSON edited by `jsonc-parser`; the splice is written here because
 * no library keeps a YAML round trip byte-stable (docs/decisions/repository.md#bible-and-spec-edits-keep-the-files-bytes).
 */
import { isDeepStrictEqual } from "node:util";
import { type Node as JsonNode, findNodeAtLocation, parseTree } from "jsonc-parser";
import {
  Document,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
} from "yaml";
import { splitFrontMatter } from "./bible.ts";

/** One replacement of `length` characters at `offset` in the source with `content`. */
export interface TextEdit {
  offset: number;
  length: number;
  content: string;
}
/** One changed run of lines: `line` is the 1-based first line in the old text; `before`/`after` are the whole old and new lines (without line endings). */
export interface ChangedLines {
  line: number;
  before: string[];
  after: string[];
}

function ordered(edits: readonly TextEdit[]): TextEdit[] {
  const sorted = [...edits].sort((a, b) => a.offset - b.offset || a.length - b.length);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1] as TextEdit;
    if ((sorted[i] as TextEdit).offset < prev.offset + prev.length)
      throw new Error("text edits overlap");
  }
  return sorted;
}

/** Applies non-overlapping edits, given in any order, to `source`. */
export function applyTextEdits(source: string, edits: readonly TextEdit[]): string {
  let out = "";
  let at = 0;
  for (const edit of ordered(edits)) {
    out += source.slice(at, edit.offset) + edit.content;
    at = edit.offset + edit.length;
  }
  return out + source.slice(at);
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

/**
 * The whole lines the edits change. Edits touching the same or touching lines merge into one
 * entry; entries are sorted by line.
 */
export function changedLines(source: string, edits: readonly TextEdit[]): ChangedLines[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
  const lineOf = (offset: number) => starts.filter((s) => s <= offset).length - 1;
  const spans = ordered(edits).map((edit) => {
    const end = edit.offset + edit.length;
    const to = starts.includes(end) ? lineOf(end) : lineOf(end) + 1;
    return { from: lineOf(edit.offset), to, edit };
  });
  const groups: (typeof spans)[] = [];
  for (const span of spans) {
    const last = groups[groups.length - 1];
    if (last && span.from <= Math.max(...last.map((s) => s.to))) last.push(span);
    else groups.push([span]);
  }
  return groups.map((group) => {
    const from = group[0]?.from as number;
    const to = Math.max(...group.map((s) => s.to));
    const begin = starts[from] as number;
    const end = starts[to] ?? source.length;
    const shifted = group.map((s) => ({
      ...s.edit,
      offset: s.edit.offset - begin,
    }));
    const old = source.slice(begin, end);
    return {
      line: from + 1,
      before: splitLines(old),
      after: splitLines(applyTextEdits(old, shifted)),
    };
  });
}

type Ctx = { src: string; eol: string; doc: Document.Parsed; out: TextEdit[] };

const lineStart = (src: string, at: number) => src.lastIndexOf("\n", at - 1) + 1;
const column = (src: string, at: number) => at - lineStart(src, at);
function lineEnd(src: string, at: number) {
  const i = src.indexOf("\n", at);
  return i < 0 ? src.length : i + 1;
}
function trimmed(src: string, end: number) {
  let e = end;
  while (e > 0 && (src[e - 1] === "\n" || src[e - 1] === "\r")) e--;
  return e;
}
const json = (value: unknown) => JSON.stringify(isNode(value) ? value.toJSON() : (value ?? null));
const blockMap = (n: unknown): n is YAMLMap => isMap(n) && !n.flow;
const blockSeq = (n: unknown): n is YAMLSeq => isSeq(n) && !n.flow;
const keyOf = (pair: Pair) => json(pair.key);

function pairEnd(pair: Pair): number {
  const value = pair.value;
  return isNode(value) && value.range ? value.range[1] : ((pair.key as Node).range?.[1] as number);
}

function withoutComments(node: Node) {
  const copy = node.clone();
  copy.comment = undefined;
  copy.commentBefore = undefined;
  copy.spaceBefore = undefined;
  return copy;
}

function render(node: Node, flow: boolean): string {
  const copy = withoutComments(node);
  if (flow && (isMap(copy) || isSeq(copy))) copy.flow = true;
  // A block scalar's indentation is relative to where it lands, so every scalar is written on one
  // line (quoted when it must be) and keeps its parsed value wherever it is spliced.
  return new Document(copy).toString({ lineWidth: 0, blockQuote: false });
}

/** The items of a flow collection rendered as they stand between its brackets. */
function renderFlowItems(c: Ctx, items: unknown[], map: boolean): string {
  const node = c.doc.createNode(map ? {} : []) as YAMLMap | YAMLSeq;
  node.items = items.map((i) => (isNode(i) || map ? i : c.doc.createNode(i))) as never;
  return render(node, true)
    .replace(/\n$/, "")
    .replace(/^[[{]\s*/, "")
    .replace(/\s*[\]}]$/, "");
}

function indent(text: string, col: number): string {
  return text
    .split("\n")
    .map((line, i) => (i === 0 || line === "" ? line : " ".repeat(col) + line))
    .join("\n");
}

function insert(c: Ctx, at: number, text: string) {
  const lead = at === c.src.length && c.src !== "" && !c.src.endsWith("\n") ? "\n" : "";
  c.out.push({
    offset: at,
    length: 0,
    content: (lead + text).replace(/\n/g, c.eol),
  });
}

function replaceRange(c: Ctx, from: number, to: number, text: string) {
  c.out.push({
    offset: from,
    length: to - from,
    content: text.replace(/\n/g, c.eol),
  });
}

function replaceNode(c: Ctx, before: Node, after: unknown, inFlow = false) {
  const node = isNode(after) ? after : c.doc.createNode(after);
  const range = before.range as [number, number, number];
  const keepBlock = blockMap(before) || blockSeq(before);
  // Let yaml quote commas and brackets exactly as it would on insertion.
  const text =
    inFlow && isScalar(node)
      ? renderFlowItems(c, [withoutComments(node)], false)
      : render(node, !keepBlock).replace(/\n$/, "");
  replaceRange(c, range[0], trimmed(c.src, range[1]), indent(text, column(c.src, range[0])));
}

function pairLines(c: Ctx, pair: Pair): [number, number] {
  const start = (pair.key as Node).range?.[0] as number;
  return [lineStart(c.src, start), lineEnd(c.src, trimmed(c.src, pairEnd(pair)))];
}

function renderPairs(c: Ctx, pairs: Pair[], col: number): string {
  const map = c.doc.createNode({}) as YAMLMap;
  map.items = pairs;
  return indent(render(map, false), col).replace(/^(?=.)/, " ".repeat(col));
}

function diffMap(c: Ctx, before: YAMLMap, after: YAMLMap) {
  if (after.items.length === 0) return replaceNode(c, before, after);
  const kept = new Map(after.items.map((p) => [keyOf(p), p]));
  const had = new Set(before.items.map(keyOf));
  for (const pair of before.items as Pair[]) {
    const other = kept.get(keyOf(pair));
    if (!other) {
      const [from, to] = pairLines(c, pair);
      replaceRange(c, from, to, "");
    } else if (json(pair.value) !== json(other.value)) {
      if (isNode(pair.value) && pair.value.range) diffNode(c, pair.value, other.value);
      else {
        const [from, to] = pairLines(c, pair);
        const col = column(c.src, (pair.key as Node).range?.[0] as number);
        replaceRange(c, from, to, renderPairs(c, [other], col));
      }
    }
  }
  const added = (after.items as Pair[]).filter((p) => !had.has(keyOf(p)));
  if (added.length === 0) return;
  const last = before.items[before.items.length - 1] as Pair;
  const col = column(c.src, ((before.items[0] as Pair).key as Node).range?.[0] as number);
  insert(c, pairLines(c, last)[1], renderPairs(c, added, col));
}

function itemLines(c: Ctx, item: Node): [number, number] {
  const range = item.range as [number, number, number];
  return [lineStart(c.src, range[0]), lineEnd(c.src, trimmed(c.src, range[1]))];
}

/**
 * The `# comment` on an item's own line, if any: after a plain scalar's value, or after a block
 * scalar's `|` or `>` header.
 */
function trailingComment(c: Ctx, item: Node): string | undefined {
  const range = item.range as [number, number, number];
  if (isScalar(item) && (item.type === "BLOCK_LITERAL" || item.type === "BLOCK_FOLDED")) {
    const header = c.src.slice(range[0], trimmed(c.src, lineEnd(c.src, range[0])));
    return /^[|>][-+0-9]*[ \t]+(#.*)$/.exec(header)?.[1];
  }
  const rest = c.src.slice(range[1], trimmed(c.src, lineEnd(c.src, range[1]))).trim();
  return rest.startsWith("#") ? rest : undefined;
}

/**
 * Edits a block sequence: equal items at either end stay, the changed middle is edited item for
 * item, and only the items it gains or loses are added or removed. A removed item's own comment
 * stays on a line of its own.
 */
function diffSeq(c: Ctx, before: YAMLSeq, after: YAMLSeq) {
  const b = before.items;
  const a = after.items;
  if (a.length === 0 || b.length === 0 || b.some((i) => !isNode(i) || !i.range))
    return replaceNode(c, before, after);
  const { head, oldMid, newMid } = middle(b as Node[], a);
  const paired = Math.min(oldMid.length, newMid.length);
  for (let i = 0; i < paired; i++) diffNode(c, oldMid[i], newMid[i]);
  const dash = column(c.src, (before.range as number[])[0] as number);
  for (const item of oldMid.slice(paired)) {
    const [from, to] = itemLines(c, item);
    const note = trailingComment(c, item);
    replaceRange(c, from, to, note === undefined ? "" : `${" ".repeat(dash)}${note}\n`);
  }
  if (newMid.length === paired) return;
  const seq = c.doc.createNode([]) as YAMLSeq;
  seq.items = newMid.slice(paired).map((i) => (isNode(i) ? i : c.doc.createNode(i)));
  const text = indent(render(seq, false), dash).replace(/^(?=.)/, " ".repeat(dash));
  const prev = paired > 0 ? oldMid[paired - 1] : head > 0 ? b[head - 1] : undefined;
  if (prev) insert(c, itemLines(c, prev as Node)[1], text);
  else insert(c, itemLines(c, b[0] as Node)[0], text);
}

/** The items that differ between `b` and `a`, after the equal ones at either end. */
function middle(b: Node[], a: unknown[]) {
  let head = 0;
  while (head < Math.min(a.length, b.length) && json(a[head]) === json(b[head])) head++;
  let tail = 0;
  while (
    tail < Math.min(a.length, b.length) - head &&
    json(a[a.length - 1 - tail]) === json(b[b.length - 1 - tail])
  )
    tail++;
  return {
    head,
    oldMid: b.slice(head, b.length - tail),
    newMid: a.slice(head, a.length - tail),
  };
}

const rangeStart = (node: Node | undefined) => ((node as Node).range as number[])[0] as number;
const end = (node: Node) => (node.range as number[])[1] as number;

/** Edits a flow sequence in place: as `diffSeq`, with items joined by commas. */
function diffFlowSeq(c: Ctx, before: YAMLSeq, after: YAMLSeq) {
  const b = before.items as Node[];
  const a = after.items;
  if (a.length === 0 || b.length === 0 || b.some((i) => !isNode(i) || !i.range))
    return replaceNode(c, before, after);
  const { head, oldMid, newMid } = middle(b, a);
  const paired = Math.min(oldMid.length, newMid.length);
  for (let i = 0; i < paired; i++) diffNode(c, oldMid[i], newMid[i], true);
  const first = head + paired;
  const gone = oldMid.slice(paired);
  if (gone.length) {
    const last = gone[gone.length - 1] as Node;
    if (first > 0) replaceRange(c, end(b[first - 1] as Node), end(last), "");
    else replaceRange(c, rangeStart(gone[0]), rangeStart(b[first + gone.length]), "");
  }
  if (newMid.length === paired) return;
  const text = renderFlowItems(c, newMid.slice(paired), false);
  if (first > 0) insert(c, end(b[first - 1] as Node), `, ${text}`);
  else insert(c, rangeStart(b[0]), `${text}, `);
}

/** Edits a flow map in place: changed values where they stand, a removed pair with its comma, added pairs at its end. */
function diffFlowMap(c: Ctx, before: YAMLMap, after: YAMLMap) {
  const pairs = before.items as Pair[];
  const ranged = (p: Pair) => isNode(p.key) && p.key.range && isNode(p.value) && p.value.range;
  if (after.items.length === 0 || pairs.length === 0 || !pairs.every(ranged))
    return replaceNode(c, before, after);
  const kept = new Map(after.items.map((p) => [keyOf(p), p]));
  const had = new Set(pairs.map(keyOf));
  if (!pairs.some((p) => kept.has(keyOf(p)))) return replaceNode(c, before, after);
  // Removed pairs at the end go with the comma before them; any other with the comma after it.
  let tail = pairs.length;
  while (tail > 0 && !kept.has(keyOf(pairs[tail - 1] as Pair))) tail--;
  pairs.forEach((pair, i) => {
    const other = kept.get(keyOf(pair));
    if (other) diffNode(c, pair.value, other.value, true);
    else if (i < tail)
      replaceRange(c, rangeStart(pair.key as Node), rangeStart(pairs[i + 1]?.key as Node), "");
  });
  if (tail < pairs.length)
    replaceRange(c, end(pairs[tail - 1]?.value as Node), end(pairs.at(-1)?.value as Node), "");
  const added = (after.items as Pair[]).filter((p) => !had.has(keyOf(p)));
  if (added.length === 0) return;
  const lastKept = pairs.findLast((p) => kept.has(keyOf(p)));
  const text = renderFlowItems(c, added, true);
  if (lastKept) insert(c, end(lastKept.value as Node), `, ${text}`);
  else replaceNode(c, before, after);
}

function diffNode(c: Ctx, before: unknown, value: unknown, inFlow = false) {
  if (json(before) === json(value)) return;
  const after =
    !isNode(value) && typeof value === "object" && value ? c.doc.createNode(value) : value;
  if (blockMap(before) && blockMap(after)) return diffMap(c, before, after);
  if (blockSeq(before) && blockSeq(after)) return diffSeq(c, before, after);
  if (isMap(before) && before.flow && isMap(after)) return diffFlowMap(c, before, after);
  if (isSeq(before) && before.flow && isSeq(after)) return diffFlowSeq(c, before, after);
  replaceNode(c, before as Node, after, inFlow);
}

/**
 * The edits that turn `source` into what `change` makes of its parsed document, touching only
 * the lines whose values differ. Block maps and sequences are edited item by item; a changed
 * scalar or flow collection is replaced where it stands.
 */
export function yamlEdits(source: string, change: (doc: Document.Parsed) => void): TextEdit[] {
  const before = parseDocument(source);
  const after = parseDocument(source);
  change(after);
  const c: Ctx = {
    src: source,
    eol: source.includes("\r\n") ? "\r\n" : "\n",
    doc: after,
    out: [],
  };
  if (!isNode(before.contents)) {
    if (isNode(after.contents)) insert(c, source.length, render(after.contents, false));
  } else diffNode(c, before.contents, after.contents);
  const result = parseDocument(applyTextEdits(source, c.out)).toJS();
  if (!isDeepStrictEqual(result, after.toJS()))
    throw new Error("a format-keeping YAML edit did not produce the values it sets");
  return c.out;
}

/**
 * Like `yamlEdits` for the front matter of a Markdown file, with offsets into the whole file. The
 * prose after it is never touched. A file without front matter is an InputError.
 */
export function frontMatterEdits(
  markdown: string,
  change: (doc: Document.Parsed) => void,
): TextEdit[] {
  const shift = markdown.indexOf("\n") + 1;
  const { front } = splitFrontMatter(markdown);
  const end = shift + front.length;
  const withEol = markdown.slice(shift, markdown.startsWith("\r", end) ? end + 2 : end + 1);
  return yamlEdits(withEol, change).map((edit) => ({
    ...edit,
    offset: edit.offset + shift,
  }));
}

/** `value` as JSON on one line, spaced as people write it: `{"a": 1, "b": [1, 2]}`. */
function oneLine(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(oneLine).join(", ")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .map(([k, v]) => `${JSON.stringify(k)}: ${oneLine(v)}`)
      .join(", ")}}`;
  return JSON.stringify(value);
}

/**
 * The edits that set the JSON value at `path` (undefined removes it). Only the value, the property
 * or the element changes, with the comma that goes with it: a container on one line stays on one
 * line, and one over several lines gets the new entry on its own line, indented like its siblings.
 * The result is parsed again and must equal the source with exactly that change. A path
 * whose parent is missing, or whose index is past an array's end, is an Error.
 */
export function jsonEdits(
  source: string,
  path: readonly (string | number)[],
  value: unknown,
): TextEdit[] {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const unit = /^([ \t]+)\S/m.exec(source)?.[1] ?? "  ";
  const root = parseTree(source);
  if (!root || path.length === 0) throw new Error("jsonEdits needs a JSON document and a path");
  const parent = findNodeAtLocation(root, path.slice(0, -1) as JsonPathSegments);
  const key = path[path.length - 1] as string | number;
  if (!parent || (parent.type !== "object" && parent.type !== "array"))
    throw new Error(`no object or array at ${path.slice(0, -1).join(".")}`);
  const entries = parent.children ?? [];
  const isArray = parent.type === "array";
  if (isArray && (typeof key !== "number" || key > entries.length))
    throw new Error(`index ${String(key)} is past the end of the array`);
  const index = isArray
    ? (key as number)
    : entries.findIndex((p) => p.children?.[0]?.value === String(key));
  const entry = index >= 0 ? entries[index] : undefined;
  const multiLine = source.slice(parent.offset, parent.offset + parent.length).includes("\n");
  const indentAt = (offset: number) =>
    /^[ \t]*/.exec(source.slice(lineStart(source, offset)))?.[0] ?? "";
  const rendered = (at: string) =>
    multiLine ? JSON.stringify(value, null, unit).split("\n").join(`${eol}${at}`) : oneLine(value);
  const endOf = (n: JsonNode) => n.offset + n.length;
  const edits: TextEdit[] = [];
  if (value === undefined) {
    if (!entry) throw new Error(`nothing at ${path.join(".")} to remove`);
    const next = entries[index + 1];
    const prev = entries[index - 1];
    if (next)
      edits.push({
        offset: entry.offset,
        length: next.offset - entry.offset,
        content: "",
      });
    else if (prev)
      edits.push({
        offset: endOf(prev),
        length: endOf(entry) - endOf(prev),
        content: "",
      });
    else
      edits.push({
        offset: parent.offset + 1,
        length: parent.length - 2,
        content: "",
      });
  } else if (entry) {
    const target = isArray ? entry : (entry.children?.[1] as JsonNode);
    edits.push({
      offset: target.offset,
      length: target.length,
      content: rendered(indentAt(entry.offset)),
    });
  } else {
    const last = entries[entries.length - 1];
    const at = last ? indentAt(last.offset) : `${indentAt(parent.offset)}${unit}`;
    const item = isArray ? rendered(at) : `${JSON.stringify(String(key))}: ${rendered(at)}`;
    if (last)
      edits.push({
        offset: endOf(last),
        length: 0,
        content: multiLine ? `,${eol}${at}${item}` : `, ${item}`,
      });
    else
      edits.push({
        offset: parent.offset + 1,
        length: parent.length - 2,
        content: item,
      });
  }
  const expected = structuredClone(JSON.parse(source) as unknown);
  const holder = path
    .slice(0, -1)
    .reduce<unknown>((at, k) => (at as Record<string | number, unknown>)[k], expected) as Record<
    string | number,
    unknown
  > &
    unknown[];
  if (value !== undefined) holder[key] = structuredClone(value);
  else if (isArray) holder.splice(key as number, 1);
  else delete holder[key];
  if (!isDeepStrictEqual(JSON.parse(applyTextEdits(source, edits)), expected))
    throw new Error(`the edit of ${path.join(".")} did not produce the value it sets`);
  return edits;
}

type JsonPathSegments = (string | number)[];
