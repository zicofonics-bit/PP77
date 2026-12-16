# C.A.S.E. — Informe Técnico Final: Frecuencia de Muestreo por Sesión (44.1 / 48 kHz) y Optimización del Motor de Audio

**Proyecto:** `C.A.S.E. v1.0` (*Classic Analog Studio Emulator*)  
**Alcance:** Implementación completa de selección nativa de frecuencia por sesión (`44.1 kHz — PERFORMANCE` / `48 kHz — REFERENCE`), eliminación de conversiones SRC innecesarias en tiempo real, compatibilidad integral de los módulos DSP, política controlada de oversampling, optimización de CPU/memoria, desglose de latencia y validación comparativa.

---

## 1. Archivos Modificados e Implicados

### Estándar, Sesión y Contenedor
- `src/audio/AudioStandard.ts`: definición de `SessionSampleRate = 44100 | 48000`, `SESSION_SAMPLE_RATES`, `PROJECT_SAMPLE_RATE = 48000`, `resolveSessionSampleRate()`, `getSessionSampleRateInfo()`, helpers de escalado temporal `scaleExpAlphaFrom48k()` y `scaleExpPoleFrom48k()`, `StreamingCubicResampler` y `resampleFloat32Sinc()`.
- `src/session/Session.ts`: parámetro persistente `sampleRate: 44100 | 48000` en `Tascam244Session`, preservando `48000` en sesiones heredadas sin el campo (`normalizeLoadedSession()`).
- `src/case/PortastudioCase.ts`: propagación de `sampleRate` por workspace aislado de máquina.

### Motor de Audio, Worklet, Fallbacks y Mezclador
- `src/engine/AudioEngine.ts`: creación/reconfiguración de `AudioContext` a la frecuencia de sesión, verificación de frecuencia efectiva real del hardware (`deviceSampleRate`), detección explícita de discrepancia (`sampleRateMismatchWarning` / `srcActive`), `changeSessionSampleRate()` bloqueado durante reproducción/grabación con remuestreo offline y respaldo opcional de casete en biblioteca, `latencyBreakdown` detallado y diferimiento de cambios de perfil/oversampling durante grabación activa hasta `stop()`.
- `src/engine/WorkletProcessorCore.ts`: procesamiento nativo `float32` a `projectSampleRate`, bypass directo (`isIdentitySampleRate()` = `0` conversiones SRC) cuando `deviceSampleRate === projectSampleRate`, y fallback controlado a `StreamingCubicResampler` únicamente cuando el hardware impone otra tasa.
- `src/engine/MonitoringEngine.ts`: inicialización con frecuencia efectiva.
- `src/mixer/Aux.ts`, `src/mixer/Channel.ts`, `src/mixer/Master.ts`, `src/mixer/TapeCue.ts`: constantes temporales parametrizadas con `sampleRate`.

### Módulos DSP y Máquinas Históricas
- `src/dsp/tape/TapeCoreKernel.ts` y `src/dsp/tape/Mt44MagneticTapeProcessor.ts`: constantes temporales, filtros y cinta adaptados a `sampleRate` efectivo.
- `src/dsp/filters/BiquadFilter.ts`: cálculo de coeficientes dependiente de `sampleRate`.
- `src/dsp/preamps/`: `Preamp144.ts`, `Preamp244.ts`, `Preamp246.ts`, `PreampClarion5500.ts`, `PreampFostex250.ts`, `PreampFostexX15.ts`, `PreampYamahaMm30.ts`.
- `src/machines/`: `ClarionXa5500MixerUnit.ts`, `FostexX15System.ts`, `Mm30MixerUnit.ts`.
- `src/dsp/effects/`: `GelosoG257TapeProcessor.ts`, `GelosoG257TubeAmpProcessor.ts`, `LineTransformerProcessor.ts`, `ReelTapeMachinesProcessor.ts`, `DelayReverbRackProcessors.ts`, `DynamicsProcessors.ts`, `EnvelopeRingFilterProcessors.ts`, `GuitarPedalDirtProcessors.ts`, `ModulationPedalProcessors.ts`, `PitchOctaveProcessors.ts`, `SaturationFilterModProcessors.ts`, `TimeSpatialProcessors.ts`, `UniversalProcessorCatalog.ts`, `YamahaMm30BbdEcho.ts`.
- `src/routing/UniversalRoutingEngine.ts`: gating/bypass de cadenas inactivas sin procesar módulos apagados y `getLatencyBreakdownSamples()`.

