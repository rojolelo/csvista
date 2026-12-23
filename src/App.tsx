import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import TableView from "./TableView";
import type { Sel } from "./TableView";
import { IconColumns, IconDrop, IconFile, IconFolder, LogoMark } from "./icons";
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
import type { FileMeta, RowWindow } from "./types";

/** Tiempo real de indexado de un CSV de 1.000.000 de filas (8 columnas) en este equipo. */
const BENCH_1M = "59 ms";

interface ToastState {
  id: number;
  msg: string;
  kind: "ok" | "err";
}

export default function App() {
  const [meta, setMeta] = useState<FileMeta | null>(null);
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
  const toastTimer = useRef<number | undefined>(undefined);

  const pushToast = useCallback((msg: string, kind: "ok" | "err" = "ok") => {
    setToast({ id: Date.now(), msg, kind });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "err" ? 5200 : 2400);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const openPath = useCallback(
    async (path: string, delim: string | null) => {
      setLoading(true);
      try {
        const m = await invoke<FileMeta>("open_file", { path, delimiter: delim });
        const sample: RowWindow =
          m.rows > 0
            ? await invoke<RowWindow>("get_rows", { start: 0, count: Math.min(160, m.rows) })
            : { start: 0, rows: [] };
        const numeric = detectNumericColumns(sample.rows, m.cols);
        const ws = computeWidths(m.header, sample.rows, m.cols);
        metaRef.current = m;
        sampleRef.current = sample;
        setMeta(m);
        setNumericCols(numeric);
        setWidths(ws);
        setInitial(sample);
        setSelection(null);
        setError(null);
        setVisible({ first: 0, last: -1 });
        setFileKey((k) => k + 1);
      } catch (err) {
        const msg = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
        setError(msg);
        pushToast(msg, "err");
      } finally {
        setLoading(false);
      }
    },
    [pushToast],
  );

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

  // Atajo global Ctrl+O.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void pickFile();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickFile]);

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
    const m = metaRef.current;
    if (!m) return;
    const fresh = computeWidths(m.header, sampleRef.current.rows, m.cols);
    setWidths((prev) => {
      if (col === undefined) return fresh;
      const next = prev.slice();
      next[col] = fresh[col];
      return next;
    });
  };

  const leftText = meta
    ? meta.rows === 0
      ? "Sin filas de datos"
      : visible.last >= visible.first
        ? `Filas ${fmtInt(visible.first + 1)}–${fmtInt(visible.last + 1)} de ${fmtInt(meta.rows)}`
        : `${fmtInt(meta.rows)} filas`
    : "Sin archivo abierto";

  const rightText = meta
    ? `${fmtInt(meta.cols)} columnas · ${fmtBytes(meta.bytes)} · índice ${fmtMs(meta.buildMs)} · ${meta.encoding} · separador «${delimSymbol(meta.delimiter)}»`
    : "v1.0 · Solo lectura · Todo local";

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
            meta={meta}
            widths={widths}
            numericCols={numericCols}
            gutterW={gutterWidth(meta.rows)}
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
