/** The tiles pack's entry for core's extension API (api 3): the `tiles:terrain` and `tiles:sheet` kinds. */
import type { Extension, ExtensionContext } from "@clockgrove/assetgrove/extension";
import { tilesSheetKind } from "./imported.ts";
import { tilesTerrainKind } from "./kind.ts";

export default function tilesExtension(context: ExtensionContext): Extension {
  return {
    api: context.api,
    name: "tiles",
    kinds: [tilesTerrainKind(context), tilesSheetKind(context)],
  };
}
