import { loadComposition } from "./composition.ts";
import { InputError, MissingInputsError } from "./errors.ts";
import type { MissingInput } from "./errors.ts";
import { fullFrameOf } from "./full-frame.ts";
import { CORE_SPEC_SCHEMA } from "./generators/spec-schema.ts";
import { checkSpecValues } from "./paths.ts";
import {
  frameGrid,
  loadReference,
  missingSubject,
  MISSING_PERSPECTIVE,
  subjectOf,
  subjectReferences,
} from "./request.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "./types.ts";

/** Collect independent fixes before a dependent check (such as rendering a layout) can stop the run. */
export class StillInputs {
  private readonly gaps = new Map<string, MissingInput>();

  add(field: string, fix: string, optional = false) {
    if (!this.gaps.has(field))
      this.gaps.set(field, { field, fix, ...(optional && { optional: true }) });
  }

  async read<T>(field: string, fix: string, load: () => Promise<T>): Promise<T | undefined> {
    try {
      return await load();
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      this.add(field, `${error.message}. ${fix}`);
      return undefined;
    }
  }

  check(spec: AssetSpec, profile: TargetProfile, bible: StyleBible, mode: "stage" | "plan") {
    if (typeof spec.assetId !== "string" || !spec.assetId.trim())
      this.add("spec.assetId", "Set assetId to the asset's name.");
    checkSpecValues(profile, spec, (path, message) =>
      this.add(`spec.${path}`, `${message}. Set spec.${path}.`),
    );
    if (spec.look !== undefined && !Object.hasOwn(bible.looks ?? {}, spec.look))
      this.add(
        "spec.look",
        `the style bible declares no look "${spec.look}". Set spec.look to a name in looks or omit it.`,
      );
    const full = fullFrameOf(spec) !== undefined;
    const width = spec.frames?.width ?? profile.frames?.width;
    const height = spec.frames?.height ?? profile.frames?.height;
    if (!(mode === "stage" && full && width === undefined && height === undefined)) {
      try {
        frameGrid({ ...spec, frames: { ...spec.frames, count: 1 } }, profile, 1);
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        this.add(
          "frames",
          width === undefined || height === undefined
            ? "no frame size. Set frames.width and frames.height in the spec or profile."
            : `${error.message}. Check frames.width, frames.height and frames.artHeight.`,
        );
      }
    }
    if (mode === "plan") {
      if (full)
        this.add(
          "spec.fullFrame",
          "plan cuts every still out; a full-frame still needs stage. Otherwise set fullFrame to false.",
        );
      if (spec.paintedWords !== undefined)
        this.add("spec.paintedWords", "Use stage to check paintedWords on delivered stills.");
    }
    // Plan can design from scratch. Camera text adds context but is never required on its own.
    if (subjectReferences(spec, bible).length === 0)
      this.add("references", missingSubject(subjectOf(spec)), mode === "plan");
    if (bible.perspective === undefined)
      this.add("perspective", MISSING_PERSPECTIVE, mode === "plan");
    if (bible.perspectiveDescription === undefined)
      this.add(
        "perspectiveDescription",
        "Set perspectiveDescription in BIBLE.md to describe the camera angle.",
        true,
      );
    const inputs = [...this.gaps.values()].sort((a, b) => a.field.localeCompare(b.field));
    if (inputs.some((input) => !input.optional)) throw new MissingInputsError(inputs);
  }
}

export async function checkStageInputs(
  inputs: StillInputs,
  spec: AssetSpec,
  specDir: string,
  profile: TargetProfile,
  bible: StyleBible,
  bibleDir: string,
) {
  const parsed = CORE_SPEC_SCHEMA.safeParse(spec);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = ["spec", ...issue.path].join(".");
      inputs.add(field, `Set ${field}. ${issue.message}`);
    }
  }
  if (spec.composition && CORE_SPEC_SCHEMA.shape.composition.safeParse(spec.composition).success) {
    await inputs.read(
      "spec.composition.image",
      "Check composition.image and composition.landmarks.",
      () => loadComposition(spec, specDir),
    );
  }
  for (const ref of subjectReferences(spec, bible))
    await inputs.read(
      `references.${bible.references.indexOf(ref)}.path`,
      "Restore the file or use bible anchor add. To design a new subject, use plan then apply.",
      () => loadReference(ref.path, ref.role, bibleDir),
    );
  const perspective = bible.perspective;
  if (perspective !== undefined)
    await inputs.read(
      "perspective",
      "Restore the sample or set it with bible perspective --path.",
      () => loadReference(perspective, "perspective", bibleDir),
    );
  inputs.check(spec, profile, bible, "stage");
}
