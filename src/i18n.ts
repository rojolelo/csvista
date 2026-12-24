export type Lang = "es" | "en";

export const LANGS: readonly Lang[] = ["es", "en"];
export const DEFAULT_LANG: Lang = "es";
export const LANG_STORAGE_KEY = "csvista.lang";

/** Nombres nativos de cada idioma (se muestran igual en ambos idiomas). */
export const LANG_NAMES: Record<Lang, string> = {
  es: "Español",
  en: "English",
};

const es = {
  // Diálogos nativos / confirmaciones
  openDialogTitle: "Abrir CSV",
  openDialogError: "No se pudo abrir el diálogo de archivos",
  discardConfirm: (n: number) =>
    `Tienes ${n} ${n === 1 ? "cambio" : "cambios"} sin guardar. ¿Descartarlos?`,
  discardOk: "Descartar",
  closeConfirm: (n: number) =>
    `Tienes ${n} ${n === 1 ? "cambio" : "cambios"} sin guardar. ¿Cerrar sin guardar?`,
  closeOk: "Cerrar sin guardar",
  cancel: "Cancelar",

  // Barra superior
  openCsv: "Abrir CSV",
  openCsvTitle: "Abrir un archivo CSV (Ctrl+O)",
  save: "Guardar",
  saveTitle: "Guardar los cambios en el archivo (Ctrl+S)",
  delimiter: "Separador",
  delimiterAria: "Separador de campos",
  autoDelimiter: (name: string) => `Auto (${name})`,
  transpose: "Transponer",
  transposeBackTitle: "Volver a la vista normal (Ctrl+T)",
  transposeTitle: "Ver cada columna como una fila, cómodo para archivos con pocas filas (Ctrl+T)",
  transposeDisabledTitle: (max: number) =>
    `Solo disponible para archivos con hasta ${max} filas de datos`,
  fitColumns: "Ajustar columnas",
  fitColumnsTitle: "Ajustar todas las columnas al contenido",

  // Barra de estado
  noDataRows: "Sin filas de datos",
  rowsRange: (first: string, last: string, total: string) =>
    `Filas ${first}–${last} de ${total}`,
  rowsCount: (_n: number, formatted: string) => `${formatted} filas`,
  noFileOpen: "Sin archivo abierto",
  dirtySuffix: (n: number, formatted: string) =>
    ` · ${formatted} ${n === 1 ? "cambio" : "cambios"} sin guardar`,
  transposedPrefix: "vista transpuesta · ",
  columnsCount: (_n: number, formatted: string) => `${formatted} columnas`,
  indexedIn: (ms: string) => `índice ${ms}`,
  delimiterLabel: (sym: string) => `separador «${sym}»`,
  footerTagline: "v1.2 · Todo local · Sin nube",

  // Avisos flotantes y errores
  saved: "Cambios guardados",
  saveError: "No se pudo guardar el archivo",
  openError: "No se pudo abrir el archivo",
  transposeError: "No se pudo cambiar la vista",
  rowActionError: "No se pudo completar la acción",
  undoEmpty: "Nada que deshacer",
  undone: "Deshecho",
  undoError: "No se pudo deshacer",
  redoEmpty: "Nada que rehacer",
  redone: "Rehecho",
  redoError: "No se pudo rehacer",
  rowCopied: "Fila copiada",
  emptyCellCopied: "Celda vacía copiada",
  cellCopied: "Celda copiada",
  copiedValue: (value: string) => `Copiado: «${value}»`,
  copyError: "No se pudo copiar al portapapeles",

  // Aviso de actualización
  updateAria: "Aviso de actualización",
  updateAvailable: (version: string) =>
    `Hay una nueva actualización disponible (v${version}).`,
  updateAvailableAutoHint: "Instálala ahora; CSVista se reiniciará al terminar.",
  updateAvailableDownloadHint: "Descárgala desde GitHub Releases.",
  updateNow: "Actualizar ahora",
  updateDownload: "Descargar",
  updateLater: "Más tarde",
  updateClose: "Cerrar",
  updateDownloading: (pct: number) => `Descargando actualización… ${pct} %`,
  updateDownloadingIndeterminate: "Descargando actualización…",
  updateInstalling: "Instalando actualización…",
  updateProgressAria: "Progreso de la descarga",
  updateErrorTitle: "No se pudo actualizar automáticamente.",
  updateErrorHint: "Puedes descargar la nueva versión desde GitHub Releases.",

  // Zona de arrastre
  dropTitle: "Suelta el CSV para verlo",
  dropSub: "Se abrirá en CSVista. Nada sale de tu equipo.",

  // Menú contextual de fila/celda
  copyRow: "Copiar fila",
  copyValue: "Copiar valor",
  insertRowAbove: "Insertar fila arriba",
  insertRowBelow: "Insertar fila abajo",
  duplicateRow: "Duplicar fila",
  deleteRow: "Eliminar fila",
  deleteKey: "Supr",

  // Menú del logotipo
  appMenu: "Menú de CSVista",
  open: "Abrir",
  options: "Opciones",
  changeLanguage: "Cambiar idioma",
  language: "Idioma",
  switchLanguageTo: (name: string) => `Cambiar idioma a ${name}`,

  // Pantalla de inicio
  emptyTitleBefore: "Echa un ",
  emptyTitleUnderline: "vistazo",
  emptyTitleAfter: " a tu CSV.",
  emptySubBefore: "Arrastra un archivo aquí o pulsa ",
  emptySubAfter:
    ". Se indexa en tu equipo y aparece al instante, aunque tenga millones de filas.",
  benchLabel: (rows: string) => `en indexar ${rows} de filas`,
  specDelim: "separador detectado solo",
  specEncoding: "se detectan solas",

  // Tabla
  valueColumn: "Valor",
  fieldColumn: "Campo",
  rowHeader: (n: string) => `Fila ${n}`,
  contentsOf: (name: string) => `Contenido de ${name}`,
  resizeColumn: (label: string) => `Cambiar ancho de ${label}`,
  editValue: "Editar valor",
  noRows: "Este archivo solo tiene cabecera: no hay filas de datos.",
  loadRowsError: "No se pudieron cargar las filas",
  saveCellError: "No se pudo guardar el cambio",
  rowsCopied: (n: string) => `Copiadas ${n} filas`,
  copiedCells: (h: string, w: string) => `Copiado: ${h}×${w} celdas`,
  nothingToPaste: "No hay nada que pegar",
  pasteTooLarge: "Rango demasiado grande para pegar",
  valuePasted: "Valor pegado",
  pastedCells: (h: string, w: string) => `Pegado: ${h}×${w} celdas`,
  pasteError: "No se pudo pegar",
  clearTooLarge: "Selección demasiado grande para vaciar",
  cellCleared: "Celda vaciada",
  cellsCleared: (n: string) => `${n} celdas vaciadas`,
  clearError: "No se pudo borrar el contenido",
};

