import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import TableView from "./TableView";
import {
  FlagEN,
  FlagES,
  IconCheck,
  IconChevronRight,
  IconColumns,
  IconCopy,
  IconDrop,
  IconFile,
  IconFolder,
  IconGlobe,
  IconPlus,
  IconSave,
  IconTranspose,
  IconTrash,
  IconUpdate,
  LogoMark,
} from "./icons";
import {
  computeWidths,
  detectNumericColumns,
  delimName,
  delimOptions,
  delimSymbol,
  fmtBytes,
  fmtInt,
  fmtMs,
  gutterWidth,
} from "./lib/format";
import {
  LANG_NAMES,
  LANGS,
  TRANSLATIONS,
  errText,
  loadLang,
  saveLang,
  type Lang,
  type Strings,
} from "./i18n";
import { matrixToTsv, setInternalClipboard, writeClipboardText } from "./lib/clipboard";
import type {
  DeleteResult,
  FileMeta,
  HistoryResult,
  RowWindow,
  Selection,
  ViewMode,
} from "./types";

/** Mapa vacío estable para la vista transpuesta (allí no se muestran marcas de edición). */
const EMPTY_EDIT_ROWS: ReadonlyMap<number, ReadonlySet<number>> = new Map();

/** Tiempo real de indexado de un CSV de 1.000.000 de filas (8 columnas) en este equipo. */
const BENCH_1M = "59 ms";

/** Máximo de filas de datos para las que se ofrece la vista transpuesta. */
const TRANSPOSE_MAX_ROWS = 200;

/** Filas que se piden al abrir para calcular anchos y tipos de columna. */
const SAMPLE_ROWS = 160;

interface ToastState {
  id: number;
  msg: string;
  kind: "ok" | "err";
}

interface ViewDims {
  rows: number;
  cols: number;
}

interface RowMenuState {
  kind: "cell" | "row";
  row: number;
  col: number;
  x: number;
  y: number;
}

interface LogoMenuState {
  x: number;
  y: number;
  subOpen: boolean;
  subLeft: boolean;
  subUp: boolean;
}

/** Medidas aproximadas del menú del logotipo y su submenú para no salirse de la ventana. */
const LOGO_MENU_W = 224;
const LOGO_MENU_H = 210;
const SUBMENU_W = 196;
const SUBMENU_H = 120;

/** Filas insertadas / eliminadas en memoria (aún sin guardar). */
interface RowOps {
  inserted: number;
  deleted: number;
}

function canTranspose(totalRows: number): boolean {
  return totalRows <= TRANSPOSE_MAX_ROWS;
}

/**
 * Cabecera de la vista transpuesta:
 * - con filas de datos: `Campo | Fila 1 | Fila 2 | ...`
 * - si el archivo es un único registro: `Valor`
 */
function viewHeader(
  m: FileMeta,
  mode: ViewMode,
  totalRows: number,
  t: Strings,
  lang: Lang,
): string[] {
  if (mode === "normal") return m.header;
  if (totalRows === 0) return [t.valueColumn];
  const h: string[] = new Array(totalRows + 1);
  h[0] = t.fieldColumn;
  for (let r = 0; r < totalRows; r++) h[r + 1] = t.rowHeader(fmtInt(r + 1, lang));
  return h;
}

function viewDims(m: FileMeta, mode: ViewMode, totalRows: number): ViewDims {
  if (mode === "normal") return { rows: totalRows, cols: m.cols };
  return { rows: m.cols, cols: totalRows === 0 ? 1 : totalRows + 1 };
}

/** Anchos para la vista activa; la columna única «Valor» puede ser más ancha. */
function viewWidths(header: string[], sample: string[][], cols: number, mode: ViewMode): number[] {
  if (mode === "transposed" && cols === 1) {
    return computeWidths(header, sample, cols, 120, 780);
  }
  return computeWidths(header, sample, cols);
}

