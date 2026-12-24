mod csvcore;

use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use memmap2::Mmap;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

use csvcore::Index;

/// Datos del archivo en memoria: `mmap` para archivos normales o un buffer
/// propio cuando hubo que transcodificar (UTF-16).
enum Source {
    Mapped(Mmap),
    Owned(Vec<u8>),
}

impl Source {
    fn bytes(&self) -> &[u8] {
        match self {
            Source::Mapped(m) => m,
            Source::Owned(v) => v,
        }
    }
}

struct Table {
    source: Source,
    offsets: Vec<u64>,
    delim: u8,
    cols: usize,
    /// Filas de datos del archivo original (sin contar las insertadas en memoria).
    rows: u64,
    name: String,
    path: String,
    bytes_len: u64,
    encoding: &'static str,
    build_ms: f64,
    header: Vec<String>,
    /// Cambios sin guardar en filas originales: (fila original, columna) → valor.
    edits: Mutex<HashMap<(u64, u32), String>>,
    /// Filas nuevas creadas en memoria (sus celdas ya llevan el valor final).
    inserted: Mutex<Vec<Vec<String>>>,
    /// Orden de las filas cuando hay filas insertadas:
    /// cada entrada es una fila original (`< rows`) o una fila insertada
    /// (`rows + índice en inserted`). `None` = sin inserciones.
    layout: Mutex<Option<Vec<u64>>>,
    /// Historial de deshacer/rehacer de los cambios pendientes (sin guardar).
    history: Mutex<History>,
    /// El archivo original tenía BOM (UTF-8 o UTF-16).
    had_bom: bool,
}

/// Estado de los cambios pendientes (para deshacer/rehacer).
struct PendingState {
    edits: HashMap<(u64, u32), String>,
    inserted: Vec<Vec<String>>,
    layout: Option<Vec<u64>>,
}

#[derive(Default)]
struct History {
    undo: VecDeque<PendingState>,
    redo: Vec<PendingState>,
}

const UNDO_LIMIT: usize = 30;

/// Copia el estado pendiente actual (bloquea layout → inserted → edits, en ese orden).
fn snapshot(table: &Table) -> PendingState {
    let layout = table.layout.lock().unwrap().clone();
    let inserted = table.inserted.lock().unwrap().clone();
    let edits = table.edits.lock().unwrap().clone();
    PendingState {
        edits,
        inserted,
        layout,
    }
}

/// Registra un paso de deshacer y limpia la pila de rehacer.
fn push_undo(hist: &mut History, snap: PendingState) {
    hist.redo.clear();
    hist.undo.push_back(snap);
    while hist.undo.len() > UNDO_LIMIT {
        hist.undo.pop_front();
    }
}

/// Describe el estado pendiente (tras deshacer/rehacer) para que el frontend
/// sincronice marcadores, contadores y número de filas.
fn build_history_result(
    table: &Table,
    layout: &Option<Vec<u64>>,
    inserted: &[Vec<String>],
    edits: &HashMap<(u64, u32), String>,
    changed: bool,
) -> HistoryResult {
    let orig = table.rows;
    let mut edited: Vec<[u64; 2]> = Vec::new();
    let mut inserted_alive = 0u64;
    let mut deleted = 0u64;
    let total;
    match layout {
        None => {
            total = orig;
            for (&(r, c), _) in edits {
                edited.push([r, c as u64]);
            }
        }
        Some(seq) => {
            total = seq.len() as u64;
            let mut cols_by_row: HashMap<u64, Vec<u32>> = HashMap::new();
            for &(r, c) in edits.keys() {
                cols_by_row.entry(r).or_default().push(c);
            }
            for (logical, &entry) in seq.iter().enumerate() {
                if entry < orig {
                    if let Some(cols) = cols_by_row.get(&entry) {
                        for &c in cols {
                            edited.push([logical as u64, c as u64]);
                        }
                    }
                } else {
                    inserted_alive += 1;
                    let pool = (entry - orig) as usize;
                    if let Some(row) = inserted.get(pool) {
                        for (c, v) in row.iter().enumerate() {
                            if !v.is_empty() {
                                edited.push([logical as u64, c as u64]);
                            }
                        }
                    }
                }
            }
            let orig_present = seq.iter().filter(|&&e| e < orig).count() as u64;
            deleted = orig.saturating_sub(orig_present);
        }
    }
    HistoryResult {
        changed,
        total,
        inserted: inserted_alive,
        deleted,
        edited,
    }
}

