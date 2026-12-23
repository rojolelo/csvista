//! Núcleo de CSVista: indexado y lectura perezosa de CSV sobre bytes en memoria.
//!
//! El índice guarda solo el offset de inicio de cada registro (8 bytes por fila).
//! Los campos se analizan únicamente para las filas visibles en pantalla.

use memchr::{memchr, memchr3};

/// Delimitadores que sabemos detectar automáticamente.
pub const CANDIDATES: [u8; 4] = [b',', b';', b'\t', b'|'];

/// Longitud del BOM UTF-8 al principio del archivo (0 si no hay).
pub fn bom_len(data: &[u8]) -> usize {
    if data.starts_with(&[0xEF, 0xBB, 0xBF]) {
        3
    } else {
        0
    }
}

/// Detecta el delimitador más probable mirando hasta 20 registros (64 KiB).
///
/// Las comillas solo se tratan como especiales al inicio de un campo, igual que
/// en el indexado y el parseo, para que archivos poco ortodoxos sigan funcionando.
pub fn sniff_delimiter(data: &[u8], start: usize) -> u8 {
    const MAX_RECORDS: usize = 20;

    let start = start.min(data.len());
    let end = data.len().min(start + 64 * 1024);
    let sample = &data[start..end];

    let mut counts = [[0u32; 4]; MAX_RECORDS];
    let mut records = 0usize;
    let mut rec_nonempty = false;
    let mut field_start = true;
    let mut in_quotes = false;
    let mut i = 0usize;

    while i < sample.len() && records < MAX_RECORDS {
        let b = sample[i];
        if in_quotes {
            if b == b'"' {
                if sample.get(i + 1) == Some(&b'"') {
                    i += 2;
                    continue;
                }
                in_quotes = false;
                field_start = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' if field_start => {
                in_quotes = true;
                i += 1;
                continue;
            }
            b'\n' | b'\r' => {
                if b == b'\r' && sample.get(i + 1) == Some(&b'\n') {
                    i += 1;
                }
                if rec_nonempty {
                    records += 1;
                    rec_nonempty = false;
                }
                field_start = true;
            }
            _ => {
                rec_nonempty = true;
                let mut is_delim = false;
                if records < MAX_RECORDS {
                    for (k, c) in CANDIDATES.iter().enumerate() {
                        if b == *c {
                            counts[records][k] += 1;
                            is_delim = true;
                        }
                    }
                }
                field_start = is_delim;
            }
        }
        i += 1;
    }
    if rec_nonempty && records < MAX_RECORDS {
        records += 1;
    }

    if records == 0 {
        return b',';
    }

    // Prioridad en caso de empate: punto y coma (uso habitual en español),
    // coma, tabulador y barra vertical.
    const PRIORITY: [u8; 4] = [b';', b',', b'\t', b'|'];

    let mut best = b',';
    let mut best_score = (false, 0usize, 0usize, 0usize, 0usize);
    for k in 0..4 {
        let mut present = 0usize;
        let mut total = 0usize;
        let mut freq = [0usize; MAX_RECORDS + 1];
        for r in 0..records {
            let n = counts[r][k] as usize;
            if n > 0 {
                present += 1;
                total += n;
                freq[n.min(MAX_RECORDS)] += 1;
            }
        }
        let mode = freq.into_iter().max().unwrap_or(0);
        let priority = 4 - PRIORITY.iter().position(|c| *c == CANDIDATES[k]).unwrap_or(3);
        let score = (present == records, mode, present, total, priority);
        if score > best_score {
            best_score = score;
            best = CANDIDATES[k];
        }
    }
    if best_score.3 == 0 {
        return b',';
    }
    best
}

/// Resultado de recorrer el archivo una sola vez.
#[derive(Debug, Clone)]
pub struct Index {
    /// Offset en bytes del inicio de cada registro (la cabecera es el registro 0).
    pub offsets: Vec<u64>,
    /// Máximo número de campos visto en cualquier registro.
    pub max_fields: usize,
}

