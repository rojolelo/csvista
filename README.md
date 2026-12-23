# CSVista

Visor de CSV para Windows, de **solo lectura** y pensado para abrir archivos enormes al instante. Hecho con **Tauri 2 + Rust + React**.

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
- Navegación con teclado (`↑ ↓ ← →`, `Inicio`, `Fin`, `RePág`, `AvPág`, `Ctrl+Inicio`, `Ctrl+Fin`) y `Ctrl+C` para copiar la celda seleccionada.
- **Vista transpuesta** (botón **Transponer** o `Ctrl+T`): intercambia filas y columnas. Cada columna original pasa a ser una fila (`Campo | Fila 1 | Fila 2 | …`), ideal para archivos anchos con pocas filas y para no hacer scroll lateral. Si el archivo es un único registro (sin filas de datos), cada valor se muestra como una fila en una sola columna. Disponible para archivos con hasta 200 filas de datos.
- Sin edición, sin nube, sin telemetría: el archivo se mapea en memoria en solo lectura.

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

Tamaños: ejecutable **4,7 MB**, instalador **1,78 MB**.

Archivos de hasta 1.000.000 de filas se desplazan de forma continua. Por encima de eso, el scroll se asigna proporcionalmente para que el último registro siga siendo alcanzable (Chromium limita la altura de un elemento a ~33,5 millones de píxeles).

## Cómo está optimizado

- **`memmap2`**: el archivo no se carga ni se copia; se recorre directamente desde el sistema operativo.
- **Índice de offsets**: una pasada con `memchr` (SIMD) guarda solo el offset de inicio de cada registro (8 bytes por fila). Las filas nunca se analizan por adelantado.
- **Lectura perezosa**: el frontend pide ventanas de filas (`get_rows`, o `get_transposed` en la vista transpuesta) y el backend parsea únicamente esas filas.
- **Virtualización propia**: filas de altura fija, solo lo visible (+ margen) está en el DOM, sin librerías de tablas. Las filas están memorizadas (`React.memo`), así que al desplazarse solo se montan las nuevas.
- **Perfil de release**: `opt-level = 3`, LTO, `codegen-units = 1`, `strip`, `panic = "abort"`.
- **Fuentes empaquetadas** (IBM Plex Sans/Mono) para que la app sea 100 % offline.

## Desarrollo

Requisitos: Rust (MSVC), Node.js 20+, Visual Studio Build Tools con la carga de trabajo **Desarrollo para escritorio con C++** y WebView2 (incluido en Windows 11).

```powershell
npm install
npm run tauri dev
```

Pruebas del núcleo CSV (índice, comillas, codificaciones, detección de separador):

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
- Instalador NSIS: `src-tauri/target/release/bundle/nsis/CSVista_1.0.0_x64-setup.exe`

El instalador registra la asociación con `.csv` y `.tsv` (rol «Visor») y se instala por usuario, sin permisos de administrador.

## Releases (GitHub)

El workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) compila la app en cada sistema operativo y adjunta los binarios a un **borrador de release**:

| Plataforma | Runner | Destino | Archivos generados |
|---|---|---|---|
| Windows x64 | `windows-latest` | `x86_64-pc-windows-msvc` | `CSVista_x.y.z_x64-setup.exe` + `CSVista_x.y.z_portable_x64.zip` |
| Windows x86 (32 bits) | `windows-latest` | `i686-pc-windows-msvc` | `CSVista_x.y.z_x86-setup.exe` + `CSVista_x.y.z_portable_x86.zip` |
| macOS Apple Silicon | `macos-latest` | `aarch64-apple-darwin` | `CSVista_x.y.z_aarch64.dmg` |
| Linux x64 (.deb) | `ubuntu-22.04` | `x86_64-unknown-linux-gnu` | `csvista_x.y.z_amd64.deb` |

macOS y Linux **no se pueden compilar desde Windows**: necesitan Xcode/SDK de macOS o las librerías de WebKit de Linux. Por eso la compilación cruzada se hace en GitHub Actions (gratis en repos privados con cuota mensual; los minutos de macOS cuentan ×10 y los de Windows ×2).

### Publicar una versión (automático)

1. Sube la versión en los tres sitios: `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json` (y actualiza el lock con `npm install --package-lock-only`).
2. Crea y empuja el tag:
   ```powershell
   git tag v1.0.1
   git push origin v1.0.1
   ```
3. El workflow se dispara solo. Cuando terminen los 4 trabajos, ve a **Releases → borrador `v1.0.1`**, revisa los archivos y pulsa **Publish release** (o `gh release edit v1.0.1 --draft=false`).

También se puede lanzar a mano desde **Actions → Release → Run workflow** (sin tag, usa la versión de `tauri.conf.json`).

### Publicar una versión (manual)

Sin CI, cada binario solo se puede generar en su sistema operativo:

```powershell
# En Windows (x64; para 32 bits añade --target i686-pc-windows-msvc)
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
gh release create v1.0.1 --title "CSVista v1.0.1" --notes "Novedades…" `
  CSVista_1.0.1_x64-setup.exe CSVista_1.0.1_portable_x64.zip ...
# Añade --draft para revisarlo antes de publicar; para adjuntar más tarde:
gh release upload v1.0.1 archivo-extra.zip
```

O desde la web: **Releases → Draft a new release → elige/crea el tag → arrastra los archivos → Publish release**.

## Estructura

```
csv-viewer/
├─ src/                     Frontend React + TypeScript
│  ├─ App.tsx               Barra, estado, atajos, arrastrar y soltar, estado vacío
│  ├─ TableView.tsx         Tabla virtualizada, selección, redimensionado
│  ├─ lib/format.ts         Formato es-ES, anchos de columna, detección de numéricos
│  └─ styles.css            Tema «hoja contable» (papel verde, tinta, lápiz rojo)
├─ src-tauri/
│  ├─ src/csvcore.rs        Núcleo: index(), parse_record(), sniff_delimiter(), tests
│  ├─ src/lib.rs            Comandos Tauri: open_file, get_rows, get_transposed, startup_path
│  ├─ tauri.conf.json       Ventana, CSP, iconos, asociaciones de archivo
│  └─ capabilities/         Permisos (solo diálogo de apertura)
└─ samples/                 Archivos de ejemplo (ventas, inventario cp1252, UTF-16, comillas)
```

## Limitaciones conocidas

- Windows de 64 bits únicamente (Tauri también compilaría para macOS/Linux, pero no se ha probado).
- Solo lectura.
- Si el archivo se modifica mientras está abierto, el visor puede mostrar una instantánea inconsistente; vuelve a abrirlo.
- Los archivos de más de un millón de filas se desplazan en saltos proporcionales (una fila por tick) en lugar de píxel a píxel.
- La vista transpuesta está limitada a archivos con **hasta 200 filas de datos** (el botón se desactiva en archivos más largos) y no virtualiza en horizontal: con muchas filas originales la tabla transpuesta tendría demasiadas columnas.
- No es un editor de CSV ni una hoja de cálculo: sin fórmulas, filtros ni exportación.