impl Table {
    fn meta(&self) -> FileMeta {
        FileMeta {
            name: self.name.clone(),
            path: self.path.clone(),
            rows: self.rows,
            cols: self.cols,
            bytes: self.bytes_len,
            delimiter: (self.delim as char).to_string(),
            encoding: self.encoding.to_string(),
            build_ms: self.build_ms,
            header: self.header.clone(),
        }
    }
}

fn total_rows_of(layout: &Option<Vec<u64>>, orig_rows: u64) -> u64 {
    match layout {
        None => orig_rows,
        Some(l) => l.len() as u64,
    }
}

/// Traduce una fila lógica a (¿es original?, índice): fila original o índice en `inserted`.
fn resolve_row(layout: &Option<Vec<u64>>, orig_rows: u64, row: u64) -> (bool, u64) {
    match layout {
        None => (true, row),
        Some(l) => {
            let v = l[row as usize];
            if v < orig_rows {
                (true, v)
            } else {
                (false, v - orig_rows)
            }
        }
    }
}

#[derive(Default)]
struct AppState {
    table: Mutex<Option<Arc<Table>>>,
    startup: Mutex<Option<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct FileMeta {
    name: String,
    path: String,
    rows: u64,
    cols: usize,
    bytes: u64,
    delimiter: String,
    encoding: String,
    build_ms: f64,
    header: Vec<String>,
}

#[derive(Serialize)]
struct RowWindow {
    start: u64,
    rows: Vec<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeleteResult {
    total: u64,
    inserted_removed: u64,
    orig_removed: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CellChange {
    row: u64,
    col: u32,
    value: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryResult {
    changed: bool,
    total: u64,
    inserted: u64,
    deleted: u64,
    /// Celdas con marca de cambio pendiente: [fila lógica, columna].
    edited: Vec<[u64; 2]>,
}

fn build_table(path: &str, delimiter: Option<&str>) -> Result<Table, String> {
    let started = Instant::now();
    let p = Path::new(path);
    let md = std::fs::metadata(p).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "No se encontró el archivo.".to_string(),
        std::io::ErrorKind::PermissionDenied => "No hay permiso para leer ese archivo.".to_string(),
        _ => format!("No se pudo abrir el archivo: {e}"),
    })?;
    if md.is_dir() {
        return Err("Eso es una carpeta, no un archivo.".to_string());
    }
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string());
    if md.len() == 0 {
        return Err("El archivo está vacío.".to_string());
    }

    let file = File::open(p).map_err(|e| format!("No se pudo abrir «{name}»: {e}"))?;
    // SAFETY: el archivo se abre en solo lectura y no se modifica mientras la
    // app lo muestra (el usuario puede sobrescribirlo desde fuera; en ese caso
    // el visor solo lee los bytes que ya estaban mapeados).
    let mmap = unsafe { Mmap::map(&file) }.map_err(|e| format!("No se pudo leer «{name}»: {e}"))?;
    drop(file);
    let had_bom = mmap.starts_with(&[0xEF, 0xBB, 0xBF])
        || mmap.starts_with(&[0xFF, 0xFE])
        || mmap.starts_with(&[0xFE, 0xFF]);

    let mut encoding: &'static str = "UTF-8";
    let source = if let Some(decoded) = csvcore::decode_utf16(&mmap) {
        encoding = if mmap[0] == 0xFF {
            "UTF-16 LE"
        } else {
            "UTF-16 BE"
        };
        Source::Owned(decoded.into_bytes())
    } else {
        Source::Mapped(mmap)
    };
    let data = source.bytes();
    if data[..data.len().min(8192)].contains(&0) {
        return Err(format!("«{name}» no parece un archivo de texto."));
    }
    let bom = csvcore::bom_len(data);
    if bom >= data.len() {
        return Err("El archivo está vacío.".to_string());
    }
    if encoding == "UTF-8" {
        encoding = csvcore::detect_encoding(&data[bom..]);
    }

