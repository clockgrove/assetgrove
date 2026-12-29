import { z } from "zod";
import { resolve } from "node:path";
import { decodeAudio, frameCount } from "../audio/engine.ts";
import { mixGroup, voiceGroupSchema } from "../audio/group.ts";
import { audioSettings } from "../audio/profile.ts";
import { InputError } from "../errors.ts";
import { sameFilePath } from "../handoff.ts";
import { readBytes } from "../inputs.ts";
import { loadAsset, locateAsset, selectVersion } from "../library/actions.ts";
import { findProvenance } from "../paths.ts";
import { canonicalJson } from "../library/canonical.ts";
import { libraryPath } from "../library/paths.ts";
import { requireLicensable } from "../license.ts";
import { localAssetMark, localMarkOf } from "../local-use.ts";
import {
  DIGITAL_SOURCE_TYPES,
  combineDigitalSourceTypes,
  readDigitalSourceType,
  requireDeclared,
} from "../metadata.ts";
import { originOf, type OriginRecord } from "../origin.ts";
import { checkProvenance } from "../provenance-binding.ts";
import { sha256 } from "../request.ts";
import type { TargetProfile } from "../types.ts";

// A picked whole group is itself SFX. Keep the restriction on subsequent
// generations without relabelling the master or reopening its ancestors.
export function speechAncestry(parameters: Record<string, unknown>) {
  const takes = parameters["takes"];
  return Array.isArray(takes) &&
    takes.some((take) => take?.kind === "speech" || take?.containsSpeech === true)
    ? { containsSpeech: true }
    : {};
}

async function pickedTake(path: string, bytes: Uint8Array, profile: TargetProfile) {
  const asset = await loadAsset(locateAsset(path));
  const { assetId, card, record } = asset;
  const kind = card.data["kind"];
  const version = selectVersion(record);
  const digest = sha256(bytes);
  const lock = card.data["lock"] as { sha256?: string } | undefined;
  if (
    !sameFilePath(asset.mediaPath, path) ||
    (kind !== "sfx" && kind !== "speech") ||
    localAssetMark(assetId) ||
    lock?.sha256 !== digest ||
    version.sha256 !== digest
  )
    throw new InputError(`Expected the current picked speech or SFX master for ${assetId}`);
  const sources = card.data["sources"] as { id: string; resource: string }[] | undefined;
  const named = sources?.find((s) => s.id === "provenance")?.resource;
  if (!named) throw new InputError(`Missing library provenance for ${assetId}`);
  const file = libraryPath(asset.config.root, asset.dir, named, asset.cardPath);
  const raw = await readBytes(file, "take provenance");
  let value;
  try {
    value = findProvenance(JSON.parse(Buffer.from(raw).toString("utf8")));
  } catch {
    throw new InputError(`Unreadable provenance for ${assetId}`);
  }
  if (!value || (version.provenanceSha256 && sha256(raw) !== version.provenanceSha256))
    throw new InputError(`Invalid provenance for ${assetId}`);
  const provenance = await checkProvenance({
    media: { path, bytes, mediaType: "audio/wav" },
    provenance: { path: file, bytes: raw, value },
  });
  requireLicensable(profile, provenance);
  const digitalSourceType = readDigitalSourceType(bytes, "audio/wav");
  requireDeclared(digitalSourceType);
  if (
    !digitalSourceType ||
    digitalSourceType !== provenance.digitalSourceType ||
    provenance.license !== card.data["license"]
  )
    throw new InputError(`Inconsistent source mark or licence for ${assetId}`);
  const item = decodeAudio(bytes, assetId);
  if (frameCount(item) > 30 * item.sampleRate)
    throw new InputError("A group take can be at most 30 seconds");
  return {
    item,
    provenance,
    local: localMarkOf(path) !== undefined,
    info: {
      assetId,
      sha256: digest,
      kind,
      ...speechAncestry(provenance.parameters),
      digitalSourceType,
      license: provenance.license,
      origin: originOf(provenance),
      outputGrant: provenance.outputGrant,
    },
  };
}

export async function prepareGroup(
  spec: unknown,
  path: string,
  bytes: Uint8Array,
  dir: string,
  profile: TargetProfile,
) {
  const parsed = z
    .object({
      voiceGroup: voiceGroupSchema,
      seed: z.number().int().nonnegative().default(0),
      maxDurationS: z.number().positive().max(30),
    })
    .safeParse(spec);
  if (!parsed.success) throw new InputError(`Invalid voiceGroup: ${parsed.error.message}`);
  const { voiceGroup: group, seed, maxDurationS } = parsed.data;
  const settings = audioSettings(profile);
  if (settings.sampleRate > 192000)
    throw new InputError("Voice groups support sample rates up to 192 kHz");
  const picked = [await pickedTake(path, bytes, profile)];
  let samples = frameCount(picked[0]!.item) * picked[0]!.item.channels.length;
  for (const name of group.takes) {
    const full = resolve(dir, name);
    const take = await pickedTake(full, await readBytes(full, "group take"), profile);
    if (picked.some((t) => t.info.assetId === take.info.assetId))
      throw new InputError("List each picked take once");
    samples += frameCount(take.item) * take.item.channels.length;
    if (samples > 64_000_000) throw new InputError("Group takes exceed 64 million input samples");
    picked.push(take);
  }
  const takes = picked.map((t) => t.info);
  const records = picked.map((t) => t.provenance);
  const origins = records.flatMap((p) => (p.origin ? [p.origin] : []));
  const suppliers = origins.filter((o) => o.kind === "third-party");
  if (suppliers.some((o) => canonicalJson(o) !== canonicalJson(suppliers[0])))
    throw new InputError("Group takes must share third-party terms");
  const credits = [...new Set(origins.flatMap((o) => (o.attribution ? [o.attribution] : [])))];
  const origin: OriginRecord = {
    ...(suppliers[0] ?? {
      kind: "human-made",
      evidence: takes.map((t) => t.origin.evidence ?? t.assetId).join(", "),
    }),
    ...(credits.length && { attribution: credits.join("; ") }),
  };
  const { item, voices } = await mixGroup(
    group,
    picked.map((t) => ({ ...t.item, kind: t.info.kind, containsSpeech: t.info.containsSpeech })),
    settings.sampleRate,
    settings.channels.sfx === "stereo",
    seed,
    maxDurationS,
  );
  return {
    item,
    local: picked.some((t) => t.local),
    takes,
    voices,
    seed,
    events: group.events,
    origin:
      origins.length ||
      records.some((p) => p.sourceDeclaration?.value === DIGITAL_SOURCE_TYPES.human)
        ? origin
        : undefined,
    digitalSourceType: combineDigitalSourceTypes(takes.map((t) => t.digitalSourceType)),
    modelMadeOutsideAssetgrove: records.find((p) => p.modelMadeOutsideAssetgrove)
      ?.modelMadeOutsideAssetgrove,
    calls: records.flatMap((p) => p.calls),
    models: [...new Set(records.flatMap((p) => p.models))],
    providerTerms: [...new Set(records.flatMap((p) => p.providerTerms))],
    requestIds: records.flatMap((p) => p.requestIds),
  };
}
