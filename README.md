# CSVista

**CSVista** is a fast **CSV viewer for Windows** built with **Rust, Tauri and React**: a lightweight desktop CSV/TSV reader that opens very large files instantly (memory-mapped index and a virtualized table), with minimal editing, row operations, copy/paste, undo/redo and a transposed view.

Visor de CSV para Windows pensado para abrir archivos enormes al instante, con edición mínima: cambiar el valor de una celda, insertar filas donde quieras y duplicar filas. Hecho con **Tauri 2 + Rust + React**.

> **Nota:** proyecto creado 100 % con IA (código, diseño y pruebas asistidos por IA) para uso personal.

![CSVista](docs/captura.png)

## Qué hace

- Abre CSV, TSV y similares por arrastrar y soltar, con `Ctrl+O`, desde el botón **Abrir CSV** o pasando la ruta como argumento (`CSVista.exe datos.csv`).
- Indexa el archivo una sola vez y solo analiza las filas que caben en pantalla.
- Desplazamiento virtualizado: la tabla solo tiene en el DOM las filas visibles.
- Detecta el separador automáticamente (`, ; tabulador |`) y permite cambiarlo a mano.
- Codificaciones: UTF-8 (con o sin BOM), UTF-16 LE/BE con BOM y Windows-1252 como respaldo.
- Comillas, comillas escapadas (`""`), saltos de línea dentro de campos, CRLF/LF/CR, líneas en blanco y filas irregulares.
- Columnas numéricas alineadas a la derecha en monoespaciada, resto en sans.
- Redimensionar columnas arrastrando el borde; doble clic para ajustar una; botón **Ajustar columnas** para todas.
- Navegación con teclado (`↑ ↓ ← →`, `Inicio`, `Fin`, `RePág`, `AvPág`, `Ctrl+Inicio`, `Ctrl+Fin`).
- **Copiar sin editar**: selecciona una celda (o un rango, o una fila entera) y pulsa `Ctrl+C`; o clic derecho → **Copiar valor** / **Copiar fila**. Nunca entra en modo edición.
- **Selección tipo hoja de cálculo**: clic en una celda, arrastra o usa `Shift+flechas` / `Shift+clic` para rangos rectangulares; clic en el **número de fila** (y arrastra o `Shift+clic` para varias) selecciona filas completas. `Ctrl+flecha abajo/arriba` salta al final/principio de la tabla y `Ctrl+flecha izq./der.` a los extremos de la fila.
- **Vista transpuesta** (botón **Transponer** o `Ctrl+T`): intercambia filas y columnas. Cada columna original pasa a ser una fila (`Campo | Fila 1 | Fila 2 | …`), ideal para archivos anchos con pocas filas. Si el archivo es un único registro, cada valor se muestra como una fila en una sola columna. Disponible hasta 200 filas de datos.
- Sin nube ni telemetría: todo ocurre en tu equipo y el archivo solo se escribe cuando pulsas **Guardar**.

## Editar, insertar, duplicar y eliminar filas

![Menú contextual de fila](docs/edicion.png)