    let delim = match delimiter {
        Some(d) => d
            .as_bytes()
            .first()
            .copied()
            .filter(|c| csvcore::CANDIDATES.contains(c))
            .ok_or_else(|| "Separador no válido.".to_string())?,
        None => csvcore::sniff_delimiter(data, bom),
    };

    let idx: Index = csvcore::index(data, delim);
    if idx.offsets.is_empty() {
        return Err("El archivo no tiene datos.".to_string());
    }

    let mut header_rec = Vec::new();
    csvcore::parse_record(data, idx.offsets[0], delim, &mut header_rec);
    let cols = idx.max_fields.max(header_rec.len()).max(1);
    let mut header = Vec::with_capacity(cols);
    for c in 0..cols {
        let label = header_rec
            .get(c)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("Columna {}", c + 1));
        header.push(label);
    }

    let rows = (idx.offsets.len() - 1) as u64;
    let build_ms = started.elapsed().as_secs_f64() * 1000.0;

    Ok(Table {
        source,
        offsets: idx.offsets,
        delim,
        cols,
        rows,
        name,
        path: path.to_string(),
        bytes_len: md.len(),
        encoding,
        build_ms,
        header,
        edits: Mutex::new(HashMap::new()),
        inserted: Mutex::new(Vec::new()),
        layout: Mutex::new(None),
        history: Mutex::new(History::default()),
        had_bom,
    })
}

#[tauri::command]
async fn open_file(
    path: String,
    delimiter: Option<String>,
    state: State<'_, AppState>,
    window: tauri::WebviewWindow,
) -> Result<FileMeta, String> {
    let table = build_table(&path, delimiter.as_deref())?;
    let meta = table.meta();
    let _ = window.set_title(&format!("CSVista — {}", meta.name));
    *state.table.lock().unwrap() = Some(Arc::new(table));
    Ok(meta)
}

#[tauri::command]
async fn get_rows(start: u64, count: u32, state: State<'_, AppState>) -> Result<RowWindow, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let data = table.source.bytes();
    let layout = table.layout.lock().unwrap();
    let inserted = table.inserted.lock().unwrap();
    let edits = table.edits.lock().unwrap();
    let total_rows = total_rows_of(&layout, table.rows);
    let start = start.min(total_rows);
    let end = start
        .saturating_add(u64::from(count.min(500)))
        .min(total_rows);
    let mut rows = Vec::with_capacity((end - start) as usize);
    for r in start..end {
        let (is_orig, idx) = resolve_row(&layout, table.rows, r);
        if !is_orig {
            // Fila nueva añadida en memoria.
            let mut rec = inserted[idx as usize].clone();
            rec.resize(table.cols, String::new());
            rows.push(rec);
            continue;
        }
        let mut rec = Vec::with_capacity(table.cols.max(8));
        csvcore::parse_record(data, table.offsets[(idx + 1) as usize], table.delim, &mut rec);
        if rec.len() < table.cols {
            rec.resize(table.cols, String::new());
        }
        if !edits.is_empty() {
            for c in 0..table.cols {
                if let Some(v) = edits.get(&(idx, c as u32)) {
                    rec[c] = v.clone();
                }
            }
        }
        rows.push(rec);
    }
    Ok(RowWindow { start, rows })
}

/// Inserta una fila vacía en la posición lógica `index` (0 = arriba del todo,
/// total = al final). Devuelve el número total de filas resultante.
#[tauri::command]
async fn insert_row(index: u64, state: State<'_, AppState>) -> Result<u64, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let mut hist = table.history.lock().unwrap();
    let snap = snapshot(&table);
    let mut layout_guard = table.layout.lock().unwrap();
    let mut inserted = table.inserted.lock().unwrap();
    let orig = table.rows;
    let layout = layout_guard.get_or_insert_with(|| (0..orig).collect::<Vec<u64>>());
    let at = (index as usize).min(layout.len());
    let pool_idx = inserted.len() as u64;
    inserted.push(vec![String::new(); table.cols]);
    layout.insert(at, orig + pool_idx);
    let total = layout.len() as u64;
    drop(layout_guard);
    drop(inserted);
    push_undo(&mut hist, snap);
    Ok(total)
}

