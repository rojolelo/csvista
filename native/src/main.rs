//! CSVista Native — prueba de visor CSV en egui puro (sin WebView).
//!
//! Reutiliza el mismo núcleo (`csvcore.rs`) que la app Tauri: mmap + índice de
//! offsets + parseo perezoso de las filas visibles. Solo lectura, con selección
//! de celda y copia con Ctrl+C.

#[path = "../../src-tauri/src/csvcore.rs"]
mod csvcore;

use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Instant;

use eframe::egui::{
    self, pos2, vec2, Align, Align2, CentralPanel, Color32, Context, CornerRadius, CursorIcon,
    FontId, Frame, Key, Layout, Margin, Rect, RichText, ScrollArea, Sense, Stroke, StrokeKind, Ui,
    Visuals,
};
use memmap2::Mmap;

// ---- Paleta «hoja contable» (la misma de la app Tauri) ----
const PAPER: Color32 = Color32::from_rgb(0xF4, 0xF5, 0xEF);
const PAPER2: Color32 = Color32::from_rgb(0xFB, 0xFC, 0xF8);
const STRIPE: Color32 = Color32::from_rgb(0xED, 0xF1, 0xE7);
const HOVER: Color32 = Color32::from_rgb(0xE3, 0xEA, 0xDB);
const INK: Color32 = Color32::from_rgb(0x18, 0x21, 0x1C);
const INK2: Color32 = Color32::from_rgb(0x3C, 0x4A, 0x42);
const INK3: Color32 = Color32::from_rgb(0x6F, 0x7B, 0x73);
const RULE: Color32 = Color32::from_rgb(0xD7, 0xDE, 0xD1);
const RED: Color32 = Color32::from_rgb(0xC6, 0x3A, 0x2B);
const RED_SOFT: Color32 = Color32::from_rgb(0xE2, 0xBA, 0xB4);
const SEL_BG: Color32 = Color32::from_rgb(0xFB, 0xEA, 0xE6);
const FOOTER: Color32 = Color32::from_rgb(0x1B, 0x26, 0x21);
const FOOTER_TEXT: Color32 = Color32::from_rgb(0xDB, 0xE3, 0xDA);
const FOOTER_MUTE: Color32 = Color32::from_rgb(0x93, 0xA4, 0x9A);

const ROW_H: f32 = 28.0;
const HEADER_H: f32 = 32.0;
const TOOLBAR_H: f32 = 46.0;
const STATUS_H: f32 = 24.0;

// ---- Datos cargados ----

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

struct Loaded {
    name: String,
    _path: PathBuf,
    source: Source,
    offsets: Vec<u64>,
    delim: u8,
    header: Vec<String>,
    cols: usize,
    rows: u64,
    widths: Vec<f32>,
    numeric: Vec<bool>,
    encoding: &'static str,
    size: u64,
    build_ms: f64,
    gutter: f32,
}

fn fmt_int(n: u64) -> String {
    let s = n.to_string();
    let len = s.len();
    let mut out = String::with_capacity(len + len / 3);
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    out
}

fn fmt_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut v = bytes as f64 / 1024.0;
    let units = ["KB", "MB", "GB", "TB"];
    let mut u = 0;
    while v >= 1024.0 && u < units.len() - 1 {
        v /= 1024.0;
        u += 1;
    }
    let txt = if v >= 100.0 {
        format!("{v:.0}")
    } else if v >= 10.0 {
        format!("{v:.1}")
    } else {
        format!("{v:.2}")
    };
    format!("{} {}", txt.replace('.', ","), units[u])
}

fn fmt_ms(ms: f64) -> String {
    if ms < 1.0 {
        "<1 ms".to_string()
    } else if ms < 1000.0 {
        format!("{:.0} ms", ms)
    } else {
        format!("{:.2} s", ms / 1000.0).replace('.', ",")
    }
}

fn is_numeric_like(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    let mut digit = false;
    for ch in t.chars() {
        if ch.is_ascii_digit() {
            digit = true;
        } else if !matches!(ch, '+' | '-' | '.' | ',' | '%' | ' ' | '\'' | '$' | '€' | '£' | '¥') {
            return false;
        }
    }
    digit
}