export type Strings = {
  [K in keyof typeof es]: (typeof es)[K] extends (...args: infer A) => string
    ? (...args: A) => string
    : string;
};

const en: Strings = {
  // Native dialogs / confirmations
  openDialogTitle: "Open CSV",
  openDialogError: "Could not open the file dialog",
  discardConfirm: (n: number) =>
    `You have ${n} unsaved ${n === 1 ? "change" : "changes"}. Discard ${n === 1 ? "it" : "them"}?`,
  discardOk: "Discard",
  closeConfirm: (n: number) =>
    `You have ${n} unsaved ${n === 1 ? "change" : "changes"}. Close without saving?`,
  closeOk: "Close without saving",
  cancel: "Cancel",

  // Top bar
  openCsv: "Open CSV",
  openCsvTitle: "Open a CSV file (Ctrl+O)",
  save: "Save",
  saveTitle: "Save changes to the file (Ctrl+S)",
  delimiter: "Delimiter",
  delimiterAria: "Field delimiter",
  autoDelimiter: (name: string) => `Auto (${name})`,
  transpose: "Transpose",
  transposeBackTitle: "Back to normal view (Ctrl+T)",
  transposeTitle: "View each column as a row — handy for files with few rows (Ctrl+T)",
  transposeDisabledTitle: (max: number) =>
    `Only available for files with up to ${max} data rows`,
  fitColumns: "Fit columns",
  fitColumnsTitle: "Fit all columns to their content",

  // Status bar
  noDataRows: "No data rows",
  rowsRange: (first: string, last: string, total: string) =>
    `Rows ${first}–${last} of ${total}`,
  rowsCount: (n: number, formatted: string) =>
    `${formatted} ${n === 1 ? "row" : "rows"}`,
  noFileOpen: "No file open",
  dirtySuffix: (n: number, formatted: string) =>
    ` · ${formatted} unsaved ${n === 1 ? "change" : "changes"}`,
  transposedPrefix: "transposed view · ",
  columnsCount: (n: number, formatted: string) =>
    `${formatted} ${n === 1 ? "column" : "columns"}`,
  indexedIn: (ms: string) => `indexed in ${ms}`,
  delimiterLabel: (sym: string) => `delimiter “${sym}”`,
  footerTagline: "v1.2 · All local · No cloud",

  // Toasts and errors
  saved: "Changes saved",
  saveError: "Could not save the file",
  openError: "Could not open the file",
  transposeError: "Could not switch the view",
  rowActionError: "Could not complete the action",
  undoEmpty: "Nothing to undo",
  undone: "Undone",
  undoError: "Could not undo",
  redoEmpty: "Nothing to redo",
  redone: "Redone",
  redoError: "Could not redo",
  rowCopied: "Row copied",
  emptyCellCopied: "Empty cell copied",
  cellCopied: "Cell copied",
  copiedValue: (value: string) => `Copied: “${value}”`,
  copyError: "Could not copy to the clipboard",

  // Update notice
  updateAria: "Update notice",
  updateAvailable: (version: string) =>
    `There is a new update available (v${version}).`,
  updateAvailableAutoHint: "Install it now; CSVista will restart when it finishes.",
  updateAvailableDownloadHint: "Download it from GitHub Releases.",
  updateNow: "Update now",
  updateDownload: "Download",
  updateLater: "Later",
  updateClose: "Close",
  updateDownloading: (pct: number) => `Downloading update… ${pct} %`,
  updateDownloadingIndeterminate: "Downloading update…",
  updateInstalling: "Installing update…",
  updateProgressAria: "Download progress",
  updateErrorTitle: "Could not update automatically.",
  updateErrorHint: "You can download the new version from GitHub Releases.",

  // Drop overlay
  dropTitle: "Drop the CSV to view it",
  dropSub: "It will open in CSVista. Nothing leaves your device.",

  // Row/cell context menu
  copyRow: "Copy row",
  copyValue: "Copy value",
  insertRowAbove: "Insert row above",
  insertRowBelow: "Insert row below",
  duplicateRow: "Duplicate row",
  deleteRow: "Delete row",
  deleteKey: "Del",

  // Logo menu
  appMenu: "CSVista menu",
  open: "Open",
  options: "Options",
  changeLanguage: "Change language",
  language: "Language",
  switchLanguageTo: (name: string) => `Switch language to ${name}`,

  // Start screen
  emptyTitleBefore: "Take a ",
  emptyTitleUnderline: "look",
  emptyTitleAfter: " at your CSV.",
  emptySubBefore: "Drag a file here or press ",
  emptySubAfter:
    ". It's indexed on your device and appears instantly, even with millions of rows.",
  benchLabel: (rows: string) => `to index ${rows} rows`,
  specDelim: "delimiter detected automatically",
  specEncoding: "detected automatically",

  // Table
  valueColumn: "Value",
  fieldColumn: "Field",
  rowHeader: (n: string) => `Row ${n}`,
  contentsOf: (name: string) => `Contents of ${name}`,
  resizeColumn: (label: string) => `Resize ${label}`,
  editValue: "Edit value",
  noRows: "This file only has a header: there are no data rows.",
  loadRowsError: "Could not load rows",
  saveCellError: "Could not save the change",
  rowsCopied: (n: string) => `${n} rows copied`,
  copiedCells: (h: string, w: string) => `Copied: ${h}×${w} cells`,
  nothingToPaste: "Nothing to paste",
  pasteTooLarge: "Range too large to paste",
  valuePasted: "Value pasted",
  pastedCells: (h: string, w: string) => `Pasted: ${h}×${w} cells`,
  pasteError: "Could not paste",
  clearTooLarge: "Selection too large to clear",
  cellCleared: "Cell cleared",
  cellsCleared: (n: string) => `${n} cells cleared`,
  clearError: "Could not clear the content",
};