/// Duplica la fila lógica `index` justo debajo, con sus valores actuales
/// (incluidos los cambios sin guardar). Devuelve el total de filas resultante.
#[tauri::command]
async fn duplicate_row(index: u64, state: State<'_, AppState>) -> Result<u64, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let mut hist = table.history.lock().unwrap();
    let mut layout_guard = table.layout.lock().unwrap();
    let mut inserted = table.inserted.lock().unwrap();
    let edits = table.edits.lock().unwrap();
    let orig = table.rows;
    let layout = layout_guard.get_or_insert_with(|| (0..orig).collect::<Vec<u64>>());
    if layout.is_empty() {
        return Err("No hay ninguna fila que duplicar.".to_string());
    }
    let snap = PendingState {
        edits: edits.clone(),
        inserted: inserted.clone(),
        layout: Some(layout.clone()),
    };
    if layout.is_empty() {
        return Err("No hay ninguna fila que duplicar.".to_string());
    }
    let at = (index as usize).min(layout.len() - 1);
    let entry = layout[at];
    let mut cells: Vec<String> = if entry < orig {
        let mut rec = Vec::new();
        csvcore::parse_record(
            table.source.bytes(),
            table.offsets[(entry + 1) as usize],
            table.delim,
            &mut rec,
        );
        if !edits.is_empty() {
            rec.resize(table.cols, String::new());
            for c in 0..table.cols {
                if let Some(v) = edits.get(&(entry, c as u32)) {
                    rec[c] = v.clone();
                }
            }
        }
        rec
    } else {
        inserted[(entry - orig) as usize].clone()
    };
    cells.resize(table.cols, String::new());
    let pool_idx = inserted.len() as u64;
    inserted.push(cells);
    layout.insert(at + 1, orig + pool_idx);
    let total = layout.len() as u64;
    drop(edits);
    drop(inserted);
    drop(layout_guard);
    push_undo(&mut hist, snap);
    Ok(total)
}

/// Elimina un rango contiguo de filas lógicas (originales o insertadas).
/// Devuelve el total resultante y cuántas eran de cada tipo.
#[tauri::command]
async fn delete_rows(
    start: u64,
    count: u64,
    state: State<'_, AppState>,
) -> Result<DeleteResult, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let mut hist = table.history.lock().unwrap();
    let snap = snapshot(&table);
    let mut layout_guard = table.layout.lock().unwrap();
    let mut edits = table.edits.lock().unwrap();
    let orig = table.rows;
    let layout = layout_guard.get_or_insert_with(|| (0..orig).collect::<Vec<u64>>());
    let start = (start as usize).min(layout.len());
    let end = start.saturating_add(count as usize).min(layout.len());
    if end <= start {
        return Ok(DeleteResult {
            total: layout.len() as u64,
            inserted_removed: 0,
            orig_removed: 0,
        });
    }
    let removed: Vec<u64> = layout.drain(start..end).collect();
    let mut inserted_removed = 0u64;
    let mut orig_removed = 0u64;
    for entry in removed {
        if entry < orig {
            orig_removed += 1;
            edits.retain(|&(r, _), _| r != entry);
        } else {
            inserted_removed += 1;
        }
    }
    let total = layout.len() as u64;
    drop(edits);
    drop(layout_guard);
    push_undo(&mut hist, snap);
    Ok(DeleteResult {
        total,
        inserted_removed,
        orig_removed,
    })
}