/// Recorta a `max_chars` caracteres añadiendo «…».
fn ellipsize(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        return s.to_string();
    }
    if max_chars <= 1 {
        return "…".to_string();
    }
    let mut out: String = s.chars().take(max_chars - 1).collect();
    out.push('…');
    out
}

fn load_file(path: &Path) -> Result<Loaded, String> {
    let started = Instant::now();
    let md = std::fs::metadata(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "No se encontró el archivo.".to_string(),
        std::io::ErrorKind::PermissionDenied => "No hay permiso para leer ese archivo.".to_string(),
        _ => format!("No se pudo abrir el archivo: {e}"),
    })?;
    if md.is_dir() {
        return Err("Eso es una carpeta, no un archivo.".to_string());
    }
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    if md.len() == 0 {
        return Err("El archivo está vacío.".to_string());
    }
    let file = File::open(path).map_err(|e| format!("No se pudo abrir «{name}»: {e}"))?;
    // SAFETY: archivo abierto en solo lectura; el visor no lo modifica.
    let mmap = unsafe { Mmap::map(&file) }.map_err(|e| format!("No se pudo leer «{name}»: {e}"))?;
    drop(file);

    let mut encoding: &'static str = "UTF-8";
    let source = if let Some(decoded) = csvcore::decode_utf16(&mmap) {
        encoding = if mmap[0] == 0xFF { "UTF-16 LE" } else { "UTF-16 BE" };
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
    let delim = csvcore::sniff_delimiter(data, bom);
    let idx = csvcore::index(data, delim);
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
    let sample_n = (rows as usize).min(160);

    // Anchos aproximados + detección de columnas numéricas con la muestra.
    let mut max_body_chars = vec![0usize; cols];
    let mut numeric_hits = vec![0usize; cols];
    let mut non_empty = vec![0usize; cols];
    let mut rec = Vec::new();
    for r in 0..sample_n {
        csvcore::parse_record(data, idx.offsets[r + 1], delim, &mut rec);
        for c in 0..cols {
            let v = rec.get(c).map(|s| s.as_str()).unwrap_or("");
            let t = v.trim();
            if t.is_empty() {
                continue;
            }
            non_empty[c] += 1;
            if is_numeric_like(t) {
                numeric_hits[c] += 1;
            }
            max_body_chars[c] = max_body_chars[c].max(t.chars().count().min(46));
        }
    }
    let mut widths = Vec::with_capacity(cols);
    let mut numeric = Vec::with_capacity(cols);
    for c in 0..cols {
        let head_w = header[c].chars().count().min(32) as f32 * 7.6;
        let body_w = max_body_chars[c] as f32 * 7.15;
        widths.push((head_w.max(body_w) + 28.0).clamp(88.0, 380.0));
        numeric.push(non_empty[c] > 0 && (numeric_hits[c] as f32 / non_empty[c] as f32) >= 0.6);
    }
    let gutter = (26.0 + fmt_int(rows.max(1)).chars().count() as f32 * 7.0).clamp(52.0, 104.0);

    Ok(Loaded {
        name,
        _path: path.to_path_buf(),
        source,
        offsets: idx.offsets,
        delim,
        header,
        cols,
        rows,
        widths,
        numeric,
        encoding,
        size: md.len(),
        build_ms: started.elapsed().as_secs_f64() * 1000.0,
        gutter,
    })
}

impl Loaded {
    fn data(&self) -> &[u8] {
        self.source.bytes()
    }

    fn delim_label(&self) -> &'static str {
        match self.delim {
            b',' => "coma",
            b';' => "punto y coma",
            b'\t' => "tabulador",
            b'|' => "barra",
            _ => "?",
        }
    }

    fn delim_symbol(&self) -> &'static str {
        match self.delim {
            b'\t' => "⇥",
            _ => match self.delim {
                b',' => ",",
                b';' => ";",
                b'|' => "|",
                _ => "?",
            },
        }
    }
}

// ---- App ----

