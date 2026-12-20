import type { StoreAdapter } from "@clockgrove/grovestore";
import { overrideStoreAdapters } from "../storage.ts";

/**
 * Makes every store a command opens in this process register `adapters` last, so one replaces the
 * built-in adapter of its scheme. Returns the call that restores the earlier adapters.
 */
export function useStoreAdapters(adapters: StoreAdapter[]): () => void {
  return overrideStoreAdapters(adapters);
}