/// Recorre `data` una vez y anota dónde empieza cada registro.
///
/// Respeta comillas (incluidas comillas escapadas `""` y saltos de línea dentro
/// de campos entrecomillados), acepta `\n`, `\r\n` y `\r`, ignora líneas en
/// blanco y omite el BOM UTF-8.
pub fn index(data: &[u8], delim: u8) -> Index {
    let start = bom_len(data);
    let len = data.len();
    let mut offsets: Vec<u64> = Vec::with_capacity(len / 48 + 8);
    let mut max_fields = 1usize;

    #[derive(Clone, Copy, PartialEq)]
    enum St {
        FieldStart,
        Raw,
        Quoted,
    }

    let mut st = St::FieldStart;
    let mut i = start;
    let mut fields = 1usize;
    let mut rec_active = false;

    while i < len {
        match st {
            St::FieldStart => {
                let b = data[i];
                if b == b'\n' || b == b'\r' {
                    if rec_active {
                        max_fields = max_fields.max(fields);
                        rec_active = false;
                        fields = 1;
                    }
                    i += 1;
                    if b == b'\r' && data.get(i) == Some(&b'\n') {
                        i += 1;
                    }
                    continue;
                }
                if !rec_active {
                    rec_active = true;
                    offsets.push(i as u64);
                    fields = 1;
                }
                if b == b'"' {
                    st = St::Quoted;
                    i += 1;
                } else if b == delim {
                    fields += 1;
                    i += 1;
                } else {
                    st = St::Raw;
                }
            }
            St::Raw => match memchr3(b'\n', b'\r', delim, &data[i..]) {
                None => {
                    i = len;
                }
                Some(p) => {
                    let c = data[i + p];
                    i += p + 1;
                    if c == delim {
                        fields += 1;
                        st = St::FieldStart;
                    } else {
                        if c == b'\r' && data.get(i) == Some(&b'\n') {
                            i += 1;
                        }
                        max_fields = max_fields.max(fields);
                        fields = 1;
                        rec_active = false;
                        st = St::FieldStart;
                    }
                }
            },
            St::Quoted => match memchr(b'"', &data[i..]) {
                None => {
                    i = len;
                }
                Some(p) => {
                    i += p + 1;
                    if data.get(i) == Some(&b'"') {
                        i += 1; // comilla escapada
                    } else {
                        st = St::Raw;
                    }
                }
            },
        }
    }
    if rec_active {
        max_fields = max_fields.max(fields);
    }

    Index {
        offsets,
        max_fields,
    }
}

/// Parsea un único registro que empieza en `start` y añade sus campos a `out`.
///
/// Debe usar el mismo `delim` con el que se construyó el índice.
pub fn parse_record(data: &[u8], start: u64, delim: u8, out: &mut Vec<String>) {
    out.clear();
    let len = data.len();
    let mut i = start as usize;
    let mut buf: Vec<u8> = Vec::new();

    loop {
        buf.clear();
        if i < len {
            if data[i] == b'"' {
                i += 1;
                // Contenido entrecomillado; `""` equivale a una comilla literal.
                loop {
                    match memchr(b'"', &data[i..]) {
                        None => {
                            buf.extend_from_slice(&data[i..]);
                            i = len;
                            break;
                        }
                        Some(p) => {
                            buf.extend_from_slice(&data[i..i + p]);
                            i += p + 1;
                            if i < len && data[i] == b'"' {
                                buf.push(b'"');
                                i += 1;
                            } else {
                                break;
                            }
                        }
                    }
                }
                // Texto suelto después de la comilla de cierre, si lo hay.
                if i < len && data[i] != delim && data[i] != b'\n' && data[i] != b'\r' {
                    let j = i + memchr3(delim, b'\n', b'\r', &data[i..]).unwrap_or(len - i);
                    buf.extend_from_slice(&data[i..j]);
                    i = j;
                }
            } else {
                let j = i + memchr3(delim, b'\n', b'\r', &data[i..]).unwrap_or(len - i);
                buf.extend_from_slice(&data[i..j]);
                i = j;
            }
        }
        out.push(decode_field(&buf));
        if i >= len || data[i] == b'\n' || data[i] == b'\r' {
            break;
        }
        // data[i] == delim: pasamos al siguiente campo
        i += 1;
    }
}

