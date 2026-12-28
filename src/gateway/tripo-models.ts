/** Tripo v3 model names are shared by route selection, request validation and settings. */
export const TRIPO_GAME = "P2-20260801";
export const TRIPO_STANDARD = "v3.5-20261108";
export const TRIPO_GAME_LIMIT = 50_000;
export const TRIPO_RIG = { biped: "v3.0-20260909", quadruped: "v2.5-20260210" };

export function retiredTripoModel(model: unknown): boolean {
  return typeof model === "string" && model.replace(/^tripo\//, "") === "v2.5-20250123";
}
