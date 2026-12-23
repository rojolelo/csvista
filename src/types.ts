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

export type ViewMode = "normal" | "transposed";

export interface RowWindow {
  start: number;
  rows: string[][];
}
