export type ViewMode = "normal" | "transposed";

export interface FileMeta {
  name: string;
  path: string;
  rows: number;
  cols: number;
  bytes: number;
  /** Carácter separador detectado o elegido (",", ";", "\t" o "|"). */
  delimiter: string;
  encoding: string;
  buildMs: number;
  header: string[];
}

export interface RowWindow {
  start: number;
  rows: string[][];
}

/**
 * Selección de la tabla:
 * - `kind: "cell"`: rectángulo entre (anchorRow, anchorCol) y (focusRow, focusCol).
 * - `kind: "row"`: filas completas entre anchorRow y focusRow.
 */
export interface Selection {
  anchorRow: number;
  anchorCol: number;
  focusRow: number;
  focusCol: number;
  kind: "cell" | "row";
}

export interface CellChange {
  row: number;
  col: number;
  value: string;
}

export interface DeleteResult {
  total: number;
  insertedRemoved: number;
  origRemoved: number;
}

/** Estado pendiente devuelto por deshacer/rehacer. */
export interface HistoryResult {
  changed: boolean;
  total: number;
  inserted: number;
  deleted: number;
  /** Celdas con marca de cambio: [fila lógica, columna]. */
  edited: [number, number][];
}