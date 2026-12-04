/** The tiles pack's entry for core's extension API (api 3): the `tiles:terrain`, `tiles:sheet` and `tiles:objects` kinds. */
import type { Extension, ExtensionContext } from "@clockgrove/assetgrove/extension";
import { tilesSheetKind } from "./imported.ts";
import { tilesTerrainKind } from "./kind.ts";
import { tilesObjectsKind } from "./objects.ts";

export default function tilesExtension(context: ExtensionContext): Extension {
  return {
    api: context.api,
    name: "tiles",
    /** Stability entries a developer measured for `tiles:corner16-order` on their own image route. */
    settingsSchema: context.z.strictObject({
      terrainStability: context.z
        .array(context.z.unknown())
        .default([])
        .superRefine((value, ctx) => {
          try {
            context.qa.parseStability(value);
          } catch (error) {
            ctx.addIssue({ code: "custom", message: (error as Error).message });
          }
        }),
    }),
    kinds: [tilesTerrainKind(context), tilesSheetKind(context), tilesObjectsKind(context)],
  };
}
