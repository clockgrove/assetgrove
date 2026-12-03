/**
 * `atlas check` (#731): re-reads a target's committed `atlas-pack` atlases against their indexes and
 * the library's picked sprites, offline, so a game's CI can run it on every pull request.
 */
import { join, resolve } from "node:path";
import { EXIT, InputError } from "../errors.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { atlasCheck } from "../handoff/atlas-check.ts";
import { PROFILE_PATH } from "../init.ts";
import { loadProfile } from "../inputs.ts";
import { defineCommand } from "./types.ts";

interface AtlasCheckArgs {
  target?: string;
  profile?: string;
}

export const atlasCheckCommand = defineCommand<AtlasCheckArgs>({
  name: "atlas check",
  tool: "atlas_check",
  summary: "check the target's committed atlas pages against their index and the picked sprites",
  details: `Reads every atlas-pack index the profile's handoff lists and every page it names: each page
file (PNG and KTX2) must hash to the sha256 the index records for it, each KTX2 page must decode
within the error of its PNG page, and each frame must hash to its sha256. Every picked sprite (a
library card of a kind with frames whose media is a PNG or JPEG) must be in the index, its frames'
pixels equal to its media's. Exits 6 handoff_check_failed with error.problems
[{preset, file, code, reference, problem}] naming the page or frame. Read-only and offline: no
network, no provider or signing keys, so a game's CI can run it on every pull request.`,
  input: {
    type: "object",
    properties: {
      target: {
        type: "string",
        description: "the target directory holding the atlas and the library",
        default: ".",
      },
      profile: {
        type: "string",
        description: "the target profile (default <target>/.assetgrove/profile.json)",
        placeholder: "<profile.json>",
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const targetDir = resolve(args.target ?? ".");
    const profilePath = resolve(args.profile ?? join(targetDir, PROFILE_PATH));
    let profile;
    try {
      profile = (await loadProfile(profilePath)).value;
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError(`cannot read the target profile ${profilePath}`, { cause: error });
    }
    const report = await atlasCheck({
      profile,
      targetDir,
      traits: { kinds: (ctx.extensions ?? CORE_REGISTRY).kinds },
      guarded: [ctx.settings.configDir, ctx.settings.stateDir],
    });
    const { problems } = report;
    const lines = problems.map(
      (p) => `  ${p.file}${p.reference ? `:${p.reference}` : ""}: ${p.code}: ${p.problem}`,
    );
    const human = [
      problems.length === 0
        ? `atlas check passed: ${report.atlases.join(", ")}, ${report.sprites.length} picked sprite(s)`
        : `atlas check found ${problems.length} problem(s)`,
      ...lines,
    ].join("\n");
    const fields = { ...report };
    if (problems.length === 0) return { exitCode: 0, fields, human };
    return {
      exitCode: EXIT.handoff_check_failed,
      fields,
      human,
      error: {
        code: "handoff_check_failed",
        message: `atlas check found ${problems.length} problem(s): ${problems.map((p) => `${p.file}${p.reference ? `:${p.reference}` : ""} ${p.code}`).join("; ")}`,
        problems,
      },
    };
  },
});
