import { CORE_REGISTRY } from "../extensions/registry.ts";
import type { ExtensionRegistry } from "../extensions/registry.ts";
import { InputError } from "../errors.ts";
import { progressLine, setupContext, throttledProgress } from "../extension/setup.ts";
import type { DownloadProgress, SetupRecord } from "../extension/setup.ts";
import { defineCommand } from "./types.ts";
import type { Outcome, RunContext } from "./types.ts";
import { EXIT } from "../errors.ts";
import {
  NPM_REGISTRY,
  chooseVersion,
  InstallError,
  installCommand,
  installPack,
  installedVersion,
  packageManagerOf,
  runPackageManager,
} from "../extensions/add.ts";
import { corePackName, packageOf, packInstallCommand } from "../extensions/names.ts";
import type { CommandRunner } from "../extensions/add.ts";
import {
  ExtensionError,
  loadExtensions,
  packDownloads,
  resolvePackage,
} from "../extensions/registry.ts";
import { installPackSkill } from "../init.ts";
import { coreVersion } from "../extensions/version.ts";
import { downloadsOn } from "../extension/setup.ts";
import { checkChange, resolvePacks } from "../settings-write.ts";
import { loadSettings } from "../settings.ts";
import { classify } from "./result.ts";
import {
  proposeSettingsChange,
  proposedChange,
  settingsChangeCommand,
  settingsConfirmation,
} from "./settings.ts";
import type { SettingsChangeArgs } from "./settings.ts";

/** What a pack's setup did: each file it has in place, their bytes, and what the pack returned. */
export interface SetupRun {
  setup: SetupRecord[];
  totalBytes: number;
  result: Record<string, unknown>;
}

/**
 * Runs the setup of the extension `name` that `registry` loaded, reporting each download's
 * progress: a line to the log at a terminal, a `{event: "progress", extension, file, downloaded,
 * total}` event when the caller reads events (`--json`), and the MCP request's progress
 * notifications. Exit 2 for a name not loaded or a pack with no setup. Each file in place is pushed
 * to `records` as it lands, so a caller still has them when the setup fails part-way.
 */
export async function runPackSetup(
  name: string,
  registry: ExtensionRegistry,
  ctx: RunContext,
  records: SetupRecord[] = [],
): Promise<SetupRun> {
  const loaded = registry.extensions;
  const found = loaded.get(name);
  if (found === undefined && registry.unloaded.some((p) => corePackName(p.package) === name))
    throw new ExtensionError("extension_unavailable", `Extension "${name}" is not installed`);
  if (found === undefined)
    throw new InputError(
      `no loaded extension is named "${name}"; loaded: ${[...loaded.keys()].join(", ")}`,
    );
  const setup = found.extension.setup;
  if (setup === undefined) throw new InputError(`extension "${name}" declares no setup`);
  const declared = registry.loaded.find((e) => e.name === name)?.downloads ?? [];
  const report = (p: DownloadProgress) => {
    if (ctx.events) ctx.events({ event: "progress", extension: name, ...p });
    else ctx.log(`[${name}] ${progressLine(p)}`);
    if (p.total !== null)
      ctx.progress?.({ progress: p.downloaded, total: p.total, message: `${name} ${p.file}` });
  };
  let result;
  try {
    result = await setup.call(
      found.extension,
      setupContext({
        stateDir: ctx.settings.stateDir,
        name,
        log: ctx.log,
        declared,
        records,
        onProgress: throttledProgress(report),
      }),
    );
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (!(error instanceof Error) || typeof code !== "string" || Object.hasOwn(EXIT, code))
      throw error;
    throw new InputError(`${code}: ${error.message}`, { cause: error });
  }
  return {
    setup: records,
    totalBytes: bytesOf(records),
    result: (result as Record<string, unknown> | undefined) ?? {},
  };
}

const bytesOf = (records: SetupRecord[]) => records.reduce((sum, r) => sum + r.bytes, 0);

const MB = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