struct ResizeDrag {
    col: usize,
    start_x: f32,
    start_w: f32,
}

struct CsvistaApp {
    table: Option<Loaded>,
    error: Option<String>,
    sel: Option<(usize, usize)>,
    h_offset: f32,
    visible: (usize, usize),
    resize: Option<ResizeDrag>,
    toast: Option<(String, Instant)>,
    h_target: Option<f32>,
    viewport_w: f32,
}

impl CsvistaApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        setup_style(&cc.egui_ctx);
        Self {
            table: None,
            error: None,
            sel: None,
            h_offset: 0.0,
            visible: (0, 0),
            resize: None,
            toast: None,
            h_target: None,
            viewport_w: 1200.0,
        }
    }

    fn toast(&mut self, msg: impl Into<String>) {
        self.toast = Some((msg.into(), Instant::now()));
    }

    fn open_path(&mut self, path: PathBuf) {
        match load_file(&path) {
            Ok(t) => {
                self.table = Some(t);
                self.sel = None;
                self.h_offset = 0.0;
                self.visible = (0, 0);
                self.error = None;
            }
            Err(e) => {
                self.toast(e.clone());
                if self.table.is_none() {
                    self.error = Some(e);
                }
            }
        }
    }

    fn pick_file(&mut self) {
        if let Some(path) = rfd::FileDialog::new()
            .add_filter("CSV / TSV", &["csv", "tsv", "txt", "CSV", "TSV", "TXT"])
            .add_filter("Todos los archivos", &["*"])
            .pick_file()
        {
            self.open_path(path);
        }
    }

    fn copy_selected(&mut self, ctx: &Context) {
        let Some((r, c)) = self.sel else { return };
        let Some(t) = &self.table else { return };
        if (r as u64) >= t.rows || c >= t.cols {
            return;
        }
        let mut rec = Vec::new();
        csvcore::parse_record(t.data(), t.offsets[r + 1], t.delim, &mut rec);
        let value = rec.get(c).cloned().unwrap_or_default();
        if value.is_empty() {
            self.toast("Celda vacía copiada");
        } else if value.chars().count() > 42 {
            self.toast("Celda copiada");
        } else {
            self.toast(format!("Copiado: «{value}»"));
        }
        ctx.copy_text(value);
    }
}

fn setup_style(ctx: &Context) {
    let mut v = Visuals::light();
    v.panel_fill = PAPER;
    v.window_fill = PAPER;
    v.override_text_color = Some(INK);
    v.extreme_bg_color = PAPER2;
    v.faint_bg_color = STRIPE;
    v.selection.bg_fill = SEL_BG;
    v.selection.stroke = Stroke::new(1.0, RED);
    // Botón principal (tinta sobre papel)
    v.widgets.inactive.bg_fill = INK;
    v.widgets.inactive.weak_bg_fill = INK;
    v.widgets.inactive.fg_stroke = Stroke::new(1.0, PAPER);
    v.widgets.hovered.bg_fill = Color32::from_rgb(0x26, 0x34, 0x2C);
    v.widgets.hovered.weak_bg_fill = Color32::from_rgb(0x26, 0x34, 0x2C);
    v.widgets.hovered.fg_stroke = Stroke::new(1.0, PAPER);
    v.widgets.active.bg_fill = Color32::from_rgb(0x14, 0x1B, 0x17);
    v.widgets.active.weak_bg_fill = Color32::from_rgb(0x14, 0x1B, 0x17);
    v.widgets.active.fg_stroke = Stroke::new(1.0, PAPER);
    v.widgets.inactive.corner_radius = CornerRadius::same(4);
    v.widgets.hovered.corner_radius = CornerRadius::same(4);
    v.widgets.active.corner_radius = CornerRadius::same(4);
    v.widgets.inactive.bg_stroke = Stroke::new(1.0, RULE);
    ctx.all_styles_mut(|style| {
        style.text_styles = [
            (egui::TextStyle::Body, FontId::proportional(13.5)),
            (egui::TextStyle::Button, FontId::proportional(13.0)),
            (egui::TextStyle::Small, FontId::proportional(11.5)),
            (egui::TextStyle::Monospace, FontId::monospace(12.0)),
            (egui::TextStyle::Heading, FontId::proportional(40.0)),
        ]
        .into_iter()
        .collect();
        style.visuals = v.clone();
        style.spacing.item_spacing = vec2(8.0, 4.0);
        style.spacing.button_padding = vec2(12.0, 6.0);
    });
    ctx.set_theme(egui::ThemePreference::Light);
}