- **Cambiar una celda**: doble clic sobre ella (o `Enter` / `F2` con la celda seleccionada), escribe el valor y `Enter` para confirmar o `Esc` para cancelar. `Tab` confirma y pasa a la siguiente columna.
- **Insertar donde quieras**: clic derecho sobre una celda o sobre el **número de fila** → **Insertar fila arriba** o **Insertar fila abajo** (abre la primera celda de la fila nueva para escribir directamente).
- **Duplicar fila**: clic derecho → **Duplicar fila** (la copia justo debajo con sus valores actuales, incluidos los cambios sin guardar).
- **Eliminar filas**: con una fila (o varias con `Shift+clic`/arrastre en los números) seleccionada, pulsa `Supr`/`Retroceso`; o clic derecho → **Eliminar fila**. En una selección de celdas, `Supr`/`Retroceso` **vacía el contenido** de las celdas seleccionadas.
- **Copiar y pegar dentro de la app**: `Ctrl+C` copia la selección (celda, rango o filas) como texto TSV al portapapeles y también en un portapapeles interno; `Ctrl+V` pega en la celda activa reemplazando su valor y, si copiaste un rango, rellena tantas filas/columnas como quepan. No hace falta entrar en modo edición. Si no hay portapapeles interno se intenta leer el del sistema (TSV).
- **Fila nueva vacía + `Esc`**: si insertas o duplicas una fila y la abandonas sin escribir nada, `Esc` la descarta y desaparece (solo si sigue completamente vacía).
- **Deshacer / rehacer**: `Ctrl+Z` deshace y `Ctrl+Y` (o `Ctrl+Shift+Z`) rehace los cambios pendientes (celdas, pegados, insertar/duplicar/eliminar filas, filas vacías descartadas). Historial de hasta 30 pasos en memoria; se limpia al guardar o abrir otro archivo. Mientras editas una celda, `Ctrl+Z` actúa sobre el texto del campo.
- Las celdas modificadas llevan una **esquinita roja**; las filas nuevas se marcan como cambios pendientes.
- **Guardar**: botón rojo **Guardar** (aparece cuando hay cambios) o `Ctrl+S`. Escribe el archivo en disco y lo vuelve a indexar sin perder la posición del scroll.
- Si intentas abrir otro archivo, cambiar el separador o cerrar la ventana con cambios sin guardar, la app pide confirmación.
- La edición solo está activa en la vista normal (en la vista transpuesta se puede ver, seleccionar y copiar, no editar).
- Al guardar: sin filas insertadas ni eliminadas, las filas no tocadas se copian byte a byte y solo se regeneran las editadas; si hay filas insertadas, duplicadas o eliminadas se reescribe el archivo en el nuevo orden con el mismo separador y entrecomillado correctos. Se conserva Windows-1252 o UTF-8 (y el BOM si lo había). Los archivos UTF-16 se guardan como UTF-8.

## Vista transpuesta

![Vista transpuesta](docs/transpuesto.png)

Con **Transponer** (`Ctrl+T`) las columnas se muestran como filas: `Campo` contiene el nombre de cada columna original y `Fila 1`, `Fila 2`… los valores. Si el archivo es un único registro (como el de la captura, una sola fila con 208 campos), cada valor aparece en una fila bajo la columna `Valor`, sin scroll lateral.

## Rendimiento

Medido en este equipo (12 hilos, 32 GB de RAM, Windows 11) con un CSV de **1.000.000 de filas × 8 columnas (81 MiB)**:

| Operación | Tiempo |
|---|---|
| Indexar el archivo completo | **59 ms** (mediana; mín. 54 ms) |
| Analizar 100 filas | **0,07 ms** |
| Abrir el archivo en la app (mapear, detectar y indexar) | **~90 ms** (medido en la barra inferior) |

Archivos de hasta 1.000.000 de filas se desplazan de forma continua. Por encima de eso, el scroll se asigna proporcionalmente para que el último registro siga siendo alcanzable (Chromium limita la altura de un elemento a ~33,5 millones de píxeles).

## Cómo está optimizado

- **`memmap2`**: el archivo no se carga ni se copia; se recorre directamente desde el sistema operativo.
- **Índice de offsets**: una pasada con `memchr` (SIMD) guarda solo el offset de inicio de cada registro (8 bytes por fila). Las filas nunca se analizan por adelantado.
- **Lectura perezosa**: el frontend pide ventanas de filas (`get_rows`, o `get_transposed` en la vista transpuesta) y el backend parsea únicamente esas filas.
- **Virtualización propia**: filas de altura fija, solo lo visible (+ margen) está en el DOM, sin librerías de tablas. Las filas están memorizadas (`React.memo`), así que al desplazarse solo se montan las nuevas.
- **Edición ligera**: los cambios viven en memoria (mapa de celdas editadas + filas insertadas); al guardar, las filas intactas se copian tal cual, así que el coste es proporcional a lo modificado.
- **Perfil de release**: `opt-level = 3`, LTO, `codegen-units = 1`, `strip`, `panic = "abort"`.
- **Fuentes empaquetadas** (IBM Plex Sans/Mono) para que la app sea 100 % offline.