/// Decodifica un campo como UTF-8 y, si no es válido, como Windows-1252.
fn decode_field(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_owned(),
        Err(_) => bytes.iter().map(|&b| cp1252_char(b)).collect(),
    }
}

fn cp1252_char(b: u8) -> char {
    const EXTRA: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8D}', 'Ž', '\u{8F}',
        '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9D}', 'ž', 'Ÿ',
    ];
    if (0x80..0xA0).contains(&b) {
        EXTRA[(b - 0x80) as usize]
    } else {
        b as char
    }
}

/// Detecta si el archivo parece UTF-8 válido o Windows-1252.
pub fn detect_encoding(data: &[u8]) -> &'static str {
    let sample = &data[..data.len().min(4 * 1024 * 1024)];
    match std::str::from_utf8(sample) {
        Ok(_) => "UTF-8",
        // Un corte a mitad de un carácter multibyte al final de la muestra no
        // convierte el archivo en Windows-1252.
        Err(e) if e.error_len().is_none() && e.valid_up_to() + 4 > sample.len() => "UTF-8",
        Err(_) => "Windows-1252",
    }
}

/// Codifica un carácter en Windows-1252 si es representable.
pub fn cp1252_byte(ch: char) -> Option<u8> {
    const EXTRA: [(u8, char); 27] = [
        (0x80, '€'), (0x82, '‚'), (0x83, 'ƒ'), (0x84, '„'), (0x85, '…'), (0x86, '†'), (0x87, '‡'),
        (0x88, 'ˆ'), (0x89, '‰'), (0x8A, 'Š'), (0x8B, '‹'), (0x8C, 'Œ'), (0x8E, 'Ž'), (0x91, '‘'),
        (0x92, '’'), (0x93, '“'), (0x94, '”'), (0x95, '•'), (0x96, '–'), (0x97, '—'), (0x98, '˜'),
        (0x99, '™'), (0x9A, 'š'), (0x9B, '›'), (0x9C, 'œ'), (0x9E, 'ž'), (0x9F, 'Ÿ'),
    ];
    let cp = ch as u32;
    if cp < 0x80 || (0xA0..=0xFF).contains(&cp) {
        return Some(cp as u8);
    }
    EXTRA.iter().find(|(_, c)| *c == ch).map(|(b, _)| *b)
}

/// ¿Todos los caracteres del texto se pueden escribir en Windows-1252?
pub fn all_cp1252(s: &str) -> bool {
    s.chars().all(|c| cp1252_byte(c).is_some())
}

/// Serializa un registro CSV (sin salto de línea) en `out`.
///
/// Entrecomilla solo cuando hace falta (delimitador, comillas, saltos de línea
/// o espacios al principio/final). Codifica en UTF-8 o Windows-1252.
pub fn write_record(fields: &[String], delim: u8, cp1252: bool, out: &mut Vec<u8>) {
    fn push_char(out: &mut Vec<u8>, ch: char, cp1252: bool) {
        if cp1252 {
            out.push(cp1252_byte(ch).unwrap_or(b'?'));
        } else {
            let mut buf = [0u8; 4];
            out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
        }
    }
    out.clear();
    for (i, f) in fields.iter().enumerate() {
        if i > 0 {
            out.push(delim);
        }
        let needs_quote = f.bytes().any(|b| b == delim || b == b'"' || b == b'\n' || b == b'\r')
            || f.starts_with(char::is_whitespace)
            || f.ends_with(char::is_whitespace);
        if needs_quote {
            out.push(b'"');
            for ch in f.chars() {
                if ch == '"' {
                    out.extend_from_slice(b"\"\"");
                } else {
                    push_char(out, ch, cp1252);
                }
            }
            out.push(b'"');
        } else {
            for ch in f.chars() {
                push_char(out, ch, cp1252);
            }
        }
    }
}