### Exportación e Interfaz de Usuario
- `src/session/MixdownExporter.ts` y `src/ui/dialogs/MixdownDialog.tsx`: exportación estricta entre `44.1 kHz` y `48 kHz` (`WAV 16/24/32f`, `FLAC 16/24`, `MP3 CBR/VBR`), sin `88.2 / 96 kHz`, con SRC offline solo si difiere de la sesión y dither TPDF solo en PCM entero.
- `src/app/App.tsx`, `src/ui/dialogs/CassetteSessionDialog.tsx`, `src/ui/dialogs/ConnectionDiagnosticDialog.tsx`, `src/ui/dialogs/AudioImportAssignmentDialog.tsx`: selector inicial `44.1 kHz — PERFORMANCE` / `48 kHz — REFERENCE`, badge permanente de frecuencia en sesión, alerta de discrepancia de dispositivo, panel de conversión controlada y diagnóstico de latencia/SRC.

### Pruebas y Documentación
- `src/tests/engine/SampleRateOptimizationBenchmark.test.ts` (Tests 1–10) y `src/tests/routing/ReelTapeIntegrationAndGroups.test.tsx`.
- `docs/CASE_v1.0_DOCUMENTO_MAESTRO.md`, `docs/CASE_v1.0_DOCUMENTO_MAESTRO.txt`, `public/docs/CASE_v1.0_DOCUMENTO_MAESTRO.txt`, `docs/hardware-spec/estado_actual_vs_hardware.md`, `docs/hardware-spec/UNIVERSAL_FX_AND_CASE.md`, `docs/hardware-spec/README.md`, `docs/INFORME_FRECUENCIA_MUESTREO_Y_OPTIMIZACION_DSP.md`.

---

## 2. Arquitectura Anterior vs. Arquitectura Nueva

| Aspecto | Arquitectura Anterior | Arquitectura Nueva |
| :--- | :--- | :--- |
| **Frecuencia de sesión** | Fija en `48,000 Hz` (`PROJECT_SAMPLE_RATE`). | Persistente por sesión: `sampleRate: 44100 \| 48000` (`44.1 kHz — PERFORMANCE` o `48 kHz — REFERENCE`), conservando `48 kHz` en sesiones antiguas. |
| **AudioContext y dispositivo** | `AudioContext` al rate del navegador; si el dispositivo corría a `44.1 kHz`, se remuestreaba entrada y salida hacia/desde `48 kHz`. | `AudioEngine` solicita `new AudioContext({ sampleRate: session.sampleRate })` y verifica la frecuencia efectiva real reportada por el contexto. |
| **Motor DSP y cinta** | Procesamiento y `SparseTapeMedium` fijos a `48 kHz`. | `WorkletProcessorCore`, `ScriptProcessor` fallback, `Tascam244DspKernel`, `SparseTapeMedium`, `OfflineRenderer` y todos los procesadores operan nativamente en `float32` a `44.1` o `48 kHz`. |
| **SRC en tiempo real** | Activo en todo momento cuando el hardware no estaba a `48 kHz`. | **Eliminado (`0` conversiones)** cuando `deviceSampleRate === session.sampleRate`. Solo se activa `StreamingCubicResampler` si el SO/hardware impone una tasa distinta, informándolo explícitamente en la UI. |
| **Cambio de frecuencia** | No existía en sesión viva. | Operación explícita `changeSessionSampleRate()` bloqueada durante `PLAY`/`RECORD`, con remuestreo *windowed-sinc* offline y copia de respaldo opcional en IndexedDB. |
| **Exportación** | Permitía opciones extendidas y no reflejaba paridad explícita `44.1/48`. | Estrictamente `44.1 kHz` o `48 kHz` en `WAV (16/24/32f)`, `FLAC (16/24)` y `MP3`; sin SRC cuando coincide con la sesión; dither TPDF exclusivo de PCM entero. |