fn paint_logo(ui: &mut Ui) {
    let (rect, _) = ui.allocate_exact_size(vec2(24.0, 24.0), Sense::hover());
    let p = ui.painter();
    p.rect_filled(rect, 5.0, INK);
    let l = rect.left();
    let t = rect.top();
    // "celdas" claras a ambos lados de la línea roja
    for (i, alpha) in [255u8, 190, 110].into_iter().enumerate() {
        let y = t + 6.0 + i as f32 * 4.4;
        let c = Color32::from_rgba_unmultiplied(244, 245, 239, alpha);
        p.rect_filled(Rect::from_min_size(pos2(l + 5.0, y), vec2(2.8, 2.4)), 0.6, c);
        p.rect_filled(Rect::from_min_size(pos2(l + 12.0, y), vec2(7.5 - i as f32 * 1.8, 2.4)), 0.6, c);
    }
    p.line_segment([pos2(l + 9.6, t + 4.8), pos2(l + 9.6, t + 19.4)], Stroke::new(1.4, RED));
}

impl eframe::App for CsvistaApp {
    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        let ctx: Context = ui.ctx().clone();
        // Archivos soltados sobre la ventana.
        let dropped: Vec<PathBuf> = ctx.input(|i| {
            i.raw
                .dropped_files
                .iter()
                .map(|f| f.path().to_path_buf())
                .collect()
        });
        if let Some(p) = dropped.first() {
            self.open_path(p.clone());
        }

        // Atajos: Ctrl+O abrir, Ctrl+C copiar celda seleccionada.
        let open_shortcut = ctx.input_mut(|i| {
            i.consume_shortcut(&egui::KeyboardShortcut::new(egui::Modifiers::COMMAND, Key::O))
        });
        if open_shortcut {
            self.pick_file();
        }
        let copy_shortcut = ctx.input(|i| i.modifiers.command && i.key_pressed(Key::C));
        if copy_shortcut {
            self.copy_selected(&ctx);
        }
        // Flechas izquierda/derecha: desplazamiento horizontal (además de rueda/arrastre).
        let (key_left, key_right) = ctx.input(|i| (i.key_pressed(Key::ArrowLeft), i.key_pressed(Key::ArrowRight)));
        if key_left || key_right {
            if let Some(t) = &self.table {
                let total = t.gutter + t.widths.iter().sum::<f32>();
                let max_h = (total - (self.viewport_w - 20.0)).max(0.0);
                let delta = if key_right { 160.0 } else { -160.0 };
                self.h_target = Some((self.h_offset + delta).clamp(0.0, max_h));
            }
        }