/// Si la fila lógica `index` es una fila insertada y todas sus celdas están
/// vacías, la quita (para descartar una fila nueva abandonada con Escape).
#[tauri::command]
async fn discard_empty_inserted_row(row: u64, state: State<'_, AppState>) -> Result<bool, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let mut hist = table.history.lock().unwrap();
    let snap = snapshot(&table);
    let mut layout_guard = table.layout.lock().unwrap();
    let Some(layout) = layout_guard.as_mut() else {
        return Ok(false);
    };
    let orig = table.rows;
    let idx = row as usize;
    if idx >= layout.len() {
        return Ok(false);
    }
    let entry = layout[idx];
    if entry < orig {
        return Ok(false);
    }
    let inserted = table.inserted.lock().unwrap();
    let pool_idx = (entry - orig) as usize;
    let empty = inserted
        .get(pool_idx)
        .map(|row| row.iter().all(|v| v.is_empty()))
        .unwrap_or(false);
    if !empty {
        return Ok(false);
    }
    drop(inserted);
    layout.remove(idx);
    drop(layout_guard);
    push_undo(&mut hist, snap);
    Ok(true)
}

/// Aplica el cambio de una celda (o lo revierte si coincide con el original).
/// Devuelve `(editada, cambiada)`: si la celda queda distinta del original (o
/// no vacía en una fila nueva) y si el estado realmente cambió.
fn apply_cell_change(
    table: &Table,
    row: u64,
    col: u32,
    value: String,
) -> Result<(bool, bool), String> {
    if col as usize >= table.cols {
        return Err("Celda fuera de rango.".to_string());
    }
    let (is_orig, idx) = {
        let layout = table.layout.lock().unwrap();
        if row >= total_rows_of(&layout, table.rows) {
            return Err("Celda fuera de rango.".to_string());
        }
        resolve_row(&layout, table.rows, row)
    };
    if !is_orig {
        // Fila nueva: el valor se guarda directamente.
        let mut inserted = table.inserted.lock().unwrap();
        if inserted[idx as usize][col as usize] == value {
            return Ok((!value.is_empty(), false));
        }
        inserted[idx as usize][col as usize] = value.clone();
        return Ok((!value.is_empty(), true));
    }
    let mut rec = Vec::new();
    csvcore::parse_record(
        table.source.bytes(),
        table.offsets[(idx + 1) as usize],
        table.delim,
        &mut rec,
    );
    let original = rec.get(col as usize).map(|s| s.as_str()).unwrap_or("");
    let mut edits = table.edits.lock().unwrap();
    let prev = edits
        .get(&(idx, col))
        .cloned()
        .unwrap_or_else(|| original.to_string());
    if prev == value {
        return Ok((prev != original, false));
    }
    if value == original {
        edits.remove(&(idx, col));
        Ok((false, true))
    } else {
        edits.insert((idx, col), value);
        Ok((true, true))
    }
}

#[tauri::command]
async fn set_cell(
    row: u64,
    col: u32,
    value: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let mut hist = table.history.lock().unwrap();
    let snap = snapshot(&table);
    let (edited, changed) = apply_cell_change(&table, row, col, value)?;
    if changed {
        push_undo(&mut hist, snap);
    }
    Ok(edited)
}

/// Aplica varios cambios de celda de una vez (pegar o vaciar un rango).
/// Devuelve, por cada cambio, si la celda queda editada.
#[tauri::command]
async fn set_cells(
    cells: Vec<CellChange>,
    state: State<'_, AppState>,
) -> Result<Vec<bool>, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    if cells.len() > 20_000 {
        return Err("Demasiadas celdas de una vez.".to_string());
    }
    let mut hist = table.history.lock().unwrap();
    let snap = snapshot(&table);
    let mut out = Vec::with_capacity(cells.len());
    let mut any_changed = false;
    for ch in cells {
        let (edited, changed) = apply_cell_change(&table, ch.row, ch.col, ch.value)?;
        any_changed |= changed;
        out.push(edited);
    }
    if any_changed {
        push_undo(&mut hist, snap);
    }
    Ok(out)
}