---

## 3. Frecuencia Efectiva de Cada Modo

- **`44.1 kHz — PERFORMANCE` (`sampleRate: 44100`)**:
  - Solicita `AudioContext({ sampleRate: 44100 })`.
  - Si el dispositivo/navegador lo acepta (`ctx.sampleRate === 44100`): frecuencia efectiva = **`44,100 Hz` nativa**, `isNativeSampleRate = true`, `srcActive = false`, `inputSrcConversions = 0`, `outputSrcConversions = 0`.
  - Bloque estándar de `AudioWorklet` (`128` muestras) = **`2.9025 ms`** (frente a `2.6667 ms` a `48 kHz`). Por lo tanto, **no se presenta `44.1 kHz` como reducción de latencia por bloque**, sino como reducción de carga de muestras/segundo (`-8.125 %` de muestras por segundo).
- **`48 kHz — REFERENCE` (`sampleRate: 48000`)**:
  - Solicita `AudioContext({ sampleRate: 48000 })` (y es el valor heredado automático para sesiones antiguas sin campo `sampleRate`).
  - Si el dispositivo/navegador lo acepta (`ctx.sampleRate === 48000`): frecuencia efectiva = **`48,000 Hz` nativa**, `isNativeSampleRate = true`, `srcActive = false`, `0` conversiones SRC.
- **Discrepancia impuesta por navegador/dispositivo**:
  - Si el navegador/SO ignora la solicitud e impone otra tasa (ej. `48,000 Hz` en una sesión de `44.1 kHz`, o viceversa): el motor detecta la diferencia, muestra `sampleRateMismatchWarning` con la frecuencia efectiva real, marca `srcActive = true` (no presenta la sesión como nativa) y ejecuta `StreamingCubicResampler` en entrada y salida, ofreciendo al usuario alinear explícitamente la sesión o ajustar su interfaz.

---

## 4. Conversiones SRC Eliminadas y Conversiones que Siguen Siendo Necesarias

### Eliminadas
1. **SRC de entrada en tiempo real** cuando el dispositivo y la sesión coinciden en `44.1 kHz` o `48 kHz` (`inputSrcConversions === 0` tanto en `AudioWorklet` como en `ScriptProcessorNode`).
2. **SRC de salida en tiempo real** cuando el dispositivo y la sesión coinciden en `44.1 kHz` o `48 kHz` (`outputSrcConversions === 0`).
3. **SRC en exportación de mixdown** cuando la frecuencia de exportación coincide con la frecuencia de trabajo de la sesión (`resampleFloat32Sinc` retorna copia directa sin filtrar/remuestrear).
4. **Cadenas dobles de SRC** al importar stems/cassettes generados a la misma frecuencia de la sesión.

### Que Siguen Siendo Necesarias (y son explícitas)
1. **Discrepancia de hardware/SO** (`deviceSampleRate !== session.sampleRate`): `StreamingCubicResampler` controlado en entrada y salida del Worklet / fallback para evitar deriva de pitch/velocidad.
2. **Importación de archivos de audio externos** (`WAV/MP3/FLAC`) cuya frecuencia original difiera de `session.sampleRate`: conversión offline *windowed-sinc* (`resampleFloat32Sinc`) al importar a pista, preservando `originalSampleRate` en `ImmutableSourceAsset`.
3. **Conversión explícita de sesión** (`changeSessionSampleRate` entre `44.1 kHz` y `48 kHz` en `STOP`) y **exportación cruzada** (`44.1 → 48` o `48 → 44.1`) mediante `resampleFloat32Sinc`.
4. **Migración de sesiones heredadas antiguas** (p. ej. cintas antiguas guardadas a `96 kHz` o `44.1 kHz` sin metadato moderno de sesión) cuando se cargan en el formato normalizado correspondiente.

