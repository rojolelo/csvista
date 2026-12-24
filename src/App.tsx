import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open } from "@tauri-apps/plugin-dialog";
import TableView from "./TableView";
import {
  IconColumns,
  IconCopy,
  IconDrop,
  IconFile,
  IconFolder,
  IconPlus,
  IconSave,
  IconTranspose,
  IconTrash,
  LogoMark,
} from "./icons";
import {
  DELIM_OPTIONS,
  computeWidths,
  detectNumericColumns,
  delimName,
  delimSymbol,
  fmtBytes,
  fmtInt,
  fmtMs,
  gutterWidth,
} from "./lib/format";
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
function viewHeader(m: FileMeta, mode: ViewMode, totalRows: number): string[] {
  if (mode === "normal") return m.header;
  if (totalRows === 0) return ["Valor"];
  const h: string[] = new Array(totalRows + 1);
  h[0] = "Campo";
  for (let r = 0; r < totalRows; r++) h[r + 1] = `Fila ${fmtInt(r + 1)}`;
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

  /** Prepara la tabla (normal o transpuesta) para un archivo ya indexado. */
  const applyView = useCallback(async (m: FileMeta, mode: ViewMode) => {
    const totalRows = m.rows + opsRef.current.inserted - opsRef.current.deleted;
    const hv = viewHeader(m, mode, totalRows);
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

  const confirmDiscard = useCallback(async (): Promise<boolean> => {
    const n = editedRef.current.size + opsRef.current.inserted + opsRef.current.deleted;
    if (n === 0) return true;
    try {
      return await ask(
        `Tienes ${n} ${n === 1 ? "cambio" : "cambios"} sin guardar. ¿Descartarlos?`,
        { title: "CSVista", kind: "warning", okLabel: "Descartar", cancelLabel: "Cancelar" },
      );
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
      pushToast("Cambios guardados");
    } catch (err) {
      const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      pushToast(msg, "err");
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
        const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
        pushToast(msg, "err");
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
        const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
        pushToast(msg, "err");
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
        const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
        pushToast(msg, "err");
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
    setRowMenu({ kind: "cell", row, col, x: p.x, y: p.y });
  }, []);

  const openRowMenu = useCallback((row: number, x: number, y: number) => {
    if (viewRef.current !== "normal") return;
    setSelection({ anchorRow: row, anchorCol: 0, focusRow: row, focusCol: 0, kind: "row" });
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
      try {
        if (kind === "row") {
          const w = await invoke<RowWindow>("get_rows", { start: row, count: 1 });
          const vals = w.rows[0] ?? [];
          setInternalClipboard([vals]);
          await writeClipboardText(matrixToTsv([vals]));
          pushToast("Fila copiada");
        } else {
          const cmd = viewRef.current === "transposed" ? "get_transposed" : "get_rows";
          const w = await invoke<RowWindow>(cmd, { start: row, count: 1 });
          const value = w.rows[0]?.[col] ?? "";
          setInternalClipboard([[value]]);
          await writeClipboardText(value);
          if (value.length === 0) pushToast("Celda vacía copiada");
          else if (value.length > 42) pushToast("Celda copiada");
          else pushToast(`Copiado: «${value}»`);
        }
      } catch {
        pushToast("No se pudo copiar al portapapeles", "err");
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
        const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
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
      const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      pushToast(msg, "err");
    } finally {
      setLoading(false);
    }
  }, [applyView, pushToast]);

  const pickFile = useCallback(async () => {
    if (!(await confirmDiscard())) return;
    try {
      const picked = await open({ multiple: false, directory: false, title: "Abrir CSV" });
      if (typeof picked === "string" && picked.length > 0) {
        setDelimChoice("");
        void openPath(picked, null);
      }
    } catch (err) {
      pushToast(String(err), "err");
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
        pushToast("Nada que deshacer");
        return;
      }
      if (viewRef.current === "transposed") {
        applyHistoryResult(res);
        await applyView(metaRef.current, "transposed");
      } else {
        applyHistoryResult(res);
      }
      pushToast("Deshecho");
    } catch (err) {
      const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      pushToast(msg, "err");
    }
  }, [applyHistoryResult, applyView, loading, pushToast]);

  const redo = useCallback(async () => {
    if (!metaRef.current || loading) return;
    try {
      const res = await invoke<HistoryResult>("redo");
      if (!res.changed) {
        pushToast("Nada que rehacer");
        return;
      }
      if (viewRef.current === "transposed") {
        applyHistoryResult(res);
        await applyView(metaRef.current, "transposed");
      } else {
        applyHistoryResult(res);
      }
      pushToast("Rehecho");
    } catch (err) {
      const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
      pushToast(msg, "err");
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
          const discard = await ask(
            `Tienes ${n} ${n === 1 ? "cambio" : "cambios"} sin guardar. ¿Cerrar sin guardar?`,
            { title: "CSVista", kind: "warning", okLabel: "Cerrar sin guardar", cancelLabel: "Cancelar" },
          );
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
      ? "Sin filas de datos"
      : visible.last >= visible.first
        ? `Filas ${fmtInt(visible.first + 1)}–${fmtInt(visible.last + 1)} de ${fmtInt(dims.rows)}`
        : `${fmtInt(dims.rows)} filas`
    : "Sin archivo abierto";

  const dirty = edited.size + ops.inserted + ops.deleted;
  const leftText =
    dirty > 0
      ? `${baseLeft} · ${fmtInt(dirty)} ${dirty === 1 ? "cambio" : "cambios"} sin guardar`
      : baseLeft;

  const rightText = meta
    ? `${view === "transposed" ? "vista transpuesta · " : ""}${fmtInt(dims.cols)} columnas · ${fmtBytes(meta.bytes)} · índice ${fmtMs(meta.buildMs)} · ${meta.encoding} · separador «${delimSymbol(meta.delimiter)}»`
    : "v1.2 · Todo local · Sin nube";

  const totalRowsNow = meta ? meta.rows + ops.inserted - ops.deleted : 0;
  const transposeOk = meta ? canTranspose(totalRowsNow) : false;

  return (
    <div className="app" onContextMenu={(e) => e.preventDefault()}>
      <header className="bar">
        <div className="brand" aria-label="CSVista">
          <LogoMark size={24} />
          <span className="brand-name">CSVista</span>
        </div>
        <span className="bar-sep" aria-hidden="true" />
        <button className="btn-primary" onClick={() => void pickFile()} title="Abrir un archivo CSV (Ctrl+O)">
          <IconFolder />
          Abrir CSV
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
            title="Guardar los cambios en el archivo (Ctrl+S)"
          >
            <IconSave />
            Guardar
            <span className="save-count">{fmtInt(dirty)}</span>
            <kbd className="btn-kbd">Ctrl S</kbd>
          </button>
        )}
        <div className="bar-spacer" />
        {meta && (
          <>
            <label className="field">
              <span className="field-label">Separador</span>
              <span className="select-wrap">
                <select
                  value={delimChoice}
                  onChange={(e) => changeDelimiter(e.target.value)}
                  aria-label="Separador de campos"
                >
                  <option value="">Auto ({delimName(meta.delimiter)})</option>
                  {DELIM_OPTIONS.map((o) => (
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
                    ? "Volver a la vista normal (Ctrl+T)"
                    : "Ver cada columna como una fila, cómodo para archivos con pocas filas (Ctrl+T)"
                  : `Solo disponible para archivos con hasta ${TRANSPOSE_MAX_ROWS} filas de datos`
              }
            >
              <IconTranspose />
              <span className="btn-label">Transponer</span>
            </button>
            <button className="btn-ghost" onClick={() => autofit()} title="Ajustar todas las columnas al contenido">
              <IconColumns />
              <span className="btn-label">Ajustar columnas</span>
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
            gutterW={gutterWidth(dims.rows)}
            initialWindow={initial}
            selection={selection}
            canEdit={view === "normal"}
            editedRows={view === "normal" ? editedRows : EMPTY_EDIT_ROWS}
            reloadToken={reloadToken}
            reveal={reveal}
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
          <EmptyState error={error} onOpen={() => void pickFile()} />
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

      {dragOver && (
        <div className="drop">
          <div className="drop-box">
            <IconDrop />
            <div className="drop-title">Suelta el CSV para verlo</div>
            <div className="drop-sub">Se abrirá en CSVista. Nada sale de tu equipo.</div>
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
            <span>{rowMenu.kind === "row" ? "Copiar fila" : "Copiar valor"}</span>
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
                <span>Insertar fila arriba</span>
              </button>
              <button
                role="menuitem"
                className="ctx-item"
                onClick={() => void insertRowAt(rowMenu.row + 1)}
              >
                <IconPlus />
                <span>Insertar fila abajo</span>
              </button>
              <button
                role="menuitem"
                className="ctx-item"
                onClick={() => void duplicateRowAt(rowMenu.row)}
              >
                <IconCopy />
                <span>Duplicar fila</span>
              </button>
              <div className="ctx-sep" role="separator" />
              <button
                role="menuitem"
                className="ctx-item"
                onClick={() => void deleteRows(rowMenu.row, 1)}
              >
                <IconTrash />
                <span>Eliminar fila</span>
                <span className="ctx-key">Supr</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function EmptyState({ error, onOpen }: { error: string | null; onOpen: () => void }) {
  return (
    <div className="empty">
      <div className="empty-inner">
        <h1>
          Echa un{" "}
          <span className="ul">
            vistazo
            <svg viewBox="0 0 200 16" preserveAspectRatio="none" aria-hidden="true">
              <path d="M4 11 C 38 3, 88 2, 128 6 C 154 8.5, 178 9, 196 6" />
            </svg>
          </span>{" "}
          a tu CSV.
        </h1>
        <p className="empty-sub">
          Arrastra un archivo aquí o pulsa <kbd>Ctrl</kbd> <kbd>O</kbd>. Se indexa en tu equipo y aparece
          al instante, aunque tenga millones de filas.
        </p>
        <button className="btn-primary btn-lg" onClick={onOpen}>
          <IconFolder size={16} />
          Abrir CSV
          <kbd className="btn-kbd">Ctrl O</kbd>
        </button>
        {error && <div className="empty-error">{error}</div>}
        <dl className="specs">
          <div>
            <dt>{BENCH_1M}</dt>
            <dd>en indexar 1.000.000 de filas</dd>
          </div>
          <div>
            <dt>, ; ⇥ |</dt>
            <dd>separador detectado solo</dd>
          </div>
          <div>
            <dt>UTF-8 · UTF-16 · 1252</dt>
            <dd>se detectan solas</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
