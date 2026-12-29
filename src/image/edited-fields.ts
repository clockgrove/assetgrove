import type { StagedCandidate } from "../loop.ts";
import type { TargetProfile } from "../types.ts";
import { type Raster, usedPalette } from "./raster.ts";

// Older runs kept the resolved rule in apply's postprocess or stage's style.
// An unstyled legacy run may only have its previously used colours left.
function recordedPalette(candidate: StagedCandidate, profile: TargetProfile): string[] {
  if (candidate.allowedPalette !== undefined) return candidate.allowedPalette;
  const parameters = candidate.provenance?.parameters;
  const post = parameters?.["postprocess"] as
    | { colorRule?: string; palette?: string[] }
    | undefined;
  const style = parameters?.["style"] as TargetProfile["style"];
  const color = style?.color ?? profile.style?.color;
  if ((post?.colorRule ?? color?.rule) === "full") return [];
  return post?.palette ?? color?.palette ?? (candidate.fields["palette"] as string[]);
}

/** Keep the source layout, but measure the pixels after fitting, masking or restoring lettering. */
export function editedFields(
  candidate: StagedCandidate | undefined,
  profile: TargetProfile,
  image: Raster | undefined,
): Pick<StagedCandidate, "fields" | "allowedPalette"> {
  const fields = candidate?.fields ?? {};
  if (!candidate || !image || !Array.isArray(fields["palette"])) return { fields };
  const allowedPalette = recordedPalette(candidate, profile);
  return { allowedPalette, fields: { ...fields, palette: usedPalette(image, allowedPalette) } };
}
