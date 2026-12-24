import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CellChange, RowWindow, Selection, ViewMode } from "./types";
import { fmtInt } from "./lib/format";
import { errText, type Lang, type Strings } from "./i18n";
import {
  getInternalClipboard,
  matrixToTsv,
  parseTsv,
  setInternalClipboard,
  writeClipboardText,
} from "./lib/clipboard";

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
  selection: Selection | null;
  /** Permite editar celdas (solo vista normal). */
  canEdit: boolean;
  /** Filas con cambios pendientes: fila → columnas editadas. */
  editedRows: ReadonlyMap<number, ReadonlySet<number>>;
  /** Cambia tras guardar para volver a pedir las filas al backend. */
  reloadToken: number;
  /** Al cambiar `nonce`, desplaza hasta `row` y (si `edit`) edita su primera celda. */
  reveal: { row: number; nonce: number; edit: boolean };
  /** Idioma activo (para dar formato a números) y sus traducciones. */
  lang: Lang;
  t: Strings;
  onSelect: (s: Selection | null) => void;
  onCellsEdited: (changes: { row: number; col: number; edited: boolean }[]) => void;
  /** Clic derecho sobre una celda: (fila, columna, x, y) en coordenadas de pantalla. */
  onCellMenu: (row: number, col: number, x: number, y: number) => void;
  /** Clic derecho sobre el número de fila. */
  onRowMenu: (row: number, x: number, y: number) => void;
  /** Elimina filas (tecla Supr con filas seleccionadas). */
  onDeleteRows: (start: number, count: number) => void;
  /** Descarta una fila insertada vacía (Escape); devuelve si la quitó. */
  onDiscardEmptyRow: (row: number) => Promise<boolean>;
  onResizeColumn: (col: number, w: number) => void;
  onAutofit: (col: number) => void;
  onVisibleRange: (first: number, last: number) => void;
  onToast: (msg: string, kind?: "ok" | "err") => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Rectángulo inclusivo de filas/columnas que abarca una selección. */
