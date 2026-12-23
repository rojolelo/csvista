import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import type { RowWindow, ViewMode } from "./types";
import { fmtInt } from "./lib/format";

export const ROW_H = 30;
export const HEADER_H = 36;

/**
 * Altura máxima del área desplazable (Chromium admite ~33,5 M px). Hasta
 * 1.000.000 de filas el desplazamiento es continuo; por encima, las filas se
 * recorren en saltos proporcionales para que el último registro siga siendo
 * alcanzable.
 */
const MAX_VHEIGHT = 30_000_000;
const OVERSCAN = 10;
const FETCH_BUFFER = 48;
const MAX_RENDER_ROWS = 400;
const MIN_COL_W = 56;
const MAX_COL_W = 720;

export interface Sel {
  row: number;
  col: number;
}

interface EditState {
  row: number;
  col: number;
  value: string;
}

interface Props {
  /** Nombre mostrado del archivo (solo para accesibilidad). */
  name: string;
  view: ViewMode;
  rows: number;
  cols: number;
  header: string[];
  widths: number[];
  numericCols: boolean[];
  gutterW: number;
  initialWindow: RowWindow;
  selection: Sel | null;
  /** Permite editar celdas (solo vista normal). */
  canEdit: boolean;
  /** Filas con cambios pendientes: fila → columnas editadas. */
  editedRows: ReadonlyMap<number, ReadonlySet<number>>;
  /** Cambia tras guardar para volver a pedir las filas al backend. */
  reloadToken: number;
  /** Al cambiar `nonce`, desplaza hasta `row` y (si `edit`) edita su primera celda. */
  reveal: { row: number; nonce: number; edit: boolean };
  /** Clic derecho sobre una celda: (fila, columna, x, y) en coordenadas de pantalla. */
  onCellMenu: (row: number, col: number, x: number, y: number) => void;
  onSelect: (s: Sel | null) => void;
  onCellEdited: (row: number, col: number, edited: boolean) => void;
  onResizeColumn: (col: number, w: number) => void;
  onAutofit: (col: number) => void;
  onVisibleRange: (first: number, last: number) => void;
  onToast: (msg: string, kind?: "ok" | "err") => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Respaldo para webviews sin permiso de portapapeles.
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

interface RowViewProps {
  r: number;
  cells: string[];
  top: number;
  width: number;
  gutterW: number;
  gutterLabel: string;
  widths: number[];
  numericCols: boolean[];
  /** Columna seleccionada en esta fila, o -1 si la fila no está seleccionada. */
  selectedCol: number;
  /** Columnas con cambios sin guardar en esta fila. */
  editedCols: ReadonlySet<number> | null;
  /** Columna en edición en esta fila, o -1. */
  editingCol: number;
  editValue: string;
  editInputRef: RefObject<HTMLInputElement | null>;
  onCellDown: (row: number, col: number) => void;
  onCellDoubleClick: (row: number, col: number) => void;
  onCellMenu: (row: number, col: number, x: number, y: number) => void;
  onEditChange: (value: string) => void;
  onEditKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  onEditBlur: () => void;
}

/**
 * Fila memorizada: al desplazarse solo se montan las filas nuevas y no se
 * vuelven a renderizar las que ya estaban (importante con muchas columnas,
 * p. ej. en la vista transpuesta).
 */
const RowView = memo(function RowView({
  r,
  cells,
  top,
  width,
  gutterW,
  gutterLabel,
  widths,
  numericCols,
  selectedCol,
  editedCols,
  editingCol,
  editValue,
  editInputRef,
  onCellDown,
  onCellDoubleClick,
  onCellMenu,
  onEditChange,
  onEditKeyDown,
  onEditBlur,
}: RowViewProps) {
  const rowSelected = selectedCol >= 0;
  return (
    <div
      role="row"
      className={`row${r % 2 === 1 ? " alt" : ""}${rowSelected ? " selrow" : ""}`}
      style={{ top, width, height: ROW_H }}
    >
      <div className="gutter" style={{ width: gutterW }}>
        {gutterLabel}
      </div>
      {widths.map((w, c) => {
        const selected = selectedCol === c;
        const editing = editingCol === c;
        const edited = editedCols?.has(c) ?? false;
        const value = cells[c] ?? "";
        return (
          <div
            key={c}
            role="gridcell"
            aria-selected={selected}
            className={`cell${numericCols[c] ? " num" : ""}${selected ? " sel" : ""}${edited ? " edited" : ""}${editing ? " editing" : ""}`}
            style={{ width: w }}
            title={value.length > 0 && !editing ? value : undefined}
            onMouseDown={(e) => {
              if (editing) return;
              if (e.button === 2) {
                // Clic derecho: seleccionar y abrir el menú contextual de la fila.
                e.preventDefault();
                onCellDown(r, c);
                onCellMenu(r, c, e.clientX, e.clientY);
                return;
              }
              if (e.button !== 0) return;
              e.preventDefault();
              onCellDown(r, c);
            }}
            onDoubleClick={() => {
              if (!editing) onCellDoubleClick(r, c);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!editing) onCellMenu(r, c, e.clientX, e.clientY);
            }}
          >
            {editing ? (
              <input
                ref={editInputRef}
                className="cell-input"
                value={editValue}
                onChange={(e) => onEditChange(e.target.value)}
                onKeyDown={onEditKeyDown}
                onBlur={onEditBlur}
                spellCheck={false}
                autoComplete="off"
                aria-label="Editar valor"
              />
            ) : (
              <span className="cell-text">{value}</span>
            )}
          </div>
        );
      })}
    </div>
  );
});

