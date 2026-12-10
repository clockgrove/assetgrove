import { extname } from "node:path";
import { type ParserPlugin, parse } from "@babel/parser";
import {
  type File,
  isDirectiveLiteral,
  isMemberExpression,
  isOptionalMemberExpression,
  isStringLiteral,
  isTemplateLiteral,
  type MemberExpression,
  type Node,
  type OptionalMemberExpression,
  traverse,
} from "@babel/types";

/**
 * Parses a source file into a Babel syntax tree, as TypeScript or JavaScript (with JSX where its
 * extension allows it) by its file name. Parentheses stay nodes, as in TypeScript's own tree.
 */
export function parseSource(path: string, text: string): File {
  const ext = extname(path);
  const plugins: ParserPlugin[] = /^\.[cm]?ts$/.test(ext)
    ? ["typescript"]
    : ext === ".tsx"
      ? ["typescript", "jsx"]
      : ["jsx"];
  return parse(text, { sourceType: "module", plugins, createParenthesizedExpressions: true });
}

/**
 * Visits every node under `root` in source order, with its ancestors from the root down. The
 * ancestor list is only valid during the visit.
 */
export function walk(root: Node, visit: (node: Node, ancestors: readonly Node[]) => void): void {
  const ancestors: Node[] = [];
  traverse(root, {
    enter: (node) => {
      visit(node, ancestors);
      ancestors.push(node);
    },
    exit: () => ancestors.pop(),
  });
}

/** `a.b`, `a?.b`, `a[b]` or `a?.[b]`. */
export type Member = MemberExpression | OptionalMemberExpression;
export const isMember = (node: Node | undefined): node is Member =>
  isMemberExpression(node) || isOptionalMemberExpression(node);

/** The text of a string literal or a template without substitutions, else undefined. */
export function literalText(node: Node | null | undefined): string | undefined {
  if (isStringLiteral(node) || isDirectiveLiteral(node)) return node.value;
  if (isTemplateLiteral(node) && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}
