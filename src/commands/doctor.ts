import { resolve } from "node:path";
import { PRESETS } from "../handoff/presets/index.ts";
import { projectDoctor, sortFindings } from "../handoff/doctor.ts";
import { loadProfile } from "../inputs.ts";
import type { DoctorFinding } from "../handoff/presets/index.ts";
import { createProviders } from "../providers/adapter.ts";
import { redact } from "../redact.ts";
import type { Settings } from "../settings.ts";
import type { RunContext } from "./types.ts";
import { defineCommand } from "./types.ts";
import { delegationLine } from "../confirm/delegation.ts";
import { checkPrerequisites } from "../prerequisites.ts";

interface DoctorArgs {
  profile?: string;
  target?: string;
  offline?: boolean;
}

export const doctorCommand = defineCommand<DoctorArgs>({
  name: "doctor",
  tool: "doctor",
  reportsPacks: true,
  summary: "check every prerequisite before init, and the target's hygiene with a profile",
  details: `Run it first, before init or any paid step. Lists every prerequisite under prerequisites,
each {id, status, blocks, detail, fix}: status ok, missing or unsupported; blocks "now" (needed for
init and a first generation) or the later feature it blocks (pack:<package>, provider:<id>); fix the
command or step to take (null when ok). It checks a Git work tree at the target (git-repository),
Git LFS installed (git-lfs) and its pre-push hook set in the repository (git-lfs-hooks), the Node
version core supports (node), each pack the settings list and whether it runs on this OS and CPU
(pack:<package>), each configured provider's key variable, set or not, never its value
(provider-key:<id>), and whether each origin a loaded pack downloads from answers a HEAD
(host:<host>), skipped with --offline. A pack that cannot load is reported, not refused.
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
repository's hooks/pre-push file, and nothing in the settings and state directories. A report is not a failure: exit 0 with or without findings. A preset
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
        description: "skip the check that each host a listed pack downloads from answers",
      },
      target: {
        type: "string",
        description: "the target directory (default: the current directory)",
        placeholder: "<target directory>",
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const targetDir = resolve(args.target ?? ".");
    const prerequisites = await checkPrerequisites({
      targetDir,
      settings: ctx.settings,
      ...(ctx.extensions && { extensions: ctx.extensions }),
      ...(ctx.env && { env: ctx.env }),
      ...(args.offline && { offline: true }),
    });
    const listed = prerequisites.map(
      (p) =>
        `${p.id}  ${p.status}  blocks ${p.blocks}\n  ${p.detail}${p.fix !== null ? `\n  fix: ${p.fix}` : ""}`,
    );
    const delegation = ctx.settings.delegation;
    const withDelegation = (text: string) =>
      delegation ? `${text}\n${delegationLine(delegation)}` : text;
    if (args.profile === undefined)
      return {
        exitCode: 0,
        fields: { prerequisites, ...(delegation && { delegation }) },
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
    sortFindings(report.findings);
    const blocks = report.findings.map(
      (f) =>
        `${f.path}${f.line !== undefined ? `:${f.line}` : ""}  ${f.code}\n  problem: ${f.problem}\n  correction: ${f.correction}`,
    );
    const lines = report.errors.map((e) => `${e.preset}: doctor unknown: ${e.error}`);
    const human = [...blocks, ...lines].join("\n") || "no findings";
    return {
      exitCode: 0,
      fields: {
        prerequisites,
        findings: report.findings,
        errors: report.errors,
        ...(delegation && { delegation }),
      },
      human: withDelegation(`${human}\n${listed.join("\n")}`),
    };
  },
});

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
        correction: `check that providers.${id}'s key is set and valid, then run doctor again`,
      });
    }
  }
  return findings;
}
