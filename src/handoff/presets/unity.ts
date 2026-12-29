/**
 * The `unity` preset: a Unity project imports the hand-off with no import options set by
 * hand. For an image (a strip, a still or a tile sheet) it writes the `.meta` beside the media, a
 * TextureImporter that makes it a Sprite in Multiple mode with one sprite per frame or grid cell,
 * Pixels Per Unit from the profile, Point filtering and no compression for pixel art, and each
 * frame's pivot at its pin point (`output.anchor`). For a 3D model it writes nothing: glTFast
 * imports the `.glb` and Unity writes its `.meta`; the preset warns when the project lacks glTFast.
 *
 * IDs: a new `.meta`'s GUID derives from the media path and each sprite's `internalID` and
 * `spriteID` from its name, and an existing `.meta` keeps its own, so a replaced asset keeps its
 * references in scenes and animations. An existing `.meta` is merged: the keys the preset does not
 * own are kept. The preset records a hash of the settings it owns in `userData`; when one of them
 * differs from what it would write and the file no longer holds the hash Assetgrove recorded, the
 * developer changed it, and the hand-off is refused before anything is written (exit 6
 * `conflict:`), as the Godot presets refuse an edited resource.
 *
 * The YAML is written and read with `yaml`; the check parses it back with no Unity install.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { Document, isMap, isSeq, parseDocument, type YAMLMap, YAMLSeq } from "yaml";
import { z } from "zod";
import { frameLayoutOf } from "../../frames.ts";
import { InputError } from "../../errors.ts";
import { decodeImage } from "../../image/raster.ts";
import { frameName, stripGeometry } from "./atlas-json.ts";
import { HandoffCheckError } from "./check-error.ts";
import type { AssetPreset, PresetContext, PresetFile, TargetRead } from "./index.ts";

export const UNITY_PRESET = "unity";
/** Unity's default Pixels Per Unit. */
export const UNITY_DEFAULT_PPU = 100;
/** The package names glTFast is published under: the Unity one, then the original author's. */
export const GLTFAST_PACKAGES = ["com.unity.cloud.gltfast", "com.atteneder.gltfast"] as const;
/** The prefix of the hash the preset records in the importer's `userData`. */
const RECORD = "assetgrove:";
/** The kind of the profile block whose tile size serves a corner-16 sheet with no grid. */
const TERRAIN_KIND = "tiles:terrain";

export interface UnityOptions {
  /** The Unity project's directory (where `Assets` and `Packages` are), relative to the target. */
  project: string;
  /** Pixels Per Unit; the profile's `camera.pixelsPerUnit`, else Unity's 100, when unset. */
  pixelsPerUnit?: number | undefined;
}

/** One sprite of the sheet: its rectangle in Unity's coordinates (origin bottom-left). */
export interface UnitySprite {
  name: string;
  rect: { x: number; y: number; width: number; height: number };
  /** Unity's `SpriteAlignment`: 0 centre, 9 custom. */
  alignment: 0 | 9;
  pivot: { x: number; y: number };
}