export default function App() {
  const [meta, setMeta] = useState<FileMeta | null>(null);
  const [view, setView] = useState<ViewMode>("normal");
  const [header, setHeader] = useState<string[]>([]);
  const [dims, setDims] = useState<ViewDims>({ rows: 0, cols: 0 });
  const [fileKey, setFileKey] = useState(0);
  const [initial, setInitial] = useState<RowWindow>({ start: 0, rows: [] });
  const [widths, setWidths] = useState<number[]>([]);
  const [numericCols, setNumericCols] = useState<boolean[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [delimChoice, setDelimChoice] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [visible, setVisible] = useState({ first: 0, last: -1 });
  /** Celdas con cambios sin guardar, como claves "fila:columna". */
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [reloadToken, setReloadToken] = useState(0);
  /** Filas insertadas y eliminadas en memoria, aún sin guardar. */
  const [ops, setOps] = useState<RowOps>({ inserted: 0, deleted: 0 });
  /** Petición para desplazarse hasta una fila (y opcionalmente editarla). */
  const [reveal, setReveal] = useState({ row: -1, nonce: 0, edit: true });
  /** Menú contextual de una celda o del número de fila. */
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
  /** Idioma de la interfaz y traducciones activas. */
  const [lang, setLang] = useState<Lang>(loadLang);
  const t = TRANSLATIONS[lang];
  /** Menú contextual del logotipo (solo con un archivo abierto). */
  const [logoMenu, setLogoMenu] = useState<LogoMenuState | null>(null);
  const langRef = useRef(lang);
  langRef.current = lang;
  const tRef = useRef(t);
  tRef.current = t;

  const sampleRef = useRef<RowWindow>({ start: 0, rows: [] });
  const metaRef = useRef<FileMeta | null>(null);
  const viewRef = useRef<ViewMode>("normal");
  const headerRef = useRef<string[]>([]);
  const colsRef = useRef(0);
  const editedRef = useRef<ReadonlySet<string>>(edited);
  const opsRef = useRef<RowOps>({ inserted: 0, deleted: 0 });
  const selectionRef = useRef<Selection | null>(selection);
  selectionRef.current = selection;
  const toastTimer = useRef<number | undefined>(undefined);

  const updateEdited = useCallback((fn: (prev: ReadonlySet<string>) => ReadonlySet<string>) => {
    const next = fn(editedRef.current);
    editedRef.current = next;
    setEdited(next);
  }, []);

  const editedRows = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const key of edited) {
      const sep = key.indexOf(":");
      const r = Number(key.slice(0, sep));
      const c = Number(key.slice(sep + 1));
      let set = map.get(r);
      if (!set) {
        set = new Set<number>();
        map.set(r, set);
      }
      set.add(c);
    }
    return map;
  }, [edited]);

  const pushToast = useCallback((msg: string, kind: "ok" | "err" = "ok") => {
    setToast({ id: Date.now(), msg, kind });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "err" ? 5200 : 2400);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // Idioma: reflejarlo en <html lang> y persistirlo en localStorage.
  useEffect(() => {
    document.documentElement.lang = lang;
    saveLang(lang);
  }, [lang]);

  const changeLang = useCallback((next: Lang) => setLang(next), []);

  /** Prepara la tabla (normal o transpuesta) para un archivo ya indexado. */
  const applyView = useCallback(async (m: FileMeta, mode: ViewMode) => {
    const totalRows = m.rows + opsRef.current.inserted - opsRef.current.deleted;
    const hv = viewHeader(m, mode, totalRows, tRef.current, langRef.current);
    const d = viewDims(m, mode, totalRows);
    const cmd = mode === "transposed" ? "get_transposed" : "get_rows";
    const sample: RowWindow =
      d.rows > 0
        ? await invoke<RowWindow>(cmd, { start: 0, count: Math.min(SAMPLE_ROWS, d.rows) })
        : { start: 0, rows: [] };
    headerRef.current = hv;
    colsRef.current = d.cols;
    sampleRef.current = sample;
    viewRef.current = mode;
    setView(mode);
    setHeader(hv);
    setDims(d);
    setNumericCols(detectNumericColumns(sample.rows, d.cols));
    setWidths(viewWidths(hv, sample.rows, d.cols, mode));
    setInitial(sample);
    setSelection(null);
    setVisible({ first: 0, last: -1 });
    setFileKey((k) => k + 1);
  }, []);

  // Al cambiar de idioma, regenerar las cabeceras de la vista transpuesta
  // («Campo», «Fila N») y sus anchos para que no queden en el idioma anterior.
  useEffect(() => {
    const m = metaRef.current;
    if (!m || viewRef.current !== "transposed") return;
    const totalRows = m.rows + opsRef.current.inserted - opsRef.current.deleted;
    const hv = viewHeader(m, "transposed", totalRows, TRANSLATIONS[lang], lang);
    headerRef.current = hv;
    setHeader(hv);
    setWidths(viewWidths(hv, sampleRef.current.rows, colsRef.current, "transposed"));
  }, [lang]);

  const confirmDiscard = useCallback(async (): Promise<boolean> => {
    const n = editedRef.current.size + opsRef.current.inserted + opsRef.current.deleted;
    if (n === 0) return true;
    const tr = tRef.current;
    try {
      return await ask(tr.discardConfirm(n), {
        title: "CSVista",
        kind: "warning",
        okLabel: tr.discardOk,
        cancelLabel: tr.cancel,
      });
    } catch {
      return false;
    }
  }, []);

  const onCellsEdited = useCallback(
    (changes: { row: number; col: number; edited: boolean }[]) => {
      updateEdited((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const ch of changes) {
          const key = `${ch.row}:${ch.col}`;
          if (ch.edited) {
            if (!next.has(key)) {
              next.add(key);
              changed = true;
            }
          } else if (next.delete(key)) {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [updateEdited],
  );

  const save = useCallback(async () => {
    const pending = editedRef.current.size + opsRef.current.inserted + opsRef.current.deleted;
    if (!metaRef.current || pending === 0) return;
    setLoading(true);
    try {
      const nm = await invoke<FileMeta>("save_file");
      metaRef.current = nm;
      setMeta(nm);
      updateEdited(() => new Set<string>());
      opsRef.current = { inserted: 0, deleted: 0 };
      setOps(opsRef.current);
      setReloadToken((t) => t + 1);
      setError(null);
      pushToast(tRef.current.saved);
    } catch (err) {
      pushToast(errText(err, tRef.current.saveError, langRef.current), "err");
    } finally {
      setLoading(false);
    }
  }, [pushToast, updateEdited]);

  /** Desplaza los marcadores de celdas editadas que quedan por debajo de `from`. */
  const shiftEditedFrom = useCallback(
    (from: number) => {
      updateEdited((prev) => {
        let changed = false;
        const next = new Set<string>();
        for (const key of prev) {
          const sep = key.indexOf(":");
          const r = Number(key.slice(0, sep));
          if (r >= from) {
            next.add(`${r + 1}${key.slice(sep)}`);
            changed = true;
          } else {
            next.add(key);
          }
        }
        return changed ? next : prev;
      });
    },
    [updateEdited],
  );

  /** Inserta una fila vacía en la posición `index` (0 = arriba del todo). */
  const insertRowAt = useCallback(
    async (index: number) => {
      if (!metaRef.current || viewRef.current !== "normal") return;
      try {
        const total = await invoke<number>("insert_row", { index });
        opsRef.current = { ...opsRef.current, inserted: opsRef.current.inserted + 1 };
        setOps(opsRef.current);
        shiftEditedFrom(index);
        setDims((d) => ({ ...d, rows: total }));
        setSelection({ anchorRow: index, anchorCol: 0, focusRow: index, focusCol: 0, kind: "cell" });
        setReloadToken((t) => t + 1);
        setReveal((r) => ({ row: index, nonce: r.nonce + 1, edit: true }));
        setRowMenu(null);
      } catch (err) {
        pushToast(errText(err, tRef.current.rowActionError, langRef.current), "err");
      }
    },
    [pushToast, shiftEditedFrom],
  );

  /** Duplica la fila `index` justo debajo, con sus valores actuales. */
  const duplicateRowAt = useCallback(
    async (index: number) => {
      if (!metaRef.current || viewRef.current !== "normal") return;
      const newRow = index + 1;
      try {
        const total = await invoke<number>("duplicate_row", { index });
        opsRef.current = { ...opsRef.current, inserted: opsRef.current.inserted + 1 };
        setOps(opsRef.current);
        shiftEditedFrom(newRow);
        setDims((d) => ({ ...d, rows: total }));
        setSelection({ anchorRow: newRow, anchorCol: 0, focusRow: newRow, focusCol: 0, kind: "cell" });
        setReloadToken((t) => t + 1);
        setReveal((r) => ({ row: newRow, nonce: r.nonce + 1, edit: false }));
        setRowMenu(null);
      } catch (err) {
        pushToast(errText(err, tRef.current.rowActionError, langRef.current), "err");
      }
    },
    [pushToast, shiftEditedFrom],
  );

  /** Elimina `count` filas lógicas a partir de `start`. */
  const deleteRows = useCallback(
    async (start: number, count: number) => {
      if (!metaRef.current || viewRef.current !== "normal" || count <= 0) return;
      try {
        const res = await invoke<DeleteResult>("delete_rows", { start, count });
        opsRef.current = {
          inserted: opsRef.current.inserted - res.insertedRemoved,
          deleted: opsRef.current.deleted + res.origRemoved,
        };
        setOps(opsRef.current);
        const end = start + count;
        updateEdited((prev) => {
          let changed = false;
          const next = new Set<string>();
          for (const key of prev) {
            const sep = key.indexOf(":");
            const r = Number(key.slice(0, sep));
            if (r >= start && r < end) {
              changed = true;
              continue;
            }
            if (r >= end) {
              next.add(`${r - count}${key.slice(sep)}`);
              changed = true;
            } else {
              next.add(key);
            }
          }
          return changed ? next : prev;
        });
        setDims((d) => ({ ...d, rows: res.total }));
        setSelection(null);
        setReloadToken((t) => t + 1);
        setRowMenu(null);
      } catch (err) {
        pushToast(errText(err, tRef.current.rowActionError, langRef.current), "err");
      }
    },
    [pushToast, updateEdited],
  );

  /** Si la fila indicada es una fila nueva aún vacía, la descarta (Escape). */
  const discardEmptyRow = useCallback(
    async (row: number): Promise<boolean> => {
      try {
        const removed = await invoke<boolean>("discard_empty_inserted_row", { row });
        if (!removed) return false;
        opsRef.current = { ...opsRef.current, inserted: opsRef.current.inserted - 1 };
        setOps(opsRef.current);
        updateEdited((prev) => {
          let changed = false;
          const next = new Set<string>();
          for (const key of prev) {
            const sep = key.indexOf(":");
            const r = Number(key.slice(0, sep));
            if (r === row) {
              changed = true;
              continue;
            }
            if (r > row) {
              next.add(`${r - 1}${key.slice(sep)}`);
              changed = true;
            } else {
              next.add(key);
            }
          }
          return changed ? next : prev;
        });
        setDims((d) => ({ ...d, rows: Math.max(0, d.rows - 1) }));
        setReloadToken((t) => t + 1);
        return true;
      } catch {
        return false;
      }
    },
    [updateEdited],
  );

  const openCellMenu = useCallback((row: number, col: number, x: number, y: number) => {
    // Selecciona la celda clicada para que Ctrl+C funcione sin más pasos.
    setSelection({ anchorRow: row, anchorCol: col, focusRow: row, focusCol: col, kind: "cell" });
    const p = {
      x: Math.max(8, Math.min(x, window.innerWidth - 244)),
      y: Math.max(8, Math.min(y, window.innerHeight - 268)),
    };
    setLogoMenu(null);
    setRowMenu({ kind: "cell", row, col, x: p.x, y: p.y });
  }, []);

  const openRowMenu = useCallback((row: number, x: number, y: number) => {
    if (viewRef.current !== "normal") return;
    setSelection({ anchorRow: row, anchorCol: 0, focusRow: row, focusCol: 0, kind: "row" });
    setLogoMenu(null);
    setRowMenu({
      kind: "row",
      row,
      col: 0,
      x: Math.max(8, Math.min(x, window.innerWidth - 244)),
      y: Math.max(8, Math.min(y, window.innerHeight - 268)),
    });
  }, []);

  /** Copia al portapapeles (interno + sistema) desde el menú contextual. */
  const copyFromMenu = useCallback(
    async (kind: "cell" | "row", row: number, col: number) => {
      const tr = tRef.current;
      try {
        if (kind === "row") {
          const w = await invoke<RowWindow>("get_rows", { start: row, count: 1 });
          const vals = w.rows[0] ?? [];
          setInternalClipboard([vals]);
          await writeClipboardText(matrixToTsv([vals]));
          pushToast(tr.rowCopied);
        } else {
          const cmd = viewRef.current === "transposed" ? "get_transposed" : "get_rows";
          const w = await invoke<RowWindow>(cmd, { start: row, count: 1 });
          const value = w.rows[0]?.[col] ?? "";
          setInternalClipboard([[value]]);
          await writeClipboardText(value);
          if (value.length === 0) pushToast(tr.emptyCellCopied);
          else if (value.length > 42) pushToast(tr.cellCopied);
          else pushToast(tr.copiedValue(value));
        }
      } catch {
        pushToast(tr.copyError, "err");
      }
    },
    [pushToast],
  );

  // Cerrar el menú contextual al hacer clic fuera, con Escape o al perder el foco.
  useEffect(() => {
    if (!rowMenu) return;
    const close = () => setRowMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRowMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [rowMenu]);

  /** Clic derecho en el logotipo: abre el menú de la aplicación si hay archivo abierto. */
  const openLogoMenu = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!metaRef.current) return;
    setRowMenu(null);
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - LOGO_MENU_W - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - LOGO_MENU_H - 8));
    const subLeft = x + LOGO_MENU_W + SUBMENU_W + 8 > window.innerWidth;
    const subUp = y + 74 + SUBMENU_H + 8 > window.innerHeight;
    setLogoMenu({ x, y, subOpen: false, subLeft, subUp });
  }, []);

  // Cerrar el menú del logotipo al hacer clic fuera, con Escape o al perder el foco.
  useEffect(() => {
    if (!logoMenu) return;
    const close = () => setLogoMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLogoMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [logoMenu]);

  const openPath = useCallback(
    async (path: string, delim: string | null) => {
      setLoading(true);
      try {
        const m = await invoke<FileMeta>("open_file", { path, delimiter: delim });
        // Mantener la vista transpuesta al cambiar de archivo o separador si tiene sentido.
        const mode: ViewMode =
          viewRef.current === "transposed" && canTranspose(m.rows) ? "transposed" : "normal";
        opsRef.current = { inserted: 0, deleted: 0 };
        setOps(opsRef.current);
        await applyView(m, mode);
        metaRef.current = m;
        setMeta(m);
        updateEdited(() => new Set<string>());
        setError(null);
      } catch (err) {
        const msg = errText(err, tRef.current.openError, langRef.current);
        setError(msg);
        pushToast(msg, "err");
      } finally {
        setLoading(false);
      }
    },
    [applyView, pushToast, updateEdited],
  );

  const toggleTranspose = useCallback(async () => {
    const m = metaRef.current;
    if (!m) return;
    const totalRows = m.rows + opsRef.current.inserted - opsRef.current.deleted;
    if (!canTranspose(totalRows)) return;
    const next: ViewMode = viewRef.current === "normal" ? "transposed" : "normal";
    setLoading(true);
    try {
      await applyView(m, next);
    } catch (err) {
      pushToast(errText(err, tRef.current.transposeError, langRef.current), "err");
    } finally {
      setLoading(false);
    }
  }, [applyView, pushToast]);

  const pickFile = useCallback(async () => {
    if (!(await confirmDiscard())) return;
    try {
      const picked = await open({
        multiple: false,
        directory: false,
        title: tRef.current.openDialogTitle,
      });
      if (typeof picked === "string" && picked.length > 0) {
        setDelimChoice("");
        void openPath(picked, null);
      }
    } catch (err) {
      pushToast(errText(err, tRef.current.openDialogError, langRef.current), "err");
    }
  }, [confirmDiscard, openPath, pushToast]);

  // Archivo pasado por línea de comandos o asociación de archivos.
  useEffect(() => {
    let alive = true;
    invoke<string | null>("startup_path")
      .then((p) => {
        if (alive && p) {
          setDelimChoice("");
          void openPath(p, null);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [openPath]);

  // Arrastrar y soltar sobre la ventana.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter" || p.type === "over") {
          setDragOver(true);
        } else if (p.type === "leave") {
          setDragOver(false);
        } else if (p.type === "drop") {
          setDragOver(false);
          const path = p.paths[0];
          if (path) {
            void (async () => {
              if (!(await confirmDiscard())) return;
              setDelimChoice("");
              void openPath(path, null);
            })();
          }
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [openPath, confirmDiscard]);

  /** Sincroniza el estado del frontend con el estado pendiente que devuelve el backend. */
  const applyHistoryResult = useCallback((res: HistoryResult) => {
    const next = new Set<string>();
    for (const [r, c] of res.edited) next.add(`${r}:${c}`);
    editedRef.current = next;
    setEdited(next);
    opsRef.current = { inserted: res.inserted, deleted: res.deleted };
    setOps(opsRef.current);
    setDims((d) => ({ ...d, rows: res.total }));
    setSelection(null);
    setReloadToken((t) => t + 1);
    setRowMenu(null);
  }, []);

  const undo = useCallback(async () => {
    if (!metaRef.current || loading) return;
    try {
      const res = await invoke<HistoryResult>("undo");
      if (!res.changed) {
        pushToast(tRef.current.undoEmpty);
        return;
      }
      if (viewRef.current === "transposed") {
        applyHistoryResult(res);
        await applyView(metaRef.current, "transposed");
      } else {
        applyHistoryResult(res);
      }
      pushToast(tRef.current.undone);
    } catch (err) {
      pushToast(errText(err, tRef.current.undoError, langRef.current), "err");
    }
  }, [applyHistoryResult, applyView, loading, pushToast]);

  const redo = useCallback(async () => {
    if (!metaRef.current || loading) return;
    try {
      const res = await invoke<HistoryResult>("redo");
      if (!res.changed) {
        pushToast(tRef.current.redoEmpty);
        return;
      }
      if (viewRef.current === "transposed") {
        applyHistoryResult(res);
        await applyView(metaRef.current, "transposed");
      } else {
        applyHistoryResult(res);
      }
      pushToast(tRef.current.redone);
    } catch (err) {
      pushToast(errText(err, tRef.current.redoError, langRef.current), "err");
    }
  }, [applyHistoryResult, applyView, loading, pushToast]);

  // Atajos globales: Ctrl+O abrir, Ctrl+T transponer, Ctrl+S guardar, Ctrl+Z deshacer, Ctrl+Y/Ctrl+Shift+Z rehacer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      // Mientras se escribe en una celda, que el input maneje el teclado.
      if ((e.target as HTMLElement | null)?.tagName === "INPUT") return;
      const key = e.key.toLowerCase();
      if (key === "o") {
        e.preventDefault();
        void pickFile();
      } else if (key === "t") {
        e.preventDefault();
        void toggleTranspose();
      } else if (key === "s") {
        e.preventDefault();
        void save();
      } else if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        void undo();
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        e.preventDefault();
        void redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickFile, toggleTranspose, save, undo, redo]);

  // Confirmar antes de cerrar la ventana si hay cambios sin guardar.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWindow()
      .onCloseRequested(async (event) => {
        const n = editedRef.current.size + opsRef.current.inserted + opsRef.current.deleted;
        if (n === 0) return;
        event.preventDefault();
        try {
          const tr = tRef.current;
          const discard = await ask(tr.closeConfirm(n), {
            title: "CSVista",
            kind: "warning",
            okLabel: tr.closeOk,
            cancelLabel: tr.cancel,
          });
          if (discard) {
            updateEdited(() => new Set<string>());
            opsRef.current = { inserted: 0, deleted: 0 };
            setOps(opsRef.current);
            await getCurrentWindow().destroy();
          }
        } catch {
          // Si el diálogo falla, no cerramos para no perder cambios.
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [updateEdited]);

  const changeDelimiter = (value: string) => {
    const m = metaRef.current;
    if (!m) return;
    void (async () => {
      if (!(await confirmDiscard())) return;
      setDelimChoice(value);
      await openPath(m.path, value === "" ? null : value);
    })();
  };

  const onResizeColumn = useCallback((col: number, w: number) => {
    setWidths((prev) => {
      if (prev[col] === w) return prev;
      const next = prev.slice();
      next[col] = w;
      return next;
    });
  }, []);

  const onVisibleRange = useCallback((first: number, last: number) => {
    setVisible((prev) => (prev.first === first && prev.last === last ? prev : { first, last }));
  }, []);

  const autofit = (col?: number) => {
    if (!metaRef.current) return;
    const fresh = viewWidths(headerRef.current, sampleRef.current.rows, colsRef.current, viewRef.current);
    setWidths((prev) => {
      if (col === undefined) return fresh;
      const next = prev.slice();
      next[col] = fresh[col];
      return next;
    });
  };

  const baseLeft = meta
    ? dims.rows === 0
      ? t.noDataRows
      : visible.last >= visible.first
        ? t.rowsRange(
            fmtInt(visible.first + 1, lang),
            fmtInt(visible.last + 1, lang),
            fmtInt(dims.rows, lang),
          )
        : t.rowsCount(dims.rows, fmtInt(dims.rows, lang))
    : t.noFileOpen;

  const dirty = edited.size + ops.inserted + ops.deleted;
  const leftText =
    dirty > 0 ? `${baseLeft}${t.dirtySuffix(dirty, fmtInt(dirty, lang))}` : baseLeft;

  const rightText = meta
    ? `${view === "transposed" ? t.transposedPrefix : ""}${t.columnsCount(dims.cols, fmtInt(dims.cols, lang))} · ${fmtBytes(meta.bytes, lang)} · ${t.indexedIn(fmtMs(meta.buildMs, lang))} · ${meta.encoding} · ${t.delimiterLabel(delimSymbol(meta.delimiter))}`
    : t.footerTagline;

  const totalRowsNow = meta ? meta.rows + ops.inserted - ops.deleted : 0;
  const transposeOk = meta ? canTranspose(totalRowsNow) : false;

  return (
    <div className="app" onContextMenu={(e) => e.preventDefault()}>
      <header className="bar">
        <div
          className={`brand${meta ? " brand-has-menu" : ""}`}
          aria-label="CSVista"
          onContextMenu={meta ? openLogoMenu : undefined}
        >
          <LogoMark size={24} />
          <span className="brand-name">CSVista</span>
        </div>
        <span className="bar-sep" aria-hidden="true" />
        <button className="btn-primary" onClick={() => void pickFile()} title={t.openCsvTitle}>
          <IconFolder />
          {t.openCsv}
          <kbd className="btn-kbd">Ctrl O</kbd>
        </button>
        {meta && (
          <div className="file-chip" title={meta.path}>
            <IconFile />
            <span>{meta.name}</span>
          </div>
        )}
        {meta && dirty > 0 && (
          <button
            className="btn-save"
            onClick={() => void save()}
            disabled={loading}
            title={t.saveTitle}
          >
            <IconSave />
            {t.save}
            <span className="save-count">{fmtInt(dirty, lang)}</span>
            <kbd className="btn-kbd">Ctrl S</kbd>
          </button>
        )}
        <div className="bar-spacer" />
        {meta && (
          <>
            <label className="field">
              <span className="field-label">{t.delimiter}</span>
              <span className="select-wrap">
                <select
                  value={delimChoice}
                  onChange={(e) => changeDelimiter(e.target.value)}
                  aria-label={t.delimiterAria}
                >
                  <option value="">{t.autoDelimiter(delimName(meta.delimiter, lang))}</option>
                  {delimOptions(lang).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label.charAt(0).toUpperCase() + o.label.slice(1)} {delimSymbol(o.value)}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            <button
              className={`btn-ghost btn-toggle${view === "transposed" ? " active" : ""}`}
              onClick={() => void toggleTranspose()}
              disabled={!transposeOk}
              aria-pressed={view === "transposed"}
              title={
                transposeOk
                  ? view === "transposed"
                    ? t.transposeBackTitle
                    : t.transposeTitle
                  : t.transposeDisabledTitle(TRANSPOSE_MAX_ROWS)
              }
            >
              <IconTranspose />
              <span className="btn-label">{t.transpose}</span>
            </button>
            <button className="btn-ghost" onClick={() => autofit()} title={t.fitColumnsTitle}>
              <IconColumns />
              <span className="btn-label">{t.fitColumns}</span>
            </button>
          </>
        )}
      </header>

      <main className="content">
        {loading && (
          <div className="progress" aria-hidden="true">
            <span />
          </div>
        )}
        {meta ? (
          <TableView
            key={fileKey}
            name={meta.name}
            view={view}
            rows={dims.rows}
            cols={dims.cols}
            header={header}
            widths={widths}
            numericCols={numericCols}
            gutterW={gutterWidth(dims.rows, lang)}
            initialWindow={initial}
            selection={selection}
            canEdit={view === "normal"}
            editedRows={view === "normal" ? editedRows : EMPTY_EDIT_ROWS}
            reloadToken={reloadToken}
            reveal={reveal}
            lang={lang}
            t={t}
            onSelect={setSelection}
            onCellsEdited={onCellsEdited}
            onCellMenu={openCellMenu}
            onRowMenu={openRowMenu}
            onDeleteRows={(start, count) => void deleteRows(start, count)}
            onDiscardEmptyRow={discardEmptyRow}
            onResizeColumn={onResizeColumn}
            onAutofit={(c) => autofit(c)}
            onVisibleRange={onVisibleRange}
            onToast={pushToast}
          />
        ) : (
          <EmptyState
            error={error}
            onOpen={() => void pickFile()}
            t={t}
            lang={lang}
            onLang={changeLang}
          />
        )}
      </main>

      <footer className="status">
        <div className="status-left">{leftText}</div>
        <div className="status-right">{rightText}</div>
      </footer>

      {toast && (
        <div key={toast.id} className={`toast${toast.kind === "err" ? " err" : ""}`} role="status">
          {toast.msg}
        </div>
      )}

      <UpdateNotice t={t} />

      {dragOver && (
        <div className="drop">
          <div className="drop-box">
            <IconDrop />
            <div className="drop-title">{t.dropTitle}</div>
            <div className="drop-sub">{t.dropSub}</div>
          </div>
        </div>
      )}

      {rowMenu && meta && (
        <div
          className="ctx-menu"
          style={{ left: rowMenu.x, top: rowMenu.y }}
          role="menu"
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const m = rowMenu;
              setRowMenu(null);
              void copyFromMenu(m.kind, m.row, m.col);
            }}
          >
            <IconCopy />
            <span>{rowMenu.kind === "row" ? t.copyRow : t.copyValue}</span>
            <span className="ctx-key">Ctrl C</span>
          </button>
          {view === "normal" && (
            <>
              <div className="ctx-sep" role="separator" />
              <button
                role="menuitem"
                className="ctx-item"
                onClick={() => void insertRowAt(rowMenu.row)}
              >
                <IconPlus />
                <span>{t.insertRowAbove}</span>
              </button>
              <button
                role="menuitem"
                className="ctx-item"
                onClick={() => void insertRowAt(rowMenu.row + 1)}
              >
                <IconPlus />
                <span>{t.insertRowBelow}</span>
              </button>
              <button
                role="menuitem"
                className="ctx-item"
                onClick={() => void duplicateRowAt(rowMenu.row)}
              >
                <IconCopy />
                <span>{t.duplicateRow}</span>
              </button>
              <div className="ctx-sep" role="separator" />
              <button
                role="menuitem"
                className="ctx-item"
                onClick={() => void deleteRows(rowMenu.row, 1)}
              >
                <IconTrash />
                <span>{t.deleteRow}</span>
                <span className="ctx-key">{t.deleteKey}</span>
              </button>
            </>
          )}
        </div>
      )}

      {logoMenu && meta && (
        <div
          className="ctx-menu logo-menu"
          style={{ left: logoMenu.x, top: logoMenu.y }}
          role="menu"
          aria-label={t.appMenu}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <button
            role="menuitem"
            className="ctx-item"
            autoFocus
            onClick={() => {
              setLogoMenu(null);
              void pickFile();
            }}
          >
            <IconFolder />
            <span>{t.open}</span>
            <span className="ctx-key">Ctrl O</span>
          </button>
          <button
            role="menuitem"
            className="ctx-item"
            disabled={dirty === 0 || loading}
            onClick={() => {
              setLogoMenu(null);
              void save();
            }}
          >
            <IconSave />
            <span>{t.save}</span>
            <span className="ctx-key">Ctrl S</span>
          </button>
          <div className="ctx-sep" role="separator" />
          <div
            className={`ctx-sub-wrap${logoMenu.subLeft ? " left" : ""}${logoMenu.subUp ? " up" : ""}`}
          >
            <button
              role="menuitem"
              className="ctx-item"
              aria-haspopup="menu"
              aria-expanded={logoMenu.subOpen}
              onClick={() => setLogoMenu((m) => (m ? { ...m, subOpen: true } : m))}
              onMouseEnter={() =>
                setLogoMenu((m) => (m && !m.subOpen ? { ...m, subOpen: true } : m))
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") {
                  e.preventDefault();
                  setLogoMenu((m) => (m ? { ...m, subOpen: true } : m));
                }
              }}
            >
              <IconGlobe />
              <span>{t.options}</span>
              <span className="ctx-chevron">
                <IconChevronRight />
              </span>
            </button>
            {logoMenu.subOpen && (
              <div className="ctx-menu ctx-sub" role="menu" aria-label={t.changeLanguage}>
                <div className="ctx-label">{t.changeLanguage}</div>
                {LANGS.map((code) => (
                  <button
                    key={code}
                    role="menuitemradio"
                    aria-checked={lang === code}
                    className="ctx-item ctx-lang-item"
                    onClick={() => {
                      changeLang(code);
                      setLogoMenu(null);
                    }}
                  >
                    {code === "es" ? <FlagES /> : <FlagEN />}
                    <span>{LANG_NAMES[code]}</span>
                    {lang === code && (
                      <span className="ctx-check">
                        <IconCheck />
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- Aviso de actualización ---------- */

/** Retardo antes de consultar si hay una versión nueva (deja pintar la ventana primero). */
const UPDATE_CHECK_DELAY_MS = 1600;
const UPDATE_CHECK_TIMEOUT_MS = 12000;
const UPDATE_DOWNLOAD_TIMEOUT_MS = 300000;
const RELEASES_URL = "https://github.com/rojolelo/csvista/releases/latest";

type UpdateMode = "auto" | "download";

/** Estado del aviso flotante de actualización (no bloqueante). */
type UpdateState =
  | { phase: "available"; mode: UpdateMode; version: string }
  | { phase: "downloading"; version: string; percent: number | null }
  | { phase: "installing"; version: string }
  | { phase: "error"; version: string };

/**
 * Aviso flotante de actualización:
 * - Comprueba una sola vez al montar la app (tras un pequeño retardo) y en silencio.
 * - En modo `auto` (app instalada en Windows) ofrece descargar e instalar;
 *   en modo `download` (portable u otros sistemas) abre GitHub Releases.
 * - Nunca bloquea la edición ni el desplazamiento; se puede aplazar o cerrar.
 */
function UpdateNotice({ t }: { t: Strings }) {
  const [state, setState] = useState<UpdateState | null>(null);
  /** Recurso Update del backend; se cierra al descartar/desmontar si no hay descarga en curso. */
  const updateRef = useRef<Update | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const rawMode = await invoke<"auto" | "download">("update_mode");
          const mode: UpdateMode = rawMode === "auto" ? "auto" : "download";
          const update =
            mode === "auto"
              ? await check({ timeout: UPDATE_CHECK_TIMEOUT_MS })
              : await check({ target: "windows-x86_64", timeout: UPDATE_CHECK_TIMEOUT_MS });
          if (!update) return;
          if (cancelled) {
            void update.close().catch(() => {});
            return;
          }
          updateRef.current = update;
          setState({ phase: "available", mode, version: update.version });
        } catch {
          // Sin conexión, sin actualización, fuera de Tauri o error del plugin: no mostrar nada.
        }
      })();
    }, UPDATE_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (busyRef.current) return; // No cerrar el recurso mientras se descarga/instala.
      const update = updateRef.current;
      updateRef.current = null;
      if (update) void update.close().catch(() => {});
    };
  }, []);

  /** Oculta el aviso y libera el recurso Update (mejor esfuerzo). */
  const dismiss = useCallback(() => {
    setState(null);
    if (busyRef.current) return;
    const update = updateRef.current;
    updateRef.current = null;
    if (update) void update.close().catch(() => {});
  }, []);

  /** Descarga e instala la actualización detectada (solo modo `auto`). */
  const startUpdate = useCallback(async () => {
    const update = updateRef.current;
    if (!update || busyRef.current) return;
    busyRef.current = true;
    const version = update.version;
    let total = 0;
    let received = 0;
    let shownPct = -1;
    setState({ phase: "downloading", version, percent: null });
    try {
      await update.downloadAndInstall(
        (event) => {
          if (event.event === "Started") {
            total = event.data.contentLength ?? 0;
            received = 0;
            shownPct = 0;
            setState({ phase: "downloading", version, percent: total > 0 ? 0 : null });
          } else if (event.event === "Progress") {
            received += event.data.chunkLength;
            if (total > 0) {
              // Hasta 99 %: el texto «Instalando…» llega con el evento Finished.
              const pct = Math.min(99, Math.floor((received / total) * 100));
              if (pct !== shownPct) {
                shownPct = pct;
                setState({ phase: "downloading", version, percent: pct });
              }
            }
          } else if (event.event === "Finished") {
            setState({ phase: "installing", version });
          }
        },
        { timeout: UPDATE_DOWNLOAD_TIMEOUT_MS, restartAfterInstall: true },
      );
      // En Windows el proceso termina al lanzarse el instalador; si se vuelve aquí
      // (otras plataformas o versiones futuras), reiniciar para cargar la versión nueva.
      await relaunch();
    } catch {
      busyRef.current = false;
      setState({ phase: "error", version });
    }
  }, []);

  /** Abre GitHub Releases en el navegador; si se abre bien, descarta el aviso. */
  const openReleases = useCallback(async () => {
    try {
      await openUrl(RELEASES_URL);
      dismiss();
    } catch {
      // Si no se pudo abrir el navegador, el aviso sigue visible para reintentar.
    }
  }, [dismiss]);

  let liveText = "";
  if (state) {
    if (state.phase === "available") liveText = t.updateAvailable(state.version);
    else if (state.phase === "downloading") liveText = t.updateDownloadingIndeterminate;
    else if (state.phase === "installing") liveText = t.updateInstalling;
    else liveText = t.updateErrorTitle;
  }

  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        {liveText}
      </span>
      {state && (
        <div
          className={`update-card${state.phase === "error" ? " is-error" : ""}`}
          role="region"
          aria-label={t.updateAria}
        >
          <span className="update-icon" aria-hidden="true">
            <IconUpdate size={17} />
          </span>
          <div className="update-body">
            {state.phase === "available" && (
              <>
                <div className="update-title">{t.updateAvailable(state.version)}</div>
                <div className="update-sub">
                  {state.mode === "auto"
                    ? t.updateAvailableAutoHint
                    : t.updateAvailableDownloadHint}
                </div>
              </>
            )}

            {state.phase === "downloading" && (
              <>
                <div className="update-title">
                  {state.percent === null
                    ? t.updateDownloadingIndeterminate
                    : t.updateDownloading(state.percent)}
                </div>
                <div
                  className={`update-bar${state.percent === null ? " indeterminate" : ""}`}
                  role="progressbar"
                  aria-label={t.updateProgressAria}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={state.percent ?? undefined}
                >
                  <span
                    style={state.percent !== null ? { width: `${state.percent}%` } : undefined}
                  />
                </div>
              </>
            )}

            {state.phase === "installing" && (
              <>
                <div className="update-title">{t.updateInstalling}</div>
                <div
                  className="update-bar indeterminate"
                  role="progressbar"
                  aria-label={t.updateInstalling}
                >
                  <span />
                </div>
              </>
            )}

            {state.phase === "error" && (
              <>
                <div className="update-title">{t.updateErrorTitle}</div>
                <div className="update-sub">{t.updateErrorHint}</div>
              </>
            )}

            {(state.phase === "available" || state.phase === "error") && (
              <div className="update-actions">
                {state.phase === "available" && state.mode === "auto" ? (
                  <>
                    <button type="button" className="btn-ghost update-later" onClick={dismiss}>
                      {t.updateLater}
                    </button>
                    <button
                      type="button"
                      className="btn-primary update-main"
                      onClick={() => void startUpdate()}
                    >
                      {t.updateNow}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="btn-ghost update-later" onClick={dismiss}>
                      {state.phase === "error" ? t.updateClose : t.updateLater}
                    </button>
                    <button
                      type="button"
                      className="btn-primary update-main"
                      onClick={() => void openReleases()}
                    >
                      {t.updateDownload}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function EmptyState({
  error,
  onOpen,
  t,
  lang,
  onLang,
}: {
  error: string | null;
  onOpen: () => void;
  t: Strings;
  lang: Lang;
  onLang: (lang: Lang) => void;
}) {
  return (
    <div className="empty">
      <div className="empty-inner">
        <h1>
          {t.emptyTitleBefore}
          <span className="ul">
            {t.emptyTitleUnderline}
            <svg viewBox="0 0 200 16" preserveAspectRatio="none" aria-hidden="true">
              <path d="M4 11 C 38 3, 88 2, 128 6 C 154 8.5, 178 9, 196 6" />
            </svg>
          </span>
          {t.emptyTitleAfter}
        </h1>
        <p className="empty-sub">
          {t.emptySubBefore}
          <kbd>Ctrl</kbd> <kbd>O</kbd>
          {t.emptySubAfter}
        </p>
        <button className="btn-primary btn-lg" onClick={onOpen}>
          <IconFolder size={16} />
          {t.openCsv}
          <kbd className="btn-kbd">Ctrl O</kbd>
        </button>
        {error && <div className="empty-error">{error}</div>}
        <dl className="specs">
          <div>
            <dt>{BENCH_1M}</dt>
            <dd>{t.benchLabel(fmtInt(1_000_000, lang))}</dd>
          </div>
          <div>
            <dt>, ; ⇥ |</dt>
            <dd>{t.specDelim}</dd>
          </div>
          <div>
            <dt>UTF-8 · UTF-16 · 1252</dt>
            <dd>{t.specEncoding}</dd>
          </div>
        </dl>
        <div className="lang-picker" role="group" aria-label={t.language}>
          {LANGS.map((code) => (
            <button
              key={code}
              type="button"
              className={`lang-btn${lang === code ? " active" : ""}`}
              aria-pressed={lang === code}
              aria-label={LANG_NAMES[code]}
              title={t.switchLanguageTo(LANG_NAMES[code])}
              onClick={() => onLang(code)}
            >
              {code === "es" ? <FlagES /> : <FlagEN />}
              <span>{LANG_NAMES[code]}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
