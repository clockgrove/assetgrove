/**
 * Format-keeping edits to YAML and JSON text. A change is computed as a list of range edits, so
 * every byte it does not touch (comments, quoting, blank lines, indentation, line endings) stays.
 * YAML is parsed by `yaml` and JSON edited by `jsonc-parser`; the splice is written here because
 * no library keeps a YAML round trip byte-stable (docs/decisions.md, #1194).
 */
import { type Edit, type JSONPath, modify } from "jsonc-parser";
import {
  Document,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
  isMap,
  isNode,
  isSeq,
  parseDocument,
} from "yaml";
import { InputError } from "./errors.ts";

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
    const shifted = group.map((s) => ({ ...s.edit, offset: s.edit.offset - begin }));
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

function render(node: Node, flow: boolean): string {
  const copy = node.clone();
  copy.comment = undefined;
  copy.commentBefore = undefined;
  copy.spaceBefore = undefined;
  if (flow && (isMap(copy) || isSeq(copy))) copy.flow = true;
  return new Document(copy).toString({ lineWidth: 0 });
}

function indent(text: string, col: number): string {
  return text
    .split("\n")
    .map((line, i) => (i === 0 || line === "" ? line : " ".repeat(col) + line))
    .join("\n");
}

function insert(c: Ctx, at: number, text: string) {
  const lead = at === c.src.length && c.src !== "" && !c.src.endsWith("\n") ? "\n" : "";
  c.out.push({ offset: at, length: 0, content: (lead + text).replace(/\n/g, c.eol) });
}

function replaceRange(c: Ctx, from: number, to: number, text: string) {
  c.out.push({ offset: from, length: to - from, content: text.replace(/\n/g, c.eol) });
}

function replaceNode(c: Ctx, before: Node, after: unknown) {
  const node = isNode(after) ? after : c.doc.createNode(after);
  const range = before.range as [number, number, number];
  const keepBlock = blockMap(before) || blockSeq(before);
  const text = render(node, !keepBlock).replace(/\n$/, "");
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

function diffSeq(c: Ctx, before: YAMLSeq, after: YAMLSeq) {
  const b = before.items;
  const a = after.items;
  const whole = () => replaceNode(c, before, after);
  if (a.length === 0 || b.some((i) => !isNode(i) || !i.range)) return whole();
  if (a.length === b.length) {
    for (let i = 0; i < a.length; i++) diffNode(c, b[i], a[i]);
    return;
  }
  let head = 0;
  while (head < Math.min(a.length, b.length) && json(a[head]) === json(b[head])) head++;
  let tail = 0;
  while (
    tail < Math.min(a.length, b.length) - head &&
    json(a[a.length - 1 - tail]) === json(b[b.length - 1 - tail])
  )
    tail++;
  const oldMid = b.slice(head, b.length - tail) as Node[];
  const newMid = a.slice(head, a.length - tail);
  const dash = column(c.src, (before.range as number[])[0] as number);
  const seq = c.doc.createNode([]) as YAMLSeq;
  seq.items = newMid.map((i) => (isNode(i) ? i : c.doc.createNode(i)));
  const text = newMid.length
    ? indent(render(seq, false), dash).replace(/^(?=.)/, " ".repeat(dash))
    : "";
  if (oldMid.length) {
    const from = itemLines(c, oldMid[0] as Node)[0];
    const to = itemLines(c, oldMid[oldMid.length - 1] as Node)[1];
    replaceRange(c, from, to, text);
  } else if (head > 0) insert(c, itemLines(c, b[head - 1] as Node)[1], text);
  else insert(c, itemLines(c, b[0] as Node)[0], text);
}

function diffNode(c: Ctx, before: unknown, after: unknown) {
  if (json(before) === json(after)) return;
  if (blockMap(before) && blockMap(after)) return diffMap(c, before, after);
  if (blockSeq(before) && blockSeq(after)) return diffSeq(c, before, after);
  replaceNode(c, before as Node, after);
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
  const c: Ctx = { src: source, eol: source.includes("\r\n") ? "\r\n" : "\n", doc: after, out: [] };
  if (!isNode(before.contents)) {
    if (isNode(after.contents)) insert(c, source.length, render(after.contents, false));
  } else diffNode(c, before.contents, after.contents);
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
  const match = /^---\r?\n(?:([\s\S]*?\r?\n))?---(?:\r?\n|$)/.exec(markdown);
  if (!match) throw new InputError("style bible must be Markdown with YAML front matter");
  const front = match[1] ?? "";
  const shift = markdown.indexOf("\n") + 1;
  return yamlEdits(front, change).map((edit) => ({ ...edit, offset: edit.offset + shift }));
}

/**
 * The edits that set the JSON value at `path` (undefined removes it), indented and ended like the
 * rest of the file.
 */
export function jsonEdits(
  source: string,
  path: readonly (string | number)[],
  value: unknown,
): TextEdit[] {
  const indentation = /^([ \t]+)\S/m.exec(source)?.[1] ?? "  ";
  const edits: Edit[] = modify(source, path as JSONPath, value, {
    formattingOptions: {
      insertSpaces: !indentation.startsWith("\t"),
      tabSize: indentation.startsWith("\t") ? 1 : indentation.length,
      eol: source.includes("\r\n") ? "\r\n" : "\n",
    },
  });
  return edits;
}
