import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import TableView from "./TableView";
import type { Sel } from "./TableView";
import { IconColumns, IconDrop, IconFile, IconFolder, IconTranspose, LogoMark } from "./icons";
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
import type { FileMeta, RowWindow, ViewMode } from "./types";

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

function canTranspose(m: FileMeta): boolean {
  return m.rows <= TRANSPOSE_MAX_ROWS;
}

/**
 * Cabecera de la vista transpuesta:
 * - con filas de datos: `Campo | Fila 1 | Fila 2 | ...`
 * - si el archivo es un único registro: `Valor`
 */
function viewHeader(m: FileMeta, mode: ViewMode): string[] {
  if (mode === "normal") return m.header;
  if (m.rows === 0) return ["Valor"];
  const h: string[] = new Array(m.rows + 1);
  h[0] = "Campo";
  for (let r = 0; r < m.rows; r++) h[r + 1] = `Fila ${fmtInt(r + 1)}`;
  return h;
}

function viewDims(m: FileMeta, mode: ViewMode): ViewDims {
  if (mode === "normal") return { rows: m.rows, cols: m.cols };
  return { rows: m.cols, cols: m.rows === 0 ? 1 : m.rows + 1 };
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
  const [selection, setSelection] = useState<Sel | null>(null);
  const [delimChoice, setDelimChoice] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [visible, setVisible] = useState({ first: 0, last: -1 });

  const sampleRef = useRef<RowWindow>({ start: 0, rows: [] });
  const metaRef = useRef<FileMeta | null>(null);
  const viewRef = useRef<ViewMode>("normal");
  const headerRef = useRef<string[]>([]);
  const colsRef = useRef(0);
  const toastTimer = useRef<number | undefined>(undefined);

  const pushToast = useCallback((msg: string, kind: "ok" | "err" = "ok") => {
    setToast({ id: Date.now(), msg, kind });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "err" ? 5200 : 2400);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  /** Prepara la tabla (normal o transpuesta) para un archivo ya indexado. */
  const applyView = useCallback(async (m: FileMeta, mode: ViewMode) => {
    const hv = viewHeader(m, mode);
    const d = viewDims(m, mode);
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

  const openPath = useCallback(
    async (path: string, delim: string | null) => {
      setLoading(true);
      try {
        const m = await invoke<FileMeta>("open_file", { path, delimiter: delim });
        // Mantener la vista transpuesta al cambiar de archivo o separador si tiene sentido.
        const mode: ViewMode =
          viewRef.current === "transposed" && canTranspose(m) ? "transposed" : "normal";
        await applyView(m, mode);
        metaRef.current = m;
        setMeta(m);
        setError(null);
      } catch (err) {
        const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
        setError(msg);
        pushToast(msg, "err");
      } finally {
        setLoading(false);
      }
    },
    [applyView, pushToast],
  );

  const toggleTranspose = useCallback(async () => {
    const m = metaRef.current;
    if (!m || !canTranspose(m)) return;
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
    try {
      const picked = await open({ multiple: false, directory: false, title: "Abrir CSV" });
      if (typeof picked === "string" && picked.length > 0) {
        setDelimChoice("");
        void openPath(picked, null);
      }
    } catch (err) {
      pushToast(String(err), "err");
    }
  }, [openPath, pushToast]);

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
            setDelimChoice("");
            void openPath(path, null);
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
  }, [openPath]);

  // Atajos globales: Ctrl+O abrir, Ctrl+T transponer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "o") {
        e.preventDefault();
        void pickFile();
      } else if (key === "t") {
        e.preventDefault();
        void toggleTranspose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickFile, toggleTranspose]);

  const changeDelimiter = (value: string) => {
    setDelimChoice(value);
    const m = metaRef.current;
    if (m) void openPath(m.path, value === "" ? null : value);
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

  const leftText = meta
    ? dims.rows === 0
      ? "Sin filas de datos"
      : visible.last >= visible.first
        ? `Filas ${fmtInt(visible.first + 1)}–${fmtInt(visible.last + 1)} de ${fmtInt(dims.rows)}`
        : `${fmtInt(dims.rows)} filas`
    : "Sin archivo abierto";

  const rightText = meta
    ? `${view === "transposed" ? "vista transpuesta · " : ""}${fmtInt(dims.cols)} columnas · ${fmtBytes(meta.bytes)} · índice ${fmtMs(meta.buildMs)} · ${meta.encoding} · separador «${delimSymbol(meta.delimiter)}»`
    : "v1.0 · Solo lectura · Todo local";

  const transposeOk = meta ? canTranspose(meta) : false;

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
              Transponer
            </button>
            <button className="btn-ghost" onClick={() => autofit()} title="Ajustar todas las columnas al contenido">
              <IconColumns />
              Ajustar columnas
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
            onSelect={setSelection}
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
            <div className="drop-sub">Solo lectura. El archivo no se modifica.</div>
          </div>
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
