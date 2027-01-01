/**
 * The margin every drawn figure keeps. It lives here, not in figure-room.ts, which imports the
 * transform core: request.ts importing that closes an import cycle.
 */
export const CELL_MARGIN = 0.1;
const percent = Math.round(CELL_MARGIN * 100);
export const FIGURE_ROOM = `One whole, uncropped figure per cell, centred in its cell with a clear margin: at least ${percent}% of the cell's width clear on its left and right and ${percent}% of its height clear above and below the figure, never touching or crossed by the cell's edge.`;
