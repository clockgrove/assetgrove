import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { shellWord } from "../bible-edit.ts";
import { PRESETS } from "../handoff/presets/index.ts";
import { projectDoctor, sortFindings } from "../handoff/doctor.ts";
import { loadProfile } from "../inputs.ts";
import { PROFILE_PATH } from "../init.ts";
import { readLibrary } from "../library/maintain.ts";
import { exposedObject } from "../storage-exposure.ts";
import { storageStatus } from "../storage-status.ts";
import { EMPTY_STORAGE } from "../storage.ts";
import type { DoctorFinding } from "../handoff/presets/index.ts";
import { createProviders } from "../providers/adapter.ts";
import { EXIT } from "../errors.ts";
import { redact } from "../redact.ts";
import type { Settings } from "../settings.ts";
import type { RunContext } from "./types.ts";
import { defineCommand } from "./types.ts";
import { delegationLine } from "../confirm/delegation.ts";
import { checkPrerequisites, readiness } from "../prerequisites.ts";
import type { Prerequisite } from "../prerequisites.ts";
import { InputError, NotReadyError } from "../errors.ts";
import { type Harness, HARNESSES, keyRecipe, markedHarness, paidRunsChecks } from "../keys.ts";
import { adapterOf, CORE_ADAPTERS } from "../providers/adapter.ts";
import { allowStep, bypassesProxy, proxyRoute } from "../env.ts";
import { checkStoreEnvironment, contextUses, missingConfig } from "./context.ts";
import type { Env } from "../env.ts";
import { credentialRows, providerKeys } from "../dataflows.ts";

interface DoctorArgs {
  profile?: string;
  target?: string;
  offline?: boolean;
  remote?: boolean;
  harness?: string;
  providers?: string;
}

