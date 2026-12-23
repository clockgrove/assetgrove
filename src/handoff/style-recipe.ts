import { readFile, realpath, stat } from "node:fs/promises";
import { join, resolve, posix } from "node:path";
import { z } from "zod";
import { InputError } from "../errors.ts";
import { formatLine } from "../formats.ts";
import type { PreparedTargetWrite } from "../handoff.ts";
import { BIBLE_PATH } from "../init.ts";
import { parseCard } from "../library/card.ts";
import { scanLibrary } from "../library/write.ts";
import { localAssetMark, localMarkOf } from "../local-use.ts";
import { targetPaths } from "../machine-identity.ts";
import { relativeRecordPath } from "../paths.ts";
import { redact } from "../redact.ts";
import { sha256 } from "../request.ts";
import { readStorageField } from "../storage.ts";
import type { CallRecord } from "../types.ts";

const token = z.string().regex(/^[\w-][\w.:-]*$/);
const path = z.string().regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^/\\:]+(?:\/[^/\\:]+)*$/);
const reference = z.object({ path, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const settings = z.object({
  size: token.optional(),
  aspectRatio: token.optional(),
  imageSize: token.optional(),
  quality: token.optional(),
  background: token.optional(),
  outputFormat: token.optional(),
  thinkingLevel: token.optional(),
  seed: z.number().optional(),
  dimensions: z.object({ width: z.number(), height: z.number() }).optional(),
  tiling: z.object({ x: z.boolean(), y: z.boolean() }).optional(),
});
const callSchema = z.object({
  route: token,
  model: z.string().regex(/^[\w-][\w.:-]*(?:\/[\w-][\w.:-]*)*$/),
  settings,
  references: z.array(reference),
});
const recipe = z.object({
  format: z.literal(formatLine("style-recipe")),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  style: z
    .string()
    .min(1)
    .regex(/^[^/\\]+$/),
  files: z.array(
    z.object({
      name: z.string().regex(/^[^/\\:]+$/),
      path,
      state: z.enum(["pending", "approved", "changes-requested", "rejected"]),
      calls: z.array(callSchema),
    }),
  ),
});
export const styleRecipeSchema = z.toJSONSchema(recipe);

type Picture = z.infer<typeof reference>;

async function imageCall(
  call: CallRecord,
  target: string,
  visible: (picture: Picture) => Promise<boolean>,
) {
  const refs = call.parameters["references"] ?? call.styleReferences;
  const references = [];
  for (const value of Array.isArray(refs) ? refs : []) {
    const ref = reference.safeParse(targetPaths(value, target, target)).data;
    if (!ref || !call.referenceHashes.includes(ref.sha256)) continue;
    // Anchors are recorded relative to the bible, library references relative to the target.
    const anchor = { ...ref, path: posix.join(posix.dirname(BIBLE_PATH), ref.path) };
    if (await visible(ref)) references.push(ref);
    else if (await visible(anchor)) references.push(anchor);
  }
  const typed = z
    .object({ size: settings.shape.dimensions, tiling: settings.shape.tiling })
    .safeParse(call.parameters["callParameters"]);
  const requested = call.output?.requested;
  return {
    route: call.route,
    model: call.model,
    references,
    settings: {
      ...requested,
      size: requested?.size ?? call.parameters["size"],
      seed: call.seed,
      dimensions: typed.data?.size,
      tiling: typed.data?.tiling,
    },
  };
}

/** Under the hand-off lock, after the last card is written. Never copy an open-ended record. */
export async function styleSnapshot(
  members: PreparedTargetWrite[],
  targetPath: (rel: string) => string,
) {
  const first = members[0]!;
  const { name, style } = first.write.profile.styleRecipe!;
  const { cards, unreadable } = scanLibrary(first.library.config.root);
  if (unreadable.length)
    throw new InputError("cannot establish style recipe privacy with unreadable library records");
  const excluded = new Set<string>();
  const hashes = new Set<string>();
  const states = new Map<string, unknown>();
  for (const card of cards) {
    const file = join(card.dir, card.id + ".md");
    const { data } = parseCard(await readFile(file, "utf8"), file);
    const storage = readStorageField(data["storage"]);
    if (data["storage"] === undefined && !localAssetMark(card.id)) {
      states.set(card.id, data["state"]);
      continue;
    }
    if (card.resource) excluded.add(resolve(card.dir, card.resource).toLowerCase());
    if (card.sha256) hashes.add(card.sha256);
    for (const item of storage?.files ?? []) {
      excluded.add(resolve(card.dir, item.path).toLowerCase());
      hashes.add(item.sha256);
    }
  }
  const visible = async (ref: Picture) => {
    if (hashes.has(ref.sha256)) return false;
    try {
      const file = targetPath(ref.path);
      if (excluded.has((await realpath(file)).toLowerCase()) || localMarkOf(file)) return false;
      return (await stat(file)).isFile() && sha256(await readFile(file)) === ref.sha256;
    } catch {
      return false;
    }
  };
  const files = [];
  for (const p of members) {
    const id = p.library.assetId;
    if (p.storage || !states.has(id)) continue;
    const calls = [];
    for (const call of p.write.provenance.calls) {
      if (call.output || call.styleReferences || Array.isArray(call.parameters["references"]))
        calls.push(await imageCall(call, p.targetDir, visible));
    }
    files.push({
      name: id,
      path: relativeRecordPath(p.targetDir, p.mediaPath),
      state: states.get(id),
      calls,
    });
  }
  const result = recipe.safeParse({ format: formatLine("style-recipe"), name, style, files });
  if (!result.success) throw new InputError("invalid public style recipe fields");
  const text = JSON.stringify(result.data, null, 2) + "\n";
  if (
    redact(text) !== text ||
    redact(style) !== style ||
    /\b(?:api[-_ ]?key|token|password)\s*[:=]/i.test(style)
  )
    throw new InputError("credential in public style recipe fields");
  return text;
}