export default function TableView({
  name,
  view,
  rows,
  cols,
  header,
  widths,
  numericCols,
  gutterW,
  initialWindow,
  selection,
  canEdit,
  editedRows,
  reloadToken,
  reveal,
  onCellMenu,
  onSelect,
  onCellEdited,
  onResizeColumn,
  onAutofit,
  onVisibleRange,
  onToast,
}: Props) {
  const fetchCmd = view === "transposed" ? "get_transposed" : "get_rows";

  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewportH, setViewportH] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [data, setData] = useState<RowWindow>(initialWindow);
  const dataRef = useRef<RowWindow>(initialWindow);
  const reqRef = useRef(0);
  const rafRef = useRef(0);

  // ---- Edición de celdas ----
  const [editing, setEditing] = useState<EditState | null>(null);
  const editingRef = useRef<EditState | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const editingKey = editing ? `${editing.row}:${editing.col}` : "";

  useEffect(() => {
    if (!editingKey) return;
    const inp = editInputRef.current;
    if (inp) {
      inp.focus();
      inp.select();
    }
  }, [editingKey]);

  // ---- Geometría ----
  const totalVirtual = rows * ROW_H;
  const scale = totalVirtual > MAX_VHEIGHT ? totalVirtual / MAX_VHEIGHT : 1;
  const scaled = scale > 1;
  const totalHeight = totalVirtual / scale;
  const totalWidth = gutterW + widths.reduce((a, b) => a + b, 0);
  const viewH = Math.max(0, viewportH - HEADER_H);
  const visCap = Math.max(1, Math.floor(viewH / ROW_H));

  // Modo continuo (scale = 1): coordenada lógica = scrollTop.
  // Modo proporcional (scale > 1): el scroll se asigna a una fila inicial y
  // se muestran ventanas consecutivas de filas a 30 px, ancladas al viewport.
  const logicalTop = scrollTop * scale;
  const firstVis = useMemo(() => {
    if (rows === 0 || viewH === 0) return 0;
    if (!scaled) return clamp(Math.floor(logicalTop / ROW_H), 0, rows - 1);
    // Proporcional: 0 arriba del todo, `rows - visCap` al final del scroll.
    const span = Math.max(0, rows - visCap);
    const maxScroll = Math.max(0, totalHeight - viewH);
    if (span === 0 || maxScroll === 0) return 0;
    return clamp(Math.round(clamp(scrollTop / maxScroll, 0, 1) * span), 0, span);
  }, [rows, viewH, scaled, logicalTop, visCap, totalHeight, scrollTop]);
  const lastVis = useMemo(() => {
    if (rows === 0 || viewH === 0) return -1;
    if (scaled) return Math.min(rows - 1, firstVis + visCap - 1);
    return clamp(Math.ceil((logicalTop + viewH) / ROW_H) - 1, 0, rows - 1);
  }, [rows, viewH, logicalTop, scaled, firstVis, visCap]);

  // ---- Tamaño del viewport ----
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportH(el.clientHeight);
    el.focus({ preventScroll: true });
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- Recarga tras guardar (sin perder la posición del scroll) ----
  useEffect(() => {
    if (reloadToken === 0) return;
    reqRef.current += 1;
    const empty: RowWindow = { start: 0, rows: [] };
    dataRef.current = empty;
    setData(empty);
  }, [reloadToken]);

  // ---- Carga perezosa de la ventana de filas visible ----
  useEffect(() => {
    if (rows === 0 || viewH === 0 || lastVis < firstVis) return;
    const cur = dataRef.current;
    const curEnd = cur.start + cur.rows.length - 1;
    if (cur.rows.length > 0 && firstVis >= cur.start && lastVis <= curEnd) return;

    const visibleCount = lastVis - firstVis + 1;
    const margin = Math.max(
      0,
      Math.min(FETCH_BUFFER, Math.floor((500 - visibleCount) / 2)),
    );
    const start = Math.max(0, firstVis - margin);
    const end = Math.min(rows, lastVis + 1 + margin);
    const count = end - start;
    if (count <= 0) return;

    const id = ++reqRef.current;
    invoke<RowWindow>(fetchCmd, { start, count })
      .then((w) => {
        if (reqRef.current !== id) return;
        dataRef.current = w;
        setData(w);
      })
      .catch((e) => onToast(String(e), "err"));
  }, [firstVis, lastVis, rows, viewH, onToast, fetchCmd, reloadToken]);

  useEffect(() => {
    onVisibleRange(firstVis, lastVis);
  }, [firstVis, lastVis, onVisibleRange]);

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  // ---- Scroll ----
  const onScroll = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const el = scrollRef.current;
      if (el) setScrollTop(el.scrollTop);
    });
  }, []);

  // ---- Navegación con teclado ----
  const scrollCellIntoView = useCallback(
    (r: number, c: number) => {
      const el = scrollRef.current;
      if (!el) return;
      const vh = Math.max(1, el.clientHeight - HEADER_H);
      const s = el.scrollTop;
      if (!scaled) {
        const top = r * ROW_H;
        const bottom = top + ROW_H;
        let next = s;
        if (top < s) next = Math.floor(top);
        else if (bottom > s + vh) next = Math.ceil(bottom - vh);
        if (next !== s) el.scrollTop = Math.max(0, next);
      } else {
        const cap = Math.max(1, Math.floor(vh / ROW_H));
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        const span = Math.max(0, rows - cap);
        const curFirst =
          span === 0 || maxScroll === 0
            ? 0
            : Math.round(clamp(s / maxScroll, 0, 1) * span);
        if (r < curFirst || r > curFirst + cap - 1) {
          const f = clamp(r - Math.floor(cap / 2), 0, span);
          el.scrollTop = span === 0 || maxScroll === 0 ? 0 : Math.round((f / span) * maxScroll);
        }
      }

      const sl = el.scrollLeft;
      let left = gutterW;
      for (let i = 0; i < c; i++) left += widths[i] ?? 0;
      const right = left + (widths[c] ?? 0);
      let nextSl = sl;
      if (left < sl + gutterW) nextSl = left - gutterW;
      else if (right > sl + el.clientWidth)
        nextSl = Math.min(right - el.clientWidth, left - gutterW);
      if (nextSl !== sl) el.scrollLeft = Math.max(0, nextSl);
    },
    [scaled, rows, gutterW, widths],
  );

  const moveSel = useCallback(
    (r: number, c: number) => {
      const nr = clamp(r, 0, Math.max(0, rows - 1));
      const nc = clamp(c, 0, Math.max(0, cols - 1));
      onSelect({ row: nr, col: nc });
      scrollCellIntoView(nr, nc);
    },
    [rows, cols, onSelect, scrollCellIntoView],
  );

  const commitEdit = useCallback(
    async (row: number, col: number, value: string) => {
      try {
        const isEdited = await invoke<boolean>("set_cell", { row, col, value });
        // Reflejar el valor en la ventana cargada (el backend ya lo tiene).
        const cur = dataRef.current;
        const ri = row - cur.start;
        if (ri >= 0 && ri < cur.rows.length && cur.rows[ri][col] !== value) {
          const nextRows = cur.rows.slice();
          const nextRow = nextRows[ri].slice();
          nextRow[col] = value;
          nextRows[ri] = nextRow;
          const next: RowWindow = { start: cur.start, rows: nextRows };
          dataRef.current = next;
          setData(next);
        }
        onCellEdited(row, col, isEdited);
      } catch (err) {
        onToast(typeof err === "string" ? err : "No se pudo guardar el cambio", "err");
      }
    },
    [onCellEdited, onToast],
  );

  const beginEdit = useCallback(
    (r: number, c: number): boolean => {
      if (!canEdit) return false;
      const cur = dataRef.current;
      const value = cur.rows[r - cur.start]?.[c];
      if (value === undefined) return false;
      const e: EditState = { row: r, col: c, value };
      editingRef.current = e;
      setEditing(e);
      scrollCellIntoView(r, c);
      return true;
    },
    [canEdit, scrollCellIntoView],
  );

  const finishEdit = useCallback(
    (commit: boolean, move?: { row: number; col: number }) => {
      const e = editingRef.current;
      if (!e) return;
      editingRef.current = null;
      setEditing(null);
      scrollRef.current?.focus({ preventScroll: true });
      if (commit) void commitEdit(e.row, e.col, e.value);
      if (move) moveSel(move.row, move.col);
    },
    [commitEdit, moveSel],
  );

  const onEditChange = useCallback((value: string) => {
    const e = editingRef.current;
    if (!e) return;
    const ne = { ...e, value };
    editingRef.current = ne;
    setEditing(ne);
  }, []);

  const onEditKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        finishEdit(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finishEdit(false);
      } else if (e.key === "Tab") {
        e.preventDefault();
        const cur = editingRef.current;
        if (!cur) return;
        finishEdit(true, { row: cur.row, col: cur.col + (e.shiftKey ? -1 : 1) });
      }
    },
    [finishEdit],
  );

  const onEditBlur = useCallback(() => {
    finishEdit(true);
  }, [finishEdit]);

  const onCellDoubleClick = useCallback(
    (r: number, c: number) => {
      beginEdit(r, c);
    },
    [beginEdit],
  );

  // Tras insertar/duplicar una fila: desplazarse hasta ella y (si toca)
  // editarla cuando lleguen sus datos.
  const pendingRevealRef = useRef<{ row: number; edit: boolean } | null>(null);
  useEffect(() => {
    if (reveal.nonce === 0) return;
    pendingRevealRef.current = { row: reveal.row, edit: reveal.edit };
    scrollCellIntoView(reveal.row, 0);
  }, [reveal, scrollCellIntoView]);

  useEffect(() => {
    const pr = pendingRevealRef.current;
    if (pr === null) return;
    // Ojo: `data` puede ser todavía la ventana anterior; la vigente está en dataRef.
    const cur = dataRef.current;
    if (pr.row < cur.start || pr.row >= cur.start + cur.rows.length) return;
    if (pr.edit) {
      if (beginEdit(pr.row, 0)) pendingRevealRef.current = null;
    } else {
      pendingRevealRef.current = null;
      scrollRef.current?.focus({ preventScroll: true });
    }
  }, [data, beginEdit]);

  const onCellDown = useCallback(
    (r: number, c: number) => {
      onSelect({ row: r, col: c });
      scrollRef.current?.focus({ preventScroll: true });
    },
    [onSelect],
  );

  const copyCell = useCallback(
    async (row: number, col: number) => {
      try {
        const cur = dataRef.current;
        let value: string | undefined;
        if (row >= cur.start && row < cur.start + cur.rows.length) {
          value = cur.rows[row - cur.start]?.[col] ?? "";
        } else {
          const w = await invoke<RowWindow>(fetchCmd, { start: row, count: 1 });
          value = w.rows[0]?.[col] ?? "";
        }
        await writeClipboard(value);
        if (value.length === 0) onToast("Celda vacía copiada");
        else if (value.length > 42) onToast("Celda copiada");
        else onToast(`Copiado: «${value}»`);
      } catch {
        onToast("No se pudo copiar al portapapeles", "err");
      }
    },
    [onToast, fetchCmd],
  );

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (mod && key.toLowerCase() === "c") {
      if (selection) {
        e.preventDefault();
        void copyCell(selection.row, selection.col);
      }
      return;
    }
    // Tecla Menú o Shift+F10: menú contextual de la celda seleccionada.
    if (selection && (key === "ContextMenu" || (e.shiftKey && key === "F10"))) {
      e.preventDefault();
      const el = scrollRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        let left = gutterW;
        for (let i = 0; i < selection.col; i++) left += widths[i] ?? 0;
        const rowTop = scaled
          ? (selection.row - firstVis) * ROW_H
          : selection.row * ROW_H - scrollTop;
        onCellMenu(
          selection.row,
          selection.col,
          rect.left + left - el.scrollLeft + 24,
          rect.top + HEADER_H + rowTop + ROW_H,
        );
      }
      return;
    }
    if (rows === 0) return;
    if (!selection) {
      if (
        ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "PageUp", "Home", "End", "Enter"].includes(key)
      ) {
        e.preventDefault();
        moveSel(0, 0);
      }
      return;
    }
    if (canEdit && (key === "Enter" || key === "F2")) {
      e.preventDefault();
      beginEdit(selection.row, selection.col);
      return;
    }
    const page = Math.max(1, Math.floor(viewH / ROW_H) - 1);
    let next: Sel;
    switch (key) {
      case "ArrowDown":
        next = { row: selection.row + 1, col: selection.col };
        break;
      case "ArrowUp":
        next = { row: selection.row - 1, col: selection.col };
        break;
      case "ArrowRight":
        next = { row: selection.row, col: selection.col + 1 };
        break;
      case "ArrowLeft":
        next = { row: selection.row, col: selection.col - 1 };
        break;
      case "PageDown":
        next = { row: selection.row + page, col: selection.col };
        break;
      case "PageUp":
        next = { row: selection.row - page, col: selection.col };
        break;
      case "Home":
        next = mod ? { row: 0, col: 0 } : { row: selection.row, col: 0 };
        break;
      case "End":
        next = mod ? { row: rows - 1, col: cols - 1 } : { row: selection.row, col: cols - 1 };
        break;
      case "Enter":
        // Solo se llega aquí cuando la edición no está disponible.
        next = { row: selection.row + 1, col: selection.col };
        break;
      case "Escape":
        e.preventDefault();
        onSelect(null);
        return;
      default:
        return;
    }
    e.preventDefault();
    moveSel(next.row, next.col);
  };

  // ---- Redimensionar columnas ----
  const startResize = (col: number) => (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widths[col] ?? 88;
    document.body.classList.add("col-resizing");
    const onMove = (ev: PointerEvent) => {
      const w = Math.round(clamp(startW + ev.clientX - startX, MIN_COL_W, MAX_COL_W));
      onResizeColumn(col, w);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("col-resizing");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // ---- Filas visibles ----
  const rendered: { r: number; cells: string[]; top: number }[] = [];
  if (rows > 0 && viewH > 0 && lastVis >= firstVis) {
    const from = Math.max(firstVis - OVERSCAN, data.start);
    const to = Math.min(
      lastVis + OVERSCAN,
      data.start + data.rows.length - 1,
      firstVis + MAX_RENDER_ROWS - 1,
      rows - 1,
    );
    for (let r = from; r <= to; r++) {
      const top = scaled ? scrollTop + (r - firstVis) * ROW_H : r * ROW_H;
      rendered.push({ r, cells: data.rows[r - data.start], top });
    }
  }

  return (
    <div
      ref={scrollRef}
      className="sheet"
      tabIndex={0}
      role="grid"
      aria-label={`Contenido de ${name}`}
      aria-rowcount={rows + 1}
      aria-colcount={cols + 1}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
      onMouseDown={() => scrollRef.current?.focus({ preventScroll: true })}
    >
      <div className="sheet-inner" style={{ width: totalWidth, height: HEADER_H + totalHeight }}>
        <div className="sheet-head" style={{ height: HEADER_H }}>
          <div className="hgutter" style={{ width: gutterW }} />
          {header.map((label, c) => (
            <div
              key={c}
              className={`hcell${numericCols[c] ? " num" : ""}`}
              style={{ width: widths[c] }}
              title={label}
            >
              <span className="hlabel">{label}</span>
              <div
                className="hresize"
                role="separator"
                aria-orientation="vertical"
                aria-label={`Cambiar ancho de ${label}`}
                onPointerDown={startResize(c)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onAutofit(c);
                }}
              />
            </div>
          ))}
        </div>

        <div className="rows" style={{ height: totalHeight }}>
          {rendered.map(({ r, cells, top }) => {
            const isEditingRow = editing !== null && editing.row === r;
            return (
              <RowView
                key={r}
                r={r}
                cells={cells}
                top={top}
                width={totalWidth}
                gutterW={gutterW}
                gutterLabel={fmtInt(r + 1)}
                widths={widths}
                numericCols={numericCols}
                selectedCol={selection && selection.row === r ? selection.col : -1}
                editedCols={editedRows.get(r) ?? null}
                editingCol={isEditingRow ? editing.col : -1}
                editValue={isEditingRow ? editing.value : ""}
                editInputRef={editInputRef}
                onCellDown={onCellDown}
                onCellDoubleClick={onCellDoubleClick}
                onCellMenu={onCellMenu}
                onEditChange={onEditChange}
                onEditKeyDown={onEditKeyDown}
                onEditBlur={onEditBlur}
              />
            );
          })}
          {rows === 0 && (
            <div className="no-rows">Este archivo solo tiene cabecera: no hay filas de datos.</div>
          )}
        </div>
      </div>
    </div>
  );
}