/** What the preset writes for one image: its media, size and sprites. */
export interface UnitySheet {
  media: string;
  width: number;
  height: number;
  sprites: UnitySprite[];
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const whole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const sha = (text: string) => createHash("sha256").update(text).digest();

/** The pivot of a `width` × `height` frame whose pin point is `anchor` (top-left origin, px). */
function pivotOf(anchor: unknown, width: number, height: number): UnitySprite["pivot"] {
  const { x, y } = record(anchor);
  const ax = typeof x === "number" && Number.isFinite(x) ? x : width / 2;
  const ay = typeof y === "number" && Number.isFinite(y) ? y : height;
  // Unity stores a pivot as a float32: write that value, so its re-serialised text reads back alike.
  return { x: Math.fround(ax / width), y: Math.fround(1 - ay / height) };
}

/** The tile sheet's grid: `output.grid`, or for a corner-16 sheet without one its tile size. */
export function gridOf(
  ctx: PresetContext,
  output: Record<string, unknown>,
  preset: string = UNITY_PRESET,
) {
  if (output["grid"] === undefined) {
    const size = posInt(output["tileSize"])
      ? output["tileSize"]
      : record(ctx.profile.kinds?.[TERRAIN_KIND])["tileSize"];
    if (output["layout"] !== "corner-16" || !posInt(size))
      throw new InputError(
        `preset "${preset}": the tile sheet declares no grid (output.fields.grid, or for corner-16 a tile size)`,
      );
    return { cellWidth: size, cellHeight: size, columns: 4, rows: 4, margin: 0, spacing: 0 };
  }
  const grid = record(output["grid"]);
  const { cellWidth, cellHeight, columns, rows, margin, spacing } = grid;
  if (!posInt(cellWidth) || !posInt(cellHeight) || !posInt(columns) || !posInt(rows))
    throw new InputError(
      `preset "${preset}": output.fields.grid needs positive integer cellWidth, cellHeight, columns and rows`,
    );
  if (!whole(margin ?? 0) || !whole(spacing ?? 0))
    throw new InputError(
      `preset "${preset}": output.fields.grid needs non-negative integer margin and spacing`,
    );
  return {
    cellWidth,
    cellHeight,
    columns,
    rows,
    margin: (margin as number | undefined) ?? 0,
    spacing: (spacing as number | undefined) ?? 0,
  };
}

/** The sheet's media path and size and its sprites, from the hand-off. */
export async function unitySheet(ctx: PresetContext, read: TargetRead): Promise<UnitySheet> {
  const spec = record(ctx.context["spec"]);
  const output = record(ctx.context["output"]);
  const assetId = spec["assetId"];
  const path = output["path"];
  if (typeof assetId !== "string" || typeof path !== "string")
    throw new InputError(`preset "${UNITY_PRESET}": the hand-off names no asset id or media path`);
  const media = path.replaceAll("\\", "/");
  const bytes = ctx.mediaBytes ?? (await read(media, "media"));
  if (bytes === undefined)
    throw new InputError(`preset "${UNITY_PRESET}": ${media} cannot be read`);
  const { width, height } = decodeImage(bytes);
  const sprites: UnitySprite[] = [];
  if (typeof output["layout"] === "string" && output["layout"] !== "") {
    const g = gridOf(ctx, output);
    if (
      g.margin * 2 + g.columns * g.cellWidth + (g.columns - 1) * g.spacing > width ||
      g.margin * 2 + g.rows * g.cellHeight + (g.rows - 1) * g.spacing > height
    )
      throw new InputError(
        `preset "${UNITY_PRESET}": the tile sheet's grid does not fit its ${width}x${height} image`,
      );
    for (let row = 0; row < g.rows; row++)
      for (let column = 0; column < g.columns; column++) {
        const top = g.margin + row * (g.cellHeight + g.spacing);
        sprites.push({
          name: `${assetId}_r${row}c${column}`,
          rect: {
            x: g.margin + column * (g.cellWidth + g.spacing),
            y: height - top - g.cellHeight,
            width: g.cellWidth,
            height: g.cellHeight,
          },
          alignment: 0,
          pivot: { x: 0.5, y: 0.5 },
        });
      }
  } else if (ctx.frames === "strip") {
    const s = stripGeometry(ctx, UNITY_PRESET);
    const pivot = pivotOf(output["anchor"], s.width, s.height);
    for (let i = 0; i < s.count; i++)
      sprites.push({
        name: frameName(assetId, i),
        rect: { x: i * s.width, y: height - s.height, width: s.width, height: s.height },
        alignment: 9,
        pivot,
      });
  } else {
    sprites.push({
      name: assetId,
      rect: { x: 0, y: 0, width, height },
      alignment: 9,
      pivot: pivotOf(output["anchor"], width, height),
    });
  }
  return { media, width, height, sprites };
}

/** A new `.meta`'s GUID: 32 hex digits from the media path, so a lost `.meta` comes back alike. */
export const unityGuid = (media: string) =>
  sha(`assetgrove:${media}`).subarray(0, 16).toString("hex");
/** A sprite's `internalID` by its name: a positive integer below 2^48. */
export const spriteInternalId = (name: string) => sha(`sprite:${name}`).readUIntBE(0, 6) || 1;
/** A sprite's `spriteID` by its name: 32 hex digits. */
export const spriteGuid = (name: string) => sha(`spriteID:${name}`).subarray(0, 16).toString("hex");

/** The settings the preset owns, as they read in a `.meta`'s `TextureImporter`. */
interface Owned {
  textureType: number;
  spriteMode: number;
  spritePixelsToUnits: number;
  filterMode: number;
  enableMipMap: number;
  nPOTScale: number;
  alphaIsTransparency: number;
  textureCompression: number;
  sprites: UnitySprite[];
}

const DEFAULT_PLATFORM = "DefaultTexturePlatform";

/** What the preset writes for the sheet under the profile and options. */
export function ownedSettings(ctx: PresetContext, options: UnityOptions, sheet: UnitySheet): Owned {
  const pixelArt = ctx.profile.style?.edges === "crisp";
  return {
    textureType: 8,
    spriteMode: 2,
    spritePixelsToUnits: Math.fround(
      options.pixelsPerUnit ?? ctx.profile.camera?.pixelsPerUnit ?? UNITY_DEFAULT_PPU,
    ),
    filterMode: pixelArt ? 0 : 1,
    enableMipMap: 0,
    nPOTScale: 0,
    alphaIsTransparency: 1,
    textureCompression: pixelArt ? 0 : 1,
    sprites: sheet.sprites,
  };
}

/** A number as YAML read it: a safe bigint becomes a number; a wider one (a 64-bit ID) stays. */
const num = (v: unknown): unknown => {
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  if (typeof v === "bigint" && Number.isSafeInteger(Number(v))) return Number(v);
  return v;
};
/** JSON of what a `.meta` read, a 64-bit integer as its digits. */
const json = (v: unknown) =>
  JSON.stringify(v, (_, x: unknown) => (typeof x === "bigint" ? x.toString() : x));
/** A float Unity stores as a float32, at that precision. */
const f32 = (v: unknown): unknown => {
  const n = num(v);
  return typeof n === "number" ? Math.fround(n) : n;
};
/** A sprite's `internalID`: a non-zero integer, a bigint when beyond 2^53. */
const isInternalId = (v: unknown): v is number | bigint =>
  (typeof v === "number" && Number.isSafeInteger(v) && v !== 0) ||
  (typeof v === "bigint" && v !== 0n);

/** The owned settings as a `.meta`'s `TextureImporter` holds them; a missing one reads undefined. */
function readOwned(importer: Record<string, unknown>): Record<keyof Owned, unknown> {
  const platforms = Array.isArray(importer["platformSettings"])
    ? (importer["platformSettings"] as unknown[]).map(record)
    : [];
  const sprites = record(importer["spriteSheet"])["sprites"];
  return {
    textureType: num(importer["textureType"]),
    spriteMode: num(importer["spriteMode"]),
    spritePixelsToUnits: f32(importer["spritePixelsToUnits"]),
    filterMode: num(record(importer["textureSettings"])["filterMode"]),
    enableMipMap: num(record(importer["mipmaps"])["enableMipMap"]),
    nPOTScale: num(importer["nPOTScale"]),
    alphaIsTransparency: num(importer["alphaIsTransparency"]),
    textureCompression: num(
      platforms.find((p) => p["buildTarget"] === DEFAULT_PLATFORM)?.["textureCompression"],
    ),
    sprites: Array.isArray(sprites)
      ? sprites.map((s) => {
          const r = record(record(s)["rect"]);
          const p = record(record(s)["pivot"]);
          return {
            name: record(s)["name"],
            rect: {
              x: num(r["x"]),
              y: num(r["y"]),
              width: num(r["width"]),
              height: num(r["height"]),
            },
            alignment: num(record(s)["alignment"]),
            pivot: { x: f32(p["x"]), y: f32(p["y"]) },
          };
        })
      : undefined,
  };
}

/** The hash the preset records of its owned settings. */
const ownedHash = (owned: Record<keyof Owned, unknown>) =>
  `${RECORD}${sha(json(owned)).toString("hex")}`;

interface SpriteIds {
  internalID: number | bigint;
  spriteID: string;
}

/** Unity's YAML of one sprite of the sheet. */
function spriteEntry(s: UnitySprite, ids: SpriteIds) {
  return {
    serializedVersion: 2,
    name: s.name,
    rect: { serializedVersion: 2, ...s.rect },
    alignment: s.alignment,
    pivot: s.pivot,
    border: { x: 0, y: 0, z: 0, w: 0 },
    customData: "",
    outline: [],
    physicsShape: [],
    tessellationDetail: 0,
    bones: [],
    spriteID: ids.spriteID,
    internalID: ids.internalID,
    vertices: [],
    indices: "",
    edges: [],
    weights: [],
  };
}

/** A new `.meta`: Unity fills every key it leaves out with its default when it imports. */
function freshMeta(guid: string): Record<string, unknown> {
  return {
    fileFormatVersion: 2,
    guid,
    TextureImporter: {
      internalIDToNameTable: [],
      externalObjects: {},
      serializedVersion: 13,
      mipmaps: { mipMapMode: 0, enableMipMap: 0, sRGBTexture: 1, linearTexture: 0 },
      textureFormat: 1,
      maxTextureSize: 2048,
      textureSettings: {
        serializedVersion: 2,
        filterMode: 0,
        aniso: 1,
        mipBias: 0,
        wrapU: 1,
        wrapV: 1,
        wrapW: 1,
      },
      nPOTScale: 0,
      lightmap: 0,
      compressionQuality: 50,
      spriteMode: 2,
      spriteExtrude: 1,
      spriteMeshType: 1,
      alignment: 0,
      spritePivot: { x: 0.5, y: 0.5 },
      spritePixelsToUnits: UNITY_DEFAULT_PPU,
      spriteBorder: { x: 0, y: 0, z: 0, w: 0 },
      spriteGenerateFallbackPhysicsShape: 1,
      alphaUsage: 1,
      alphaIsTransparency: 1,
      textureType: 8,
      textureShape: 1,
      platformSettings: [
        {
          serializedVersion: 3,
          buildTarget: DEFAULT_PLATFORM,
          maxTextureSize: 2048,
          resizeAlgorithm: 0,
          textureFormat: -1,
          textureCompression: 0,
          compressionQuality: 50,
          crunchedCompression: 0,
          allowsAlphaSplitting: 0,
          overridden: 0,
        },
      ],
      spriteSheet: {
        serializedVersion: 2,
        sprites: [],
        outline: [],
        physicsShape: [],
        bones: [],
        spriteID: "",
        internalID: 0,
        vertices: [],
        indices: "",
        edges: [],
        weights: [],
        secondaryTextures: [],
        nameFileIdTable: {},
      },
      userData: "",
      assetBundleName: "",
      assetBundleVariant: "",
    },
  };
}

const metaPath = (media: string) => `${media}.meta`;
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * Parses a `.meta`; a file that is not YAML of one mapping is undefined. Integers are bigints, so
 * Unity's signed 64-bit IDs round-trip exactly.
 */
function parseMeta(text: string): Document | undefined {
  const doc = parseDocument(text, { uniqueKeys: false, intAsBigInt: true });
  return doc.errors.length === 0 && isMap(doc.contents) ? doc : undefined;
}

/** The `.meta` the preset writes: the existing one merged, or a new one; a conflict is refused. */
export function unityMeta(
  owned: Owned,
  media: string,
  existing: string | undefined,
): { text: string; conflicts: string[] } {
  const doc =
    existing === undefined ? new Document(freshMeta(unityGuid(media))) : parseMeta(existing);
  if (doc === undefined)
    return { text: "", conflicts: [`${metaPath(media)} is not a Unity .meta YAML mapping`] };
  const importer = doc.get("TextureImporter");
  if (!isMap(importer))
    return { text: "", conflicts: [`${metaPath(media)} is not a TextureImporter's .meta`] };
  const before = readOwned(importer.toJS(doc) as Record<string, unknown>);
  const conflicts: string[] = [];
  // `userData` is the developer's own field for their editor tools: the preset writes its record
  // there only when it is empty or holds an earlier record, and refuses rather than replace it.
  const userData = importer.get("userData");
  if (
    existing !== undefined &&
    userData !== null &&
    userData !== undefined &&
    userData !== "" &&
    !(typeof userData === "string" && userData.startsWith(RECORD))
  )
    conflicts.push(
      `${metaPath(media)}: userData holds the developer's own data, which the preset's record would replace`,
    );
  if (existing !== undefined && userData !== ownedHash(before)) {
    const want: Record<string, unknown> = { ...owned };
    for (const key of Object.keys(before) as (keyof Owned)[]) {
      if (key === "sprites") {
        if (json(before.sprites ?? []) !== json(owned.sprites))
          conflicts.push(
            `${metaPath(media)}: its sprite sheet (spriteSheet.sprites) was changed since Assetgrove wrote it`,
          );
      } else if (before[key] !== want[key])
        conflicts.push(
          `${metaPath(media)}: ${key} is ${json(before[key])}, changed since Assetgrove wrote it (it writes ${json(want[key])})`,
        );
    }
  }
  if (conflicts.length > 0) return { text: "", conflicts };

  const guid = doc.get("guid");
  if (typeof guid !== "string" || !/^[0-9a-f]{32}$/.test(guid)) doc.set("guid", unityGuid(media));
  // Keep each sprite's IDs by name, from its entry or the name table.
  const sheet = importer.get("spriteSheet");
  const oldSprites = isMap(sheet) ? sheet.get("sprites") : undefined;
  const table = record(
    isMap(sheet) ? (sheet.toJS(doc) as Record<string, unknown>)["nameFileIdTable"] : undefined,
  );
  const kept = new Map<string, { internalID?: unknown; spriteID?: unknown }>();
  // Each existing sprite entry by name: the preset sets only the keys it owns in it, so the
  // developer's border, outline, physics shape and other Sprite Editor data stay.
  const keptNodes = new Map<string, YAMLMap>();
  if (isSeq(oldSprites))
    for (const node of oldSprites.items) {
      if (!isMap(node)) continue;
      const e = record(node.toJS(doc));
      if (typeof e["name"] !== "string") continue;
      kept.set(e["name"], e);
      keptNodes.set(e["name"], node);
    }
  const ids = owned.sprites.map((s): SpriteIds => {
    const old = kept.get(s.name);
    const internal = num(old?.internalID ?? table[s.name]);
    return {
      internalID: isInternalId(internal) ? internal : spriteInternalId(s.name),
      spriteID:
        typeof old?.spriteID === "string" && /^[0-9a-f]{32}$/.test(old.spriteID)
          ? old.spriteID
          : spriteGuid(s.name),
    };
  });

  const set = (path: (string | number)[], value: unknown) =>
    importer.setIn(path, doc.createNode(value, { aliasDuplicateObjects: false }));
  set(["textureType"], owned.textureType);
  set(["spriteMode"], owned.spriteMode);
  set(["spritePixelsToUnits"], owned.spritePixelsToUnits);
  set(["textureSettings", "filterMode"], owned.filterMode);
  set(["mipmaps", "enableMipMap"], owned.enableMipMap);
  set(["nPOTScale"], owned.nPOTScale);
  set(["alphaIsTransparency"], owned.alphaIsTransparency);
  const platforms = importer.get("platformSettings");
  const index = isSeq(platforms)
    ? (platforms.toJS(doc) as unknown[]).findIndex(
        (p) => record(p)["buildTarget"] === DEFAULT_PLATFORM,
      )
    : -1;
  if (index === -1)
    set(
      ["platformSettings"],
      [
        ...(isSeq(platforms) ? (platforms.toJS(doc) as unknown[]) : []),
        {
          serializedVersion: 3,
          buildTarget: DEFAULT_PLATFORM,
          textureFormat: -1,
          textureCompression: owned.textureCompression,
        },
      ],
    );
  else set(["platformSettings", index, "textureCompression"], owned.textureCompression);
  const entries = owned.sprites.map((s, i) => {
    const fresh = spriteEntry(s, ids[i]!);
    const node = keptNodes.get(s.name);
    if (node === undefined) return doc.createNode(fresh);
    for (const key of ["name", "rect", "alignment", "pivot", "spriteID", "internalID"] as const)
      node.set(key, doc.createNode(fresh[key]));
    return node;
  });
  const seq = new YAMLSeq();
  seq.items = entries;
  importer.setIn(["spriteSheet", "sprites"], seq);
  set(
    ["spriteSheet", "nameFileIdTable"],
    Object.fromEntries(owned.sprites.map((s, i) => [s.name, ids[i]!.internalID])),
  );
  set(["userData"], ownedHash(readOwned(importer.toJS(doc) as Record<string, unknown>)));
  return { text: doc.toString({ indentSeq: false, lineWidth: 0 }), conflicts: [] };
}

/** What a written `.meta` gets wrong: the key at fault, and the problem the check reports. */
export interface MetaProblem {
  key:
    | "yaml"
    | "fileFormatVersion"
    | "guid"
    | keyof Owned
    | "userData"
    | "internalID"
    | "spriteID"
    | "nameFileIdTable";
  problem: string;
}

/** Problems of a written `.meta` against the sheet and settings it should hold. */
export function metaProblems(file: string, text: string, owned: Owned): MetaProblem[] {
  const doc = parseMeta(text);
  if (doc === undefined) return [{ key: "yaml", problem: `${file} is not YAML of one mapping` }];
  const meta = doc.toJS() as Record<string, unknown>;
  const problems: MetaProblem[] = [];
  const add = (key: MetaProblem["key"], problem: string) => problems.push({ key, problem });
  if (num(meta["fileFormatVersion"]) !== 2)
    add("fileFormatVersion", `${file} has no fileFormatVersion 2`);
  const guid = meta["guid"];
  if (typeof guid !== "string" || !/^[0-9a-f]{32}$/.test(guid) || /^0+$/.test(guid))
    add("guid", `${file} has no GUID of 32 lowercase hex digits`);
  const importer = record(meta["TextureImporter"]);
  const got = readOwned(importer);
  for (const key of Object.keys(owned) as (keyof Owned)[])
    if (key !== "sprites" && got[key] !== owned[key])
      add(key, `${file} has ${key} ${json(got[key])}, not ${owned[key]}`);
  if (importer["userData"] !== ownedHash(got))
    add("userData", `${file} does not record its settings' hash in userData`);
  if (json(got.sprites) !== json(owned.sprites))
    add(
      "sprites",
      `${file}'s sprites are not the sheet's ${owned.sprites.length}, by name, rect and pivot`,
    );
  const sheet = record(importer["spriteSheet"]);
  const sprites = Array.isArray(sheet["sprites"])
    ? (sheet["sprites"] as unknown[]).map(record)
    : [];
  const table = record(sheet["nameFileIdTable"]);
  const internal = new Set<unknown>();
  const spriteIds = new Set<unknown>();
  for (const s of sprites) {
    const name = String(s["name"]);
    const id = num(s["internalID"]);
    if (!isInternalId(id) || internal.has(id))
      add("internalID", `${file}: sprite ${name} has no unique non-zero internalID`);
    internal.add(id);
    const spriteId = s["spriteID"];
    if (typeof spriteId !== "string" || !/^[0-9a-f]{32}$/.test(spriteId) || spriteIds.has(spriteId))
      add("spriteID", `${file}: sprite ${name} has no unique spriteID of 32 hex digits`);
    spriteIds.add(spriteId);
    if (num(table[name]) !== id)
      add("nameFileIdTable", `${file}: nameFileIdTable does not map ${name} to its internalID`);
  }
  if (Object.keys(table).length !== sprites.length)
    add("nameFileIdTable", `${file}: nameFileIdTable names other sprites than spriteSheet.sprites`);
  return problems;
}

const inProject = (project: string, media: string) =>
  posix.relative(project === "" ? "." : project, media).split("/")[0] === "Assets";

async function write(
  ctx: PresetContext,
  options: UnityOptions,
  read: TargetRead,
): Promise<PresetFile[]> {
  // A model: glTFast imports it and Unity writes its .meta.
  if (isModel(ctx)) return [];
  const sheet = await unitySheet(ctx, read);
  const existing = await read(metaPath(sheet.media));
  const { text, conflicts } = unityMeta(
    ownedSettings(ctx, options, sheet),
    sheet.media,
    existing === undefined ? undefined : decode(existing),
  );
  if (conflicts.length > 0)
    throw new HandoffCheckError(
      conflicts.map((c) => ({
        preset: UNITY_PRESET,
        problem: `conflict: ${c}`,
        file: metaPath(sheet.media),
      })),
    );
  return [{ path: metaPath(sheet.media), content: text }];
}

const isModel = (ctx: PresetContext) => {
  const output = record(ctx.context["output"]);
  return output["extension"] === "glb" || output["extension"] === "gltf";
};

async function check(
  ctx: PresetContext,
  options: UnityOptions,
  files: PresetFile[],
  read: TargetRead,
): Promise<string[]> {
  if (files.length === 0) return [];
  const sheet = await unitySheet(ctx, read);
  const file = metaPath(sheet.media);
  const bytes = await read(file);
  if (bytes === undefined) return [`${file} is missing`];
  return metaProblems(file, decode(bytes), ownedSettings(ctx, options, sheet)).map(
    (p) => p.problem,
  );
}

/** The glTFast and project-layout warnings. */
async function warnings(
  ctx: PresetContext,
  options: UnityOptions,
  read: TargetRead,
): Promise<string[]> {
  const media = String(record(ctx.context["output"])["path"] ?? "").replaceAll("\\", "/");
  const said: string[] = [];
  if (media !== "" && !inProject(options.project, media))
    said.push(
      `${media} is outside the Unity project's Assets folder (${posix.join(options.project, "Assets")}), so Unity does not import it`,
    );
  const frames = frameLayoutOf(ctx.context["output"]);
  if (frames?.durationsMs || frames?.direction)
    said.push("Unity .meta sprite slices cannot store frame durations or playback direction.");
  if (!isModel(ctx)) return said;
  const manifest = posix.join(options.project, "Packages/manifest.json");
  const bytes = await read(manifest);
  let deps: Record<string, unknown> = {};
  try {
    deps = record(record(bytes === undefined ? {} : JSON.parse(decode(bytes)))["dependencies"]);
  } catch {
    // An unreadable manifest lists no package.
  }
  if (!GLTFAST_PACKAGES.some((name) => name in deps))
    said.push(
      `${manifest} lists no glTFast (${GLTFAST_PACKAGES[0]}): add it with the Package Manager so Unity imports ${posix.extname(media) || "the model"} files`,
    );
  return said;
}

export const unityPreset: AssetPreset<UnityOptions> = {
  name: UNITY_PRESET,
  supports: (kind) => kind.media === "image" || kind.media === "model",
  optionsSchema: z.strictObject({
    project: z
      .string()
      .default("")
      .refine(
        (p) => !posix.isAbsolute(p) && !p.split("/").includes(".."),
        "must be inside the target",
      ),
    pixelsPerUnit: z.number().positive().optional(),
  }),
  write,
  check,
  warnings,
};
