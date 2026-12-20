import { createHash } from "node:crypto";
import { realpathSync, mkdirSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseDigitalSourceType, type DigitalSourceType } from "../../src/metadata.ts";
import { PROFILE_PATH } from "../../src/init.ts";
import { parseCard } from "../../src/library/card.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import { cli } from "../../src/testing/cli.ts";
import { git, gitTarget } from "./git.ts";
import { libraryProfile } from "./library.ts";
import { syntheticSheet } from "./sheet.ts";

/** The library profile the storage targets use: media and manifests under assets/ and manifests/. */
export function storageProfile() {
  const profile = libraryProfile();
  profile.layout.media = "assets/{{spec.assetId}}-{{spec.animationFamily}}.{{output.extension}}";
  profile.layout.manifest = "manifests/{{spec.assetId}}-{{spec.animationFamily}}.json";
  return profile;
}

/** IPTC's digitalCapture source type, resolved from its code rather than written as a URI. */
const DIGITAL_CAPTURE: DigitalSourceType = parseDigitalSourceType("digitalCapture") ?? "undeclared";

/** Imports the synthetic sheet as `assetId` into `root`; the function returned hands off its idle family. */
export async function importAsset(
  root: string,
  assetId: string,
  redistribution: "yes" | "no",
  digitalSourceType: DigitalSourceType = DIGITAL_CAPTURE,
) {
  const { importDir, grouping } = await importSheet({
    sheet: syntheticSheet().png,
    sheetPath: "synthetic.png",
    tool: "synthetic-editor",
    assetId,
    importsDir: join(root, "imports"),
    profile: storageProfile(),
    origin: {
      kind: "third-party",
      evidence: "Synthetic download page.",
      source: "https://example.test/art/fern",
      terms: {
        commercial: "yes",
        modification: "yes",
        redistribution,
        reference: "yes",
        wording: "Synthetic supplier wording.",
      },
    },
    digitalSourceType,
  });
  return () =>
    writeFamilies({
      importDir,
      targetDir: root,
      grouping: {
        ...grouping,
        status: "confirmed",
        families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "synthetic idle" }],
        unassigned: [],
      },
    });
}

/** A Git target with a synthetic third-party sheet imported under terms giving `redistribution`. */
export async function target(
  redistribution: "yes" | "no",
  remote?: string,
  digitalSourceType?: DigitalSourceType,
) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-storage-")));
  gitTarget(root);
  if (remote !== undefined) git(root, ["remote", "add", "origin", remote]);
  const profile = storageProfile();
  mkdirSync(join(root, ".assetgrove"), { recursive: true });
  await writeFile(join(root, PROFILE_PATH), JSON.stringify(profile));
  const handOff = await importAsset(root, "fern", redistribution, digitalSourceType);
  const card = async () => {
    const path = join(root, "assets", "fern-idle.md");
    return parseCard(await readFile(path, "utf8"), path).data;
  };
  const run = async (args: string[]) => {
    const r = await cli([...args, "--target", root, "--json"]);
    return JSON.parse(r.stdout) as Record<string, unknown> & { error?: { code: string } };
  };
  return { root, profile, handOff, card, run };
}

export const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Settings for a `file` store in a fresh folder beside the target, named `media`. */
export function fileStore(root: string, extra: { access?: "read" } = {}) {
  const dir = `${root}-media-store`;
  const media = { uri: pathToFileURL(dir).href, auth: { kind: "local" as const }, ...extra };
  return { dir, storage: { store: { use: "media" }, stores: { media } } };
}
