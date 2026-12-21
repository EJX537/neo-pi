/**
 * The copy protocol's four keys, in a leaf with no imports so `src/api/client.ts` can hand them to
 * every consumer for nothing. `selection.ts` documents each key beside the interface it keys.
 */

export const COPY_SELECTION = Symbol.for("pi-copy/copy-selection");
export const SELECTION_ROWS = Symbol.for("pi-copy/selection-rows");
export const SELECTION_COLUMNS = Symbol.for("pi-copy/selection-columns");
export const SELECTION_OFFSET = Symbol.for("pi-copy/selection-offset");