export const doctorCommand = defineCommand<DoctorArgs>({
  name: "doctor",
  tool: "doctor",
  reportsPacks: true,
  summary: "check every prerequisite before init, and the target's hygiene with a profile",
  details: `Run it first, before init or any paid step. Lists every prerequisite under prerequisites,
each {id, status, blocks, detail, fix}: status ok, missing or unsupported; blocks "now" (needed for
init and a first generation) or the later feature it blocks (pack:<package>, provider:<id>); fix the
command or step to take (null when ok). It also returns ready {now, blocking, fixes}: now is false
when a prerequisite that blocks "now" is missing or unsupported, blocking lists their ids and fixes
the steps to run, in order, without repeats; and later [{id, blocks, fix}] for the prerequisites
that block only a later feature. With ready.now false the first line of the text output says what
blocks init and the first fix. It checks a Git work tree at the target (git-repository),
Git LFS installed (git-lfs) and its pre-push hook set in the repository (git-lfs-hooks, which blocks
only a push: init --lfs-hooks sets it), a Git new enough for the git store (git, blocks storage:git),
storage folders that do not share or nest (storage-roots, when storage is set), for each entry of
storage.stores (storage-store:<name>, blocks storage) whether its SDK is installed (adapter and
credential packages, with the install command), its credential variables are set (named, never their
values) and the store answers a has; with --offline the store is not asked, and a git store is never
opened; for the store in use, when it is not git and not --offline, its identity, auth and known expiry
(storage-identity) and the access the settings give against what each operation allows
(storage-access, missing when read-write settings meet a denied put), the Node
version core supports (node), each pack the settings list and whether it runs on this OS and CPU
(pack:<package>), each configured provider's key variable, set or not, never its value
(provider-key:<id>), for each provider with keyAttached whether its requests go through the proxy
that attaches the key, HTTPS_PROXY set and not refused (key-route:<id>, blocks now), and whether each origin a loaded pack downloads from answers a HEAD (host:<host>), skipped
with --offline. A pack that cannot load is reported, not refused.
Every result also has server {from, startedAt, version}: the process that ran this check (from "server"
on an MCP call, "cli" on the command line, where the shell's environment is not the server's), and
keys, one {provider, adapter, declared, keyEnv, keySeen, keyAttached, signUpUrl, keyUrl, fix} per credential of each provider the
project uses or will use: each entry of the settings, each --providers adapter with no entry yet
and, with neither, the gateway, so it answers before any settings file exists. keySeen is whether
that process sees the key variable, never its value or length; keyAttached that the settings
entry's keyAttached has the platform attach the key, so none is read; signUpUrl and keyUrl are the vendor's
pages for a missing one (null: not recorded); fix, when unseen and not attached, names the harness's
plugin-registered step and its reconnect. --harness picks the harness (default: from a session marker
its documentation names, such as CLAUDE_CODE_REMOTE=true for claude-code-cloud, else the MCP client's name, else other);
harness {id, source} says which, source "argument", "environment", "client" or "default". paidRuns lists the
paid-runs check of a harness where paid runs are unsupported with a key in the environment (as init's
paid-runs step): refused, naming each key variable set (AI_GATEWAY_API_KEY included), else a notice.
With --remote it also asks each asset's store whether it holds the current version (network),
reading the library of --profile (default: the target's profile): each version it lacks is a
storage-cold finding, one it refuses to answer for a storage-denied finding; a library that
cannot be read, no storage setting, an unset credential variable, or with a bucket store a variable that
could redirect its credentials and is not allowed (checked before the store is asked), is one
storage-remote-failed finding. A private object accessible without credentials is a
storage-exposure:<name> finding. Without it nothing goes to the network; --remote with --offline exits 2.
With --profile it also asks each hand-off preset of the profile that has a doctor to check the target and lists
what it finds: each finding has the exact path (and line), what is wrong and a safe correction.
Core also checks that Git sends every media type of the library's managed .gitattributes block
(init's) to LFS, .wav and .ogg included, and names the types it does not (lfs-rules-outdated).
When the developer settings call the target's repository public (storage.repositories, matched
against its remotes' addresses), each private or local asset's media Git tracks there is a
restricted-media-tracked finding.
Each configured provider whose adapter reads its account's plan (ElevenLabs' tier) is read, and a
plan it refuses, or a reading that fails, is a provider-account finding.
Read-only: it never writes the target, the settings or Git, and reads nothing in .git but the
repository's hooks/pre-push file, and in the state directory only the storage cache's sizes. It exits 2 (not_ready) when ready.now is false,
else 0, with or without findings. A preset
whose doctor fails is listed as unknown and does not stop the others. A provider-account finding's
path is the settings file as given, not a target path. No model call, no spend: the account read is
the vendor's free subscription endpoint.`,
  input: {
    type: "object",
    properties: {
      profile: {
        type: "string",
        description: "the target profile; with it, the target's hygiene findings are listed too",
        placeholder: "<profile.json>",
      },
      offline: {
        type: "boolean",
        description:
          "skip the checks that reach the network: each host a listed pack downloads from, and each storage store, with its identity and access",
      },
      remote: {
        type: "boolean",
        description:
          "ask each asset's store whether it holds the current version (network); a version it lacks is a storage-cold finding",
      },
      harness: {
        type: "string",
        description: `the harness whose key steps the fix names: ${HARNESSES.join(", ")} (default: from a session marker in the environment, else the MCP client, else other)`,
      },
      target: {
        type: "string",
        description: "the target directory (default: the current directory)",
        placeholder: "<target directory>",
      },
      providers: {
        type: "string",
        description:
          "comma-separated core adapter ids the project will use (init's --providers): keys reports each one's key before it has a settings entry",
        placeholder: "<adapterId,...>",
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    if (args.offline === true && args.remote === true) {
      throw new InputError(
        "--offline and --remote conflict: --remote asks each asset's store (network), which --offline forbids; pass one",
      );
    }
    const targetDir = resolve(args.target ?? ".");
    const from = ctx.via === "mcp" ? "server" : "cli";
    const server = { from, startedAt: startedAt(), version: packageVersion() };
    const harness = harnessOf(args.harness, ctx.client, ctx.env);
    const keys = keyReports(ctx, harness, from, args.providers);
    const adapters = ctx.extensions?.adapters ?? CORE_ADAPTERS;
    const paidRuns = paidRunsChecks(
      harness.id,
      [...keys.map((k) => k.keyEnv), ...adapters.flatMap((a) => a.defaultKeyEnv ?? [])],
      ctx.env,
    );
    const prerequisites = await checkPrerequisites({
      targetDir,
      settings: ctx.settings,
      ...(ctx.extensions && { extensions: ctx.extensions }),
      ...(ctx.env && { env: ctx.env }),
      ...(args.offline && { offline: true }),
    });
    const missing = missingConfig(ctx);
    if (missing)
      prerequisites.unshift({
        id: "settings",
        status: "missing",
        blocks: "now",
        detail: missing.path,
        fix: missing.fix,
      });
    prerequisites.push(...attachedKeyRoutes(ctx));
    const { ready, later } = readiness(prerequisites);
    const blockedLine = `init blocked by ${ready.blocking.join(", ")}; first fix: ${ready.fixes[0]}`;
    const outcome = ready.now
      ? { exitCode: 0 }
      : { exitCode: EXIT.not_ready, error: { code: "not_ready" as const, message: blockedLine } };
    const listed = prerequisites.map(
      (p) =>
        `${p.id}  ${p.status}  blocks ${p.blocks}\n  ${p.detail}${p.fix !== null ? `\n  fix: ${p.fix}` : ""}`,
    );
    const delegation = ctx.settings.delegation;
    const processLines = [
      `server  from ${server.from}  started ${server.startedAt}  version ${server.version}`,
      `harness  ${harness.id}  (${harness.source})`,
      ...keys.map(
        (k) =>
          `key:${k.provider}  ${k.keyEnv}  ${k.keySeen ? "seen" : "not seen"}${k.keyAttached ? "  attached by the platform" : ""}${k.fix ? `\n  fix: ${k.fix}` : ""}`,
      ),
      ...paidRuns.map((p) => `paid-runs  ${p.status}\n  ${p.detail}`),
    ];
    const withDelegation = (text: string) => {
      const full = `${delegation ? `${text}\n${delegationLine(delegation)}` : text}\n${processLines.join("\n")}`;
      return ready.now ? full : `${blockedLine}\n${full}`;
    };
    if (args.profile === undefined && args.remote) {
      const findings = await remoteFindings(args, ctx, targetDir);
      return {
        ...outcome,
        fields: {
          ...(missing && { missingConfig: missing }),
          server,
          harness,
          keys,
          paidRuns,
          prerequisites,
          ready,
          later,
          findings,
          ...(delegation && { delegation }),
        },
        human: withDelegation(
          `${findings.map((f) => `${f.path}  ${f.code}\n  problem: ${f.problem}\n  correction: ${f.correction}`).join("\n") || "no findings"}\n${listed.join("\n")}`,
        ),
      };
    }
    if (args.profile === undefined)
      return {
        ...outcome,
        fields: {
          ...(missing && { missingConfig: missing }),
          server,
          harness,
          keys,
          paidRuns,
          prerequisites,
          ready,
          later,
          ...(delegation && { delegation }),
        },
        human: withDelegation(listed.join("\n")),
      };
    const profile = (await loadProfile(resolve(args.profile))).value;
    const report = await projectDoctor({
      profile,
      targetDir,
      registry: ctx.extensions ?? { presets: PRESETS },
      stateDir: ctx.settings.stateDir,
      configDir: ctx.settings.configDir,
      ...(ctx.settings.storage !== undefined && { storage: ctx.settings.storage }),
    });
    report.findings.push(...(await accountFindings(ctx)));
    if (args.remote) report.findings.push(...(await remoteFindings(args, ctx, targetDir)));
    sortFindings(report.findings);
    const blocks = report.findings.map(
      (f) =>
        `${f.path}${f.line !== undefined ? `:${f.line}` : ""}  ${f.code}\n  problem: ${f.problem}\n  correction: ${f.correction}`,
    );
    const lines = report.errors.map((e) => `${e.preset}: doctor unknown: ${e.error}`);
    const human = [...blocks, ...lines].join("\n") || "no findings";
    return {
      ...outcome,
      fields: {
        ...(missing && { missingConfig: missing }),
        server,
        harness,
        keys,
        paidRuns,
        prerequisites,
        ready,
        later,
        findings: report.findings,
        errors: report.errors,
        ...(delegation && { delegation }),
      },
      human: withDelegation(`${human}\n${listed.join("\n")}`),
    };
  },
});

/**
 * One prerequisite per provider whose key the platform attaches (`keyAttached`), blocking now:
 * whether its requests go through the proxy that attaches the key. They do once
 * `HTTPS_PROXY` (or `HTTP_PROXY`) is set and not refused: no key is held, or `environment.allow`
 * allows it (`proxyRoute`, the route every command takes). With it refused, every command that
 * sends a held key exits 2 `settings_invalid`; with neither set, no proxy sees the request.
 */
function attachedKeyRoutes(ctx: RunContext): Prerequisite[] {
  const providers = (ctx.settings.providers ?? {}) as Settings["providers"];
  const attached = Object.keys(providers)
    .filter((id) => providers[id]?.keyAttached === true)
    .sort();
  if (attached.length === 0) return [];
  const allow = ctx.settings.environment?.allow ?? [];
  const { route, refused } = proxyRoute(allow, ctx.env, contextUses(ctx));
  const adapters = ctx.extensions?.adapters ?? CORE_ADAPTERS;
  return attached.map((id): Prerequisite => {
    const base = { id: `key-route:${id}`, blocks: "now" };
    const entry = providers[id]!;
    const host = adapterOf(id, entry, adapters)?.fixedHosts[0];
    const url = entry.baseURL ?? (host !== undefined ? `https://${host}/` : undefined);
    if (route !== undefined && url !== undefined && bypassesProxy(route, new URL(url))) {
      const { host, hostname, protocol } = new URL(url);
      const noScheme = protocol === "http:" && route.httpProxy === "";
      return {
        ...base,
        status: "missing",
        detail: `${noScheme ? "HTTP_PROXY is not set" : "NO_PROXY names it"}, so requests to ${id} at ${host} skip the proxy: no key is attached and each gets HTTP 401`,
        fix: noScheme
          ? `point providers.${id}.baseURL at an https:// URL`
          : `remove ${hostname} (or its domain) from NO_PROXY in the environment the server or command runs in`,
      };
    }
    if (route !== undefined)
      return {
        ...base,
        status: "ok",
        detail: `requests to ${id} go through the proxy in ${route.httpsProxy !== "" ? "HTTPS_PROXY" : "HTTP_PROXY"}, which attaches the key (keyAttached)`,
        fix: null,
      };
    if (refused.length > 0)
      return {
        ...base,
        status: "missing",
        detail: `${refused.join(", ")} ${refused.length === 1 ? "is" : "are"} not allowed for the value set now, so requests to ${id} would not reach the proxy that attaches the key; every command that sends one exits 2 settings_invalid`,
        fix: allowStep(refused).command,
      };
    return {
      ...base,
      status: "missing",
      detail: `providers.${id} has keyAttached, but neither HTTPS_PROXY nor HTTP_PROXY is set: no proxy sees its requests, so no key is attached and each gets HTTP 401`,
      fix: `run where the platform's proxy attaches the key and sets HTTPS_PROXY (a Claude cloud session with the key as a network secret), or drop providers.${id}.keyAttached and set its key variable`,
    };
  });
}

type CoreFinding = DoctorFinding & { presets: string[] };

/**
 * A finding for each configured provider whose account check (`GenerationProvider.checkAccount`)
 * refuses its plan or cannot read it; spends nothing. The path is the settings file.
 */
async function accountFindings(ctx: RunContext): Promise<CoreFinding[]> {
  // A context built without providers (a preset's own doctor run) has no account to read.
  const providers = ctx.settings.providers as Settings["providers"] | undefined;
  if (providers === undefined) return [];
  const configured = createProviders(ctx.settings, {
    ...(ctx.env && { env: ctx.env }),
    ...(ctx.extensions && { adapters: ctx.extensions.adapters }),
    ...((ctx.extensions?.unloaded.length ?? 0) > 0 && { skipUnknownAdapters: true }),
  });
  const path = ctx.settings.path ?? "settings";
  const findings: CoreFinding[] = [];
  for (const { id, provider } of configured) {
    if (provider.checkAccount === undefined) continue;
    try {
      const reading = await provider.checkAccount();
      if (reading.refused !== undefined)
        findings.push({
          code: "provider-account",
          presets: ["core"],
          path,
          problem: `provider "${id}" is on the ${reading.plan} plan (${reading.source}), which Assetgrove refuses: ${reading.refused}`,
          correction: `move the account of providers.${id} to a plan it allows, or remove providers.${id} from the settings`,
        });
    } catch (error) {
      findings.push({
        code: "provider-account",
        presets: ["core"],
        path,
        problem: `provider "${id}"'s account plan cannot be read: ${redact(error instanceof Error ? error.message : String(error))}`,
        correction:
          error instanceof NotReadyError
            ? error.fix
            : `check that providers.${id}'s key is set and valid, then run doctor again`,
      });
    }
  }
  return findings;
}

/**
 * A finding for each current version the asset's store does not hold (storage-cold) or will not
 * answer for (storage-denied); one storage-remote-failed finding when the library cannot be read,
 * or beside the public findings when the private store cannot be asked.
 */
async function remoteFindings(
  args: DoctorArgs,
  ctx: RunContext,
  targetDir: string,
): Promise<CoreFinding[]> {
  const profilePath = resolve(args.profile ?? join(targetDir, PROFILE_PATH));
  try {
    const profile = (await loadProfile(profilePath)).value;
    const state = await readLibrary(profile, targetDir);
    const status = await storageStatus(state, {
      targetDir,
      settings: ctx.settings.storage ?? EMPTY_STORAGE,
      stateDir: ctx.settings.stateDir,
      remote: true,
      ...(ctx.env !== undefined && { env: ctx.env }),
      checkEnvironment: () => checkStoreEnvironment(ctx),
    });
    const findings = status.assets.flatMap((asset) =>
      asset.files.flatMap((f): CoreFinding[] => {
        const where = `${f.path} (asset ${asset.id}, sha256 ${f.sha256})`;
        if (f.remote === "missing")
          return [
            {
              code: "storage-cold",
              presets: ["core"],
              path: f.path,
              problem: `the store does not hold the current version of ${where}`,
              correction:
                asset.level === "public"
                  ? `push this object to the Git host's LFS: git lfs push --object-id origin ${f.sha256}`
                  : `push it: assetgrove storage push --target ${shellWord(targetDir)}`,
            },
          ];
        if (f.remote === "denied")
          return [
            {
              code: "storage-denied",
              presets: ["core"],
              path: f.path,
              problem: `the store refused to say whether it holds the current version of ${where}${f.mayBeAbsent ? "; the object may also be absent: the store does not tell a missing object from a refused one" : ""}`,
              correction: "check the store's credentials and rights in the developer settings",
            },
          ];
        return [];
      }),
    );
    const storage = ctx.settings.storage;
    if (!status.remoteError && storage && typeof storage.store === "object") {
      const name = storage.store.use;
      const files = status.assets
        .filter((asset) => asset.level === "private")
        .flatMap((asset) => asset.files);
      const sample =
        files.find((file) => file.remote === "held") ?? files.find((file) => file.sha256 !== "");
      if (
        sample &&
        (await exposedObject(storage.stores[name]!.uri, sample.sha256, sample.remote === "held"))
      ) {
        findings.push({
          code: `storage-exposure:${name}`,
          presets: ["core"],
          path: sample.path,
          problem: `private store ${name} answered for this object without credentials`,
          correction:
            "remove public read access to the private store and run doctor --remote again",
        });
      }
    }
    // The public answers stand beside a private store that could not be asked.
    if (status.remoteError !== undefined)
      findings.push({
        code: "storage-remote-failed",
        presets: ["core"],
        path: profilePath,
        problem: `the private store could not be asked: ${redact(status.remoteError.message)}`,
        correction:
          status.remoteError.code === "storage_unset"
            ? "set storage.store in the developer settings, then run doctor --remote again"
            : "fix what the problem names (set the store's credential variables, or unset or allow the refused ones), then run doctor --remote again",
      });
    return findings;
  } catch (error) {
    return [
      {
        code: "storage-remote-failed",
        presets: ["core"],
        path: profilePath,
        problem: `the remote check could not run: ${redact(error instanceof Error ? error.message : String(error))}`,
        correction:
          "pass --profile for the target's profile, and set storage in the developer settings",
      },
    ];
  }
}

function startedAt(): string {
  return new Date(Date.now() - process.uptime() * 1000).toISOString();
}

function packageVersion(): string {
  const url = new URL("../../package.json", import.meta.url);
  return (JSON.parse(readFileSync(url, "utf8")) as { version: string }).version;
}

/**
 * The harness the fix names: the `harness` argument, else the one whose documented marker the
 * environment carries (`markedHarness`), else inferred from the MCP client's name.
 */
function harnessOf(
  given: string | undefined,
  client: string | undefined,
  env: Env | undefined,
): { id: Harness; source: "argument" | "environment" | "client" | "default" } {
  if (given !== undefined) {
    if (!(HARNESSES as readonly string[]).includes(given))
      throw new InputError(`unknown harness "${given}"; use one of: ${HARNESSES.join(", ")}`);
    return { id: given as Harness, source: "argument" };
  }
  const marked = markedHarness(env);
  if (marked !== undefined) return { id: marked.id, source: "environment" };
  const inferred =
    client === undefined
      ? undefined
      : /claude/i.test(client)
        ? "claude-code"
        : /codex/i.test(client)
          ? "codex"
          : /copilot/i.test(client)
            ? "copilot-cli"
            : undefined;
  return inferred ? { id: inferred, source: "client" } : { id: "other", source: "default" };
}

/**
 * Whether this process sees the key variable of each provider the project uses or will use
 * (`providerKeys`); never the value. A provider that takes no key is left out.
 */
function keyReports(
  ctx: RunContext,
  harness: DoctorHarness,
  from: "server" | "cli",
  asked: string | undefined,
) {
  // A context built without providers (a preset's own doctor run) has no key to report.
  if ((ctx.settings.providers as Settings["providers"] | undefined) === undefined) return [];
  const adapters = ctx.extensions?.adapters ?? CORE_ADAPTERS;
  const ids = (asked ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  for (const id of ids)
    if (!adapters.some((a) => a.id === id))
      throw new InputError(
        `unknown provider adapter "${id}"; known: ${adapters.map((a) => a.id).join(", ")}`,
      );
  return providerKeys(ctx.settings, {
    packs: true,
    asked: ids,
    adapters,
    ...(ctx.env && { env: ctx.env }),
  })
    .flatMap(credentialRows)
    .flatMap(
      ({ providerId, adapter, declared, keyEnv, keySeen, keyAttached, signUpUrl, keyUrl }) =>
        keyEnv === null
          ? []
          : [
              {
                provider: providerId,
                adapter,
                declared,
                keyEnv,
                keySeen,
                keyAttached,
                signUpUrl,
                keyUrl,
                fix: keySeen || keyAttached ? null : keyFix(harness, keyEnv, from),
              },
            ],
    );
}

export type DoctorHarness = ReturnType<typeof harnessOf>;

/**
 * The fix for a key this process does not see: the harness's plugin-registered step with its
 * reconnect, and the recipe's user-scope step as the alternative. A harness whose key is a network
 * secret (claude-code-cloud) names that step first, with its reconnect: it is the route, and its
 * plugin-registered step only points back to it.
 */
export function keyFix(harness: DoctorHarness, keyEnv: string, from: "server" | "cli"): string {
  const steps = keyRecipe(harness.id).steps;
  const plugin = steps.find((s) => s.id === `${harness.id}.plugin-registered`)!;
  const secret = steps.find((s) => s.id === `${harness.id}.network-secret`);
  const first = secret ?? plugin;
  const alternative = secret
    ? plugin.id
    : (steps.find((s) => s.id.endsWith(".user-scope")) ?? steps[0]!).id;
  const inferred =
    harness.source === "argument"
      ? ""
      : ` The harness ${harness.id} is ${harness.source === "environment" ? "inferred from its session marker in the environment" : harness.source === "client" ? "inferred from the MCP client's name" : "the default"}; pass harness to name another.`;
  const own =
    from === "cli"
      ? ` This is the CLI's own process, not the server's: call the MCP doctor tool to see the server's.`
      : "";
  return `${keyEnv} is not in this process's environment. Follow key:${first.id}${first.reconnect ? ` (${first.reconnect})` : ""}, or key:${alternative} instead, then call doctor again.${inferred}${own}`;
}
