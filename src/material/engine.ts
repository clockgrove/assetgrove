import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { resolveProgram } from "../approvals.ts";
import {
  DIGITAL_SOURCE_TYPES,
  combineDigitalSourceTypes,
  readDigitalSourceType,
} from "../metadata.ts";
import { InputError } from "../errors.ts";
import { decodeImage, encodePng, encodeReferencePng } from "../image/raster.ts";
import { keyFreeEnv, redact } from "../redact.ts";
import { sha256, sniffMediaType } from "../request.ts";
import type {
  ImageEngine,
  ImageItem,
  OperationContext,
  OperationResult,
} from "../transform/types.ts";
import { deriveNormals, extractScalarMap } from "./core.ts";
import type { MaterialGrid } from "./core.ts";
import { downsample } from "./rendition.ts";
const execute = promisify(execFile);
export interface CommandRecord {
  argv: string[];
  cwd: string;
  exitCode: number | string | null;
  stdout: string;
  stderr: string;
}
/**
 * Runs a material command of the profile style (compression or preview) with its placeholders
 * filled, never through a shell, without any key variable in its environment; its output and
 * failure message are redacted. The caller has approved its hash (src/approvals.ts) first.
 * Its resources resolve from `cwd`, the profile's directory, as the approval hashed them; it runs
 * in `workDir` (the preview: the report's directory, which its placeholders' paths are relative to).
 */
export async function targetCommand(
  argv: string[],
  values: Record<string, string>,
  cwd: string,
  workDir = cwd,
): Promise<CommandRecord> {
  // The program (argv[0]) is left to resolveProgram, as the approval names it; an argument naming
  // an existing file or directory of the profile's directory is made absolute.
  const resource = (arg: string, index: number): string => {
    if (index === 0 || workDir === cwd || arg.includes("{{") || isAbsolute(arg)) return arg;
    const path = resolve(cwd, arg);
    return existsSync(path) ? path : arg;
  };
  const expanded = argv.map((arg, index) =>
    resource(arg, index).replace(/\{\{([^}]+)\}\}/g, (_, key: string) => {
      if (values[key] === undefined)
        throw new InputError(`unknown material command placeholder: ${key}`);
      return values[key];
    }),
  );
  if (!expanded.length || expanded.some((arg) => !arg))
    throw new InputError("material target command must be a nonempty argument array");
  if (values["output"]) await rm(resolve(workDir, values["output"]), { force: true });
  try {
    const result = await execute(resolveProgram(expanded[0]!, cwd), expanded.slice(1), {
      cwd: workDir,
      env: keyFreeEnv(),
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    return {
      argv: expanded,
      cwd: workDir,
      exitCode: 0,
      stdout: redact(result.stdout),
      stderr: redact(result.stderr),
    };
  } catch (error) {
    const e = error as Error & { code?: string | number; stdout?: string; stderr?: string };
    e.message = redact(e.message);
    Object.assign(e, {
      commandRecord: {
        argv: expanded,
        cwd: workDir,
        exitCode: e.code ?? null,
        stdout: redact(e.stdout ?? ""),
        stderr: redact(e.stderr ?? ""),
      },
    });
    throw e;
  }
}
const channels = ["normal", "height", "emissive", "roughness", "wind"] as const;
export const materialEngine: ImageEngine = {
  name: "assetgrove-material",
  version: "1",
  operations: {},
  encoders: {},
  decode: decodeImage,
  asyncOperations: Object.fromEntries([
    ...channels.map(
      (channel) =>
        [
          `material-${channel}`,
          async (
            items: ImageItem[],
            params: Record<string, unknown>,
            context: OperationContext,
          ): Promise<OperationResult> => {
            const item = items[0]!;
            const grid = params["grid"] as unknown as MaterialGrid;
            const method = params["method"] as string;
            if (!(params["version"] as string).trim())
              throw new InputError("material method version required");
            let digitalSourceType = item.digitalSourceType ?? DIGITAL_SOURCE_TYPES.undeclared;
            let raster;
            let inputHash: string;
            if (method === "height-derived-normal") {
              if (channel !== "normal")
                throw new InputError("height-derived-normal is only valid for normals");
              raster = deriveNormals(item.raster, grid, params["strength"] as number);
              inputHash = sha256(encodePng(item.raster));
            } else {
              let bytes: Uint8Array;
              if (method === "mask-extraction") {
                if (!params["path"])
                  throw new InputError(`missing extraction source path for ${channel}`);
                bytes = new Uint8Array(await readFile(params["path"] as string));
                digitalSourceType = combineDigitalSourceTypes([
                  digitalSourceType,
                  readDigitalSourceType(bytes, sniffMediaType(bytes)) ??
                    context.digitalSourceType ??
                    DIGITAL_SOURCE_TYPES.undeclared,
                ]);
              } else {
                if (!context.materialCall)
                  throw new InputError("model-assisted material recipe requires a budgeted Caller");
                const source = encodeReferencePng(item.raster);
                const result = await context.materialCall.image(
                  `material-${channel}`,
                  `Derive an aligned ${channel} material map. Preserve every frame pose and alpha. ${channel === "normal" ? "Encode tangent-space +Y normals in normalized RGB." : "Encode scalar grayscale [0,1]."} Only these named light sources may emit: ${(params["lightSources"] as string[]).join(", ") || "none"}. Method version: ${params["version"]}.`,
                  [
                    {
                      bytes: source,
                      mediaType: "image/png",
                      sha256: sha256(source),
                      role: "neutral-key-light albedo",
                      path: "recipe-input.png",
                    },
                  ],
                );
                bytes = result.bytes;
                digitalSourceType =
                  digitalSourceType === DIGITAL_SOURCE_TYPES.generated
                    ? DIGITAL_SOURCE_TYPES.generated
                    : DIGITAL_SOURCE_TYPES.composite;
              }
              inputHash = sha256(bytes);
              const source = decodeImage(bytes);
              raster =
                channel === "normal"
                  ? source
                  : extractScalarMap(item.raster, source, grid, {
                      component: params["component"] as "red" | "alpha" | "luminance",
                    });
            }
            return {
              items: [{ ...item, raster, digitalSourceType, meta: { ...item.meta, channel } }],
              report: { method, version: params["version"], inputHash },
            };
          },
        ] as const,
    ),
    [
      "material-rendition",
      async (items: ImageItem[], params: Record<string, unknown>): Promise<OperationResult> => ({
        items: items.map((item) => ({
          ...item,
          name: `${item.name}@${params["scale"]}x`,
          raster: downsample(
            item.raster,
            params["grid"] as unknown as MaterialGrid,
            params["scale"] as number,
            params["native"] as number,
            params["normal"] as boolean,
          ),
        })),
      }),
    ],
  ]) as NonNullable<ImageEngine["asyncOperations"]>,
};