/// Decodifica un archivo UTF-16 con BOM (LE o BE) a texto UTF-8 sin BOM.
pub fn decode_utf16(data: &[u8]) -> Option<String> {
    if data.len() < 2 {
        return None;
    }
    let little = match (data[0], data[1]) {
        (0xFF, 0xFE) => true,
        (0xFE, 0xFF) => false,
        _ => return None,
    };
    let units = data[2..].chunks_exact(2).map(|c| {
        if little {
            u16::from_le_bytes([c[0], c[1]])
        } else {
            u16::from_be_bytes([c[0], c[1]])
        }
    });
    Some(char::decode_utf16(units).map(|r| r.unwrap_or('\u{FFFD}')).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(data: &[u8], delim: u8) -> Vec<Vec<String>> {
        let idx = index(data, delim);
        let mut out = Vec::new();
        let mut rec = Vec::new();
        for &off in &idx.offsets {
            parse_record(data, off, delim, &mut rec);
            out.push(rec.clone());
        }
        out
    }

    #[test]
    fn basic_and_crlf() {
        let data = b"name,age\r\nAna,31\r\nLuis,28\r\n";
        let idx = index(data, b',');
        assert_eq!(idx.offsets, vec![0, 10, 18]);
        assert_eq!(idx.max_fields, 2);
        assert_eq!(
            rows(data, b','),
            vec![
                vec!["name", "age"],
                vec!["Ana", "31"],
                vec!["Luis", "28"]
            ]
        );
    }

    #[test]
    fn no_trailing_newline() {
        let data = b"a,b\n1,2";
        let idx = index(data, b',');
        assert_eq!(idx.offsets.len(), 2);
        assert_eq!(rows(data, b','), vec![vec!["a", "b"], vec!["1", "2"]]);
    }

    #[test]
    fn quoted_fields_with_delimiter_newline_and_escaped_quotes() {
        let data = b"id,note\n1,\"hola, \"\"mundo\"\"\nlinea 2\"\n2,plain\n";
        let idx = index(data, b',');
        assert_eq!(idx.offsets.len(), 3, "debe haber cabecera y 2 filas");
        let r = rows(data, b',');
        assert_eq!(r[0], vec!["id", "note"]);
        assert_eq!(r[1], vec!["1", "hola, \"mundo\"\nlinea 2"]);
        assert_eq!(r[2], vec!["2", "plain"]);
    }

    #[test]
    fn blank_lines_are_skipped() {
        let data = b"a,b\n\n1,2\n\r\n3,4\n\n";
        let idx = index(data, b',');
        assert_eq!(idx.offsets.len(), 3);
        let r = rows(data, b',');
        assert_eq!(r.len(), 3);
        assert_eq!(r[2], vec!["3", "4"]);
    }

    #[test]
    fn trailing_delimiter_gives_empty_field() {
        let data = b"a,b,c\n1,,\n,2,\n";
        let idx = index(data, b',');
        assert_eq!(idx.max_fields, 3);
        let r = rows(data, b',');
        assert_eq!(r[1], vec!["1", "", ""]);
        assert_eq!(r[2], vec!["", "2", ""]);
    }

    #[test]
    fn bom_is_skipped() {
        let data = b"\xEF\xBB\xBFcol1;col2\n1;2\n";
        let idx = index(data, b';');
        assert_eq!(idx.offsets[0], 3);
        let r = rows(data, b';');
        assert_eq!(r[0], vec!["col1", "col2"]);
    }

    #[test]
    fn quotes_only_special_at_field_start() {
        let data = b"item,size\nTornillo 12\" ,3\n\"Tuerca 1/2\"\"\",4\n";
        let idx = index(data, b',');
        assert_eq!(idx.offsets.len(), 3);
        let r = rows(data, b',');
        assert_eq!(r[1], vec!["Tornillo 12\" ", "3"]);
        assert_eq!(r[2], vec!["Tuerca 1/2\"", "4"]);
    }

    #[test]
    fn header_only() {
        let data = b"a,b,c\n";
        let idx = index(data, b',');
        assert_eq!(idx.offsets, vec![0]);
        assert_eq!(idx.max_fields, 3);
        let idx2 = index(b"a,b,c", b',');
        assert_eq!(idx2.offsets, vec![0]);
        assert_eq!(idx2.max_fields, 3);
    }

    #[test]
    fn ragged_rows_track_max_fields() {
        let data = b"a,b\n1,2,3,4\n5\n";
        let idx = index(data, b',');
        assert_eq!(idx.max_fields, 4);
        let r = rows(data, b',');
        assert_eq!(r[1].len(), 4);
        assert_eq!(r[2].len(), 1);
    }

    #[test]
    fn sniffs_common_delimiters() {
        assert_eq!(sniff_delimiter(b"a,b,c\n1,2,3\n", 0), b',');
        assert_eq!(sniff_delimiter(b"a;b;c\n1;2;3\n", 0), b';');
        assert_eq!(sniff_delimiter(b"a\tb\tc\n1\t2\t3\n", 0), b'\t');
        assert_eq!(sniff_delimiter(b"a|b|c\n1|2|3\n", 0), b'|');
        // Comas decimales con punto y coma como separador.
        assert_eq!(sniff_delimiter(b"producto;importe\nPan;1,50\nLeche;2,35\n", 0), b';');
        // Comas dentro de campos entrecomillados no confunden.
        assert_eq!(
            sniff_delimiter(b"a,b\n\"x;y;z\",2\n\"p;q\",4\n", 0),
            b','
        );
        // Una sola columna: coma por defecto.
        assert_eq!(sniff_delimiter(b"nombre\nAna\nLuis\n", 0), b',');
    }

    #[test]
    fn cp1252_fallback() {
        // "México" en Windows-1252 (0xE9) y "€" (0x80)
        let data = b"ciudad,precio\nM\xE9xico,12\x80\n";
        let r = rows(data, b',');
        assert_eq!(r[1], vec!["México", "12€"]);
        assert_eq!(detect_encoding(b"hola mundo\n"), "UTF-8");
        assert_eq!(detect_encoding(data), "Windows-1252");
    }

    #[test]
    fn write_record_round_trip() {
        let values = [
            "simple",
            "con,coma",
            "con;punto y coma",
            "dijo \"hola\"",
            "dos\nlíneas",
            "  espacios  ",
            "",
            "México 12€",
            "pestaña\taquí",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
        for delim in [b',', b';', b'\t', b'|'] {
            for cp1252 in [false, true] {
                let mut bytes = Vec::new();
                write_record(&values, delim, cp1252, &mut bytes);
                let mut parsed = Vec::new();
                parse_record(&bytes, 0, delim, &mut parsed);
                assert_eq!(parsed, values, "delim={delim} cp1252={cp1252}");
            }
        }
        // Campos sin caracteres especiales no se entrecomillan.
        let mut out = Vec::new();
        write_record(&["a".into(), "12,50".into()], b';', false, &mut out);
        assert_eq!(String::from_utf8(out).unwrap(), "a;12,50");
    }

    #[test]
    fn write_record_cp1252_bytes() {
        let mut out = Vec::new();
        write_record(&["México".into(), "12€".into()], b',', true, &mut out);
        assert_eq!(out, b"M\xE9xico,12\x80");
        assert!(all_cp1252("México 12€ — «ok»"));
        assert!(!all_cp1252("emoji 😀"));
        assert_eq!(cp1252_byte('😀'), None);
        assert_eq!(cp1252_byte('ñ'), Some(0xF1));
    }

    #[test]
    fn utf16_decode() {
        let text = "a\tb\n1\t2\n";
        let mut bytes = vec![0xFF, 0xFE];
        for u in text.encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        let decoded = decode_utf16(&bytes).unwrap();
        assert_eq!(decoded, text);
        assert_eq!(decode_utf16(b"abc"), None);
    }
}
