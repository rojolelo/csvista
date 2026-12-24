# CSVista

**CSVista** is a fast **CSV viewer for Windows** built with **Rust, Tauri and React**: a lightweight desktop CSV/TSV reader that opens very large files instantly (memory-mapped index and a virtualized table), with minimal editing, row operations, copy/paste, undo/redo and a transposed view.

![CSVista](docs/captura.png)

## Installation

Download the latest version from [GitHub Releases](https://github.com/rojolelo/csvista/releases/latest). In the asset names below, `x.y.z` is the release version.

| Download | File | Notes |
|---|---|---|
| Windows x64 installer | `CSVista_x.y.z_x64-setup.exe` | Installs CSVista per user (no administrator rights required) and associates `.csv` and `.tsv` files with CSVista as a viewer. |
| Windows x64 portable | `CSVista_x.y.z_portable_x64.zip` | Unzip and run `csvista.exe`; no installation needed. |
| Linux x64 (.deb) | `CSVista_x.y.z_amd64.deb` | Published for Debian/Ubuntu-based distributions, but not runtime-tested yet. |

**Platform support:** Windows 10/11 64-bit is the primary supported and tested platform. The Linux `.deb` package is published but has not been runtime-tested, and macOS builds are not currently published.

### Automatic updates

Starting with v1.2.2, installed Windows copies check GitHub Releases at startup. When a newer version is available, a non-blocking notice offers **Update now** (downloads, verifies and installs the update, then restarts CSVista) or **Later**. Portable and Linux builds show **Download**, which opens the Releases page in the browser. No administrator rights are required; the first updater-enabled version has to be installed manually once.

## What it does

- Opens CSV, TSV and similar files by drag and drop, with `Ctrl+O`, from the **Open CSV** button, or by passing the path as an argument (`CSVista.exe data.csv`).
- Indexes the file once and parses only the rows that fit on screen.
- Virtualized scrolling: only the visible rows are in the DOM.
- Automatically detects the delimiter (`,`, `;`, tab, `|`) and lets you change it manually.
- Encodings: UTF-8 (with or without BOM), UTF-16 LE/BE with BOM, and Windows-1252 as a fallback.
- Handles quotes, escaped quotes (`""`), line breaks inside fields, CRLF/LF/CR line endings, blank lines and irregular rows.
- Numeric columns are right-aligned in a monospaced font; everything else uses a sans-serif font.
- Resize columns by dragging their border; double-click a border to fit one column; use **Fit columns** to fit them all.
- Keyboard navigation (`↑ ↓ ← →`, `Home`, `End`, `Page Up`, `Page Down`, `Ctrl+Home`, `Ctrl+End`).
- **Copy without editing**: select a cell (or a range, or a whole row) and press `Ctrl+C`; or right-click → **Copy value** / **Copy row**. This never enters edit mode.
- **Spreadsheet-style selection**: click a cell, drag, or use `Shift+Arrows` / `Shift+click` to select rectangular ranges; click a **row number** (and drag or `Shift+click` for multiple rows) to select entire rows. `Ctrl+Down/Up` jumps to the end/start of the table, and `Ctrl+Left/Right` jumps to the ends of the row.
- **Transposed view** (**Transpose** button or `Ctrl+T`): swaps rows and columns. Each original column becomes a row (`Field | Row 1 | Row 2 | …`), which is ideal for wide files with few rows. If the file is a single record, each value is shown as a row in a single column. Available for up to 200 data rows.
- **Language**: English and Spanish UI, switchable from the flag buttons on the start screen or from the app menu (right-click the CSVista logo while a file is open → **Options → Change language**). The choice is remembered on your device.
- **Update notice**: installed Windows builds offer one-click updates; portable/Linux builds link to GitHub Releases (see [Automatic updates](#automatic-updates)).
- No cloud and no telemetry: everything happens on your machine, and the file is written only when you press **Save**.

## Edit, insert, duplicate and delete rows

![Row context menu](docs/edicion.png)

- **Edit a cell**: double-click it (or press `Enter` / `F2` with the cell selected), type the value, then `Enter` to confirm or `Esc` to cancel. `Tab` confirms and moves to the next column.
- **Insert anywhere**: right-click a cell or a **row number** → **Insert row above** or **Insert row below** (opens the first cell of the new row for typing right away).
- **Duplicate a row**: right-click → **Duplicate row** (copies it just below with its current values, including unsaved changes).
- **Delete rows**: with one row (or several via `Shift+click`/drag on the row numbers) selected, press `Delete`/`Backspace`; or right-click → **Delete row**. With a cell selection, `Delete`/`Backspace` **clears the contents** of the selected cells.
- **Copy and paste inside the app**: `Ctrl+C` copies the selection (cell, range or rows) to the clipboard as TSV text and also to an internal clipboard; `Ctrl+V` pastes into the active cell, replacing its value, and if you copied a range, fills as many rows/columns as fit. No need to enter edit mode. If there is no internal clipboard, it tries to read the system clipboard (TSV).
- **New empty row + `Esc`**: if you insert or duplicate a row and leave it without typing anything, `Esc` discards it and it disappears (only if it is still completely empty).
- **Undo / redo**: `Ctrl+Z` undoes and `Ctrl+Y` (or `Ctrl+Shift+Z`) redoes pending changes (cells, pastes, inserting/duplicating/deleting rows, discarded empty rows). History holds up to 30 steps in memory; it is cleared when you save or open another file. While editing a cell, `Ctrl+Z` acts on the field's text.
- Modified cells get a **small red corner**; new rows are marked as pending changes.
- **Save**: red **Save** button (appears when there are changes) or `Ctrl+S`. Writes the file to disk and re-indexes it without losing the scroll position.
- If you try to open another file, change the delimiter or close the window with unsaved changes, the app asks for confirmation.
- Editing is only active in the normal view (in the transposed view you can view, select and copy, but not edit).
- On save: with no inserted or deleted rows, untouched rows are copied byte for byte and only edited rows are regenerated; if rows have been inserted, duplicated or deleted, the whole file is rewritten in the new order with the same delimiter and correct quoting. Windows-1252 or UTF-8 is preserved (along with the BOM if there was one). UTF-16 files are saved as UTF-8.

## Transposed view

![Transposed view](docs/transpuesto.png)

With **Transpose** (`Ctrl+T`), columns are shown as rows: `Field` holds the name of each original column and `Row 1`, `Row 2`… hold the values. If the file is a single record (like the one in the screenshot, a single row with 208 fields), each value appears as a row under the `Value` column, with no horizontal scrolling.

## Performance

Measured on a machine with 12 threads, 32 GB RAM and Windows 11, using a CSV with **1,000,000 rows × 8 columns (81 MiB)**:

| Operation | Time |
|---|---|
| Index the whole file | **59 ms** (median; min 54 ms) |
| Parse 100 rows | **0.07 ms** |
| Open the file in the app (map, detect and index) | **~90 ms** (measured in the status bar) |

Files of up to 1,000,000 rows scroll smoothly. Above that, scrolling is assigned proportionally so the last record remains reachable (Chromium limits an element's height to about 33.5 million pixels).

## How it's optimized

- **`memmap2`**: the file is neither loaded nor copied; it is read directly through the operating system.
- **Offset index**: a single pass with `memchr` (SIMD) stores only the start offset of each record (8 bytes per row). Rows are never parsed ahead of time.
- **Lazy reading**: the frontend requests windows of rows (`get_rows`, or `get_transposed` in the transposed view) and the backend parses only those rows.
- **Custom virtualization**: fixed-height rows, only the visible ones (+ margin) are in the DOM, no table libraries. Rows are memoized (`React.memo`), so scrolling only mounts new rows.
- **Lightweight editing**: changes live in memory (a map of edited cells + inserted rows); on save, untouched rows are copied as-is, so the cost is proportional to what was modified.
- **Release profile**: `opt-level = 3`, LTO, `codegen-units = 1`, `strip`, `panic = "abort"`.
- **Bundled fonts** (IBM Plex Sans/Mono) so the app is 100% offline.

## Build from source

Prerequisites: Rust (MSVC), Node.js 20+, Visual Studio Build Tools with the **Desktop development with C++** workload, and WebView2 (included in Windows 11).

```powershell
npm install
npm run tauri dev
```

Core CSV tests (index, quotes, encodings, delimiter detection, serialization):

```powershell
cd src-tauri
cargo test
```

Build the release executable and installer:

```powershell
npm run tauri build
```

Outputs:

- Portable executable: `src-tauri/target/release/csvista.exe`
- NSIS installer: `src-tauri/target/release/bundle/nsis/CSVista_x.y.z_x64-setup.exe` (where `x.y.z` is the app version)

The installer associates `.csv` and `.tsv` files with CSVista (viewer role) and installs per user, without administrator permissions.

## Project structure

```
csv-viewer/
├─ src/                     React + TypeScript frontend
│  ├─ App.tsx               Toolbar, state, shortcuts, context menu, confirmations
│  ├─ TableView.tsx         Virtualized table, cell/row/range selection, editing, copy/paste
│  ├─ i18n.ts               English/Spanish translations and language persistence
│  ├─ lib/format.ts         Locale-aware number formatting, column widths, numeric detection
│  ├─ lib/clipboard.ts      Internal clipboard and TSV conversion
│  └─ styles.css            "Account book" theme (green paper, ink, red pencil)
├─ src-tauri/
│  ├─ src/csvcore.rs        Core: index(), parse_record(), write_record(), sniff_delimiter(), tests
│  ├─ src/lib.rs            Tauri commands: open_file, get_rows, get_transposed, insert_row,
│  │                        duplicate_row, delete_rows, discard_empty_inserted_row, set_cell,
│  │                        set_cells, save_file, undo, redo, startup_path, update_mode
│  ├─ tauri.conf.json       Window, CSP, icons, file associations, updater public key
│  ├─ tauri.updater.conf.json  Release-only override enabling signed updater artifacts
│  └─ capabilities/         Permissions (dialogs, updater, restart, opener, destroy window)
└─ samples/                 Sample files (sales, Windows-1252 inventory, UTF-16 TSV, quoted fields)
```

## Known limitations

- 64-bit only; 32-bit Windows is not distributed. Windows 10/11 x64 is the primary supported and tested platform; the Linux `.deb` package has not been runtime-tested.
- Minimal editing: columns cannot be added, deleted or edited, and the header cannot be edited.
- In the transposed view you cannot edit or delete rows (selection and copy work); inserting, duplicating and deleting rows are only available in the normal view.
- The transposed view is limited to files with **up to 200 data rows** (the button is disabled for longer files) and does not virtualize horizontally; editing is disabled there.
- Saving with inserted rows rewrites the entire file in normalized form (same delimiter, quotes only where needed, and the same predominant line ending).
- If the file is modified outside CSVista while it is open, the app may show an inconsistent snapshot; reopen it.
- Files with more than one million rows scroll in proportional steps (one row per tick) instead of pixel by pixel.
- Automatic in-app updates apply to installed Windows builds; portable builds and Linux `.deb` show the update notice with a **Download** link to GitHub Releases instead.
- Not a spreadsheet: no formulas, filters, sorting or export.

## License

**MIT + Commons Clause v1.0** (source-available; not "open source" according to the OSI). Full text in [`LICENSE.md`](LICENSE.md).

In short (the text of `LICENSE.md` prevails):

- **You may** use, copy, modify, merge, publish, distribute and sublicense CSVista, including at work and in for-profit companies, for commercial or non-commercial purposes.
- **You may not** sell CSVista or charge third parties for a product or service whose value derives entirely or substantially from its functionality (paid copies, hosting/SaaS, consulting or support on it). You may integrate it into a larger product that provides its own value.
- **You must** keep the copyright notice and the complete license (MIT + the Commons Clause notice) in all copies or substantial portions. No credit in the UI is required.
- The right to sublicense under these same terms is granted, and there is no obligation to share modifications (no copyleft). No warranty or liability.

Want to sell it or unsure whether your product fits? Open an issue or contact [@rojolelo](https://github.com/rojolelo).