---

## 5. Módulos DSP Adaptados

Se auditaron y verificaron frente a `sampleRate` efectivo:
- **Los 7 portaestudios**: `CATE 144 (teac-144)`, `CATSAM 244 (tascam-244)`, `CATSAM 246 (tascam-246)`, `Yamaha MT44 (yamaha-mt44)`, `Fostex 250 (fostex-250)`, `Fostex X-15 (fostex-x15)` y `Clarion XD-5500 / XA-5500 (clarion-5500)` (`SampleRateOptimizationBenchmark.test.ts` Test 5 confirma afinación exacta `1000 Hz` en las 7 máquinas a `44.1` y `48 kHz`).
- **Módulos analógicos de cinta y saturación**: `GELOSO G-257 TAPE`, `GELOSO G-257 TUBE AMP`, `ReelTapeMachinesProcessor` (`Studer A827 / A80 RC`), `LineTransformerProcessor`, `MagneticTapeStage`, `Mt44MagneticTapeProcessor`.
- **EQ, filtros y preamps**: `BiquadFilter`, `Console3BandEqDsp`, `SvfFilterDsp`, `Preamp144..PreampYamahaMm30`, `BaxandallEq144`, `ParametricEq244` (paridad medida hasta `18 kHz` con error `<= 0.025 dB`).
- **Dinámica, saturación y limitadores**: `StudioCompressorDsp`, limitadores brickwall con lookahead escalado en tiempo (`2 ms` = `88` muestras @ `44.1 kHz` / `96` @ `48 kHz`), pedales `GuitarPedalDirtProcessors`.
- **Reducción de ruido**: `DbxTypeII` (4 encoders / 4 decoders), `DolbyB` (2/4) y `DolbyC` (constantes temporales y pre/deénfasis escaladas con `sampleRate`).
- **BBD, modulación, reverbs y delays**: `BossDm2DelayDsp`, `YamahaSpx90Dsp`, `YamahaMm30BbdEcho`, `ModulationPedalProcessors`, `TimeSpatialProcessors` (retardo de `120 ms` verificado dentro de `< 2.5 ms` en ambas tasas).
- **Medidores y analizadores**: `ChannelMeter` y `PostMasterSpectrumAnalyzer` (balísticas escaladas mediante `scaleExpAlphaFrom48k` / `sampleRate`, sin afectar audio).

---

## 6. Optimizaciones de CPU y Memoria

1. **Cero asignaciones en estado estable en `ReelTapeMachinesDsp.configure()`**: preasignación y reutilización de estructuras internas sin crear objetos ni strings en bucle caliente.
2. **Gating / Bypass estricto en `UniversalRoutingEngine`**: las cadenas e insertos en bypass o inactivos evitan ejecutar DSP pesado sobre bloques vacíos.
3. **Eliminación de SRC redundante en ruta nativa**: ahorra el costo de interpolación cúbica en cada canal de entrada y salida estéreo por cada bloque de `128` muestras.
4. **Cero asignaciones de buffers fallback bajo `AudioWorklet`**: los buffers de `ScriptProcessorNode` solo se instancian si el fallback realmente se activa.
5. **Desacoplamiento de FFT espectral fuera del hilo de audio**: cálculo espectral en `AudioEngine` / puerto de telemetría con buffers reutilizados de doble ranura (`telemetrySlots`).

---

## 7. Política de Oversampling

- Se auditaron `ReelTapeMachinesProcessor`, `GelosoG257TapeProcessor`, `GelosoG257TubeAmpProcessor` y `LineTransformerProcessor` con soporte de cota configurable mediante `setMaxOversamplingFactor()` vinculada al `PerformanceProfile`:
  - **`low-latency`**: cota **`2×`** (`-33 %` aprox. de costo de CPU en `ReelTapeMachinesDsp`, manteniendo rechazo anti-aliasing de 5.º armónico plegado en **`-104.22 dB`** frente a `-103.78 dB` en `4×` bajo drive `+12 dB @ 5.5 kHz`).
  - **`balanced` / `high-quality`**: conserva **`4×` / `32×`** completo de referencia sin alterar el carácter de saturación o respuesta dinámica.
