import { InputError } from "./errors.ts";
import { crc32, inflateSync } from "node:zlib";
import { read as readKtx2, write as writeKtx2 } from "ktx-parse";
import type { TransformStep } from "./transform/types.ts";
import wavefile from "wavefile";
import { parseGlb } from "./model3d/glb.ts";
import { readVorbisComments, setVorbisComments, vorbisComment } from "./audio/vorbis-comments.ts";

const { WaveFile } = wavefile;

const vocabulary = "http://cv.iptc.org/newscodes/digitalsourcetype/";
const namespace = "http://iptc.org/std/Iptc4xmpExt/2008-02-29/";
export const DIGITAL_SOURCE_TYPES = {
  generated: `${vocabulary}trainedAlgorithmicMedia`,
  composite: `${vocabulary}compositeWithTrainedAlgorithmicMedia`,
  human: `${vocabulary}digitalCreation`,
  undeclared: "undeclared",
} as const;
// IPTC Digital Source Type vocabulary, including retained deprecated concepts.
const sourceCodes = [
  "digitalCapture",
  "computationalCapture",
  "negativeFilm",
  "positiveFilm",
  "print",
  "minorHumanEdits",
  "humanEdits",
  "compositeWithTrainedAlgorithmicMedia",
  "algorithmicallyEnhanced",
  "softwareImage",
  "digitalArt",
  "digitalCreation",
  "dataDrivenMedia",
  "trainedAlgorithmicMedia",
  "algorithmicMedia",
  "screenCapture",
  "virtualRecording",
  "composite",
  "compositeCapture",
  "compositeSynthetic",
] as const;
export type IptcDigitalSourceType = `${typeof vocabulary}${(typeof sourceCodes)[number]}`;
export type DigitalSourceType = IptcDigitalSourceType | "undeclared";
export interface SourceDeclaration {
  value: IptcDigitalSourceType;
  declaredBy: string;
}

export function parseDigitalSourceType(value: string): IptcDigitalSourceType | undefined {
  const code = sourceCodes.find((code) => value === code || value === `${vocabulary}${code}`);
  return code === undefined ? undefined : `${vocabulary}${code}`;
}
function sourceType(value: unknown): IptcDigitalSourceType | undefined {
  return typeof value === "string" ? parseDigitalSourceType(value) : undefined;
}
/** `declaredBy` names who declared it the way records name a person or process (`declarer()`). */
export function sourceDeclaration(value: DigitalSourceType, declaredBy: string): SourceDeclaration {
  const parsed = parseDigitalSourceType(value);
  if (!parsed) throw new InputError(`invalid --digital-source-type: ${value}`);
  return { value: parsed, declaredBy };
}
export function requireDeclared(value: DigitalSourceType | undefined): void {
  if (!value || value === "undeclared")
    throw new InputError(
      "refused: asset source type is undeclared; declare it with --digital-source-type <IPTC code> before publishing or exporting",
    );
}
export function combineDigitalSourceTypes(values: readonly DigitalSourceType[]): DigitalSourceType {
  if (values.includes(DIGITAL_SOURCE_TYPES.composite)) return DIGITAL_SOURCE_TYPES.composite;
  if (values.includes(DIGITAL_SOURCE_TYPES.generated))
    return values.some((value) => value !== DIGITAL_SOURCE_TYPES.generated)
      ? DIGITAL_SOURCE_TYPES.composite
      : DIGITAL_SOURCE_TYPES.generated;
  if (!values.length || values.includes("undeclared")) return "undeclared";
  return values[0]!;
}

/** A model contributes generated media even when the source carries no declaration. */
export function modelEditSourceType(source: DigitalSourceType | undefined): DigitalSourceType {
  return combineDigitalSourceTypes([
    source ?? DIGITAL_SOURCE_TYPES.undeclared,
    DIGITAL_SOURCE_TYPES.generated,
  ]);
}

export function metadataStep(value: DigitalSourceType, pixelHashes: string[]): TransformStep {
  return {
    op: "embed-digital-source-type",
    params: { digitalSourceType: value },
    engine: { name: "assetgrove-xmp", version: "1" },
    inputs: [...pixelHashes],
    outputs: [...pixelHashes],
  };
}