/// Deshace el último cambio pendiente (no guardado). Devuelve el estado
/// pendiente resultante para que el frontend se sincronice.
#[tauri::command]
async fn undo(state: State<'_, AppState>) -> Result<HistoryResult, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let mut hist = table.history.lock().unwrap();
    let Some(prev) = hist.undo.pop_back() else {
        return Ok(HistoryResult {
            changed: false,
            total: 0,
            inserted: 0,
            deleted: 0,
            edited: Vec::new(),
        });
    };
    let current = PendingState {
        edits: table.edits.lock().unwrap().clone(),
        inserted: table.inserted.lock().unwrap().clone(),
        layout: table.layout.lock().unwrap().clone(),
    };
    hist.redo.push(current);
    let mut layout_guard = table.layout.lock().unwrap();
    let mut inserted_guard = table.inserted.lock().unwrap();
    let mut edits_guard = table.edits.lock().unwrap();
    *layout_guard = prev.layout;
    *inserted_guard = prev.inserted;
    *edits_guard = prev.edits;
    let res = build_history_result(&table, &layout_guard, &inserted_guard, &edits_guard, true);
    Ok(res)
}

/// Rehace el último cambio deshecho. Devuelve el estado pendiente resultante.
#[tauri::command]
async fn redo(state: State<'_, AppState>) -> Result<HistoryResult, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let mut hist = table.history.lock().unwrap();
    let Some(next) = hist.redo.pop() else {
        return Ok(HistoryResult {
            changed: false,
            total: 0,
            inserted: 0,
            deleted: 0,
            edited: Vec::new(),
        });
    };
    let current = PendingState {
        edits: table.edits.lock().unwrap().clone(),
        inserted: table.inserted.lock().unwrap().clone(),
        layout: table.layout.lock().unwrap().clone(),
    };
    hist.undo.push_back(current);
    while hist.undo.len() > UNDO_LIMIT {
        hist.undo.pop_front();
    }
    let mut layout_guard = table.layout.lock().unwrap();
    let mut inserted_guard = table.inserted.lock().unwrap();
    let mut edits_guard = table.edits.lock().unwrap();
    *layout_guard = next.layout;
    *inserted_guard = next.inserted;
    *edits_guard = next.edits;
    let res = build_history_result(&table, &layout_guard, &inserted_guard, &edits_guard, true);
    Ok(res)
}