export const extensionsCommand = defineCommand<Record<string, never>>({
  name: "extensions",
  tool: "extensions",
  summary: "list the extensions that loaded, core first, with their kinds, presets and adapters",
  details: `Lists core and every extension the developer settings' extensions list loaded: its name,
package, version, entry file and the asset kinds, hand-off presets and provider adapters it
registered, the tools it declares, whether it has a setup and each setup download its package.json
declares with its size in bytes (downloads; downloadBytes totals the ones this machine fetches). An
extension loads only when the settings list its package, the package resolves from the project, its
declared api matches and the project's Git does not track its entry (docs/extensions.md). Local: no
model call, no spend.`,
  input: { type: "object", properties: {}, additionalProperties: false },
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(_args, ctx) {
    const loaded = (ctx.extensions ?? CORE_REGISTRY).loaded;
    const lines = loaded.flatMap((e) => [
      `${e.name}  ${e.package}${e.version !== null ? `@${e.version}` : ""}${e.entry !== null ? `  ${e.entry}` : ""}`,
      ...(
        [
          ["kinds", e.kinds],
          ["presets", e.presets],
          ["adapters", e.adapters],
          ["tools", e.tools ?? []],
        ] as const
      )
        .filter(([, ids]) => ids.length > 0)
        .map(([what, ids]) => `  ${what}: ${ids.join(", ")}`),
      ...(e.setup ? [`  setup: assetgrove extensions setup ${e.name}`] : []),
      ...(e.downloads !== undefined
        ? [
            `  downloads: ${MB(e.downloadBytes ?? 0)} on this machine`,
            ...e.downloads.map(
              (d) =>
                `    ${d.path}  ${d.bytes} bytes${d.platforms !== undefined ? `  (${d.platforms.join(", ")})` : ""}`,
            ),
          ]
        : []),
    ]);
    return { exitCode: 0, fields: { extensions: loaded }, human: lines.join("\n") };
  },
});

export const extensionsSetupCommand = defineCommand<{ name: string }>({
  name: "extensions setup",
  tool: "extensions_setup",
  summary: "run a loaded extension's setup, such as a tool download",
  details: `Runs the setup of the loaded extension <name> (see assetgrove extensions): the files it
downloads are each pinned to a version and a sha256 the extension ships, checked before the file
is used, and land under <stateDir>/models; a mismatch deletes the file and exits 4. Progress goes
to stderr while it downloads: lines at a terminal, and with --json one JSON line per update,
{event: "progress", extension, file, downloaded, total} (total null when neither the pack's
package.json nor the host states the size). The result adds setup, one {file, bytes, sha256, path,
seconds} per file in place (seconds 0 when it was already there), and totalBytes. An extension
that declares no setup exits 2. Free; writes only under the state directory.`,
  input: {
    type: "object",
    properties: {
      name: { type: "string", description: "the extension's name", placeholder: "<name>" },
    },
    required: ["name"],
    additionalProperties: false,
  },
  positionals: [{ name: "name" }],
  effect: { readOnly: false, spends: "never", writes: "state" },
  async run(args, ctx) {
    const run = await runPackSetup(args.name, ctx.extensions ?? CORE_REGISTRY, ctx);
    const fields = {
      extension: args.name,
      ...run.result,
      setup: run.setup,
      totalBytes: run.totalBytes,
    };
    return { exitCode: 0, fields, human: JSON.stringify(fields, null, 2) };
  },
});

/** What `extensions add` reaches outside the process; tests give their own. */
export interface AddDeps {
  fetch: typeof fetch;
  run: CommandRunner;
  /** Core's own version, which decides whether a pre-release pack may be chosen. */
  core: string | null;
}

interface AddArgs extends SettingsChangeArgs {
  name: string;
}

type StepOutcome = "done" | "skipped" | "waiting" | "declined" | "failed";
interface Step {
  step: "install" | "settings" | "setup";
  outcome: StepOutcome;
  reason?: string;
  ignoredBuilds?: string[];
  allowCommand?: string[];
}

/**
 * `extensions add <name>`: the newest published version this core loads, installed with the
 * project's package manager, one settings change listing it (with the cap, limit, hold and blob
 * options folded in) and, once a person accepts it, the pack's setup. Every refusal of the name,
 * the version or the options is before anything is installed.
 */
