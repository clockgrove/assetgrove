// suite: contract
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  type CallExpression,
  type File,
  isCallExpression,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isOptionalCallExpression,
  isPrivateName,
  isTemplateLiteral,
  type Node,
  type OptionalCallExpression,
} from "@babel/types";
import { isMember, literalText, type Member, parseSource, walk } from "./fixtures/syntax.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Every environment name the program may read. */
const ALLOWED = [
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENROUTER_API_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "TRIPO_API_KEY",
  "STABILITY_API_KEY",
  "ELEVENLABS_API_KEY",
  "ASSETGROVE_CONFIG",
  "ASSETGROVE_WORK_ITEM",
  "ASSETGROVE_GITHUB_TOKEN",
  "GH_CONFIG_DIR",
  "GIT_CONFIG_GLOBAL",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "HOME",
  "USERPROFILE",
  "GIT_DIR",
  "PATH",
  "PATHEXT",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_USE_ENV_PROXY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "ANTHROPIC_BASE_URL",
  "OPENAI_BASE_URL",
  // Cloud SDK inputs, scoped to store scheme and credential kind.
  ...`AWS_ENDPOINT_URL AWS_ENDPOINT_URL_S3 AWS_REGION AWS_DEFAULT_REGION
      AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
      AWS_CONFIG_FILE AWS_SHARED_CREDENTIALS_FILE AWS_ALLOW_HTTP
      AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE AWS_CONTAINER_CREDENTIALS_FULL_URI
      AWS_CONTAINER_CREDENTIALS_RELATIVE_URI AWS_EC2_METADATA_SERVICE_ENDPOINT
      AWS_CREDENTIAL_EXPIRATION AWS_LOGIN_CACHE_DIRECTORY
      AWS_ROLE_ARN AWS_ROLE_SESSION_NAME AWS_WEB_IDENTITY_TOKEN_FILE
      AZURE_AUTHORITY_HOST AZURE_CLIENT_CERTIFICATE_PATH AZURE_CLIENT_ID AZURE_CLIENT_SECRET
      AZURE_CONFIG_DIR AZURE_FEDERATED_TOKEN_FILE AZURE_TENANT_ID
      GCE_METADATA_HOST GCE_METADATA_IP GCLOUD_PROJECT GOOGLE_APPLICATION_CREDENTIALS
      GOOGLE_CLOUD_PROJECT STORAGE_EMULATOR_HOST`.split(/\s+/),
  // The hosts the allowed proxy is skipped for, as undici's EnvHttpProxyAgent reads it.
  "NO_PROXY",
  // Counted as a key in the environment by the paid-runs check.
  "AI_GATEWAY_API_KEY",
  // Marks a Claude cloud session (https://code.claude.com/docs/en/env-vars).
  "CLAUDE_CODE_REMOTE",
];

/**
 * The functions in src/env.ts that index the environment by a name they are given, or (for
 * `isolateForSettings` and `setVariants`, as for `refusedVariables`) by each of `REFUSED_VARIABLES`, or (for
 * `replaceEnv`) by each name of the environment it is given.
 */
const DYNAMIC_READERS = new Set([
  "refusedVariables",
  "setVariants",
  "keyValue",
  "windowsSearchPath",
  "isolateForSettings",
  "replaceEnv",
  "otherGithubTokens",
]);

function files(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return ["node_modules", "dist", ".cache"].includes(entry.name) ? [] : files(path, pattern);
    }
    return pattern.test(entry.name) ? [path] : [];
  });
}

const trees = new Map<string, File>();
/** The file's syntax tree, parsed once for every test that reads it. */
function parse(path: string): File {
  let tree = trees.get(path);
  if (tree === undefined) {
    tree = parseSource(path, readFileSync(path, "utf8"));
    trees.set(path, tree);
  }
  return tree;
}

const where = (path: string, node: Node) => `${relative(root, path)}:${node.loc?.start.line}`;

/** `a.b` or `a?.b`, as TypeScript's property access. */
const isPropertyAccess = (node: Node | undefined): node is Member =>
  isMember(node) && !node.computed;
/** `a[b]` or `a?.[b]`, as TypeScript's element access. */
const isElementAccess = (node: Node | undefined): node is Member => isMember(node) && node.computed;

/** `process` or `globalThis.process` (also `global.process`). */
const isProcess = (node: Node | undefined): boolean =>
  (isIdentifier(node) && node.name === "process") ||
  (isPropertyAccess(node) &&
    isIdentifier(node.object) &&
    ["globalThis", "global"].includes(node.object.name) &&
    memberName(node) === "process");

/** The property a member access names, when the name is static. */
const memberName = (node: Node | undefined): string | undefined =>
  !isMember(node)
    ? undefined
    : node.computed
      ? literalText(node.property)
      : isIdentifier(node.property)
        ? node.property.name
        : isPrivateName(node.property)
          ? `#${node.property.id.name}`
          : undefined;

const isProcessEnv = (node: Node | undefined): boolean =>
  isMember(node) && isProcess(node.object) && memberName(node) === "env";

/** A call, `f()` or `f?.()`. */
const isCall = (node: Node | undefined): node is CallExpression | OptionalCallExpression =>
  isCallExpression(node) || isOptionalCallExpression(node);

