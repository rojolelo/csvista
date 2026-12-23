mod csvcore;

use std::fs::File;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use memmap2::Mmap;
use serde::Serialize;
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
    rows: u64,
    name: String,
    path: String,
    bytes_len: u64,
    encoding: &'static str,
    build_ms: f64,
    header: Vec<String>,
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
    let start = start.min(table.rows);
    let end = start
        .saturating_add(u64::from(count.min(500)))
        .min(table.rows);
    let mut rows = Vec::with_capacity((end - start) as usize);
    for r in start..end {
        let mut rec = Vec::with_capacity(table.cols.max(8));
        csvcore::parse_record(data, table.offsets[(r + 1) as usize], table.delim, &mut rec);
        if rec.len() < table.cols {
            rec.resize(table.cols, String::new());
        }
        rows.push(rec);
    }
    Ok(RowWindow { start, rows })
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
    let data_rows = table.rows as usize;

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
    let mut rec = Vec::new();
    for r in 0..data_rows {
        csvcore::parse_record(data, table.offsets[r + 1], table.delim, &mut rec);
        for (i, t) in (st..st + n).enumerate() {
            match rec.get(t) {
                Some(v) => rows[i].push(v.clone()),
                None => rows[i].push(String::new()),
            }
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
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
            startup_path
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar CSVista");
}
