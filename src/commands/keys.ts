import { fileURLToPath } from "node:url";
import { credentialRows, providerKeys } from "../dataflows.ts";
import { harnessConfigEnv } from "../env.ts";
import { InputError } from "../errors.ts";
import { HARNESSES, type Harness, keyRecipe } from "../keys.ts";
import {
  harnessConfigPath,
  isFileHarness,
  readRegistration,
  SERVER_NAME,
  writeRegistration,
} from "../harness-config.ts";
import { CORE_ADAPTERS } from "../providers/adapter.ts";
import { projectHolding, realPathOf } from "../settings.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";

interface KeysArgs {
  harness?: string;
  providers?: string;
  config?: string;
}

export const keysCommand = defineCommand<KeysArgs>({
  name: "keys",
  tool: null,
  summary: "enter each provider's key once, hidden, and register the server for your harness",
  details: `Asks, at a terminal and without echo, for the key of each provider the project uses or will use
(the keys list of doctor: each entry of the settings, each --providers adapter, core or a loaded
pack's, else the gateway) and then for each variable named in storage.stores by auth.env
(one already listed is asked once), then writes the server's user-scope registration (name assetgrove, command node, this CLI's mcp)
with those variables as its env into the harness's config file: claude-code ~/.claude.json
(CLAUDE_CONFIG_DIR/.claude.json), copilot-cli ~/.copilot/mcp-config.json, codex
~/.codex/config.toml (CODEX_HOME). --config names the file instead; a file inside a Git work tree (the
current directory's project, or any checkout holding the file or a symlink's target) is refused
before any prompt. The rest of the file stays; an existing
assetgrove entry keeps its other settings (tools, enabled) and env variables, and is written only if
it did not change while keys was asking. The file is written owner-only (0600). An empty answer keeps
that variable's current value. Prints each variable as set, unchanged or not set, never a value, its
length or prefix. CLI only, so a key never passes through the agent; exits 2 without a TTY on stdin
and stderr, for claude-code-cloud and other (no user-scope file: cloud takes the environment's
secret), for an unparsable config file, or when no variable has a value; 8 confirmation_declined
when the person cancels (Ctrl+C), writing nothing. Then run doctor: keys[].keySeen says whether
the server sees each key.`,
  input: {
    type: "object",
    properties: {
      harness: {
        type: "string",
        description: `the harness to register the server for: ${HARNESSES.join(", ")} (default: claude-code)`,
        default: "claude-code",
      },
      providers: {
        type: "string",
        description:
          "comma-separated adapter ids (core, or a loaded pack's) to ask for besides the settings' providers",
        placeholder: "<adapterId,...>",
      },
      config: {
        type: "string",
        description: "the harness config file to write (default: the harness's user-scope file)",
        placeholder: "<file>",
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "settings" },
  async run(args, ctx) {
    const harness = args.harness ?? "claude-code";
    if (!(HARNESSES as readonly string[]).includes(harness))
      throw new InputError(`unknown harness "${harness}"; one of ${HARNESSES.join(", ")}`);
    if (harness === "claude-code-cloud")
      throw new InputError(
        "claude-code-cloud takes its keys from the environment's secret (key:claude-code-cloud.secret-key), not a config file",
      );
    const kind = harness as Harness;
    if (!isFileHarness(kind))
      throw new InputError(
        "other has no known config file (key:other.user-scope); register the server by hand",
      );
    const secret = ctx.prompt?.secret?.bind(ctx.prompt);
    if (!secret)
      throw new InputError(
        "assetgrove keys asks a person: run it in your own terminal (stdin and stderr a TTY)",
      );
    const adapters = ctx.extensions?.adapters ?? CORE_ADAPTERS;
    const asked = (args.providers ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    for (const id of asked)
      if (!adapters.some((a) => a.id === id))
        throw new InputError(
          `unknown provider adapter "${id}"; known: ${adapters.map((a) => a.id).join(", ")}`,
        );
    const listed: { provider: string; keyEnv: string }[] = [];
    for (const k of providerKeys(ctx.settings, {
      asked,
      packs: true,
      adapters,
      ...(ctx.env && { env: ctx.env }),
    }).flatMap(credentialRows))
      if (k.keyEnv !== null && !listed.some((l) => l.keyEnv === k.keyEnv))
        listed.push({ provider: k.providerId, keyEnv: k.keyEnv });

    const storeListed: { store: string; keyEnv: string }[] = [];
    for (const [store, entry] of Object.entries(ctx.settings.storage?.stores ?? {})) {
      if (!("env" in entry.auth)) continue;
      for (const keyEnv of Object.values(entry.auth.env))
        if (
          !listed.some((l) => l.keyEnv === keyEnv) &&
          !storeListed.some((l) => l.keyEnv === keyEnv)
        )
          storeListed.push({ store, keyEnv });
    }

    // Resolved once: a symlinked config is checked, read and written at its target, so the link
    // stays a link and no key-bearing file replaces it inside the project.
    const path = realPathOf(harnessConfigPath(kind, harnessConfigEnv(ctx.env), args.config));
    const project = projectHolding(path);
    if (project !== undefined)
      throw new InputError(
        `${path} is inside the project ${project}; the registration holds keys, so it must live outside every repository`,
      );
    const registered = readRegistration(kind, path);
    const current = registered?.env ?? {};
    const entered: Record<string, string> = {};
    const questions = [
      ...listed.map((l) => ({ keyEnv: l.keyEnv, owner: l.provider })),
      ...storeListed.map((l) => ({ keyEnv: l.keyEnv, owner: `store ${l.store}` })),
    ];
    for (const { owner, keyEnv } of questions) {
      const answer = await secret(`${keyEnv} (${owner}), hidden; Enter keeps the current value: `);
      if (answer === undefined)
        return refusal(
          "confirmation_declined",
          "keys was cancelled; nothing was written",
          { harness, config: path },
          "",
        );
      if (answer !== "") entered[keyEnv] = answer;
    }
    const merged = { ...current, ...entered };
    if (!questions.some((q) => merged[q.keyEnv] !== undefined))
      throw new InputError("no key was entered and none is registered; nothing was written");
    const cli = fileURLToPath(
      new URL(import.meta.url.endsWith(".ts") ? "../cli.ts" : "../cli.js", import.meta.url),
    );
    writeRegistration(kind, path, { command: "node", args: [cli, "mcp"], env: merged }, registered);

    const keys = listed.map((l) => ({
      provider: l.provider,
      keyEnv: l.keyEnv,
      set: merged[l.keyEnv] !== undefined,
    }));
    const storeKeys = storeListed.map((l) => ({
      store: l.store,
      keyEnv: l.keyEnv,
      set: merged[l.keyEnv] !== undefined,
    }));
    const reconnect = keyRecipe(kind).steps[0]!.reconnect!;
    // `init`'s rules name the harness's own file; one named with --config is the person's to add.
    const moved = path !== realPathOf(harnessConfigPath(kind, harnessConfigEnv(ctx.env)));
    const denied = `the keys are in ${path}, which init's rules do not name: deny the agent reads of it too`;
    const state = (l: { keyEnv: string }) =>
      l.keyEnv in entered ? "set" : l.keyEnv in merged ? "unchanged" : "not set";
    return {
      exitCode: 0,
      fields: {
        harness,
        config: path,
        server: SERVER_NAME,
        keys,
        storeKeys,
        reconnect,
        ...(moved && { denyRead: path }),
      },
      human: [
        ...[...listed, ...storeListed].map((l) => `${l.keyEnv}  ${state(l)}`),
        `registered ${SERVER_NAME} in ${path}`,
        ...(moved ? [denied] : []),
        reconnect,
        "Then ask the agent to call doctor: keys[].keySeen says whether the server sees each key.",
      ].join("\n"),
    };
  },
});
