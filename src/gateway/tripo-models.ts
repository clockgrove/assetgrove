/** Tripo v3 model names are shared by route selection, request validation and settings. */
/** With `smart_low_poly`: 500 to 20,000 triangles. */
export const TRIPO_GAME = "v3.1-20260211";
/** Costs $1.10 a textured model, so only settings choose it. */
export const TRIPO_P2 = "P2-20260801";
export const TRIPO_STANDARD = "v3.5-20261108";
export const TRIPO_GAME_LIMIT = 20_000;
export const TRIPO_RIG = { biped: "v3.0-20260909", quadruped: "v2.5-20260210" };

export function retiredTripoModel(model: unknown): boolean {
  return typeof model === "string" && model.replace(/^tripo\//, "") === "v2.5-20250123";
}