export const TRANSLATIONS: Record<Lang, Strings> = { es, en };

export function isLang(value: unknown): value is Lang {
  return value === "es" || value === "en";
}

export function loadLang(): Lang {
  try {
    const stored = localStorage.getItem(LANG_STORAGE_KEY);
    if (isLang(stored)) return stored;
  } catch {
    // localStorage no disponible: usar el idioma por defecto.
  }
  return DEFAULT_LANG;
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Sin persistencia disponible; el idioma sigue activo en la sesión.
  }
}

/** Errores en español que devuelve el backend de Tauri, traducidos al inglés. */
const BACKEND_ERRORS_EN: Record<string, string> = {
  "No se encontró el archivo.": "File not found.",
  "No hay permiso para leer ese archivo.": "Permission denied reading that file.",
  "Eso es una carpeta, no un archivo.": "That is a folder, not a file.",
  "El archivo está vacío.": "The file is empty.",
  "Separador no válido.": "Invalid delimiter.",
  "El archivo no tiene datos.": "The file has no data.",
  "No hay ningún archivo abierto.": "No file is open.",
  "No hay ninguna fila que duplicar.": "There is no row to duplicate.",
  "Celda fuera de rango.": "Cell out of range.",
  "Demasiadas celdas de una vez.": "Too many cells at once.",
};