        // ---- Barra superior ----
        egui::Panel::top("toolbar")
            .exact_size(TOOLBAR_H)
            .frame(
                Frame::NONE
                    .fill(PAPER2)
                    .inner_margin(Margin::symmetric(12, 0)),
            )
            .show(ui, |ui| {
                ui.horizontal_centered(|ui| {
                    paint_logo(ui);
                    ui.label(RichText::new("CSVista").size(16.0).color(INK).strong());
                    ui.add_space(2.0);
                    ui.painter().line_segment(
                        [
                            pos2(ui.cursor().left(), ui.cursor().top() + 9.0),
                            pos2(ui.cursor().left(), ui.cursor().top() + 25.0),
                        ],
                        Stroke::new(1.0, RULE),
                    );
                    ui.add_space(6.0);
                    if ui
                        .add(egui::Button::new(RichText::new("Abrir CSV").color(PAPER)))
                        .on_hover_text("Abrir un archivo CSV (Ctrl+O)")
                        .clicked()
                    {
                        self.pick_file();
                    }
                    if let Some(t) = &self.table {
                        ui.add_space(4.0);
                        ui.label(RichText::new(format!("▤  {}", t.name)).color(INK2).size(13.0));
                    }
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if let Some(t) = &self.table {
                            ui.label(
                                RichText::new(format!(
                                    "{} filas · {} cols · {} · índice {}",
                                    fmt_int(t.rows),
                                    t.cols,
                                    fmt_bytes(t.size),
                                    fmt_ms(t.build_ms)
                                ))
                                .size(12.0)
                                .color(INK3),
                            );
                        }
                    });
                });
            });

        // ---- Barra inferior ----
        let status_right = match &self.table {
            Some(t) => format!(
                "{} columnas · {} · {} · separador «{}»",
                t.cols,
                fmt_bytes(t.size),
                t.encoding,
                t.delim_symbol()
            ),
            None => "Prueba nativa con egui · Sin WebView".to_string(),
        };
        let status_left = match &self.table {
            Some(t) if t.rows == 0 => "Sin filas de datos".to_string(),
            Some(t) => {
                let (f, l) = self.visible;
                if l > f {
                    format!("Filas {}–{} de {}", fmt_int(f as u64 + 1), fmt_int(l as u64), fmt_int(t.rows))
                } else {
                    format!("{} filas", fmt_int(t.rows))
                }
            }
            None => {
                if let Some(e) = &self.error {
                    format!("Error: {e}")
                } else {
                    "Sin archivo abierto".to_string()
                }
            }
        };
        egui::Panel::bottom("status")
            .exact_size(STATUS_H)
            .frame(
                Frame::NONE
                    .fill(FOOTER)
                    .inner_margin(Margin::symmetric(12, 0)),
            )
            .show(ui, |ui| {
                ui.horizontal_centered(|ui| {
                    ui.label(RichText::new(status_left).monospace().size(11.0).color(FOOTER_TEXT));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.label(RichText::new(status_right).monospace().size(11.0).color(FOOTER_MUTE));
                    });
                });
            });

        // ---- Zona central ----
        if self.table.is_none() {
            CentralPanel::default()
                .frame(Frame::NONE.fill(PAPER))
                .show(ui, |ui| {
                    let rect = ui.max_rect();
                    let lines = ui.painter();
                    let mut y = rect.top() + 10.0;
                    while y < rect.bottom() {
                        lines.line_segment(
                            [pos2(rect.left(), y), pos2(rect.right(), y)],
                            Stroke::new(1.0, Color32::from_rgba_unmultiplied(24, 33, 28, 12)),
                        );
                        y += 30.0;
                    }
                    ui.scope_builder(
                        egui::UiBuilder::new().max_rect(Rect::from_center_size(
                            rect.center(),
                            vec2(rect.width().min(720.0), 300.0),
                        )),
                        |ui| {
                            ui.vertical_centered(|ui| {
                                ui.add_space(40.0);
                                ui.label(
                                    RichText::new("Echa un vistazo a tu CSV.")
                                        .size(44.0)
                                        .color(INK),
                                );
                                ui.add_space(12.0);
                                ui.label(
                                    RichText::new(
                                        "Prueba nativa en egui, sin WebView. Arrastra un archivo aquí o pulsa Ctrl+O. Se indexa en tu equipo y aparece al instante.",
                                    )
                                    .size(14.5)
                                    .color(INK2),
                                );
                                ui.add_space(18.0);
                                if ui
                                    .add(egui::Button::new(RichText::new("Abrir CSV").color(PAPER).size(14.0)))
                                    .clicked()
                                {
                                    self.pick_file();
                                }
                                if let Some(e) = &self.error {
                                    ui.add_space(14.0);
                                    ui.label(RichText::new(e).color(RED));
                                }
                            });
                        },
                    );
                });
        } else if let Some(mut t) = self.table.take() {
            let prev_h = self.h_offset;
            let mut new_sel: Option<(usize, usize)> = None;
            let mut new_h = prev_h;
            let mut vis = (0usize, 0usize);
            let mut resize = self.resize.take();
            let sel_prev = self.sel;
            let mut vw = self.viewport_w;

            CentralPanel::default()
                .frame(Frame::NONE.fill(PAPER))
                .show(ui, |ui| {
                    let avail_w = ui.available_width();
                    vw = avail_w;

                    // ---- Cabecera fija ----
                    let (hrect, _) = ui.allocate_exact_size(vec2(avail_w, HEADER_H), Sense::hover());
                    let gutter = t.gutter;
                    let total_col_w: f32 = t.widths.iter().sum();

                    // Redimensionado de columnas desde la cabecera.
                    let pointer = ui.input(|i| i.pointer.interact_pos());
                    let primary_down = ui.input(|i| i.pointer.primary_down());
                    let primary_pressed = ui.input(|i| i.pointer.primary_pressed());
                    let mut resize_cursor = false;

                    if let Some(p) = pointer {
                        if p.y >= hrect.top() && p.y <= hrect.bottom() && p.x >= hrect.left() + gutter {
                            if let Some(rd) = &resize {
                                // Arrastrando: actualizar ancho
                                let w = (rd.start_w + (p.x - rd.start_x)).clamp(56.0, 720.0);
                                t.widths[rd.col] = w;
                                resize_cursor = true;
                            } else {
                                let mut acc = gutter;
                                for c in 0..t.cols {
                                    acc += t.widths[c];
                                    let bx = hrect.left() + acc - prev_h;
                                    if (p.x - bx).abs() <= 4.0 {
                                        resize_cursor = true;
                                        if primary_pressed {
                                            resize = Some(ResizeDrag {
                                                col: c,
                                                start_x: p.x,
                                                start_w: t.widths[c],
                                            });
                                        }
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    if resize.is_some() {
                        resize_cursor = true;
                        if !primary_down {
                            resize = None;
                        }
                    }
                    if resize_cursor {
                        ctx.set_cursor_icon(CursorIcon::ResizeHorizontal);
                    }

                    // Pintar cabecera
                    let hp = ui.painter();
                    hp.rect_filled(hrect, 0.0, PAPER2);
                    hp.line_segment(
                        [
                            pos2(hrect.left(), hrect.bottom() - 1.0),
                            pos2(hrect.right(), hrect.bottom() - 1.0),
                        ],
                        Stroke::new(2.0, INK),
                    );
                    let clip_cols =
                        Rect::from_min_max(pos2(hrect.left() + gutter, hrect.top()), pos2(hrect.right(), hrect.bottom()));
                    let hpc = hp.with_clip_rect(clip_cols);
                    let mut x = hrect.left() + gutter - prev_h;
                    for c in 0..t.cols {
                        let w = t.widths[c];
                        if x + w >= clip_cols.left() && x <= clip_cols.right() {
                            let is_num = t.numeric[c];
                            let sep_x = x + w;
                            hpc.line_segment(
                                [pos2(sep_x, hrect.top() + 7.0), pos2(sep_x, hrect.bottom() - 8.0)],
                                Stroke::new(1.0, RULE),
                            );
                            let ch_w = if is_num { 7.1 } else { 6.7 };
                            let max_chars = (((w - 22.0) / ch_w) as usize).max(1);
                            let label = ellipsize(&t.header[c], max_chars);
                            if is_num {
                                hpc.text(
                                    pos2(sep_x - 12.0, hrect.center().y),
                                    Align2::RIGHT_CENTER,
                                    label,
                                    FontId::monospace(11.5),
                                    INK2,
                                );
                            } else {
                                hpc.text(
                                    pos2(x + 12.0, hrect.center().y),
                                    Align2::LEFT_CENTER,
                                    label,
                                    FontId::proportional(12.5),
                                    INK,
                                );
                            }
                        }
                        x += w;
                    }
                    // Gutter de la cabecera (fijo a la izquierda)
                    let hg = Rect::from_min_size(hrect.min, vec2(gutter, HEADER_H));
                    hp.rect_filled(hg, 0.0, PAPER2);
                    hp.line_segment(
                        [pos2(hrect.left() + gutter - 0.75, hrect.top()), pos2(hrect.left() + gutter - 0.75, hrect.bottom())],
                        Stroke::new(1.6, RED),
                    );

                    // ---- Cuerpo con desplazamiento y dibujado virtualizado ----
                    if t.rows == 0 {
                        ui.add_space(40.0);
                        ui.vertical_centered(|ui| {
                            ui.label(
                                RichText::new("Este archivo solo tiene cabecera: no hay filas de datos.")
                                    .color(INK3)
                                    .size(13.5),
                            );
                        });
                    } else {
                        let total_w = gutter + total_col_w;
                        let total_h = t.rows as f32 * ROW_H;
                        let data = t.data();
                        let mut sa = ScrollArea::both()
                            .id_salt("grid")
                            .auto_shrink([false, false])
                            .scroll_bar_visibility(egui::scroll_area::ScrollBarVisibility::AlwaysVisible);
                        if let Some(x) = self.h_target.take() {
                            sa = sa.horizontal_scroll_offset(x);
                        }
                        let out = sa.show_viewport(ui, |ui, viewport| {
                                let (rect, _) = ui.allocate_exact_size(vec2(total_w, total_h), Sense::hover());
                                let painter = ui.painter();
                                let clip = ui.clip_rect();
                                painter.rect_filled(rect, 0.0, PAPER);

                                let first = ((viewport.min.y / ROW_H).floor() as i64).max(0) as usize;
                                let last = (((viewport.max.y / ROW_H).ceil() as i64).max(0) as usize)
                                    .min(t.rows as usize);
                                vis = (first, last);

                                // Columnas visibles (coordenadas de contenido)
                                let c_vis_lo = viewport.min.x.max(gutter);
                                let c_vis_hi = viewport.max.x;
                                let mut visible_cols: Vec<(usize, f32)> = Vec::new();
                                let mut cx = gutter;
                                for c in 0..t.cols {
                                    let w = t.widths[c];
                                    if cx + w >= c_vis_lo && cx <= c_vis_hi {
                                        visible_cols.push((c, cx));
                                    }
                                    cx += w;
                                }

                                let pointer = ui.input(|i| i.pointer.interact_pos());
                                let primary_clicked = ui.input(|i| i.pointer.primary_clicked());
                                let hover_row = pointer.and_then(|p| {
                                    if !clip.contains(p) || p.x < clip.left() + gutter {
                                        return None;
                                    }
                                    let cy = p.y - rect.min.y;
                                    if cy < 0.0 {
                                        return None;
                                    }
                                    let r = (cy / ROW_H).floor() as usize;
                                    if r < t.rows as usize {
                                        Some(r)
                                    } else {
                                        None
                                    }
                                });

                                let mut rec: Vec<String> = Vec::new();
                                for r in first..last {
                                    let y = rect.min.y + r as f32 * ROW_H;
                                    let row_rect = Rect::from_min_size(pos2(rect.min.x, y), vec2(total_w, ROW_H));
                                    let alt = r % 2 == 1;
                                    let hovered = hover_row == Some(r);
                                    let row_bg = if hovered {
                                        HOVER
                                    } else if alt {
                                        STRIPE
                                    } else {
                                        PAPER
                                    };
                                    painter.rect_filled(row_rect, 0.0, row_bg);

                                    csvcore::parse_record(data, t.offsets[r + 1], t.delim, &mut rec);

                                    for &(c, content_x) in &visible_cols {
                                        let x = rect.min.x + content_x;
                                        let w = t.widths[c];
                                        let cell_rect = Rect::from_min_size(pos2(x, y), vec2(w, ROW_H));
                                        if sel_prev == Some((r, c)) {
                                            painter.rect_filled(cell_rect.shrink(1.0), 2.0, SEL_BG);
                                            painter.rect_stroke(
                                                cell_rect.shrink(1.0),
                                                2.0,
                                                Stroke::new(1.5, RED),
                                                StrokeKind::Inside,
                                            );
                                        }
                                        if primary_clicked {
                                            if let Some(p) = pointer {
                                                if cell_rect.contains(p) && p.x >= clip.left() + gutter && clip.contains(p) {
                                                    new_sel = Some((r, c));
                                                }
                                            }
                                        }
                                        let val = rec.get(c).map(|s| s.as_str()).unwrap_or("");
                                        if !val.is_empty() {
                                            let is_num = t.numeric[c];
                                            let ch_w = if is_num { 7.0 } else { 6.6 };
                                            let max_chars = (((w - 22.0) / ch_w) as usize).max(1);
                                            let text = ellipsize(val, max_chars);
                                            let cp = painter.with_clip_rect(cell_rect.intersect(clip));
                                            if is_num {
                                                cp.text(
                                                    pos2(x + w - 12.0, y + ROW_H * 0.5),
                                                    Align2::RIGHT_CENTER,
                                                    text,
                                                    FontId::monospace(12.0),
                                                    INK,
                                                );
                                            } else {
                                                cp.text(
                                                    pos2(x + 12.0, y + ROW_H * 0.5),
                                                    Align2::LEFT_CENTER,
                                                    text,
                                                    FontId::proportional(13.0),
                                                    INK,
                                                );
                                            }
                                        }
                                    }

                                    // Números de fila fijos a la izquierda (sticky)
                                    let gx = clip.left();
                                    let grect = Rect::from_min_size(pos2(gx, y), vec2(gutter, ROW_H));
                                    let g_bg = if hovered {
                                        HOVER
                                    } else if alt {
                                        STRIPE
                                    } else {
                                        PAPER
                                    };
                                    painter.rect_filled(grect, 0.0, g_bg);
                                    painter.line_segment(
                                        [pos2(gx + gutter - 0.75, y), pos2(gx + gutter - 0.75, y + ROW_H)],
                                        Stroke::new(1.4, RED_SOFT),
                                    );
                                    painter.text(
                                        pos2(gx + gutter - 10.0, y + ROW_H * 0.5),
                                        Align2::RIGHT_CENTER,
                                        fmt_int(r as u64 + 1),
                                        FontId::monospace(10.5),
                                        if sel_prev.map(|(sr, _)| sr == r).unwrap_or(false) {
                                            RED
                                        } else {
                                            INK3
                                        },
                                    );
                                }
                            });
                        new_h = out.state.offset().x;
                    }
                });

            if let Some(s) = new_sel {
                self.sel = Some(s);
            }
            self.h_offset = new_h;
            self.viewport_w = vw;
            self.visible = vis;
            self.resize = resize;
            self.table = Some(t);
        }

        // ---- Aviso flotante ----
        if let Some((msg, at)) = &self.toast {
            let elapsed = at.elapsed().as_secs_f32();
            if elapsed > 2.4 {
                self.toast = None;
            } else {
                ctx.request_repaint_after(std::time::Duration::from_millis(120));
                egui::Area::new(egui::Id::new("toast"))
                    .anchor(Align2::CENTER_BOTTOM, vec2(0.0, -40.0))
                    .order(egui::Order::Foreground)
                    .show(&ctx, |ui| {
                        Frame::NONE
                            .fill(INK)
                            .corner_radius(6)
                            .inner_margin(Margin::symmetric(12, 7))
                            .show(ui, |ui| {
                                ui.label(RichText::new(msg.as_str()).color(PAPER).size(12.5));
                            });
                    });
            }
        }

        // Un frame extra tras cada evento: así la selección/scroll recién pintados se ven al instante.
        if ctx.input(|i| !i.events.is_empty()) {
            ctx.request_repaint();
        }

    }
}

fn main() -> eframe::Result {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1280.0, 820.0])
            .with_min_inner_size([900.0, 520.0])
            .with_title("CSVista (egui nativo · prueba)"),
        ..Default::default()
    };
    let initial_file = std::env::args()
        .skip(1)
        .find(|a| !a.starts_with('-') && Path::new(a).is_file())
        .map(PathBuf::from);
    eframe::run_native(
        "CSVista (egui nativo · prueba)",
        options,
        Box::new(move |cc| {
            let mut app = CsvistaApp::new(cc);
            if let Some(p) = initial_file {
                app.open_path(p);
            }
            Ok(Box::new(app))
        }),
    )
}
