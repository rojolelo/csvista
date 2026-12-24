import type { Lang } from "../i18n";

const LOCALES: Record<Lang, string> = { es: "es-ES", en: "en-US" };

const DELIM_VALUES = [",", ";", "\t", "|"] as const;

const DELIM_LABELS: Record<Lang, Record<string, string>> = {
  es: {
    ",": "coma",
    ";": "punto y coma",
    "\t": "tabulador",
    "|": "barra vertical",
    unknown: "desconocido",
  },
  en: {
    ",": "comma",
    ";": "semicolon",
    "\t": "tab",
    "|": "vertical bar",
    unknown: "unknown",
  },
};

export function delimOptions(lang: Lang): { value: string; label: string }[] {
  return DELIM_VALUES.map((value) => ({ value, label: delimName(value, lang) }));
}

export function delimName(d: string, lang: Lang): string {
  const labels = DELIM_LABELS[lang];
  return labels[d] ?? labels.unknown;
}

export function delimSymbol(d: string): string {
  return d === "\t" ? "⇥" : d;
}

export function fmtInt(n: number, lang: Lang): string {
  return Math.trunc(n).toLocaleString(LOCALES[lang]);
}

export function fmtBytes(bytes: number, lang: Lang): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toLocaleString(LOCALES[lang], { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${units[u]}`;
}

export function fmtMs(ms: number, lang: Lang): string {
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toLocaleString(LOCALES[lang], { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`;
}

/** Ancho de la columna de números de fila según cuántos dígitos tenga el total. */
export function gutterWidth(rows: number, lang: Lang): number {
  const digits = fmtInt(Math.max(rows, 1), lang).length;
  return Math.round(Math.max(52, Math.min(104, 26 + digits * 7.4)));
}

const NUMERIC_RE = /^[-+]?[$€£¥]?\s?\d[\d.,'\s]*%?$/;

export function isNumericLike(value: string): boolean {
  const s = value.trim();
  return s.length > 0 && NUMERIC_RE.test(s);
}

const CHAR_W = 7.25;
const HEADER_CHAR_W = 7.55;
const CELL_PAD = 30;
const MIN_W = 88;
const MAX_W = 380;
const SAMPLE_ROWS = 150;

/**
 * Calcula anchos iniciales (o ideales) a partir de la cabecera y unas filas de
 * muestra. `maxBodyChars` y `maxWidth` permiten columnas más anchas (se usa en
 * la vista transpuesta cuando todo el archivo cabe en una sola columna).
 */
export function computeWidths(
  header: string[],
  sample: string[][],
  cols: number,
  maxBodyChars = 46,
  maxWidth = MAX_W,
): number[] {
  const widths: number[] = new Array(cols);
  for (let c = 0; c < cols; c++) {
    const name = header[c] ?? "";
    let w = Math.min(name.length, 32) * HEADER_CHAR_W;
    const limit = Math.min(sample.length, SAMPLE_ROWS);
    for (let r = 0; r < limit; r++) {
      const v = sample[r][c];
      if (!v) continue;
      const cw = Math.min(v.length, maxBodyChars) * CHAR_W;
      if (cw > w) w = cw;
    }
    widths[c] = Math.round(Math.max(MIN_W, Math.min(maxWidth, w + CELL_PAD)));
  }
  return widths;
}

/** Marca como numéricas las columnas en las que al menos el 60 % de los valores no vacíos lo parecen. */
export function detectNumericColumns(sample: string[][], cols: number): boolean[] {
  const result: boolean[] = new Array(cols).fill(false);
  const limit = Math.min(sample.length, SAMPLE_ROWS);
  for (let c = 0; c < cols; c++) {
    let nonEmpty = 0;
    let numeric = 0;
    for (let r = 0; r < limit; r++) {
      const v = sample[r][c];
      if (v == null) continue;
      const t = v.trim();
      if (!t) continue;
      nonEmpty++;
      if (isNumericLike(t)) numeric++;
    }
    result[c] = nonEmpty > 0 && numeric / nonEmpty >= 0.6;
  }
  return result;
}