- **Bloqueo seguro durante grabación**: cualquier cambio de perfil/oversampling solicitado mientras la grabación está activa queda en estado pendiente (`pendingPerformanceProfileState`) y solo se aplica al ejecutar `stop()`, evitando cambios de latencia PDC o discontinuidades en mitad de una toma.

---

## 8. Resultados Comparativos `44.1 kHz` vs. `48 kHz` (Mediciones Reales)

> **Nota metodológica de entorno:** Todas las mediciones siguientes se ejecutaron en el entorno **Node.js / V8 (`vitest`)** mediante `npx vitest run src/tests/engine/SampleRateOptimizationBenchmark.test.ts --reporter=verbose` (`10/10` tests aprobados). **No deben interpretarse como validación definitiva en hilo `AudioWorkletGlobalScope` real de navegador ni sobre interfaz física de audio.**

### 8.1 Sostenido `12 s` (4 pistas + FX Rack + Automatización, bloque `128`)
| Métrica | `44.1 kHz — PERFORMANCE` | `48 kHz — REFERENCE` | Comparativa |
| :--- | :--- | :--- | :--- |
| Bloques totales (`12 s`) | `4,134` | `4,500` | **`-8.125 %` bloques** |
| Tiempo total wall (`processBlock`) | `4,593.13 ms` | `5,404.05 ms` | **`-15.0 %` tiempo total** |
| Promedio por bloque | `1.1089 ms` | `1.1975 ms` | **`-7.4 %` por bloque** |
| P95 por bloque | `1.5046 ms` | `1.7433 ms` | **`-13.7 %` en P95** |
| Máximo por bloque | `12.7307 ms` | `15.1341 ms` | Picos menores a `44.1 kHz` |
| CPU EMA | `35.68 %` | `38.25 %` | **`-2.57 pp` carga EMA** |
| Overruns (`> budgetMs`) | `16` (`budget = 2.9025 ms`) | `63` (`budget = 2.6667 ms`) | **`-74.6 %` overruns** |
| Delta heap V8 | `-11,014.97 KB` (GC entre corridas) | `+4,535.09 KB` | Sin crecimiento sostenido anómalo |

### 8.2 Escenarios Etapa 7 (`11 s` en `WorkletProcessorCore`, bloque `128`): 1 Pista Mono vs. Cadena Completa (`ReelTape + Geloso G-257 Tape + Geloso G-257 Tube Amp + SPX90 + AUX + 6 lanes auto + Rec&Play simultáneos`)
| Escenario | `avgBlockMs` | `p95BlockMs` | `maxBlockMs` | `cpuLoadPercent` | `overruns` | `glitches` | `SRC in/out` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1 pista mono @ `44.1 kHz`** | `0.8549 ms` | `1.2645 ms` | `6.3077 ms` | `32.30 %` | `10` | `0` | `0 / 0` |
| **1 pista mono @ `48.0 kHz`** | `0.9204 ms` | `1.5725 ms` | `13.5426 ms` | `38.00 %` | `22` | `0` | `0 / 0` |
| **Cadena completa + Rec&Play @ `44.1 kHz`** | `2.0933 ms` | `2.7184 ms` | `9.0435 ms` | `81.93 %` | `122` | `0` | `0 / 0` |
| **Cadena completa + Rec&Play @ `48.0 kHz`** | `2.1132 ms` | `3.2213 ms` | `12.6995 ms` | `87.80 %` | `458` | `0` | `0 / 0` |

