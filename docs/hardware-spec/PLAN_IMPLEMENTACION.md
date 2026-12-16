# Plan de Implementación Oficial (7 Fases — Sección 22)

Plan alineado estrictamente con las Secciones 1–22. Durante las Fases 1–5 se construirá la nueva arquitectura modular y su batería Vitest manteniendo compilable la app actual hasta la integración visual en Fase 6.

## Fase 1 — Núcleo
- Instalar `vitest` en `package.json` y crear la estructura base `src/machines/`, `src/engine/`, `src/dsp/`, `src/cassette/`, `src/session/`, `src/tests/`.
- Implementar contratos base (`Machine.ts`, `Tascam244Config.ts`, `Cassette.ts`, `TapePosition.ts`, `Session.ts`, `Track.ts`, `Recording.ts`) con constantes desconocidas marcadas explícitamente.
- Implementar `TransportEngine.ts` (FSM de 13 estados, integración física $x(t) = \int v(\tau)\,d\tau$, física de carretes, motor de cabezales, `Pitch ±15 %` a `3¾ ips`).
- Implementar núcleo DSP base sin DOM (gestión dinámica de tamaño de bloque, cero asignaciones por bloque) + `AudioWorklet` (`RealtimeEngine.ts`) y `OfflineRenderer.ts`, más grabación/reproducción de 4 pistas mono por bloques dispersos (`C-60` / `C-90`).

## Fase 2 — Operaciones
- Implementar reglas reales de modos **`SYNC`** (`BUS L`→1/3, `BUS R`→2/4, máx. 2 pistas, bloqueo incompatible) y **`4 CH REC`** (ruta directa 1→1..4→4, sin overdub, advertencia y borrado destructivo de 4 pistas), aplicando `min(capacidadMáquina, entradasFísicas)`.
- Implementar sobrescritura destructiva en `RecordingRegion` + descarte físico de audio sobrescrito.
- Implementar **Punch-in / Punch-out** según geometría Ferrite/Permalloy (pantalla y soporte pedal).
- Implementar **Bounce** a través de la cadena de grabación magnética (respetando pistas/buses disponibles) y flujo de **Mixdown estéreo externo** (exportación como soporte externo + reimportación regrabada en 2 pistas mono).

## Fase 3 — Sonido
- Implementar en `src/dsp/` (compartido Realtime + Offline + Vitest):
  - `preamps/`: `MIC 1 mV / LINE 0.3 V`, `Trim ~50 dB`, detector `Overload +22 dB`, saturación progresiva cerca de `5,6 V` con oversampling selectivo.
  - `equalizers/`: 2 bandas Peak/Dip paramétricas (`62 Hz–1,5 kHz` y `1 kHz–8 kHz`, `±15 dB`) suavizadas sin clics.
  - `heads/`: *gap loss* ($\sin(\pi g f / v)/(\pi g f / v)$), *spacing loss*, *azimuth*, contorno, diferencias grabación/reproducción, `70 μs` y *crosstalk* (`>70 dB`).
  - `tape/` y `noise/`: bias óptimo y desviación, formulaciones `TDK SA` y `Maxell UDXL-II` (y estructura `Maxell XLII` marcada como pendiente de caracterización), MOL vs. SOL con oversampling selectivo, *modulation noise*, ruido magnético y *wow/flutter* correlacionado (`0,04 % RMS / 0,06 % peak`).
  - `noise-reduction/`: 4× `DbxTypeIIEncoder` y 4× `DbxTypeIIDecoder` independientes con filtro de detector RMS, pre/deénfasis y estados continuos (cinta físicamente entre encoder y decoder).

## Fase 4 — Mixer
- Implementar `src/mixer/`: `Channel.ts` (`MIC/LINE–OFF–TAPE`, `Access Send/Return`), `Bus.ts` (`BUSS L/R`), `Aux.ts` (`PRE/OFF/POST`, `GAIN`, `PAN`, salida estéreo), `TapeCue.ts` (`GAIN` y `PAN` ×4 independientes), `Master.ts` y `MonitoringEngine.ts` (`REMIX / CUE / AUX` distinguiendo las 5 señales de `9.4`).

## Fase 5 — Cassette
- Implementar `CassetteLibrary.ts` e independencia total del cassette respecto a la sesión (`SessionPersistence.ts` en IndexedDB + exportación/importación de paquetes portables).
- Implementar `CassetteHistory.ts`, generaciones orgánicas (`13.6`), envejecimiento en 3 escalas (almacenamiento/*print-through*, transporte y uso magnético sin penalizaciones fijas por play/generación) y defectos deterministas por posición (`daño de borde` en pistas 1/4, `pliegue`, `dropout`, etc.).

## Fase 6 — Interfaz
- Migrar la interfaz (`src/app/`, `src/ui/`) al layout físico del **TASCAM 244** (`16.1–16.4`): 4 canales a la izquierda, medidores arriba, casetera/transporte a la derecha, master/CUE/monitorización/conexiones abajo, vista secundaria para biblioteca de cassettes/historial/defectos/calibración y navegación modular en móvil/tablet.
- Eliminar controles ajenos al 244 (`MUTE/SOLO`, barra *scrubber* DAW, controles sin función) e integrar confirmaciones en operaciones destructivas y soporte de pedal para punch-in.

## Fase 7 — Validación
- Ejecutar toda la batería de pruebas de aceptación (`A–F` de Sección 20) en Vitest (incluyendo tamaños de bloque `64..1024`, THD `1,5 % @ 315 Hz 0 VU`, respuesta `40 Hz–14 kHz ±3 dB`, crosstalk, los 10 casos DBX, *sync/4ch*, bounce y estabilidad prolongada).
- Verificar perfiles de rendimiento en `AudioWorklet` (cero asignaciones por bloque) y prueba completa de producción musical en la consola.