export async function addExtension(
  args: AddArgs,
  ctx: RunContext,
  deps: AddDeps = { fetch, run: runPackageManager, core: coreVersion() },
): Promise<Outcome> {
  const cwd = process.cwd();
  const pkg = packageOf(args.name);
  const chosen = await chooseVersion(args.name, pkg, deps.fetch, deps.core);
  // The options are checked with the pack in the change before anything is installed.
  checkChange(
    proposedChange(args, [{ package: pkg, version: chosen.version }], ctx.env),
    ctx.settings,
    { ...(ctx.env && { env: ctx.env }) },
  );
  const pm = packageManagerOf(cwd);
  const command = installCommand(pm.name, pkg, chosen.version, chosen.allowBuilds);
  const steps: Step[] = [];
  const identity = {
    package: pkg,
    version: chosen.version,
    api: chosen.api,
    packageManager: pm.name,
    lockfile: pm.lockfile,
    allowedBuilds: chosen.allowBuilds,
  };
  const present = installedVersion(pkg, pm.dir);
  if (present === chosen.version)
    steps.push({
      step: "install",
      outcome: "skipped",
      reason: `${pkg}@${present} is already installed`,
    });
  else {
    try {
      await installPack(command, pm.dir, deps.run);
    } catch (error) {
      // A package manager can fail after adding the package (pnpm refusing unapproved build scripts).
      if (error instanceof Error && installedVersion(pkg, pm.dir) === chosen.version)
        error.message += `; ${pkg}@${chosen.version} is in node_modules but its install did not finish, so it is neither listed nor set up`;
      const failure = classify(error);
      steps.push(
        {
          step: "install",
          outcome: "failed",
          reason: failure.message,
          ...(error instanceof InstallError &&
            error.ignoredBuilds.length > 0 && { ignoredBuilds: error.ignoredBuilds }),
          ...(error instanceof InstallError &&
            error.allowCommand !== null && { allowCommand: error.allowCommand }),
        },
        { step: "settings", outcome: "skipped", reason: "the install failed" },
        { step: "setup", outcome: "skipped", reason: "the install failed" },
      );
      const fields = {
        ...identity,
        installed: false,
        installCommand: command,
        settings: { path: ctx.settings.path, written: [], confirmation: null },
        setup: [],
        totalBytes: 0,
        steps,
      };
      return { exitCode: EXIT[failure.code], fields, human: humanAdd(fields), error: failure };
    }
    steps.push({ step: "install", outcome: "done" });
  }
  const packs = resolvePacks([pkg], cwd);
  const proposal = await proposeSettingsChange(args, packs, ctx);
  const settings = {
    path: ctx.settings.path,
    written:
      proposal.state === "written" || proposal.state === "unchanged" ? proposal.result.written : [],
    confirmation:
      proposal.state === "pending"
        ? {
            id: proposal.request.id,
            command: `assetgrove confirm ${proposal.request.id}`,
            resumeCommand: packInstallCommand(pkg),
          }
        : null,
  };
  const base = {
    ...identity,
    // Done or skipped (already in node_modules at the chosen version): the pack is installed.
    installed: true,
    installCommand: command,
    settings,
  };
  const declared = downloadsOn(packDownloads(pkg, cwd)).totalBytes;
  if (
    proposal.state === "headless" ||
    proposal.state === "declined" ||
    proposal.state === "pending"
  ) {
    const why = {
      headless:
        "headless settings cannot change the developer settings; a person runs extensions add with attended settings",
      declined: `the settings change ${proposal.request.id} was declined`,
      pending: `run assetgrove confirm ${proposal.request.id} to write the settings, then run ${packInstallCommand(pkg)} to install the skill and run any setup`,
    }[proposal.state];
    steps.push({
      step: "settings",
      outcome: proposal.state === "pending" ? "waiting" : "declined",
      reason: why,
    });
    steps.push({
      step: "setup",
      outcome: "skipped",
      reason: `${pkg} cannot load until listed in the developer settings`,
    });
    const fields = { ...base, setup: [], totalBytes: declared, steps };
    const code = proposal.state === "declined" ? "confirmation_declined" : "confirmation_required";
    const message = `${pkg}@${chosen.version} is installed and not listed: ${why}`;
    return {
      exitCode: EXIT[code],
      fields,
      human: humanAdd(fields),
      error: {
        code,
        message,
        ...(proposal.state === "pending" && {
          confirmation: settingsConfirmation(proposal.request),
        }),
      },
    };
  }
  steps.push(
    proposal.state === "written"
      ? { step: "settings", outcome: "done" }
      : { step: "settings", outcome: "skipped", reason: `extensions already lists ${pkg}` },
  );
  // Each file setup has in place, kept when it fails part-way.
  const records: SetupRecord[] = [];
  try {
    // The pack loads only as every pack does: from the developer settings, read again now.
    const fresh = loadSettings({ ...(ctx.env && { env: ctx.env }) });
    const registry = await loadExtensions(fresh, cwd, ctx.log, {
      allowMissing: new Set(fresh.extensions.filter((name) => name !== pkg)),
    });
    const loaded = registry.loaded.find((e) => e.package === pkg);
    const pack = resolvePackage(pkg, cwd);
    if (loaded && pack) await installPackSkill(cwd, pack, `assetgrove-${corePackName(pkg)}`);
    if (loaded === undefined || loaded.setup !== true) {
      steps.push({
        step: "setup",
        outcome: "skipped",
        reason:
          loaded === undefined
            ? `${pkg} is not listed, so it did not load`
            : `${pkg} declares no setup`,
      });
      const fields = { ...base, setup: [], totalBytes: 0, steps };
      return { exitCode: 0, fields, human: humanAdd(fields) };
    }
    const run = await runPackSetup(loaded.name, registry, { ...ctx, settings: fresh }, records);
    steps.push({ step: "setup", outcome: "done" });
    const fields = { ...base, setup: run.setup, totalBytes: run.totalBytes, steps };
    return { exitCode: 0, fields, human: humanAdd(fields) };
  } catch (error) {
    const failure = classify(error);
    steps.push({ step: "setup", outcome: "failed", reason: failure.message });
    const fields = { ...base, setup: records, totalBytes: bytesOf(records), steps };
    return { exitCode: EXIT[failure.code], fields, human: humanAdd(fields), error: failure };
  }
}

