/** The tiles pack's entry for core's extension API (api 3): the `tiles:terrain`, `tiles:sheet` and `tiles:objects` kinds. */
import type { Extension, ExtensionContext } from "@clockgrove/assetgrove/extension";
import { tilesSheetKind } from "./imported.ts";
import { tilesTerrainKind } from "./kind.ts";
import { tilesObjectsKind } from "./objects.ts";

export default function tilesExtension(context: ExtensionContext): Extension {
  return {
    api: context.api,
    name: "tiles",
    kinds: [tilesTerrainKind(context), tilesSheetKind(context), tilesObjectsKind(context)],
  };
}
