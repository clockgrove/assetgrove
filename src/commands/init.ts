import { HARNESSES } from "../keys.ts";
import {
  DEFAULT_PROFILE_PRESET,
  DEFAULT_STYLE_PRESET,
  InitConflictError,
  InitRefusedError,
  initProject,
  repairGit,
  PROFILE_PRESETS,
} from "../init.ts";
import { BIBLE_PRESETS } from "../bible.ts";
import { LookError } from "../bible-look.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";
import { delegationLine } from "../confirm/delegation.ts";

interface InitArgs {
  directory: string;
  profilePreset?: string;
  stylePreset?: string;
  world?: string;
  harness?: string;
  providers?: string;
  overwrite?: boolean;
  gitOnly?: boolean;
  look?: string;
  realSubjects?: boolean;
  lfsHooks?: boolean;
  preview?: boolean;
}

export const initCommand = defineCommand<InitArgs>({
  name: "init",
  tool: "init",
  summary: "set up a project and list the steps a person takes next",
  details: `For an existing project, --git-only adds only missing .gitignore and library .gitattributes rules using its current profile. Use --preview to inspect the additions.

By default, writes into --directory the target profile (.assetgrove/profile.json), the style bible
(.assetgrove/art-direction/BIBLE.md, referenceLicense NOASSERTION) and its presets, the prompt
template (.assetgrove/prompts/default.md), this version's assetgrove, assetgrove-art-direction and assetgrove-make
skills in .claude/skills and .agents/skills, and .gitignore rules for the output folders. Never interactive and idempotent: an
identical file is left alone, and a differing one exits 2 invalid_input, writing nothing, unless
--overwrite; a differing packaged skill file is replaced with this version's. --preview writes nothing and returns the same result: each of files has the status the
same call without it gives, as would-write, would-change (with the lines it adds), would-overwrite,
unchanged or conflict (the call would refuse); conflicts lists the refused paths, and apply is that
call as a command line and as MCP arguments. files covers everything init changes: the files above
and the library root's .gitattributes (Git LFS rules); nothing outside --directory. --look <file.json> sets the bible's look (axes, tone, colorRule, tokens.palette,
tokens.light, tokens.rim, tokens.fog {colour, density}, tokens.valueRange {min, max},
tokens.saturation {min, max}, tokens.outline, perspectiveDescription, subjects, adjustable) from the
caller; each key it sets replaces the preset's. A subject is subjects.<id>.description, with an
optional subjects.<id>.kind and its size in metres: subjects.<id>.bounds.widthM,
subjects.<id>.bounds.depthM and subjects.<id>.bounds.heightM, all three. A value the bible format
refuses exits 2 invalid_input naming the field, writing nothing. --real-subjects says the subjects
are real (pets, objects the developer owns): the bible and its presets get an axes.realism that
keeps each subject's own shape, colours and markings in place of the presets' original fictional
forms; a look's axes.realism still wins. Never writes a key, the settings file or a project-scope
harness config.

--profile-preset defaults to ${DEFAULT_PROFILE_PRESET}, --style-preset to ${DEFAULT_STYLE_PRESET} and --world to the
target directory's name; defaults lists each option init filled and the value it used.

Returns defaults, harness {id, source} (source argument, environment for a session marker such as
CLAUDE_CODE_REMOTE=true, which gives claude-code-cloud, or default), steps [{id, status, detail}]: guard (refused exits 2 key_tracked before anything is
written), files, accounts, the key recipe's steps for the harness (needs-person; rules, settings
and projectFile {path, json}, a repository file to write, where the step has them), for a harness
with a setup unsupported for paid runs paid-runs (refused when this process sees a provider's key in
its environment, else a notice), settings (needs-person: the
agent calls settings_change once with the caps and a limit for each provider of the step's
providerIds, which are the settings' provider entries, else the adapter whose entry a confirmed
limit creates, and a rates entry {provider} for each id of its rates (the ids whose adapter meters in
credits with no default rate and no usdPerCredit), so the form asks the person for the rate once; one left blank stays unset; its suggestedRoles and suggestedRoutes are the roles and routes entries the person
adds by hand, exactly as given, so that no operation is left to two providers, both empty when the
settings need none, and its promptPolicyRoute {provider, model, measured} the prompt-policy
check's route with them), spend-check (to-run)
and two notices (git-lfs-install: needs-person, or done with --lfs-hooks, which runs git lfs install --local); realism {field, value, from}, the bible's axes.realism and whether the look,
realSubjects or the stylePreset set it; with --look, fromLook and fromPreset; bibleQuestions to
draft the bible with the developer; audioQuestions, the audio.loudness block to ask for (no default; offered
values and their source); adapters, each adapter of a listed extension pack with its hosts and key
variable; packSettings, each listed pack's settings (its extensionSettings block with the pack's
defaults filled, never written by init); providers, one per provider the project uses or will use
(the settings' entries, each --providers adapter with no entry yet, else the gateway): {providerId,
adapter, declared, vendor, host, hosts (host, then the hosts its results download from), upstreams, keyEnv, keySeen, optional accountIdEnv and accountIdSeen, keyAttached, signUpUrl, keyUrl, limitKinds,
receives, undeclaredOperations, routes}. signUpUrl and keyUrl are the vendor's own pages and
limitKinds the limits it enforces (null: not recorded for the adapter); keySeen is whether this
process sees the key variable, never its value, and keyAttached that the platform attaches it
(the entry's keyAttached), so none is read; receives lists, per kind of sentKinds (photos,
references, sources, library, generated), the operations routed to it whose calls can carry that
kind, so an empty photos list means no route to it carries a photo; routes is each operation's
upstream vendor, terms and retention. The accounts step is needs-person while a key is
unseen and not attached. And files [{path, role, status}].

Profile presets: sprite-32 (pixel sprites, 32x32 frames, crisp binary alpha), sprite-64 (smooth
sprites, 64x64 frames, soft alpha), painted (painted stills and scenes: no frame size, a still keeps
its own size, soft alpha; a scene sets "fullFrame": true on its still spec), model-3d (3D characters
and props: character-3d and prop-3d specs as .glb, a model3d section with its budgets, no frame
size; a model and its manifest sit in one folder named by the spec's assetId, inside the library
root, and neither needs animationFamily; the manifest holds source.path, bounds {min, max}, the
measured counts and, for a character, clips [{name, durationMs, loop}] and any missingClips, the
names docs/threejs.md reads).
Style presets: ${Object.keys(BIBLE_PRESETS).join(", ")}.
Harnesses: ${HARNESSES.join(", ")} (default: from a session marker in the environment, else claude-code).`,
  input: {
    type: "object",
    properties: {
      directory: {
        type: "string",
        description: "the target repository to set up",
        placeholder: "<target>",
      },
      profilePreset: {
        type: "string",
        description: `the target profile preset: ${Object.keys(PROFILE_PRESETS).join(", ")} (default ${DEFAULT_PROFILE_PRESET})`,
        placeholder: "<id>",
      },
      stylePreset: {
        type: "string",
        description: `the style bible preset: ${Object.keys(BIBLE_PRESETS).join(", ")} (default ${DEFAULT_STYLE_PRESET})`,
        placeholder: "<id>",
      },
      world: {
        type: "string",
        description: "the world's name (default: the target directory's name)",
        placeholder: "<name>",
      },
      harness: {
        type: "string",
        description: `the harness whose key recipe the steps give: ${HARNESSES.join(", ")} (default: from a session marker in the environment, else claude-code)`,
        placeholder: "<id>",
      },
      providers: {
        type: "string",
        description:
          "comma-separated adapter ids (core's or a listed pack's) the project will use: providers lists each one's account, key and routes before any settings entry exists, and the settings step suggests their roles",
        placeholder: "<adapterId,...>",
      },
      look: {
        type: "string",
        description:
          "a JSON file with the bible's look (axes, tone, colorRule, tokens.palette, tokens.light, tokens.rim, tokens.fog, tokens.valueRange, tokens.saturation, tokens.outline, perspectiveDescription, subjects, adjustable); what it leaves out comes from the style preset. A subject's size in metres is subjects.<id>.bounds.widthM, subjects.<id>.bounds.depthM and subjects.<id>.bounds.heightM",
        placeholder: "<file.json>",
      },
      realSubjects: {
        type: "boolean",
        description:
          "the subjects are real (pets, objects the developer owns): the bible's axes.realism keeps each one's own shape, colours and markings",
      },
      lfsHooks: {
        type: "boolean",
        description:
          "run git lfs install --local in the repository when its Git LFS hooks are not set (a cloud checkout's push would not upload media without them)",
      },
      gitOnly: {
        type: "boolean",
        description: "add only missing Git rules for an existing project",
      },
      overwrite: {
        type: "boolean",
        description: "replace project files that differ from what init writes",
      },
      preview: {
        type: "boolean",
        description:
          "write nothing: return the normal result, each file with the status the same call without preview would give it (would-write, would-change, would-overwrite, unchanged, conflict)",
      },
    },
    required: ["directory"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args, ctx) {
    try {
      if (args.gitOnly) {
        const fields = await repairGit(args.directory, args.preview === true, ctx);
        const lines = fields.files.map(
          (file) =>
            `${file.status} ${file.path}${file.adds?.length ? "\n" + file.adds.join("\n") : ""}`,
        );
        if (fields.apply) lines.push(`Apply: ${fields.apply.command}`);
        return { exitCode: 0, fields, human: lines.join("\n") };
      }
      const result = await initProject(
        {
          directory: args.directory,
          ...(args.profilePreset !== undefined && { profilePreset: args.profilePreset }),
          ...(args.stylePreset !== undefined && { stylePreset: args.stylePreset }),
          ...(args.world !== undefined && { world: args.world }),
          ...(args.harness !== undefined && { harness: args.harness }),
          ...(args.providers !== undefined && {
            providers: args.providers
              .split(",")
              .map((id) => id.trim())
              .filter(Boolean),
          }),
          ...(args.look !== undefined && { look: args.look }),
          ...(args.realSubjects === true && { realSubjects: true }),
          ...(args.lfsHooks === true && { lfsHooks: true }),
          ...(args.preview === true && { preview: true }),
          ...(args.overwrite === true && { overwrite: true }),
        },
        {
          settings: ctx.settings,
          ...(ctx.env && { env: ctx.env }),
          ...(ctx.extensions && { extensions: ctx.extensions }),
        },
      );
      const delegation = ctx.settings.delegation;
      const human = [
        ...Object.entries(result.defaults).map(
          ([option, value]) => `[default] ${option}: ${value}`,
        ),
        `[bible] ${result.realism.field}: ${result.realism.value} (from ${result.realism.from})`,
        ...result.steps.flatMap((step) => {
          const add = { roles: step.suggestedRoles ?? {}, routes: step.suggestedRoutes ?? {} };
          return [
            `[${step.status}] ${step.id}: ${step.detail}`,
            ...Object.entries(add).flatMap(([field, entries]) =>
              Object.keys(entries).length > 0
                ? [`  add to "${field}": ${JSON.stringify(entries)}`]
                : [],
            ),
          ];
        }),
        ...(result.preview
          ? [
              "",
              "Preview, nothing written:",
              ...result.files.map(
                (f) =>
                  `- ${f.status} ${f.path} (${f.role})${f.adds?.length ? `: adds ${f.adds.map((l) => JSON.stringify(l)).join(", ")}` : ""}`,
              ),
              `Apply: ${result.apply!.command}`,
            ]
          : []),
        "",
        "Bible questions:",
        ...result.bibleQuestions.map((q) => `- ${q.question}`),
        "",
        "Audio questions:",
        ...result.audioQuestions.map(
          (q) => `- ${q.field}: ${q.question} Offered: ${JSON.stringify(q.offered)} (${q.source})`,
        ),
        "",
        "Providers:",
        ...result.providers.flatMap((p) => {
          const kinds = Object.entries(p.receives).flatMap(([kind, ops]) =>
            ops.length > 0 ? [kind] : [],
          );
          return [
            `- ${p.providerId}${p.vendor ? ` (${p.vendor})` : ""}: ${p.hosts.length > 0 ? p.hosts.join(", ") : "no host"}${p.upstreams.length > 0 ? `, upstream ${p.upstreams.join(", ")}` : ""}; ${p.keyEnv ? `key ${p.keyEnv} ${p.keySeen ? "seen" : "not seen"}` : "no key"}${p.accountIdEnv ? `; account ${p.accountIdEnv} ${p.accountIdSeen ? "seen" : "not seen"}` : ""}${p.declared ? "" : "; not in the settings yet"}`,
            `  sign up: ${p.signUpUrl ?? "not recorded"}; key page: ${p.keyUrl ?? "not recorded"}; limit kinds: ${p.limitKinds?.join(", ") ?? "not recorded"}`,
            `  receives beside text: ${kinds.join(", ") || "nothing"}${p.receives.photos.length > 0 ? "" : "; no photos"}${p.undeclaredOperations.length > 0 ? `; not declared for ${p.undeclaredOperations.join(", ")}` : ""}`,
            `  routes: ${p.routes.map((r) => r.operation).join(", ") || "none"}`,
          ];
        }),
        ...result.adapters.map(
          (a) =>
            `- pack adapter ${a.adapter} (${a.package}): ${
              a.hosts.length > 0 ? `hosts ${a.hosts.join(", ")}` : "no fixed host"
            }${a.endpointFromSettings ? " or the settings baseURL" : ""}; ${a.keyEnv ? `key ${a.keyEnv}` : "no key"}`,
        ),
        ...result.packSettings.map(
          (p) => `- pack settings ${p.package} (${p.extension}): ${JSON.stringify(p.settings)}`,
        ),
        "",
        "Default route prices:",
        ...result.prices.map(
          (p) =>
            `- ${p.route}: ${p.provider} ${p.model}, $${p.usd} per ${p.unit} (reserves $${p.reservationUsd}, listed ${p.listedOn})`,
        ),
        ...(delegation ? ["", delegationLine(delegation)] : []),
      ].join("\n");
      return {
        exitCode: 0,
        fields: { ...result, ...(delegation && { delegation }) },
        human,
      };
    } catch (error) {
      if (error instanceof InitRefusedError)
        return refusal(
          "key_tracked",
          error.message,
          { steps: error.steps, files: [], trackedFiles: error.files },
          error.message,
        );
      if (error instanceof InitConflictError)
        return refusal(
          "invalid_input",
          error.message,
          { files: [], conflicts: error.conflicts },
          error.message,
        );
      if (error instanceof LookError)
        return refusal(
          "invalid_input",
          error.message,
          { files: [], field: error.field },
          error.message,
        );
      throw error;
    }
  },
});