function humanAdd(fields: {
  package: string;
  version: string;
  packageManager: string;
  totalBytes: number;
  settings: { path: string; confirmation: { command: string } | null };
  steps: Step[];
}): string {
  return [
    `${fields.package}@${fields.version} (${fields.packageManager})`,
    ...fields.steps.map(
      (s) => `  ${s.step}: ${s.outcome}${s.reason !== undefined ? `: ${s.reason}` : ""}`,
    ),
    `  settings: ${fields.settings.path}`,
    ...(fields.settings.confirmation !== null
      ? [`  confirm: ${fields.settings.confirmation.command}`]
      : []),
    `  setup downloads: ${fields.totalBytes} bytes`,
  ].join("\n");
}

const changeProperties = Object.fromEntries(
  Object.entries(settingsChangeCommand.input.properties).filter(
    ([key]) =>
      !["extension", "extensions", "store", "stores", "useStore", "runsArchive"].includes(key),
  ),
);

export const extensionsAddCommand = defineCommand<AddArgs>({
  name: "extensions add",
  tool: "extensions_add",
  summary:
    "install an extension pack at the version core loads, list it in the settings with one confirmation, and run its setup",
  details: `Switches on the pack <name>. <name> is an extension name (godot is
@clockgrove/assetgrove-godot); any other package exits 2 before anything is read or installed. The newest published version whose declared api
and peer range this Assetgrove loads is read from ${NPM_REGISTRY}; an unknown name or no matching
version exits 2 naming it before anything is installed. The project's package manager, named by
the nearest lockfile (pnpm-lock.yaml, package-lock.json, yarn.lock, bun.lock; npm without one),
adds it as a dev dependency; one already installed at that version is not installed again. Then
one settings change lists it, with the caps, provider limits, holds and blobs the options give
(as settings change takes them), so a person confirms all of it in one form. Once that is
accepted, the pack loads from the settings, its skill is copied into both project skill folders and any setup runs (progress as extensions setup
reports it). A declined, headless or pending confirmation exits 8 and leaves the package installed
and unlisted; confirmation then names the id and the confirm command. assetgrove confirm <id>
writes the settings only. Run confirmation.resumeCommand (assetgrove extensions add <name>) next. The result:
{package, version, api, packageManager, lockfile, allowedBuilds, installed, installCommand, settings: {path,
written, confirmation}, setup: [{file, bytes, sha256, path, seconds}], totalBytes, steps}; each
step (install, settings, setup) says done, skipped, waiting, declined or failed, and why when it
did not run. totalBytes is what setup has in place, or what the pack declares it will. Under pnpm
the pack's declared allowBuilds go as --allow-build (allowedBuilds); every other build is left to
the project's pnpm settings.
A failed install exits 4 install_failed, and when pnpm ignored builds its step has ignoredBuilds and
allowCommand; a failed setup exits as its error does, each with every field and the files already in place. Free; writes the project's dependencies and skills, the settings once confirmed and the
state directory.`,
  input: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "the pack's extension name, such as godot",
        placeholder: "<name>",
      },
      ...changeProperties,
    },
    required: ["name"],
    additionalProperties: false,
  },
  positionals: [{ name: "name" }],
  effect: { readOnly: false, spends: "never", writes: "settings" },
  confirm: "settings",
  run: (args, ctx) => addExtension(args, ctx),
});