/// Escribe en disco los cambios pendientes y vuelve a indexar el archivo.
///
/// - Sin filas insertadas: las filas sin cambios se copian byte a byte y solo
///   se regeneran las filas editadas (mismo separador y entrecomillado correcto).
/// - Con filas insertadas: se reescribe todo en el nuevo orden.
/// - Se conserva Windows-1252 o UTF-8 (y el BOM si lo había); los archivos
///   UTF-16 se guardan como UTF-8.
#[tauri::command]
async fn save_file(state: State<'_, AppState>) -> Result<FileMeta, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let edits: HashMap<(u64, u32), String> = table.edits.lock().unwrap().clone();
    let layout: Option<Vec<u64>> = table.layout.lock().unwrap().clone();
    let inserted: Vec<Vec<String>> = table.inserted.lock().unwrap().clone();
    if edits.is_empty() && layout.is_none() {
        return Ok(table.meta());
    }

    let path = std::path::PathBuf::from(&table.path);
    let data = table.source.bytes();
    let delim = table.delim;
    let delim_str = (delim as char).to_string();
    let orig_rows = table.rows;

    // Windows-1252 se conserva si todos los valores nuevos caben en esa
    // codificación; si no, se reescribe el archivo completo en UTF-8.
    let was_cp1252 = table.encoding == "Windows-1252";
    let cp1252 = was_cp1252
        && edits.values().all(|v| csvcore::all_cp1252(v))
        && inserted.iter().flatten().all(|v| csvcore::all_cp1252(v));
    let transcode_all = was_cp1252 && !cp1252;
    let write_bom = table.had_bom;
    let line_end: &[u8] = if data.windows(2).any(|w| w == b"\r\n") {
        b"\r\n"
    } else {
        b"\n"
    };
    let original_ends_with_newline = data.ends_with(b"\n") || data.ends_with(b"\r");

    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "archivo".to_string());
    let tmp = path.with_file_name(format!(".{file_name}.csvista-tmp"));

    let mut by_row: HashMap<u64, Vec<(u32, String)>> = HashMap::new();
    for ((r, c), v) in &edits {
        by_row.entry(*r).or_default().push((*c, v.clone()));
    }

    let write_result = (|| -> Result<(), String> {
        let file = File::create(&tmp)
            .map_err(|e| format!("No se pudo crear el archivo temporal: {e}"))?;
        let mut w = BufWriter::with_capacity(1 << 20, file);
        let io = |e: std::io::Error| format!("No se pudo escribir el archivo: {e}");
        let mut fields: Vec<String> = Vec::new();
        let mut out: Vec<u8> = Vec::new();
        if write_bom {
            w.write_all(&[0xEF, 0xBB, 0xBF]).map_err(io)?;
        }
        match &layout {
            None => {
                let n = table.offsets.len();
                for i in 0..n {
                    let start = table.offsets[i] as usize;
                    let end = if i + 1 < n {
                        table.offsets[i + 1] as usize
                    } else {
                        data.len()
                    };
                    let row_edits = if i >= 1 {
                        by_row.get(&((i - 1) as u64))
                    } else {
                        None
                    };
                    if row_edits.is_none() && !transcode_all {
                        // Fila intacta (incluye su salto de línea original): bytes tal cual.
                        w.write_all(&data[start..end]).map_err(io)?;
                        continue;
                    }
                    csvcore::parse_record(data, start as u64, delim, &mut fields);
                    if let Some(changes) = row_edits {
                        let needed = changes
                            .iter()
                            .map(|(c, _)| *c as usize + 1)
                            .max()
                            .unwrap_or(0);
                        if fields.len() < needed {
                            fields.resize(needed, String::new());
                        }
                        for (c, v) in changes {
                            fields[*c as usize] = v.clone();
                        }
                    }
                    csvcore::write_record(&fields, delim, cp1252, &mut out);
                    w.write_all(&out).map_err(io)?;
                    if i + 1 < n || !original_ends_with_newline {
                        w.write_all(line_end).map_err(io)?;
                    }
                }
            }
            Some(seq) => {
                // Con filas insertadas: se reescribe todo en el nuevo orden,
                // empezando por la cabecera original.
                csvcore::parse_record(data, table.offsets[0], delim, &mut fields);
                csvcore::write_record(&fields, delim, cp1252, &mut out);
                w.write_all(&out).map_err(io)?;
                w.write_all(line_end).map_err(io)?;
                for &entry in seq {
                    if entry < orig_rows {
                        csvcore::parse_record(
                            data,
                            table.offsets[(entry + 1) as usize],
                            delim,
                            &mut fields,
                        );
                        if let Some(changes) = by_row.get(&entry) {
                            let needed = changes
                                .iter()
                                .map(|(c, _)| *c as usize + 1)
                                .max()
                                .unwrap_or(0);
                            if fields.len() < needed {
                                fields.resize(needed, String::new());
                            }
                            for (c, v) in changes {
                                fields[*c as usize] = v.clone();
                            }
                        }
                    } else {
                        fields = inserted[(entry - orig_rows) as usize].clone();
                    }
                    csvcore::write_record(&fields, delim, cp1252, &mut out);
                    w.write_all(&out).map_err(io)?;
                    w.write_all(line_end).map_err(io)?;
                }
            }
        }
        w.flush().map_err(io)?;
        Ok(())
    })();

    if let Err(e) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }

    // En Windows no se puede reemplazar un archivo mientras está mapeado:
    // soltamos la tabla actual y renombramos el temporal encima.
    drop(table);
    *state.table.lock().unwrap() = None;
    let mut last_err = String::new();
    let mut replaced = false;
    for _ in 0..40 {
        match std::fs::rename(&tmp, &path) {
            Ok(_) => {
                replaced = true;
                break;
            }
            Err(e) => {
                last_err = e.to_string();
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        }
    }
    if !replaced {
        let _ = std::fs::remove_file(&tmp);
        // Restaurar la tabla original (el archivo sigue intacto).
        if let Ok(t) = build_table(&table_path(&path), Some(&delim_str)) {
            *state.table.lock().unwrap() = Some(Arc::new(t));
        }
        return Err(format!("No se pudo reemplazar el archivo: {last_err}"));
    }

    let fresh = build_table(&table_path(&path), Some(&delim_str))?;
    let meta = fresh.meta();
    *state.table.lock().unwrap() = Some(Arc::new(fresh));
    Ok(meta)
}