const BACKEND_PATTERNS_EN: [RegExp, (...groups: string[]) => string][] = [
  [/^No se pudo abrir el archivo: ([\s\S]*)$/, (e) => `Could not open the file: ${e}`],
  [/^No se pudo abrir «([\s\S]*)»: ([\s\S]*)$/, (name, e) => `Could not open “${name}”: ${e}`],
  [/^No se pudo leer «([\s\S]*)»: ([\s\S]*)$/, (name, e) => `Could not read “${name}”: ${e}`],
  [/^«([\s\S]*)» no parece un archivo de texto\.$/, (name) => `“${name}” does not look like a text file.`],
  [/^No se pudo crear el archivo temporal: ([\s\S]*)$/, (e) => `Could not create the temporary file: ${e}`],
  [/^No se pudo escribir el archivo: ([\s\S]*)$/, (e) => `Could not write the file: ${e}`],
  [/^No se pudo reemplazar el archivo: ([\s\S]*)$/, (e) => `Could not replace the file: ${e}`],
];

function localizeBackendError(msg: string, lang: Lang): string {
  if (lang !== "en") return msg;
  const exact = BACKEND_ERRORS_EN[msg];
  if (exact) return exact;
  for (const [re, format] of BACKEND_PATTERNS_EN) {
    const m = re.exec(msg);
    if (m) return format(...m.slice(1));
  }
  return msg;
}

/**
 * Mensaje de error para mostrar al usuario: los errores de texto (incluidos los
 * que devuelve el backend de Tauri) se respetan tal cual, salvo los mensajes
 * conocidos del backend cuando el idioma es inglés; para cualquier otro valor
 * se usa el mensaje localizado de reserva.
 */
export function errText(err: unknown, fallback: string, lang: Lang = DEFAULT_LANG): string {
  if (typeof err === "string" && err.length > 0) return localizeBackendError(err, lang);
  if (err instanceof Error && err.message.length > 0) return localizeBackendError(err.message, lang);
  return fallback;
}
