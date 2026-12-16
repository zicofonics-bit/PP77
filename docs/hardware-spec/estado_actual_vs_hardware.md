# Estado Actual de C.A.S.E. v1.0 vs. Hardware Histórico (CATE 144 / CATSAM 244)

Este inventario refleja el estado consolidado tras el **Cierre de Fase 2 de C.A.S.E. v1.0** y mantiene explícita la separación entre especificaciones confirmadas (`VERIFIED`), modelado aproximado (`APPROXIMATION`) y mediciones físicas pendientes de banco (`PENDING`).

## 1. Contenedor `CASE` y Motor DSP Unificado (`src/case/`, `src/engine/`, `src/dsp/`)

- **Modelos activos**: exclusivamente **CATE 144 (1979)** (`teac-144`, inicio directo) y **CATSAM 244 (1982)** (`tascam-244`) ejecutándose como módulos aislados dentro de `PortastudioCase`.
- **Audio en tiempo real, bloques dinámicos y remuestreo**:
  - Motor primario: **`AudioWorklet`** (`src/engine/worklets/tascam244Worklet.ts` + `WorkletProcessorCore` con `Tascam244DspKernel` parametrizado por `PortastudioHardwareConfig`). Maneja dinámicamente tamaños de bloque variables (`64`, `128`, `256`, `384`, `512`, etc.) y transfiere bloques de cinta (`tapeSync`) sin copias redundantes.
  - Fallback compatible: **`ScriptProcessorNode`** aislado cuando `AudioWorklet` no está disponible.
  - Motor nativo configurable por sesión a **44.1 kHz — PERFORMANCE** o **48 kHz — REFERENCE** (`float32` interno, grabación/almacenamiento PCM 24 bits; sesiones heredadas conservan `48 kHz`). El motor ejecuta sin SRC (`0` conversiones) cuando el dispositivo coincide, activa SRC controlado solo ante discrepancia de hardware (avisando al usuario), difiere cambios de oversampling `2×/4×` durante grabación activa hasta `STOP`, reporta desglose completo de latencia (`latencyBreakdown`) y restringe exportación WAV/FLAC/MP3 estrictamente a **44.1 / 48 kHz** con dither TPDF solo en PCM entero.
- **Reducción de ruido auténtica por modelo**:
  - **CATSAM 244**: 4 encoders + 4 decoders **DBX Type II** con detector RMS filtrado, pre/deénfasis, puerta de ruido rápida y soporte de `referenceTrimDb`. *(Curvas medidas en unidad física marcadas `PENDING`)*.
  - **CATE 144**: **Dolby Type B** permanente (**2 encoders** en buses de grabación L/R y **4 decoders** independientes en reproducción de pistas 1–4) con banda deslizante complementaria. *(Ajuste fino de banco marcado `PENDING`)*.
- **Física de cinta, cabezales y circuitos**:
  - **7 formulaciones seleccionables**: 4 Type II High Bias (`70 µs`: `TDK SA`, `Maxell UDXL-II`, `Ampex Grand Master II`, `Scotch Master II` + alias heredado `maxell-xlii`) y 3 Type I Ferric (`120 µs`: `Sony CHF`, `TDK D`, `Maxell UL/UR`) con piso de hiss férrico/compresión HF al operar en decks calibrados fijos a `70 µs`, hiss descorrelacionado por pista (`trackIndex 0..3`) y soporte de defectos/envejecimiento.
  - **Velocidad auténtica compartida a 3¾ ips (`0,09525 m/s`)** en ambos chasis (`C-60 = 15 min`, `C-90 = 22,5 min`), diferenciando entre modelos el techo de preamp (`Preamp144` discreto Clase A `2,5 V / +8 dBV` sin LED OL vs `Preamp244` diferencial JFET `5,6 V / +15 dBV` con LED OL `+22 dB`), ecualizador (`BaxandallEq144 ±10 dB` vs `ParametricEq244 ±15 dB`), diafonía (`-65 dB` vs `< -70 dB`), modos de grabación (`SYNC` único vs `SYNC + 4 CH REC`) y monitoreo (`AUX/CUE` mono vs estéreo).