*Observación crítica:* Bajo la carga más pesada (`ReelTape + Geloso Tape + Geloso Tube Amp + SPX90 + AUX + automatización + Rec&Play`), **`44.1 kHz` mantuvo `p95BlockMs` (`2.7184 ms`) por debajo del presupuesto de tiempo real (`2.9025 ms`)**, mientras que **`48.0 kHz` excedió su presupuesto en P95 (`3.2213 ms > 2.6667 ms`) y produjo `3.75×` más overruns (`458` vs `122`)**.

### 8.3 Microbenchmarks de Optimización, Oversampling y Calidad Espectral
- **`ReelTapeMachinesDsp.configure()` (`5×10,000` llamadas):** `7.17 ms` totales; delta mínimo de heap estabilizado tras JIT = `240 B`.
- **Bypass vs. Cadena activa (`2,500` bloques estéreo):** bypass `6.26 ms` vs. activa (`LineTransformer + ReelTape + SPX90`) `1,199.74 ms` → **`191.6×` más rápido**.
- **Oversampling `ReelTape` (`2×` vs `4×`, `32,768` muestras @ `5.5 kHz`, `+12 dB`):**
  - `2×`: `54.79 ms`, `THD = 10.44 %`, 5.º armónico plegado `= -104.22 dB`.
  - `4×`: `77.43 ms`, `THD = 10.55 %`, 5.º armónico plegado `= -103.78 dB`.
- **Paridad en agudos (`100 Hz – 18 kHz`, EQ alto `+2.5 dB @ 8 kHz`) y transitorio:** error entre `44.1` y `48 kHz` de `-1.23e-8 dB` (`100 Hz`), `+0.0253 dB` (`10 kHz`), `+0.0166 dB` (`15 kHz`) y `+0.0050 dB` (`18 kHz`); pico de impulso `0.5781` vs `0.5818`.

---

## 9. Problemas Detectados, Limitaciones y Pendientes

1. **Contención de CPU en ejecuciones paralelas de Vitest (resuelto para ejecución controlada):** Cuando múltiples archivos de prueba pesados corrían simultáneamente en múltiples workers dentro del contenedor virtualizado, las mediciones de tiempo real (`cpuLoadPercent`) y pruebas DOM sin timeout extendido sufrían contención artificial. Se añadió timeout explícito de `20 s` en tests pesados/E2E (`ReelTapeIntegrationAndGroups.test.tsx`, Test 8 y 10 de `SampleRateOptimizationBenchmark.test.ts`) y se verificó la corrida con `--maxWorkers=1`.
2. **Pruebas en hardware real y navegador real (`PENDING`):**
   - No se ejecutaron pruebas en Chromium real con `AudioWorkletGlobalScope` ni sobre interfaz física **PreSonus AudioBox GO** bajo Windows WASAPI a `44.1 kHz` y `48 kHz`.
   - Quedan pendientes medición real de latencia round-trip con hardware, estabilidad prolongada en hilo de audio del navegador y audición comparativa directa.
3. **Calibración física de hardware histórico (`PENDING` en `Spec 23`):** Permanecen sin cambios (y declaradas honestamente) las calibraciones de banco físico para `DBX Type II`, `Dolby B`, gap efectivo del cabezal `244/144`, frecuencia de oscilador de bias y curvas B-H de Studer A827/A80 RC.

---

## 10. Compatibilidad con Sesiones Anteriores

- Toda sesión anterior que no posea el campo `sampleRate` (o cuyo valor legado sea inválido como `96000`) se normaliza de forma segura a **`48,000 Hz — REFERENCE`** sin alterar silenciosamente su afinación, velocidad ni regiones grabadas (`SampleRateOptimizationBenchmark.test.ts` Test 9B y 10).
- Las sesiones nuevas creadas a `44,100 Hz — PERFORMANCE` persisten `sampleRate: 44100` en IndexedDB y exportación JSON portátil, restaurando el motor directamente a `44.1 kHz`.
- El cambio entre `44.1 kHz` y `48 kHz` en sesiones existentes permanece deshabilitado durante reproducción/grabación y solo se ejecuta bajo solicitud explícita en `STOP`, preservando copia de respaldo del casete original.