const escapeXml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
const unescapeXml = (text: string): string =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const iptcPrefixes = (xml: string): string[] =>
  [
    ...xml.matchAll(
      /xmlns:([\w.-]+)\s*=\s*["']http:\/\/iptc.org\/std\/Iptc4xmpExt\/2008-02-29\/["']/g,
    ),
  ].map((m) => m[1]!);
/** The IPTC AI-system property carries the model names; the prompt never goes in the mark. */
const modelProperty = "AISystemUsed";
export interface MarkOptions {
  /** Start a fresh source mark for untrusted provider output. */
  sourceOnly?: boolean;
  /** Model names for IPTC's AISystemUsed. Never a prompt. */
  models?: readonly string[];
  /**
   * The sha256 of the provenance record's calls (src/provenance-binding.ts), written in
   * Assetgrove's own XMP namespace. A mark written without it drops any it had: it described the
   * record of other bytes.
   */
  callsSha256?: string;
}

/** Assetgrove's XMP namespace, for the one property it writes: the record's calls sha256. */
const assetgroveNamespace = "https://assetgrove.dev/ns/xmp/1.0/";
const callsProperty = "callsSha256";
const gltfCallsKey = `assetgrove:${callsProperty}`;
const assetgrovePrefixes = (xml: string): string[] =>
  [
    ...xml.matchAll(
      new RegExp(`xmlns:([\\w.-]+)\\s*=\\s*["']${escapeRegExp(assetgroveNamespace)}["']`, "g"),
    ),
  ].map((m) => m[1]!);

/** The packet with any calls sha256 removed and, when given, the one given added last. */
function withCallsSha256(xml: string, callsSha256: string | undefined): string {
  let out = xml.replace(
    new RegExp(
      `<([\\w.-]+):Description [\\w.-]+:about="" xmlns:([\\w.-]+)="${escapeRegExp(assetgroveNamespace)}">` +
        `<\\2:${callsProperty}>[^<]*<\\/\\2:${callsProperty}><\\/\\1:Description>`,
      "g",
    ),
    "",
  );
  for (const prefix of assetgrovePrefixes(out)) {
    const escaped = escapeRegExp(prefix);
    out = out
      .replace(
        new RegExp(
          `<${escaped}:${callsProperty}\\b[^>]*(?:/>|>[\\s\\S]*?<\\/${escaped}:${callsProperty}\\s*>)`,
          "g",
        ),
        "",
      )
      .replace(new RegExp(`\\s${escaped}:${callsProperty}\\s*=\\s*(["'])[\\s\\S]*?\\1`, "g"), "");
  }
  if (callsSha256 === undefined) return out;
  const rdf = /<\/([\w.-]+):RDF\s*>/.exec(out);
  if (!rdf) throw new Error("cannot add the calls sha256 to XMP without an RDF container");
  const p = rdf[1]!;
  return out.replace(
    rdf[0],
    () =>
      `<${p}:Description ${p}:about="" xmlns:assetgrove="${assetgroveNamespace}">` +
      `<assetgrove:${callsProperty}>${escapeXml(callsSha256)}</assetgrove:${callsProperty}>` +
      `</${p}:Description>${rdf[0]}`,
  );
}

function readXmpCallsSha256(xml: string): string | undefined {
  for (const prefix of assetgrovePrefixes(xml)) {
    const escaped = escapeRegExp(prefix);
    const element = new RegExp(
      `<${escaped}:${callsProperty}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}:${callsProperty}\\s*>`,
    ).exec(xml);
    const attribute = new RegExp(`${escaped}:${callsProperty}\\s*=\\s*["']([^"']+)["']`).exec(xml);
    const text = element?.[1]?.trim() ?? attribute?.[1];
    if (text) return unescapeXml(text);
  }
  return undefined;
}
export function modelText(models: readonly string[] | undefined): string | undefined {
  const names = [...new Set((models ?? []).map((m) => m.trim()).filter(Boolean))];
  return names.length ? names.join("; ") : undefined;
}

/** Replaces an existing IPTC property in place; undefined when the packet has none. */
function replaceProperty(xml: string, name: string, text: string): string | undefined {
  for (const prefix of iptcPrefixes(xml)) {
    const escaped = escapeRegExp(prefix);
    const element = new RegExp(
      `<${escaped}:${name}\\b[^>]*(?:/>|>[\\s\\S]*?<\\/${escaped}:${name}\\s*>)`,
    );
    if (element.test(xml))
      return xml.replace(
        element,
        () => `<${prefix}:${name}>${escapeXml(text)}</${prefix}:${name}>`,
      );
    const attribute = new RegExp(`(${escaped}:${name}\\s*=\\s*)(["'])[\\s\\S]*?\\2`);
    if (attribute.test(xml))
      return xml.replace(attribute, (_m, head) => `${head}"${escapeXml(text)}"`);
  }
  return undefined;
}

function xmp(value: DigitalSourceType, previous?: string, options: MarkOptions = {}): string {
  if (options.sourceOnly) return iptcXmp(value);
  return withCallsSha256(iptcXmp(value, previous, options.models), options.callsSha256);
}

function iptcXmp(value: DigitalSourceType, previous?: string, models?: readonly string[]): string {
  const modelsText = modelText(models);
  const properties: [string, string][] = [["DigitalSourceType", value]];
  if (modelsText !== undefined) properties.push([modelProperty, modelsText]);
  const body = (prefix: string): string =>
    `<${prefix}:Description ${prefix}:about="" xmlns:Iptc4xmpExt="${namespace}">` +
    properties.map(([n, t]) => `<Iptc4xmpExt:${n}>${escapeXml(t)}</Iptc4xmpExt:${n}>`).join("") +
    `</${prefix}:Description>`;
  if (previous) {
    if (
      readXmp(previous) === value &&
      (modelsText === undefined || readXmpModels(previous) === modelsText)
    )
      return previous;
    // Keep other XMP properties, including those in the same RDF description.
    let clean = previous;
    const missing: [string, string][] = [];
    for (const [n, t] of properties) {
      const replaced = replaceProperty(clean, n, t);
      if (replaced === undefined) missing.push([n, t]);
      else clean = replaced;
    }
    if (!missing.length) return clean;
    properties.splice(0, properties.length, ...missing);
    const emptyRdf = /<([\w.-]+):RDF\b([^>]*?)\/>/.exec(clean);
    if (emptyRdf)
      return clean.replace(
        emptyRdf[0],
        () => `<${emptyRdf[1]}:RDF${emptyRdf[2]}>${body(emptyRdf[1]!)}</${emptyRdf[1]}:RDF>`,
      );
    const rdf = /<\/([\w.-]+):RDF\s*>/.exec(clean);
    if (rdf) return clean.replace(rdf[0], () => body(rdf[1]!) + rdf[0]);
    throw new Error("cannot preserve XMP without an RDF container");
  }
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${body("rdf")}</rdf:RDF></x:xmpmeta>`;
}

function readXmpModels(xml: string): string | undefined {
  for (const prefix of iptcPrefixes(xml)) {
    const escaped = escapeRegExp(prefix);
    const element = new RegExp(
      `<${escaped}:${modelProperty}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}:${modelProperty}\\s*>`,
    ).exec(xml);
    const attribute = new RegExp(`${escaped}:${modelProperty}\\s*=\\s*["']([^"']+)["']`).exec(xml);
    const text = element?.[1]?.trim() ?? attribute?.[1];
    if (text) return unescapeXml(text);
  }
  return undefined;
}

function readXmp(xml: string): DigitalSourceType | undefined {
  for (const prefix of iptcPrefixes(xml)) {
    const escaped = escapeRegExp(prefix);
    const element = new RegExp(
      `<${escaped}:DigitalSourceType\\b[^>]*>([\\s\\S]*?)<\\/${escaped}:DigitalSourceType\\s*>`,
    ).exec(xml);
    const resource = new RegExp(
      `<${escaped}:DigitalSourceType\\b[^>]*\\brdf:resource=["']([^"']+)["']`,
    ).exec(xml);
    const attribute = new RegExp(`${escaped}:DigitalSourceType\\s*=\\s*["']([^"']+)["']`).exec(xml);
    const value = sourceType(resource?.[1] ?? element?.[1]?.trim() ?? attribute?.[1]);
    if (value) return value;
  }
  return undefined;
}

export interface Chunk {
  type: string;
  data: Buffer;
}
export const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export function pngChunks(bytes: Uint8Array): Chunk[] {
  const b = Buffer.from(bytes);
  if (!b.subarray(0, 8).equals(pngSignature)) throw new Error("invalid PNG signature");
  const chunks: Chunk[] = [];
  for (let offset = 8; offset < b.length; ) {
    if (offset + 12 > b.length) throw new Error("truncated PNG chunk");
    const length = b.readUInt32BE(offset);
    if (offset + length + 12 > b.length) throw new Error("truncated PNG chunk");
    chunks.push({
      type: b.toString("ascii", offset + 4, offset + 8),
      data: b.subarray(offset + 8, offset + 8 + length),
    });
    // The image ends at IEND: bytes after it are no part of the PNG.
    if (chunks.at(-1)?.type === "IEND") break;
    offset += length + 12;
  }
  return chunks;
}
function pngXmp(chunk: Chunk): string | undefined {
  if (chunk.type !== "iTXt") return undefined;
  const keywordEnd = chunk.data.indexOf(0);
  if (chunk.data.toString("ascii", 0, keywordEnd) !== "XML:com.adobe.xmp") return undefined;
  const compressed = chunk.data[keywordEnd + 1];
  const languageEnd = chunk.data.indexOf(0, keywordEnd + 3);
  const translatedEnd = chunk.data.indexOf(0, languageEnd + 1);
  if (languageEnd < 0 || translatedEnd < 0) throw new Error("invalid PNG XMP iTXt");
  const data = chunk.data.subarray(translatedEnd + 1);
  return (compressed === 1 ? inflateSync(data) : data).toString("utf8");
}
const jpegXmpId = Buffer.from("http://ns.adobe.com/xap/1.0/\0");
interface JpegScan {
  /** Where a new APP1 goes: after SOI and any leading JFIF/APP0 segments. */
  insertAt: number;
  xmp?: { start: number; end: number; xml: string };
}
function scanJpeg(b: Buffer): JpegScan {
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error("invalid JPEG signature");
  let offset = 2;
  let insertAt = 2;
  let leading = true;
  let xmp: JpegScan["xmp"];
  while (offset < b.length) {
    const start = offset;
    if (b[offset++] !== 0xff) throw new Error("invalid JPEG marker");
    while (b[offset] === 0xff) offset++;
    const marker = b[offset++];
    if (marker === undefined) throw new Error("truncated JPEG marker");
    // XMP belongs to the header; entropy-coded scan data is not a segment stream.
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > b.length) throw new Error("truncated JPEG segment");
    const length = b.readUInt16BE(offset);
    if (length < 2 || offset + length > b.length) throw new Error("invalid JPEG segment length");
    const data = b.subarray(offset + 2, offset + length);
    if (marker === 0xe1 && data.subarray(0, jpegXmpId.length).equals(jpegXmpId)) {
      const found = {
        start,
        end: offset + length,
        xml: data.subarray(jpegXmpId.length).toString("utf8"),
      };
      // Prefer the first segment that carries a source type, else the first XMP segment.
      if (!xmp || (readXmp(xmp.xml) === undefined && readXmp(found.xml) !== undefined)) xmp = found;
    }
    if (leading && marker === 0xe0) insertAt = offset + length;
    else leading = false;
    offset += length;
  }
  return { insertAt, ...(xmp ? { xmp } : {}) };
}
function readJpegXmp(bytes: Uint8Array): string | undefined {
  return scanJpeg(Buffer.from(bytes)).xmp?.xml;
}
function embedJpeg(bytes: Uint8Array, value: DigitalSourceType, options: MarkOptions): Buffer {
  const b = Buffer.from(bytes);
  const scan = scanJpeg(b);
  const xml = Buffer.concat([jpegXmpId, Buffer.from(xmp(value, scan.xmp?.xml, options))]);
  if (xml.length + 2 > 0xffff) throw new Error("XMP packet too large for one JPEG segment");
  const segment = Buffer.alloc(4 + xml.length);
  segment.set([0xff, 0xe1]);
  segment.writeUInt16BE(xml.length + 2, 2);
  xml.copy(segment, 4);
  if (scan.xmp)
    return Buffer.concat([b.subarray(0, scan.xmp.start), segment, b.subarray(scan.xmp.end)]);
  return Buffer.concat([b.subarray(0, scan.insertAt), segment, b.subarray(scan.insertAt)]);
}
export function encodePngChunk(chunk: Chunk): Buffer {
  const b = Buffer.alloc(chunk.data.length + 12);
  b.writeUInt32BE(chunk.data.length);
  b.write(chunk.type, 4, 4, "ascii");
  chunk.data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, b.length - 4)), b.length - 4);
  return b;
}
export function webpChunks(bytes: Uint8Array): Chunk[] {
  const b = Buffer.from(bytes);
  if (
    b.toString("ascii", 0, 4) !== "RIFF" ||
    b.toString("ascii", 8, 12) !== "WEBP" ||
    b.readUInt32LE(4) + 8 > b.length
  )
    throw new Error("invalid WebP container");
  // The image ends where its RIFF header says: bytes after that are no part of the WebP.
  const end = b.readUInt32LE(4) + 8;
  const chunks: Chunk[] = [];
  for (let offset = 12; offset < end; ) {
    if (offset + 8 > end) throw new Error("truncated WebP chunk");
    const length = b.readUInt32LE(offset + 4);
    if (offset + 8 + length + (length & 1) > end) throw new Error("truncated WebP chunk");
    chunks.push({
      type: b.toString("ascii", offset, offset + 4),
      data: b.subarray(offset + 8, offset + 8 + length),
    });
    offset += 8 + length + (length & 1);
  }
  return chunks;
}
export function encodeWebpChunk(chunk: Chunk): Buffer {
  const b = Buffer.alloc(8 + chunk.data.length + (chunk.data.length & 1));
  b.write(chunk.type, 0, 4, "ascii");
  b.writeUInt32LE(chunk.data.length, 4);
  chunk.data.copy(b, 8);
  return b;
}
function webpHeader(chunks: Chunk[]): Chunk {
  const existing = chunks.find((c) => c.type === "VP8X");
  if (existing) {
    const data = Buffer.from(existing.data);
    data[0] = data[0]! | 4;
    return { type: "VP8X", data };
  }
  const lossless = chunks.find((c) => c.type === "VP8L");
  const lossy = chunks.find((c) => c.type === "VP8 ");
  let width: number, height: number, alpha: boolean;
  if (lossless) {
    const bits = lossless.data.readUInt32LE(1);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
    alpha = (bits & 0x10000000) !== 0;
  } else if (lossy) {
    width = lossy.data.readUInt16LE(6) & 0x3fff;
    height = lossy.data.readUInt16LE(8) & 0x3fff;
    alpha = chunks.some((c) => c.type === "ALPH");
  } else throw new Error("WebP has no image dimensions");
  const data = Buffer.alloc(10);
  data[0] = 4 | (alpha ? 16 : 0);
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  return { type: "VP8X", data };
}

type Gltf = {
  asset?: { extensions?: Record<string, unknown>; [key: string]: unknown };
  extensions?: Record<string, unknown>;
  extensionsUsed?: string[];
  [key: string]: unknown;
};
/** Adds a document-level packet while preserving other extensions and packet references. */
export function embedGltfDigitalSourceType(
  document: Gltf,
  value: DigitalSourceType,
  models?: readonly string[],
  callsSha256?: string,
): Gltf {
  return markGltf(structuredClone(document), value, models, callsSha256);
}

function markGltf(
  result: Gltf,
  value: DigitalSourceType,
  models?: readonly string[],
  callsSha256?: string,
): Gltf {
  if (value === "undeclared") return result;
  const extensions = (result.extensions ??= {});
  const old = extensions["KHR_xmp_json_ld"] as
    | { packets?: Record<string, unknown>[]; packet?: number }
    | undefined;
  const packets = old?.packets ?? [];
  const asset = (result.asset ??= { version: "2.0" });
  const assetExtensions = (asset.extensions ??= {});
  const reference = assetExtensions["KHR_xmp_json_ld"] as { packet?: number } | undefined;
  let index = reference?.packet ?? packets.length;
  const shared = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some(shared);
    const object = value as Record<string, unknown>;
    const binding = (object["extensions"] as Record<string, unknown> | undefined)?.[
      "KHR_xmp_json_ld"
    ] as { packet?: number } | undefined;
    return binding?.packet === index || Object.values(object).some(shared);
  };
  if (
    reference &&
    Object.entries(result).some(
      ([key, value]) => key !== "asset" && key !== "extensions" && shared(value),
    )
  ) {
    packets.push({ ...packets[index] });
    index = packets.length - 1;
  }
  const packet = packets[index] ?? {};
  packet["@id"] ??= "";
  packet["@context"] = { ...((packet["@context"] as object) ?? {}), Iptc4xmpExt: namespace };
  packet["Iptc4xmpExt:DigitalSourceType"] = value;
  const modelsText = modelText(models);
  if (modelsText !== undefined) packet["Iptc4xmpExt:AISystemUsed"] = modelsText;
  const context = packet["@context"] as Record<string, unknown>;
  delete packet[gltfCallsKey];
  delete context["assetgrove"];
  if (callsSha256 !== undefined) {
    context["assetgrove"] = assetgroveNamespace;
    packet[gltfCallsKey] = callsSha256;
  }
  packets[index] = packet;
  extensions["KHR_xmp_json_ld"] = { ...old, packets };
  assetExtensions["KHR_xmp_json_ld"] = { ...reference, packet: index };
  result.extensionsUsed = [...new Set([...(result.extensionsUsed ?? []), "KHR_xmp_json_ld"])];
  return result;
}

// Node exposes the original token even when parsing it as a Number loses precision.
// Only XMP packet references need numeric comparisons during marking.
function parseMarkableGltf(text: string): Gltf {
  const json = JSON as JSON & { rawJSON(source: string): unknown };
  return JSON.parse(text, (key, value: unknown, context?: { source?: string }) => {
    if (
      typeof value === "number" &&
      context?.source !== undefined &&
      !(key === "packet" && Number.isSafeInteger(value)) &&
      JSON.stringify(value) !== context.source
    )
      return json.rawJSON(context.source);
    return value;
  }) as Gltf;
}

function markGlb(bytes: Uint8Array, value: DigitalSourceType, options: MarkOptions): Uint8Array {
  parseGlb(bytes);
  // GLB 2.0 starts with a 12-byte header and an 8-byte JSON chunk header.
  // Keep all following chunks verbatim, including unrecognised application data.
  const header = Buffer.from(bytes.subarray(0, 20));
  const end = 20 + header.readUInt32LE(12);
  const document = parseMarkableGltf(Buffer.from(bytes.subarray(20, end)).toString("utf8"));
  const json = Buffer.from(
    JSON.stringify(markGltf(document, value, options.models, options.callsSha256)),
  );
  const padding = Buffer.alloc((4 - (json.length % 4)) % 4, 0x20);
  const tail = bytes.subarray(end);
  header.writeUInt32LE(20 + json.length + padding.length + tail.length, 8);
  header.writeUInt32LE(json.length + padding.length, 12);
  return Buffer.concat([header, json, padding, tail]);
}

export function embedDigitalSourceType(
  bytes: Uint8Array,
  mediaType: string,
  value: DigitalSourceType,
  options: MarkOptions = {},
): Uint8Array {
  if (value === "undeclared") return bytes;
  const models = options.models;
  if (mediaType === "model/gltf-binary") return markGlb(bytes, value, options);
  if (mediaType === "model/gltf+json")
    return Buffer.from(
      `${JSON.stringify(markGltf(parseMarkableGltf(Buffer.from(bytes).toString("utf8")), value, models, options.callsSha256))}\n`,
    );
  if (mediaType === "image/ktx2") {
    // The container's key-value data holds the XMP packet under `XMP`; ktx-parse is the only
    // maintained reader and writer (docs/decisions/media.md#which-reader-checks-each-format-and-why).
    const container = readKtx2(bytes);
    const previous = ktx2Xmp(container.keyValue[ktx2Key]);
    const packet = xmp(value, previous, options);
    if (previous === packet) return bytes;
    container.keyValue[ktx2Key] = packet;
    container.keyValue["KTXwriter"] ??= "assetgrove";
    return writeKtx2Container(container);
  }
  return markMedia(bytes, mediaType, value, options);
}

/** The generation library needs only the image and sound writers. */
export function markMedia(
  bytes: Uint8Array,
  mediaType: string,
  value: DigitalSourceType,
  options: MarkOptions = {},
): Uint8Array {
  if (value === "undeclared") return bytes;
  const models = options.models;
  if (mediaType === "image/png") {
    const chunks = pngChunks(bytes);
    const previous = chunks.map(pngXmp).find((s) => s !== undefined);
    const metadata: Chunk = {
      type: "iTXt",
      data: Buffer.concat([
        Buffer.from("XML:com.adobe.xmp\0\0\0\0\0"),
        Buffer.from(xmp(value, previous, options)),
      ]),
    };
    const filtered = chunks.filter((c) => pngXmp(c) === undefined);
    const end = filtered.findIndex((c) => c.type === "IEND");
    if (end < 0) throw new Error("PNG has no IEND");
    const imageData = filtered.findIndex((c) => c.type === "IDAT");
    filtered.splice(imageData < 0 ? end : imageData, 0, metadata);
    return Buffer.concat([pngSignature, ...filtered.map(encodePngChunk)]);
  }
  if (mediaType === "image/jpeg") return embedJpeg(bytes, value, options);
  if (mediaType === "image/webp") {
    const chunks = webpChunks(bytes);
    const previous = chunks.find((c) => c.type === "XMP ")?.data.toString("utf8");
    const payload = Buffer.concat([
      Buffer.from("WEBP"),
      ...[
        webpHeader(chunks),
        ...chunks.filter((c) => !["XMP ", "VP8X"].includes(c.type)),
        { type: "XMP ", data: Buffer.from(xmp(value, previous, options)) },
      ].map(encodeWebpChunk),
    ]);
    const header = Buffer.alloc(8);
    header.write("RIFF");
    header.writeUInt32LE(payload.length, 4);
    return Buffer.concat([header, payload]);
  }
  if (mediaType === "audio/wav") {
    // The XMP packet lives in the `_PMX` chunk (Adobe's XMP chunk for WAV).
    const wav = new WaveFile(bytes);
    const previous = wavXmp(wav);
    const packet = xmp(value, previous, options);
    if (previous === packet) return bytes;
    wav.set_PMX(packet);
    return keepC2paChunks(bytes, wav.toBuffer());
  }
  if (mediaType === "audio/mp4") {
    // The XMP packet lives in a top-level `uuid` box (XMP Specification Part 3, MP4). A packet
    // there before becomes a `free` box of the same size, and the new one goes at the end, so no
    // box moves and the chunk offsets into `mdat` still hold.
    const found = mp4Boxes(bytes).find((box) => isMp4Xmp(bytes, box));
    const previous = found === undefined ? undefined : mp4XmpText(bytes, found);
    const packet = xmp(value, previous, options);
    if (previous === packet) return bytes;
    const out = Buffer.from(bytes);
    if (found !== undefined) {
      out.write("free", found.start + 4, "latin1");
      if (options.sourceOnly) out.fill(0, found.data, found.end);
    }
    const data = Buffer.from(packet);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + mp4XmpUuid.length + data.length, 0);
    header.write("uuid", 4, "latin1");
    return new Uint8Array(Buffer.concat([out, header, mp4XmpUuid, data]));
  }
  if (mediaType === "audio/ogg") {
    // Vorbis comments. As in XMP, models named before stay when none are given, and a calls
    // sha256 is dropped when none is given.
    const modelsText = modelText(models);
    const marked = setVorbisComments(bytes, {
      [VORBIS_MARK_FIELDS.digitalSourceType]: value,
      ...(options.sourceOnly
        ? { [VORBIS_MARK_FIELDS.models]: undefined }
        : modelsText !== undefined && { [VORBIS_MARK_FIELDS.models]: modelsText }),
      [VORBIS_MARK_FIELDS.callsSha256]: options.callsSha256,
    });
    return Buffer.compare(Buffer.from(marked), Buffer.from(bytes)) === 0 ? bytes : marked;
  }
  return bytes;
}

/**
 * The Vorbis comment fields of an Ogg's AI mark (docs/disclosure.md, "The marks"): the IPTC digital
 * source type, IPTC's AI system used (the models) and Assetgrove's calls sha256, the properties
 * the XMP mark of the other formats carries.
 */
export const VORBIS_MARK_FIELDS = {
  digitalSourceType: "DIGITALSOURCETYPE",
  models: "AISYSTEMUSED",
  callsSha256: "ASSETGROVE_CALLSSHA256",
} as const;

/** An Ogg's mark as the glTF JSON-LD packet names its properties, so one reader serves both. */
function oggMark(bytes: Uint8Array): Record<string, unknown> | undefined {
  const comments = readVorbisComments(bytes);
  const entries = [
    ["Iptc4xmpExt:DigitalSourceType", VORBIS_MARK_FIELDS.digitalSourceType],
    [`Iptc4xmpExt:${modelProperty}`, VORBIS_MARK_FIELDS.models],
    [gltfCallsKey, VORBIS_MARK_FIELDS.callsSha256],
  ].flatMap(([key, field]) => {
    const value = vorbisComment(comments, field!);
    return value === undefined ? [] : [[key!, value] as const];
  });
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/** The UUID of XMP's box in an MP4 file, BE7ACFCB-97A9-42E8-9C71-999491E3AFAC. */
const mp4XmpUuid = Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex");

/** The top-level boxes of an MP4 file: where each starts, its payload and its end. */
function mp4Boxes(bytes: Uint8Array): { type: string; start: number; data: number; end: number }[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes = [];
  for (let at = 0; at + 8 <= b.length; ) {
    const size32 = b.readUInt32BE(at);
    const large = size32 === 1;
    if (large && at + 16 > b.length) throw new Error("MP4 box header runs past the end");
    const size = size32 === 0 ? b.length - at : large ? Number(b.readBigUInt64BE(at + 8)) : size32;
    const data = at + (large ? 16 : 8);
    if (size < data - at || at + size > b.length)
      throw new Error(`MP4 box at ${at} does not fit the file`);
    boxes.push({ type: b.toString("latin1", at + 4, at + 8), start: at, data, end: at + size });
    at += size;
  }
  if (boxes[0]?.type !== "ftyp") throw new Error("not an MP4 file: it does not start with ftyp");
  return boxes;
}

type Mp4Box = ReturnType<typeof mp4Boxes>[number];

/** Whether a top-level box is XMP's `uuid` box. */
function isMp4Xmp(bytes: Uint8Array, box: Mp4Box): boolean {
  if (box.type !== "uuid" || box.end - box.data < 16) return false;
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return b.subarray(box.data, box.data + 16).equals(mp4XmpUuid);
}

/** `text` without the NULs that pad its end. A regular expression can take minutes on a crafted file. */
function trimNuls(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0) end--;
  return text.slice(0, end);
}

function mp4XmpText(bytes: Uint8Array, box: Mp4Box): string | undefined {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = trimNuls(b.toString("utf8", box.data + 16, box.end));
  return text === "" ? undefined : text;
}

/** The XMP packet of an MP4 file's XMP `uuid` box, or undefined. */
function mp4Xmp(bytes: Uint8Array): string | undefined {
  const box = mp4Boxes(bytes).find((b) => isMp4Xmp(bytes, b));
  return box === undefined ? undefined : mp4XmpText(bytes, box);
}

function wavXmp(wav: InstanceType<typeof WaveFile>): string | undefined {
  const text = trimNuls(wav.get_PMX());
  return text === "" ? undefined : text;
}

/** The top-level chunks of a RIFF file, by id: where each starts and ends (padded to even). */
function riffChunks(bytes: Uint8Array): { id: string; start: number; end: number }[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  for (let at = 12; at + 8 <= b.length; ) {
    const end = Math.min(b.length, at + 8 + b.readUInt32LE(at + 4) + (b.readUInt32LE(at + 4) & 1));
    chunks.push({ id: b.toString("latin1", at, at + 4), start: at, end });
    at = end;
  }
  return chunks;
}

/** Whether a WAV carries a top-level `C2PA` chunk, which holds a C2PA manifest store. */
export function hasC2paChunk(bytes: Uint8Array): boolean {
  return riffChunks(bytes).some((c) => c.id === "C2PA");
}

/**
 * wavefile keeps only the chunks it knows and drops a vendor's `C2PA` chunk, so the input's are
 * appended again after its write and the RIFF size fixed (docs/decisions/audio.md#wav-is-read-and-written-by-wavefile-plus-a-short-scan-for-c2pa-chunks).
 */
function keepC2paChunks(input: Uint8Array, written: Uint8Array): Uint8Array {
  const kept = riffChunks(input)
    .filter((c) => c.id === "C2PA")
    .map((c) => input.subarray(c.start, c.end));
  if (kept.length === 0) return written;
  const out = Buffer.concat([written, ...kept]);
  out.writeUInt32LE(out.length - 8, 4);
  return new Uint8Array(out);
}

const ktx2Key = "XMP";
/**
 * Writes with ktx-parse, then sets each key-value entry's length from its bytes, so an entry of 256
 * bytes or more reads back whole whatever length the writer stored (docs/decisions/media.md#which-reader-checks-each-format-and-why).
 */
function writeKtx2Container(container: ReturnType<typeof readKtx2>): Uint8Array {
  const bytes = writeKtx2(container, { keepWriter: true });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = view.getUint32(56, true);
  const entries = Object.entries(container.keyValue).sort((a, b) => (a[0] > b[0] ? 1 : -1));
  for (const [key, value] of entries) {
    const data = typeof value === "string" ? Buffer.byteLength(value) + 1 : value.byteLength;
    const length = Buffer.byteLength(key) + 1 + data;
    view.setUint32(offset, length, true);
    offset += 4 + length + ((4 - (length % 4)) % 4);
  }
  return bytes;
}
function ktx2Xmp(value: string | Uint8Array | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = typeof value === "string" ? value : Buffer.from(value).toString("utf8");
  return trimNuls(text);
}
function gltfPacket(doc: Gltf): Record<string, unknown> | undefined {
  const ext = doc.extensions?.["KHR_xmp_json_ld"] as
    | { packets?: Record<string, unknown>[] }
    | undefined;
  const reference = doc.asset?.extensions?.["KHR_xmp_json_ld"] as { packet?: number } | undefined;
  return reference?.packet === undefined ? undefined : ext?.packets?.[reference.packet];
}
function gltfDocument(bytes: Uint8Array, mediaType: string): Gltf {
  return mediaType === "model/gltf-binary"
    ? (parseGlb(bytes).json as Gltf)
    : (JSON.parse(Buffer.from(bytes).toString("utf8")) as Gltf);
}

export function readRasterSourceType(
  bytes: Uint8Array,
  mediaType: string,
): DigitalSourceType | undefined {
  if (mediaType === "image/png") {
    for (const chunk of pngChunks(bytes)) {
      const xml = pngXmp(chunk);
      const value = xml === undefined ? undefined : readXmp(xml);
      if (value) return value;
    }
  } else if (mediaType === "image/jpeg") {
    const xml = readJpegXmp(bytes);
    return xml === undefined ? undefined : readXmp(xml);
  } else if (mediaType === "image/webp") {
    const xml = webpChunks(bytes)
      .find((c) => c.type === "XMP ")
      ?.data.toString("utf8");
    if (xml !== undefined) return readXmp(xml);
  }
  return undefined;
}

export function readDigitalSourceType(
  bytes: Uint8Array,
  mediaType: string,
): DigitalSourceType | undefined {
  if (mediaType === "model/gltf+json" || mediaType === "model/gltf-binary") {
    return sourceType(
      gltfPacket(gltfDocument(bytes, mediaType))?.["Iptc4xmpExt:DigitalSourceType"],
    );
  } else if (mediaType === "image/ktx2") {
    const xml = ktx2Xmp(readKtx2(bytes).keyValue[ktx2Key]);
    return xml === undefined ? undefined : readXmp(xml);
  } else if (mediaType === "audio/wav") {
    const xml = wavXmp(new WaveFile(bytes));
    return xml === undefined ? undefined : readXmp(xml);
  } else if (mediaType === "audio/mp4") {
    const xml = mp4Xmp(bytes);
    return xml === undefined ? undefined : readXmp(xml);
  } else if (mediaType === "audio/ogg") {
    return sourceType(oggMark(bytes)?.["Iptc4xmpExt:DigitalSourceType"]);
  }
  return readRasterSourceType(bytes, mediaType);
}

/** The mark's XMP packet, or the glTF document's JSON-LD packet; undefined when there is none. */
function markPacket(
  bytes: Uint8Array,
  mediaType: string,
): { xml: string } | { json: Record<string, unknown> } | undefined {
  let xml: string | undefined;
  if (mediaType === "image/png")
    xml = pngChunks(bytes)
      .map(pngXmp)
      .find((x) => x !== undefined);
  else if (mediaType === "image/jpeg") xml = readJpegXmp(bytes);
  else if (mediaType === "model/gltf+json" || mediaType === "model/gltf-binary") {
    const json = gltfPacket(gltfDocument(bytes, mediaType));
    return json === undefined ? undefined : { json };
  } else if (mediaType === "audio/ogg") {
    const json = oggMark(bytes);
    return json === undefined ? undefined : { json };
  } else if (mediaType === "image/ktx2") xml = ktx2Xmp(readKtx2(bytes).keyValue[ktx2Key]);
  else if (mediaType === "audio/wav") xml = wavXmp(new WaveFile(bytes));
  else if (mediaType === "audio/mp4") xml = mp4Xmp(bytes);
  else if (mediaType === "image/webp")
    xml = webpChunks(bytes)
      .find((c) => c.type === "XMP ")
      ?.data.toString("utf8");
  return xml === undefined ? undefined : { xml };
}

/** The model names a mark carries in IPTC's AI-system property, or undefined. */
export function readMarkedModels(bytes: Uint8Array, mediaType: string): string | undefined {
  const packet = markPacket(bytes, mediaType);
  if (packet === undefined) return undefined;
  if ("xml" in packet) return readXmpModels(packet.xml);
  const text = packet.json["Iptc4xmpExt:AISystemUsed"];
  return typeof text === "string" && text !== "" ? text : undefined;
}

/** The sha256 of the record's calls a mark carries (MarkOptions.callsSha256), or undefined. */
export function readMarkedCallsSha256(bytes: Uint8Array, mediaType: string): string | undefined {
  const packet = markPacket(bytes, mediaType);
  if (packet === undefined) return undefined;
  if ("xml" in packet) return readXmpCallsSha256(packet.xml);
  const text = packet.json[gltfCallsKey];
  return typeof text === "string" && text !== "" ? text : undefined;
}