## 2. Motor Universal de Efectos (`src/dsp/effects/`, `src/routing/`)

- **52 procesadores catalogados** (`51 DSP activos + bypass`, más `16` descriptores heredados ocultos compatibles —incluyendo `tape-saturator`—), cero stubs y cero asignaciones en `processStereo`, incluyendo **CASE Reel Tape Machines** (`case-reel-tape`, Studer A827 2" 16 pistas / A80 RC-2-1/2" ½" 2 pistas, FG456/FG9, 15/30 ips, NAB/CCIR, grupos VTM 1–8 y telemetría VU en vivo), `line-transformer`, pedales `Boss/ZVex/Marshall` y `Preamp144`.
- Cadenas multi-slot sincronizadas entre `ChannelStrip244`, `MasterCuePanel244`, `UniversalFxDock` y `UniversalRoutingDialog` en **CH 1–4** (`IN`, `POST EQ 1/2` intercambiables y slots extra), **FX A / FX B** paralelos compartidos (reordenables, con 3 puntos de toma `PRE FX / POST FX1 / POST FX2`), **Retornos** y **Master L/R** (`slot-master-sat` inicializa `case-reel-tape` en bypass por defecto).
- `RoutingEngineOutputConfig` implementado de extremo a extremo (tiempo real, `OfflineRenderer` y persistencia portátil): `printReturnsToMixdown`, `printMasterInsertsToMixdown` y `printChannelInsertsToRecord`.

## 3. Interfaz de Pantalla Única (`src/app/App.tsx`, `src/ui/`)

- **Estética diferenciada por chasis**: ambos comparten acabado negro plástico satinado con retícula/selectores diferenciados (CATE 144 con botonera café/naranja oscuro/gris/verde, transporte piano y badge `BAXANDALL / DOLBY B`; CATSAM 244 con botonera rojo/ámbar/azul marino/verde, transporte servo + `ZERO RETURN` y badge `PARAMÉTRICO / dbx`).
- **Layout compacto de 2 columnas** (`UniversalFxDock` integrado debajo de la consola, selector directo de las 7 cintas e indicadores `II · 70µs` / `I · 120→70µs`, aguja `VuMeter` con transición balística suave y soporte `prefers-reduced-motion`).
- **Editor dedicado `ReelTapeMachinesEditor`**: controles táctiles C.A.S.E. con medidor `VuMeter` en vivo (~30 Hz), selector de máquinas Studer (`A827` / `A80 RC`), cinta (`FG456` / `FG9`), velocidad (`15/30 ips`), `NAB/CCIR`, `Bias`, `I/O Link`, `Noise Reduction`, `Hiss Automute` y barra de **8 Grupos VTM**.
- Verificación mediante pruebas DOM/E2E montadas (`jsdom` + `@testing-library/react`) y ejecución directa de `tascam244Worklet.ts`.

## 4. Elementos marcados explícitamente como `PENDING` (pendientes de medición física)

1. Curvas medidas en banco físico de **DBX Type II** (CATSAM 244) y **Dolby Type B** (CATE 144).
2. Longitud efectiva exacta de gap magnético (`effectiveGapMeters` del 244/144) y frecuencia real del oscilador de bias de ambas máquinas.
3. Validación acústica/espectral y curvas MOL/SOL reales en laboratorio frente a unidades físicas CATE 144 / CATSAM 244 y las 7 cintas físicas.
4. Mediciones directas con analizador B-H y barrido senoidal en unidades físicas **Studer A827 (2" 16T NRG)** y **Studer A80 RC-2-1/2"** con lotes reales de **Quantegy 456** y **GP9** para cerrar la tabla `REEL_TAPE_EVIDENCE_TABLE`.
5. Pruebas presenciales en navegador Chromium de escritorio (Windows WASAPI) con interfaz física **PreSonus AudioBox GO** a `44.1 kHz` y `48 kHz` para audición real, latencia round-trip medida con hardware y estabilidad prolongada en hilo `AudioWorkletGlobalScope` real (no ejecutadas en entorno headless Node/Vitest).