## Desarrollo

Requisitos: Rust (MSVC), Node.js 20+, Visual Studio Build Tools con la carga de trabajo **Desarrollo para escritorio con C++** y WebView2 (incluido en Windows 11).

```powershell
npm install
npm run tauri dev
```

Pruebas del núcleo CSV (índice, comillas, codificaciones, detección de separador, serialización):

```powershell
cd src-tauri
cargo test
```

## Compilar el instalador

```powershell
npm run tauri build
```

Salidas:

- Ejecutable portable: `src-tauri/target/release/csvista.exe`
- Instalador NSIS: `src-tauri/target/release/bundle/nsis/CSVista_1.2.1_x64-setup.exe`

El instalador registra la asociación con `.csv` y `.tsv` (rol «Visor») y se instala por usuario, sin permisos de administrador.

## Releases (GitHub)

El workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) compila la app en cada sistema operativo y adjunta los binarios a un **borrador de release**:

| Plataforma | Runner | Destino | Archivos generados |
|---|---|---|---|
| Windows x64 | `windows-latest` | `x86_64-pc-windows-msvc` | `CSVista_x.y.z_x64-setup.exe` + `CSVista_x.y.z_portable_x64.zip` |
| macOS Apple Silicon | `macos-latest` | `aarch64-apple-darwin` | `CSVista_x.y.z_aarch64.dmg` |
| Linux x64 (.deb) | `ubuntu-22.04` | `x86_64-unknown-linux-gnu` | `CSVista_x.y.z_amd64.deb` |

macOS y Linux **no se pueden compilar desde Windows**: necesitan Xcode/SDK de macOS o las librerías de WebKit de Linux. Por eso la compilación cruzada se hace en GitHub Actions (gratis en repos privados con cuota mensual; los minutos de macOS cuentan ×10 y los de Windows ×2). Windows de 32 bits no se distribuye.

### Publicar una versión (automático)

1. Sube la versión en los tres sitios: `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json` (y actualiza el lock con `npm install --package-lock-only`).
2. Crea y empuja el tag:
   ```powershell
   git tag v1.1.1
   git push origin v1.1.1
   ```
3. El workflow se dispara solo. Cuando terminen los 3 trabajos, ve a **Releases → borrador `v1.1.1`**, revisa los archivos y pulsa **Publish release** (o `gh release edit v1.1.1 --draft=false`).

También se puede lanzar a mano desde **Actions → Release → Run workflow** (sin tag, usa la versión de `tauri.conf.json`).

### Publicar una versión (manual)

Sin CI, cada binario solo se puede generar en su sistema operativo:

```powershell
# En Windows
npm ci
npm run tauri build
# → src-tauri/target/release/bundle/nsis/CSVista_x.y.z_x64-setup.exe
# → src-tauri/target/release/csvista.exe (portable)
```

```bash
# En macOS (Apple Silicon)
npm ci && npm run tauri build -- --bundles app,dmg
# En Linux (Ubuntu/Pop!_OS):
sudo apt install libwebkit2gtk-4.1-dev build-essential libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
npm ci && npm run tauri build -- --bundles deb
```

