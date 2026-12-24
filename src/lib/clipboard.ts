/** Portapapeles interno (matriz de celdas) + utilidades de texto TSV. */

let internal: string[][] | null = null;

export function setInternalClipboard(rows: string[][]): void {
  internal = rows.map((r) => r.slice());
}

export function getInternalClipboard(): string[][] | null {
  return internal;
}

/** Escribe texto al portapapeles del sistema con respaldo para webviews. */
export async function writeClipboardText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Respaldo cuando la API moderna no está disponible.
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("copy failed");
}

function tsvEscape(s: string): string {
  return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Matriz de celdas → texto TSV (compatible con Excel / hojas de cálculo). */
export function matrixToTsv(rows: string[][]): string {
  return rows.map((r) => r.map(tsvEscape).join("\t")).join("\r\n");
}

/** Texto TSV → matriz de celdas (soporta comillas y saltos dentro de celdas). */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;
  const pushRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
      i++;
    } else if (ch === "\t") {
      row.push(cell);
      cell = "";
      i++;
    } else if (ch === "\r") {
      pushRow();
      i += text[i + 1] === "\n" ? 2 : 1;
    } else if (ch === "\n") {
      pushRow();
      i++;
    } else {
      cell += ch;
      i++;
    }
  }
  if (cell.length > 0 || row.length > 0) pushRow();
  return rows;
}
