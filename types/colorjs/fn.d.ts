/**
 * The parts of `colorjs.io/fn` Assetgrove uses. colorjs.io's own declarations reference the DOM
 * library, which clashes with Node's web types, so `paths` in tsconfig.json points TypeScript here.
 * Node and bundlers still load the package itself.
 */

/** A colour space, as Assetgrove uses one. */
export interface ColorSpace {
  readonly id: string;
  readonly white: readonly number[];
}

export interface PlainColor {
  space: ColorSpace;
  coords: readonly (number | null)[];
  alpha: number;
}

/** ΔE OK: the Euclidean distance of two colours in OKLab. */
export function deltaEOK(a: PlainColor, b: PlainColor): number;
/** `color` in `space`; a powerless coordinate (an achromatic hue) is null or NaN. */
export function to(color: PlainColor, space: ColorSpace): PlainColor;
export const OKLab: ColorSpace;
export const OKLCH: ColorSpace;
export const sRGB: ColorSpace;
export const XYZ_D65: ColorSpace;