Después, con [GitHub CLI](https://cli.github.com/):

```powershell
gh release create v1.1.1 --title "CSVista v1.1.1" --notes "Novedades…" `
  CSVista_1.1.1_x64-setup.exe CSVista_1.1.1_portable_x64.zip ...
# Añade --draft para revisarlo antes de publicar; para adjuntar más tarde:
gh release upload v1.1.1 archivo-extra.zip
```

O desde la web: **Releases → Draft a new release → elige/crea el tag → arrastra los archivos → Publish release**.

## Estructura

```
csv-viewer/
├─ src/                     Frontend React + TypeScript
│  ├─ App.tsx               Barra, estado, atajos, menú contextual, confirmaciones
│  ├─ TableView.tsx         Tabla virtualizada, selección de celdas/filas/rangos, edición, copiar/pegar
│  ├─ lib/format.ts         Formato es-ES, anchos de columna, detección de numéricos
│  ├─ lib/clipboard.ts      Portapapeles interno y conversión TSV
│  └─ styles.css            Tema «hoja contable» (papel verde, tinta, lápiz rojo)
├─ src-tauri/
│  ├─ src/csvcore.rs        Núcleo: index(), parse_record(), write_record(), sniff_delimiter(), tests
│  ├─ src/lib.rs            Comandos Tauri: open_file, get_rows, get_transposed, insert_row,
│  │                        duplicate_row, delete_rows, discard_empty_inserted_row, set_cell,
│  │                        set_cells, save_file, startup_path
│  ├─ tauri.conf.json       Ventana, CSP, iconos, asociaciones de archivo
│  └─ capabilities/         Permisos (diálogo de apertura/confirmación, destruir ventana)
└─ samples/                 Archivos de ejemplo (ventas, inventario cp1252, UTF-16, comillas)
```

## Limitaciones conocidas

- Windows de 64 bits únicamente (el workflow también compila macOS Apple Silicon y Linux .deb; no se han probado en ejecución aquí).
- Edición mínima: no se pueden añadir, borrar ni editar columnas, ni editar la cabecera.
- En la vista transpuesta no se edita ni se eliminan filas (sí se selecciona y copia); insertar, duplicar y eliminar solo están disponibles en la vista normal.
- La vista transpuesta está limitada a archivos con **hasta 200 filas de datos** (el botón se desactiva en archivos más largos) y no virtualiza en horizontal; en ella no se edita.
- Al guardar con filas insertadas se reescribe el archivo completo con el formato normalizado (mismo separador, comillas solo cuando hacen falta y el mismo tipo de salto de línea predominante).
- Si el archivo se modifica fuera de CSVista mientras está abierto, la app puede mostrar una instantánea inconsistente; vuelve a abrirlo.
- Los archivos de más de un millón de filas se desplazan en saltos proporcionales (una fila por tick) en lugar de píxel a píxel.
- No es una hoja de cálculo: sin fórmulas, filtros, ordenación ni exportación.

## Licencia

**PolyForm Noncommercial 1.0.0** (source-available; no es «open source» según OSI). Texto completo en [`LICENSE.md`](LICENSE.md).

En resumen (el texto de `LICENSE.md` manda):

- **Puedes** usar, copiar, modificar y distribuir CSVista para fines **no comerciales**: uso personal, hobby, estudio, investigación, proyectos amateur, y también organizaciones sin ánimo de lucro, instituciones educativas, administraciones públicas, sanidad o protección del medio ambiente (aunque tengan financiación).
- **No puedes** venderlo, cobrar por su uso ni usarlo con fines comerciales (por ejemplo, como herramienta de trabajo en una empresa con ánimo de lucro) sin permiso.
- **Debes** conservar el aviso de copyright y darlo con cualquier copia o trabajo derivado:
  `Required Notice: Copyright (c) 2026 Ronny Legones (rojolelo) - https://github.com/rojolelo/csvista`
  y entregar también una copia de la licencia (o su URL).
- Se concede uso de patentes, pero si demandas alegando que CSVista infringe una patente, la licencia termina. Sin garantía ni responsabilidad.

¿Uso comercial u otra licencia? Abre un issue o contacta con [@rojolelo](https://github.com/rojolelo).
