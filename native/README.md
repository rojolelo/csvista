# CSVista Native (egui, sin WebView) — prueba

Prototipo **solo de prueba** en la rama `native-egui`: un visor CSV de solo lectura escrito en Rust con **egui/eframe**, sin WebView2, para comparar consumo de memoria y sensación de uso frente a la app Tauri.

Comparte el mismo núcleo que la app principal (`../src-tauri/src/csvcore.rs`): `mmap` + índice de offsets + parseo perezoso de las filas visibles.

## Ejecutar

```powershell
cd native
cargo run --release -- ..\samples\ventas-2026.csv
```

(El ejecutable compilado queda en `native/target/release/csvista-native.exe`.)

## Qué tiene

- Abrir CSV con **Abrir CSV** (diálogo nativo), `Ctrl+O`, arrastrando un archivo a la ventana o pasando la ruta como argumento.
- Tabla virtualizada pintada a mano: cabecera fija, números de fila fijos a la izquierda (sticky), rayado cebra, columnas numéricas alineadas a la derecha en monoespaciada, anchos calculados con la muestra.
- Desplazamiento con rueda/arrastre; `←`/`→` desplazan horizontalmente; barras de desplazamiento siempre visibles.
- Redimensionar columnas arrastrando los separadores de la cabecera.
- Clic para seleccionar una celda y `Ctrl+C` para copiarla.
- Barra superior y de estado con filas/columnas/tamaño/codificación/separador/tiempo de índice; estado vacío con reglas de papel.
- Misma paleta «hoja contable» y las mismas codificaciones (UTF-8, UTF-16, Windows-1252) y detección de separador.

## Qué NO tiene (por ser prueba)

- Edición, insertar/duplicar/eliminar filas, portapapeles interno, deshacer, vista transpuesta.
- Selección de rangos/filas, atajos de salto (`Ctrl+flechas`), menú contextual.
- Negrita real (egui usa las fuentes por defecto, sin variantes de peso empaquetadas).
- Probado solo en Windows; eframe soporta Linux (X11/Wayland) y macOS, y egui/eframe tiene soporte experimental para iOS/Android/web, pero **no se ha compilado ni probado** en esas plataformas.

## Notas de rendimiento (medidas en este equipo)

- Backend de render: **glow (OpenGL)**. Con el backend por defecto de eframe 0.38 (`wgpu`) el proceso usaba ~240 MB de working set / ~430 MB privados; con `glow` baja mucho.
- Desactivada la feature `system_fonts` (cargaba fuentes del sistema): de ~137/134 MB a ~75/80 MB.
- En reposo con `ventas-2026.csv`: **1 proceso**, ~75 MB working set / ~76–80 MB privados.
- Con `bench-1m.csv` (1.000.000 filas, 81 MiB): índice en ~78 ms; privados ~88 MB (los ~81 MiB del archivo mapeado aparecen en working set como páginas de caché compartidas, no como memoria privada); tras desplazarse, ~97 MB privados.
- Frente a la app Tauri: ~92 MB repartidos en 7 procesos (WebView2). La ganancia de RAM es moderada (un solo proceso, sin runtime WebView2 ni Motor JS), no un orden de magnitud; el coste dominante aquí es el driver OpenGL/egui.
