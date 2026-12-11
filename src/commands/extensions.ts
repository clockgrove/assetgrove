import { CORE_REGISTRY } from "../extensions/registry.ts";
import type { ExtensionRegistry } from "../extensions/registry.ts";
import { InputError } from "../errors.ts";
import { progressLine, setupContext, throttledProgress } from "../extension/setup.ts";
import type { DownloadProgress, SetupRecord } from "../extension/setup.ts";
import { calling, searchSettings } from "./search.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";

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
 * notifications. Exit 2 for a name not loaded or a pack with no setup.
 */
export async function runPackSetup(
  name: string,
  registry: ExtensionRegistry,
  ctx: RunContext,
): Promise<SetupRun> {
  const loaded = registry.extensions;
  const found = loaded.get(name);
  if (found === undefined)
    throw new InputError(
      `no loaded extension is named "${name}"; loaded: ${[...loaded.keys()].join(", ")}`,
    );
  const setup = found.extension.setup;
  if (setup === undefined) throw new InputError(`extension "${name}" declares no setup`);
  const declared = registry.loaded.find((e) => e.name === name)?.downloads ?? [];
  const records: SetupRecord[] = [];
  const report = (p: DownloadProgress) => {
    if (ctx.events) ctx.events({ event: "progress", extension: name, ...p });
    else ctx.log(`[${name}] ${progressLine(p)}`);
    if (p.total !== null)
      ctx.progress?.({ progress: p.downloaded, total: p.total, message: `${name} ${p.file}` });
  };
  // A pack's own error code is mapped as a search slot's is: a code core's table lacks is exit 2.
  const result = await calling(() =>
    setup.call(
      found.extension,
      setupContext({
        stateDir: ctx.settings.stateDir,
        search: searchSettings(ctx.settings),
        name,
        log: ctx.log,
        declared,
        records,
        onProgress: throttledProgress(report),
      }),
    ),
  );
  return {
    setup: records,
    totalBytes: records.reduce((sum, r) => sum + r.bytes, 0),
    result: (result as Record<string, unknown> | undefined) ?? {},
  };
}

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
  summary: "run a loaded extension's setup, such as the search model download",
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
