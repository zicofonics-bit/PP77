# 13. Motor DSP, Esquema de Datos y Pruebas de Aceptación — Análisis e Integración

## Documentos recibidos (Secciones 18, 19 y 20)

### Sección 18 — Motor DSP: requisitos de implementación
- `AudioWorklet` para tiempo real y `OfflineAudioContext` para render offline, compartiendo un núcleo DSP independiente del DOM.
- Estado persistente continuo entre bloques (prohibido reiniciar filtros o detectores por bloque).
- **Cero asignaciones de memoria innecesarias** dentro del lazo de procesamiento por bloque (*pre-allocated scratch buffers*).
- Interpolación suave de parámetros (*zipper-free*), filtros estables y **oversampling selectivo** en etapas no lineales (saturación magnética / clipping de preamplificador).
- **Independencia del tamaño de bloque**: prohibido asumir siempre `128` muestras; consultar dinámicamente el tamaño recibido y probar múltiples tamaños de bloque.

### Sección 19 — Esquema de datos inicial
- Interfaces base `Tascam244Session`, `TrackState`, `RecordingRegion`, `CassetteState`, `TapeDefect`.
- Ampliables al implementar las operaciones completas; los datos históricos desconocidos deben permanecer explícitamente sin valor confirmado (`undefined` / `calibrationStatus: 'pending_measurement'`).

### Sección 20 — Pruebas de aceptación (A–F)
- **A. Transporte**: nominal, pitch min/max, duración de cinta, FF/REW con aceleración/frenado, Zero Return, Pause, arranque/parada, posición persistente.
- **B. Grabación**: 1 pista, 2 pistas en `SYNC`, bloqueo de 3ª asignación incompatible, 4 pistas en `4 CH REC`, borrado previo al iniciar `4 CH REC`, sobrescritura destructiva, punch-in/out, reproducción de 4 pistas.
- **C. Mixer**: `MIC/LINE`, `OFF`, `TAPE`, Trim, EQ, `AUX PRE/OFF/POST`, `AUX PAN`, Faders, Master, `TAPE CUE`, `REMIX/CUE/AUX`, Medidores.
- **D. DBX**: encoder/decoder por canal, estado persistente, distintos niveles, transitorios, ruido, saturación, pérdida de agudos, *dropouts*, *mistracking*.
- **E. Cinta**: grabación/reproducción, saturación dependiente del nivel, respuesta dependiente de frecuencia, *dropouts* localizados, *wow/flutter* común, generaciones, identidad persistente, compatibilidad de formatos.
- **F. DSP**: tiempo real, offline, distintos tamaños de bloque, sin clics, sin reinicios de estado, render repetible, estabilidad en sesiones prolongadas.

---

## Observaciones técnicas e integración sobre el esquema

1. **Coherencia de `RecordingRegion.audioAssetId` con la regla destructiva `6.4`**
   - El esquema `19` referencia `audioAssetId` por cada región grabada. Para cumplir estrictamente `6.4` (*no conservar versiones anteriores como capas recuperables*):
     - Al grabar o hacer punch-in sobre un intervalo `[startPosition, endPosition]`, toda región previa afectada debe recortarse o eliminarse físicamente **y** el fragmento sobrescrito del asset en IndexedDB debe quedar borrado/descartado (no oculto como respaldo recuperable dentro de la máquina).
   - Asimismo, al ampliar `RecordingRegion` se añadirán los campos de `6.3` que faltaban en el esbozo inicial (`biasCalibration`, `eraseState`, `recordedAt`).

2. **Parámetros históricos explícitamente sin valor confirmado (`19`)**
   - Quedarán tipados con marcador explícito `unknown / pending_measurement` (en `Tascam244Config.ts`):
     - Longitud efectiva del gap `g` del cabezal Permalloy (`11.5`).
     - Frecuencia exacta del oscilador de bias del TASCAM 244 (`11.4`).
     - Coeficientes exactos medidos de la curva DBX Type II del 244 (`10.5`).
     - Parámetros finales del perfil ampliado `Maxell XLII` (`13.2`).

3. **Estrategia de oversampling y cero asignaciones (`18`)**
   - Las etapas lineales (EQ paramétrico, preénfasis/deénfasis `70 μs`, filtros de detector DBX, *gap/spacing loss*, suavizado de parámetros) corren a `1x` sample rate sobre variables escalares o arrays pre-asignados en el constructor del procesador.
   - Las etapas no lineales (saturación de preamplificador cerca de `5,6 V` y saturación/histéresis magnética MOL/SOL) corren con **oversampling 2× / 4× selectivo** usando buffers scratch fijos pre-alojados (`MAX_BLOCK_SIZE * 4`) para evitar aliasing y evitar `new Float32Array()` dentro de `process()`.

4. **Verificación de `AudioWorklet` + `OfflineAudioContext` + `Vitest`**
   - El núcleo `Tascam244DspKernel` se prueba en Vitest invocando bloques de `64`, `128`, `256`, `512` y `1024` muestras y comparando bit-exactitud/energía contra el render continuo de un solo bloque largo (garantizando cero clics y cero pérdida de estado entre bloques).