function rectOf(sel: Selection, rows: number, cols: number) {
  const maxR = Math.max(0, rows - 1);
  const maxC = Math.max(0, cols - 1);
  if (sel.kind === "row") {
    const a = clamp(sel.anchorRow, 0, maxR);
    const b = clamp(sel.focusRow, 0, maxR);
    return { r0: Math.min(a, b), r1: Math.max(a, b), c0: 0, c1: maxC };
  }
  const ar = clamp(sel.anchorRow, 0, maxR);
  const fr = clamp(sel.focusRow, 0, maxR);
  const ac = clamp(sel.anchorCol, 0, maxC);
  const fc = clamp(sel.focusCol, 0, maxC);
  return {
    r0: Math.min(ar, fr),
    r1: Math.max(ar, fr),
    c0: Math.min(ac, fc),
    c1: Math.max(ac, fc),
  };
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
  /** Columnas con cambios sin guardar en esta fila. */
  editedCols: ReadonlySet<number> | null;
  /** Columna en edición en esta fila, o -1. */
  editingCol: number;
  editValue: string;
  editAriaLabel: string;
  editInputRef: RefObject<HTMLInputElement | null>;
  /** Rango de columnas resaltado en esta fila (selFrom > selTo = ninguno). */
  selFrom: number;
  selTo: number;
  /** Columna con el foco (anillo rojo), o -1. */
  focusCol: number;
  /** Fila seleccionada completa (desde el número de fila). */
  rowSelected: boolean;
  onCellDown: (row: number, col: number, shift: boolean) => void;
  onCellEnter: (row: number, col: number) => void;
  onCellDoubleClick: (row: number, col: number) => void;
  onCellMenu: (row: number, col: number, x: number, y: number) => void;
  onRowDown: (row: number, shift: boolean) => void;
  onRowEnter: (row: number) => void;
  onRowMenu: (row: number, x: number, y: number) => void;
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
  editedCols,
  editingCol,
  editValue,
  editAriaLabel,
  editInputRef,
  selFrom,
  selTo,
  focusCol,
  rowSelected,
  onCellDown,
  onCellEnter,
  onCellDoubleClick,
  onCellMenu,
  onRowDown,
  onRowEnter,
  onRowMenu,
  onEditChange,
  onEditKeyDown,
  onEditBlur,
}: RowViewProps) {
  return (
    <div
      role="row"
      className={`row${r % 2 === 1 ? " alt" : ""}${rowSelected ? " selrow" : ""}`}
      style={{ top, width, height: ROW_H }}
    >
      <div
        className="gutter"
        style={{ width: gutterW }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          onRowDown(r, e.shiftKey);
        }}
        onMouseEnter={() => onRowEnter(r)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onRowMenu(r, e.clientX, e.clientY);
        }}
      >
        {gutterLabel}
      </div>
      {widths.map((w, c) => {
        const editing = editingCol === c;
        const edited = editedCols?.has(c) ?? false;
        const inRange = c >= selFrom && c <= selTo;
        const focused = focusCol === c;
        const value = cells[c] ?? "";
        return (
          <div
            key={c}
            role="gridcell"
            aria-selected={focused || inRange}
            className={`cell${numericCols[c] ? " num" : ""}${inRange ? " rsel" : ""}${focused ? " focus" : ""}${edited ? " edited" : ""}${editing ? " editing" : ""}`}
            style={{ width: w }}
            title={value.length > 0 && !editing ? value : undefined}
            onMouseDown={(e) => {
              if (editing) return;
              if (e.button === 2) {
                e.preventDefault();
                onCellMenu(r, c, e.clientX, e.clientY);
                return;
              }
              if (e.button !== 0) return;
              e.preventDefault();
              onCellDown(r, c, e.shiftKey);
            }}
            onMouseEnter={() => onCellEnter(r, c)}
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
                aria-label={editAriaLabel}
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

async function readSystemClipboardText(): Promise<string> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return "";
  }
}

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
  lang,
  t,
  onSelect,
  onCellsEdited,
  onCellMenu,
  onRowMenu,
  onDeleteRows,
  onDiscardEmptyRow,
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

  // Espejos para callbacks estables (las filas memorizadas no se re-renderizan).
  const selectionRef = useRef<Selection | null>(selection);
  selectionRef.current = selection;
  const langRef = useRef(lang);
  langRef.current = lang;
  const tRef = useRef(t);
  tRef.current = t;

  // ---- Edición de celdas ----
  const [editing, setEditing] = useState<EditState | null>(null);
  const editingRef = useRef<EditState | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const editingKey = editing ? `${editing.row}:${editing.col}` : "";

  // ---- Arrastre para seleccionar rangos ----
  const dragRef = useRef({
    active: false,
    kind: "cell" as "cell" | "row",
    anchorRow: 0,
    anchorCol: 0,
  });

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
      .catch((e) => onToast(errText(e, tRef.current.loadRowsError, langRef.current), "err"));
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

  // Soltar el ratón termina cualquier arrastre de selección.
  useEffect(() => {
    const stop = () => {
      dragRef.current.active = false;
    };
    window.addEventListener("mouseup", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("blur", stop);
    };
  }, []);

  // ---- Scroll ----
  const onScroll = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const el = scrollRef.current;
      if (el) setScrollTop(el.scrollTop);
    });
  }, []);

  // ---- Navegación ----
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
    (r: number, c: number, kind: "cell" | "row" = "cell") => {
      const nr = clamp(r, 0, Math.max(0, rows - 1));
      const nc = clamp(c, 0, Math.max(0, cols - 1));
      if (kind === "row") {
        onSelect({ anchorRow: nr, anchorCol: 0, focusRow: nr, focusCol: 0, kind: "row" });
        scrollCellIntoView(nr, 0);
      } else {
        onSelect({ anchorRow: nr, anchorCol: nc, focusRow: nr, focusCol: nc, kind: "cell" });
        scrollCellIntoView(nr, nc);
      }
    },
    [rows, cols, onSelect, scrollCellIntoView],
  );

  // ---- Edición en línea ----
  const applyLocalCells = useCallback(
    (changes: { row: number; col: number; value: string }[]) => {
      const cur = dataRef.current;
      let changed = false;
      const nextRows = cur.rows.slice();
      for (const ch of changes) {
        const ri = ch.row - cur.start;
        if (ri < 0 || ri >= cur.rows.length) continue;
        const row = nextRows[ri] ? nextRows[ri].slice() : [];
        while (row.length <= ch.col) row.push("");
        if (row[ch.col] !== ch.value) {
          row[ch.col] = ch.value;
          nextRows[ri] = row;
          changed = true;
        }
      }
      if (changed) {
        const next: RowWindow = { start: cur.start, rows: nextRows };
        dataRef.current = next;
        setData(next);
      }
    },
    [],
  );

  const commitEdit = useCallback(
    async (row: number, col: number, value: string) => {
      try {
        const isEdited = await invoke<boolean>("set_cell", { row, col, value });
        applyLocalCells([{ row, col, value }]);
        onCellsEdited([{ row, col, edited: isEdited }]);
      } catch (err) {
        onToast(errText(err, tRef.current.saveCellError, langRef.current), "err");
      }
    },
    [applyLocalCells, onCellsEdited, onToast],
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
    (commit: boolean, move?: { row: number; col: number }, discardIfEmpty = false) => {
      const e = editingRef.current;
      if (!e) return;
      editingRef.current = null;
      setEditing(null);
      scrollRef.current?.focus({ preventScroll: true });
      if (commit) {
        void commitEdit(e.row, e.col, e.value);
      } else if (discardIfEmpty) {
        // Escape al editar: si es una fila nueva aún vacía, se elimina.
        void onDiscardEmptyRow(e.row).then((removed) => {
          if (removed) onSelect(null);
        });
      }
      if (move) moveSel(move.row, move.col);
    },
    [commitEdit, moveSel, onDiscardEmptyRow, onSelect],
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
        finishEdit(false, undefined, canEdit);
      } else if (e.key === "Tab") {
        e.preventDefault();
        const cur = editingRef.current;
        if (!cur) return;
        finishEdit(true, { row: cur.row, col: cur.col + (e.shiftKey ? -1 : 1) });
      }
    },
    [finishEdit, canEdit],
  );

  const onEditBlur = useCallback(() => {
    finishEdit(true);
  }, [finishEdit]);

  // ---- Selección con ratón ----
  const cellDown = useCallback(
    (r: number, c: number, shift: boolean) => {
      if (editingRef.current) finishEdit(true);
      const cur = selectionRef.current;
      let next: Selection;
      if (shift && cur) {
        next = {
          anchorRow: cur.anchorRow,
          anchorCol: cur.kind === "row" ? 0 : cur.anchorCol,
          focusRow: r,
          focusCol: c,
          kind: "cell",
        };
      } else {
        next = { anchorRow: r, anchorCol: c, focusRow: r, focusCol: c, kind: "cell" };
      }
      dragRef.current = {
        active: true,
        kind: "cell",
        anchorRow: next.anchorRow,
        anchorCol: next.anchorCol,
      };
      onSelect(next);
      scrollRef.current?.focus({ preventScroll: true });
    },
    [finishEdit, onSelect],
  );

  const cellEnter = useCallback(
    (r: number, c: number) => {
      const drag = dragRef.current;
      if (!drag.active || drag.kind !== "cell") return;
      const cur = selectionRef.current;
      if (cur && cur.kind === "cell" && cur.focusRow === r && cur.focusCol === c) return;
      onSelect({
        anchorRow: drag.anchorRow,
        anchorCol: drag.anchorCol,
        focusRow: r,
        focusCol: c,
        kind: "cell",
      });
    },
    [onSelect],
  );

  const rowDown = useCallback(
    (r: number, shift: boolean) => {
      if (editingRef.current) finishEdit(true);
      const cur = selectionRef.current;
      const anchor = shift && cur ? cur.anchorRow : r;
      dragRef.current = { active: true, kind: "row", anchorRow: anchor, anchorCol: 0 };
      onSelect({ anchorRow: anchor, anchorCol: 0, focusRow: r, focusCol: 0, kind: "row" });
      scrollRef.current?.focus({ preventScroll: true });
    },
    [finishEdit, onSelect],
  );

  const rowEnter = useCallback(
    (r: number) => {
      const drag = dragRef.current;
      if (!drag.active || drag.kind !== "row") return;
      const cur = selectionRef.current;
      if (cur && cur.kind === "row" && cur.focusRow === r) return;
      onSelect({ anchorRow: drag.anchorRow, anchorCol: 0, focusRow: r, focusCol: 0, kind: "row" });
    },
    [onSelect],
  );

  const cellDoubleClick = useCallback(
    (r: number, c: number) => {
      beginEdit(r, c);
    },
    [beginEdit],
  );

  const handleCellMenu = useCallback(
    (r: number, c: number, x: number, y: number) => {
      onCellMenu(r, c, x, y);
    },
    [onCellMenu],
  );

  const handleRowMenu = useCallback(
    (r: number, x: number, y: number) => {
      onRowMenu(r, x, y);
    },
    [onRowMenu],
  );

  // ---- Copiar / pegar / borrar ----
  const fetchRowRange = useCallback(
    async (start: number, count: number): Promise<string[][]> => {
      const out: string[][] = [];
      let s = start;
      let left = count;
      while (left > 0) {
        const n = Math.min(500, left);
        const w = await invoke<RowWindow>(fetchCmd, { start: s, count: n });
        for (const row of w.rows) out.push(row);
        s += n;
        left -= n;
      }
      return out;
    },
    [fetchCmd],
  );

  const copySelection = useCallback(async () => {
    const sel = selectionRef.current;
    if (!sel || rows === 0 || cols === 0) return;
    const { r0, r1, c0, c1 } = rectOf(sel, rows, cols);
    try {
      const fetched = await fetchRowRange(r0, r1 - r0 + 1);
      const width = c1 - c0 + 1;
      const matrix: string[][] = [];
      for (let i = 0; i <= r1 - r0; i++) {
        const src = fetched[i] ?? [];
        const row: string[] = [];
        for (let j = 0; j < width; j++) row.push(src[c0 + j] ?? "");
        matrix.push(row);
      }
      setInternalClipboard(matrix);
      await writeClipboardText(matrixToTsv(matrix));
      const tr = tRef.current;
      if (matrix.length === 1 && width === 1) {
        const v = matrix[0][0];
        if (v.length === 0) onToast(tr.emptyCellCopied);
        else if (v.length > 42) onToast(tr.cellCopied);
        else onToast(tr.copiedValue(v));
      } else if (sel.kind === "row" && matrix.length === 1) {
        onToast(tr.rowCopied);
      } else if (sel.kind === "row") {
        onToast(tr.rowsCopied(fmtInt(matrix.length, langRef.current)));
      } else {
        onToast(tr.copiedCells(String(matrix.length), String(width)));
      }
    } catch {
      onToast(tRef.current.copyError, "err");
    }
  }, [rows, cols, fetchRowRange, onToast]);

  const pasteAtSelection = useCallback(async () => {
    if (!canEdit) return;
    const sel = selectionRef.current;
    if (!sel || rows === 0 || cols === 0) return;
    let matrix = getInternalClipboard();
    if (!matrix) {
      const txt = await readSystemClipboardText();
      if (txt) matrix = parseTsv(txt);
    }
    if (!matrix || matrix.length === 0) {
      onToast(tRef.current.nothingToPaste);
      return;
    }
    const startRow = clamp(sel.focusRow, 0, rows - 1);
    const startCol = sel.kind === "row" ? 0 : clamp(sel.focusCol, 0, cols - 1);
    let width = 0;
    for (const r of matrix) width = Math.max(width, r.length);
    const h = Math.min(matrix.length, rows - startRow);
    const w = Math.min(width, cols - startCol);
    if (h <= 0 || w <= 0) return;
    if (h * w > 20000) {
      onToast(tRef.current.pasteTooLarge, "err");
      return;
    }
    const changes: CellChange[] = [];
    for (let i = 0; i < h; i++) {
      for (let j = 0; j < w; j++) {
        changes.push({ row: startRow + i, col: startCol + j, value: matrix[i]?.[j] ?? "" });
      }
    }
    try {
      const flags = await invoke<boolean[]>("set_cells", { cells: changes });
      applyLocalCells(changes);
      onCellsEdited(
        changes.map((ch, i) => ({ row: ch.row, col: ch.col, edited: flags[i] ?? false })),
      );
      onSelect({
        anchorRow: startRow,
        anchorCol: startCol,
        focusRow: startRow + h - 1,
        focusCol: startCol + w - 1,
        kind: "cell",
      });
      const tr = tRef.current;
      onToast(h === 1 && w === 1 ? tr.valuePasted : tr.pastedCells(String(h), String(w)));
    } catch (err) {
      onToast(errText(err, tRef.current.pasteError, langRef.current), "err");
    }
  }, [canEdit, rows, cols, applyLocalCells, onCellsEdited, onSelect, onToast]);

  const clearSelectionCells = useCallback(async () => {
    if (!canEdit) return;
    const sel = selectionRef.current;
    if (!sel || rows === 0 || cols === 0) return;
    const { r0, r1, c0, c1 } = rectOf(sel, rows, cols);
    const count = (r1 - r0 + 1) * (c1 - c0 + 1);
    if (count > 20000) {
      onToast(tRef.current.clearTooLarge, "err");
      return;
    }
    const changes: CellChange[] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) changes.push({ row: r, col: c, value: "" });
    }
    try {
      const flags = await invoke<boolean[]>("set_cells", { cells: changes });
      applyLocalCells(changes);
      onCellsEdited(
        changes.map((ch, i) => ({ row: ch.row, col: ch.col, edited: flags[i] ?? false })),
      );
      const tr = tRef.current;
      onToast(count === 1 ? tr.cellCleared : tr.cellsCleared(fmtInt(count, langRef.current)));
    } catch (err) {
      onToast(errText(err, tRef.current.clearError, langRef.current), "err");
    }
  }, [canEdit, rows, cols, applyLocalCells, onCellsEdited, onToast]);

  // ---- Teclado ----
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (mod && !e.altKey && key.toLowerCase() === "c") {
      if (selection) {
        e.preventDefault();
        void copySelection();
      }
      return;
    }
    if (mod && !e.altKey && key.toLowerCase() === "v") {
      if (canEdit && selection) {
        e.preventDefault();
        void pasteAtSelection();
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
    const sel = selection;
    // Tecla Menú o Shift+F10: menú contextual de la selección.
    if (key === "ContextMenu" || (e.shiftKey && key === "F10")) {
      e.preventDefault();
      const el = scrollRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const row = sel.focusRow;
        const rowTop = scaled ? (row - firstVis) * ROW_H : row * ROW_H - scrollTop;
        if (sel.kind === "row" && view === "normal") {
          onRowMenu(row, rect.left + 30, rect.top + HEADER_H + rowTop + ROW_H);
        } else {
          const menuCol = sel.kind === "row" ? 0 : sel.focusCol;
          let left = gutterW;
          for (let i = 0; i < menuCol; i++) left += widths[i] ?? 0;
          onCellMenu(
            row,
            menuCol,
            rect.left + left - el.scrollLeft + 24,
            rect.top + HEADER_H + rowTop + ROW_H,
          );
        }
      }
      return;
    }
    if (key === "Delete" || key === "Backspace") {
      e.preventDefault();
      if (!canEdit) return;
      if (sel.kind === "row") {
        const r0 = Math.min(sel.anchorRow, sel.focusRow);
        const r1 = Math.max(sel.anchorRow, sel.focusRow);
        onDeleteRows(clamp(r0, 0, rows - 1), Math.min(rows, r1 + 1) - clamp(r0, 0, rows - 1));
      } else {
        void clearSelectionCells();
      }
      return;
    }
    if (key === "Escape") {
      e.preventDefault();
      if (canEdit) void onDiscardEmptyRow(sel.focusRow);
      onSelect(null);
      return;
    }
    if (canEdit && (key === "Enter" || key === "F2")) {
      e.preventDefault();
      const r = clamp(sel.focusRow, 0, rows - 1);
      const c = sel.kind === "row" ? 0 : clamp(sel.focusCol, 0, cols - 1);
      if (sel.kind === "row") {
        onSelect({ anchorRow: r, anchorCol: c, focusRow: r, focusCol: c, kind: "cell" });
      }
      beginEdit(r, c);
      return;
    }

    const extend = e.shiftKey;
    const ctrl = mod;
    const page = Math.max(1, Math.floor(viewH / ROW_H) - 1);
    const activeRow = clamp(sel.focusRow, 0, rows - 1);
    const activeCol = clamp(sel.focusCol, 0, cols - 1);
    let nr = activeRow;
    let nc = activeCol;
    switch (key) {
      case "ArrowDown":
        nr = ctrl ? rows - 1 : activeRow + 1;
        break;
      case "ArrowUp":
        nr = ctrl ? 0 : activeRow - 1;
        break;
      case "ArrowLeft":
        if (sel.kind === "row") return;
        nc = ctrl ? 0 : activeCol - 1;
        break;
      case "ArrowRight":
        if (sel.kind === "row") return;
        nc = ctrl ? cols - 1 : activeCol + 1;
        break;
      case "PageDown":
        nr = activeRow + page;
        break;
      case "PageUp":
        nr = activeRow - page;
        break;
      case "Home":
        if (ctrl) {
          nr = 0;
          nc = 0;
        } else if (sel.kind !== "row") {
          nc = 0;
        }
        break;
      case "End":
        if (ctrl) {
          nr = rows - 1;
          nc = cols - 1;
        } else if (sel.kind !== "row") {
          nc = cols - 1;
        }
        break;
      default:
        return;
    }
    e.preventDefault();
    nr = clamp(nr, 0, rows - 1);
    nc = clamp(nc, 0, cols - 1);
    if (sel.kind === "row") {
      const anchor = extend ? sel.anchorRow : nr;
      onSelect({ anchorRow: anchor, anchorCol: 0, focusRow: nr, focusCol: 0, kind: "row" });
      scrollCellIntoView(nr, 0);
    } else if (extend) {
      if (ctrl && (key === "Home" || key === "End")) {
        onSelect({ anchorRow: activeRow, anchorCol: activeCol, focusRow: nr, focusCol: nc, kind: "cell" });
      } else {
        onSelect({ anchorRow: sel.anchorRow, anchorCol: sel.anchorCol, focusRow: nr, focusCol: nc, kind: "cell" });
      }
      scrollCellIntoView(nr, nc);
    } else {
      onSelect({ anchorRow: nr, anchorCol: nc, focusRow: nr, focusCol: nc, kind: "cell" });
      scrollCellIntoView(nr, nc);
    }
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

  // ---- Revelar fila nueva (insertar/duplicar) ----
  const pendingRevealRef = useRef<{ row: number; edit: boolean } | null>(null);
  const lastRevealNonceRef = useRef(0);
  useEffect(() => {
    if (reveal.nonce === 0 || reveal.nonce === lastRevealNonceRef.current) return;
    lastRevealNonceRef.current = reveal.nonce;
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
      aria-label={t.contentsOf(name)}
      aria-multiselectable="true"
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
                aria-label={t.resizeColumn(label)}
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
            let selFrom = 1;
            let selTo = 0;
            let focusColHere = -1;
            let rowSelected = false;
            if (selection && rows > 0) {
              if (selection.kind === "row") {
                const a = Math.min(selection.anchorRow, selection.focusRow);
                const b = Math.max(selection.anchorRow, selection.focusRow);
                if (r >= a && r <= b) {
                  selFrom = 0;
                  selTo = cols - 1;
                  rowSelected = true;
                }
              } else {
                const r0 = Math.min(selection.anchorRow, selection.focusRow);
                const r1 = Math.max(selection.anchorRow, selection.focusRow);
                if (r >= r0 && r <= r1) {
                  selFrom = clamp(Math.min(selection.anchorCol, selection.focusCol), 0, cols - 1);
                  selTo = clamp(Math.max(selection.anchorCol, selection.focusCol), 0, cols - 1);
                  if (r === selection.focusRow) focusColHere = clamp(selection.focusCol, 0, cols - 1);
                }
              }
            }
            return (
              <RowView
                key={r}
                r={r}
                cells={cells}
                top={top}
                width={totalWidth}
                gutterW={gutterW}
                gutterLabel={fmtInt(r + 1, lang)}
                widths={widths}
                numericCols={numericCols}
                editedCols={editedRows.get(r) ?? null}
                editingCol={isEditingRow ? editing.col : -1}
                editValue={isEditingRow ? editing.value : ""}
                editAriaLabel={t.editValue}
                editInputRef={editInputRef}
                selFrom={selFrom}
                selTo={selTo}
                focusCol={focusColHere}
                rowSelected={rowSelected}
                onCellDown={cellDown}
                onCellEnter={cellEnter}
                onCellDoubleClick={cellDoubleClick}
                onCellMenu={handleCellMenu}
                onRowDown={rowDown}
                onRowEnter={rowEnter}
                onRowMenu={handleRowMenu}
                onEditChange={onEditChange}
                onEditKeyDown={onEditKeyDown}
                onEditBlur={onEditBlur}
              />
            );
          })}
          {rows === 0 && <div className="no-rows">{t.noRows}</div>}
        </div>
      </div>
    </div>
  );
}