fn table_path(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Devuelve filas de la vista transpuesta: cada columna original (empezando
/// por la cabecera) se convierte en una fila.
///
/// - Si hay filas de datos: `[cabecera[c], fila1[c], fila2[c], ...]`.
/// - Si el archivo solo tiene un registro (sin filas de datos): `[valor]`.
#[tauri::command]
async fn get_transposed(
    start: u64,
    count: u32,
    state: State<'_, AppState>,
) -> Result<RowWindow, String> {
    let table = state
        .table
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "No hay ningún archivo abierto.".to_string())?;
    let data = table.source.bytes();
    let start = start.min(table.cols as u64);
    let end = start
        .saturating_add(u64::from(count.min(500)))
        .min(table.cols as u64);
    let n = (end - start) as usize;
    let st = start as usize;
    let layout = table.layout.lock().unwrap();
    let inserted = table.inserted.lock().unwrap();
    let data_rows = total_rows_of(&layout, table.rows) as usize;

    let mut rows: Vec<Vec<String>> = Vec::with_capacity(n);
    if data_rows == 0 {
        // Un solo registro: cada campo es una fila de una única columna.
        for t in st..st + n {
            rows.push(vec![table.header[t].clone()]);
        }
        return Ok(RowWindow { start, rows });
    }

    for t in st..st + n {
        let mut row = Vec::with_capacity(1 + data_rows);
        row.push(table.header[t].clone());
        rows.push(row);
    }
    let edits = table.edits.lock().unwrap();
    let mut rec = Vec::new();
    for r in 0..data_rows {
        let (is_orig, idx) = resolve_row(&layout, table.rows, r as u64);
        if is_orig {
            csvcore::parse_record(data, table.offsets[(idx + 1) as usize], table.delim, &mut rec);
        } else {
            rec = inserted[idx as usize].clone();
        }
        for (i, t) in (st..st + n).enumerate() {
            let mut val = rec.get(t).cloned().unwrap_or_default();
            if is_orig && !edits.is_empty() {
                if let Some(v) = edits.get(&(idx, t as u32)) {
                    val = v.clone();
                }
            }
            rows[i].push(val);
        }
    }
    for row in &mut rows {
        row.resize(1 + data_rows, String::new());
    }
    Ok(RowWindow { start, rows })
}

#[tauri::command]
fn startup_path(state: State<AppState>) -> Option<String> {
    state.startup.lock().unwrap().clone()
}

/// «auto» solo cuando la app se ejecuta desde la instalación NSIS por usuario de
/// Windows (el updater puede instalar ahí); en portable u otros sistemas solo se
/// ofrece el aviso con descarga desde GitHub Releases.
#[tauri::command]
fn update_mode() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        let normalize = |p: &Path| {
            p.to_string_lossy()
                .trim_start_matches(r"\\?\")
                .replace('/', r"\")
                .to_lowercase()
        };
        let installed = std::env::current_exe()
            .ok()
            .and_then(|exe| {
                let local = std::env::var_os("LOCALAPPDATA")?;
                let expected = Path::new(&local).join("CSVista").join("csvista.exe");
                Some(normalize(&exe) == normalize(&expected))
            })
            .unwrap_or(false);
        if installed {
            "auto"
        } else {
            "download"
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        "download"
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .setup(|app| {
            let state = app.state::<AppState>();
            let file = std::env::args()
                .skip(1)
                .find(|a| !a.starts_with('-') && Path::new(a).is_file());
            *state.startup.lock().unwrap() = file;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_file,
            get_rows,
            get_transposed,
            insert_row,
            duplicate_row,
            delete_rows,
            discard_empty_inserted_row,
            set_cell,
            set_cells,
            undo,
            redo,
            save_file,
            startup_path,
            update_mode
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar CSVista");
}