/**
 * Why a node reads the environment outside src/env.ts, else undefined: a `process.env` access
 * (through `process` or `globalThis.process`), `process` used other than as `process.<static name>`
 * (an alias, a destructuring, a pass), or an import from the `process` module.
 */
function envRead(node: Node, ancestors: readonly Node[]): string | undefined {
  if (isProcessEnv(node)) return "reads process.env";
  const parent = ancestors.at(-1);
  if (
    isProcess(node) &&
    !(isPropertyAccess(parent) && parent.property === node) &&
    !(isPropertyAccess(node) && isProcess(parent))
  ) {
    const member = isMember(parent) && parent.object === node ? memberName(parent) : undefined;
    if (member === undefined) return "uses process other than by a static member";
  }
  if (isImportDeclaration(node) && ["process", "node:process"].includes(node.source.value)) {
    return "imports the process module";
  }
  if (
    isCall(node) &&
    isIdentifier(node.callee) &&
    node.callee.name === "require" &&
    node.arguments.some((a) => ["process", "node:process"].includes(literalText(a) ?? ""))
  ) {
    return "requires the process module";
  }
  return undefined;
}

test("no module under src/ but env.ts reads process.env", () => {
  const offenders: string[] = [];
  for (const path of files(join(root, "src"), /\.ts$/)) {
    if (path === join(root, "src", "env.ts")) continue;
    walk(parse(path), (node, ancestors) => {
      const why = envRead(node, ancestors);
      if (why !== undefined) offenders.push(`${where(path, node)} ${why}`);
    });
  }
  assert.deepEqual(
    offenders,
    [],
    `the environment is read outside src/env.ts at ${offenders.join(", ")}`,
  );
});

test("the environment check catches every way to reach process.env", () => {
  const reads = (source: string) => {
    const found: string[] = [];
    walk(parseSource("x.ts", source), (node, ancestors) => {
      const why = envRead(node, ancestors);
      if (why !== undefined) found.push(why);
    });
    return found.length > 0;
  };
  for (const source of [
    "process.env.X;",
    'process["env"];',
    "globalThis.process.env;",
    "const p = process; p.env;",
    "const { env } = process;",
    'import { env } from "node:process";',
    'import process2 from "process";',
    'require("node:process");',
  ]) {
    assert.equal(reads(source), true, source);
  }
  for (const source of [
    "process.platform;",
    "process.exitCode = 1;",
    "globalThis.process.cwd();",
  ]) {
    assert.equal(reads(source), false, source);
  }
});

test("every keyValue call under src/ with a literal name names an allowed name", () => {
  const bad: string[] = [];
  for (const path of files(join(root, "src"), /\.ts$/)) {
    walk(parse(path), (node) => {
      if (!isCall(node)) return;
      const callee = node.callee;
      const name = isIdentifier(callee)
        ? callee.name
        : isPropertyAccess(callee)
          ? memberName(callee)
          : undefined;
      if (name !== "keyValue") return;
      const arg = node.arguments[0];
      if (arg === undefined) return;
      const literal =
        literalText(arg) ??
        (isTemplateLiteral(arg) && arg.expressions.length > 0 ? "a template" : undefined);
      if (literal !== undefined && !ALLOWED.includes(literal)) {
        bad.push(`${where(path, node)} reads ${literal}`);
      }
    });
  }
  assert.deepEqual(bad, [], `keyValue reads a name outside the allowed list: ${bad.join("; ")}`);
});

test("the names src/env.ts reads equal the allowed list", () => {
  const path = join(root, "src", "env.ts");
  const names = new Set<string>();
  const strays: string[] = [];
  walk(parse(path), (node, ancestors) => {
    const text = literalText(node);
    if (text !== undefined && /^[A-Z][A-Z0-9_]*$/.test(text)) names.add(text);
    if (!isElementAccess(node) || literalText(node.property) !== undefined) return;
    const target = node.object;
    if (!(isProcessEnv(target) || (isIdentifier(target) && target.name === "env"))) return;
    const fn = ancestors.findLast(isFunctionDeclaration);
    if (!fn || !DYNAMIC_READERS.has(fn.id?.name ?? "")) strays.push(where(path, node));
  });
  assert.deepEqual([...names].sort(), [...ALLOWED].sort());
  assert.deepEqual(
    strays,
    [],
    `src/env.ts indexes the environment by a computed name outside ${[...DYNAMIC_READERS].join(", ")} at ${strays.join(", ")}`,
  );
});

test("bench/ and packages/ read only allowed names", () => {
  const bad: string[] = [];
  for (const dir of ["bench", "packages"]) {
    for (const path of files(join(root, dir), /\.(ts|js|mjs|cjs)$/)) {
      walk(parse(path), (node) => {
        if (isPropertyAccess(node) && isProcessEnv(node.object)) {
          const name = memberName(node) ?? "";
          if (!ALLOWED.includes(name)) bad.push(`${where(path, node)} reads ${name}`);
        } else if (isElementAccess(node) && isProcessEnv(node.object)) {
          const key = literalText(node.property);
          if (key === undefined) bad.push(`${where(path, node)} indexes by a computed name`);
          else if (!ALLOWED.includes(key)) bad.push(`${where(path, node)} reads ${key}`);
        }
      });
    }
  }
  assert.deepEqual(bad, [], `names outside the allowed list: ${bad.join("; ")}`);
});
