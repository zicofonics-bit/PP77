# 08. DBX Type II — Análisis e Integración

## Documento recibido (Sección 10)
- **10.1 Arquitectura**: 4 encoders + 4 decoders independientes, procesamiento continuo por pista.
- **10.2 Encoder**: compresión complementaria, detector RMS, filtrado de detector (sidechain), preénfasis de señal, dinámica temporal y estado interno persistente.
- **10.3 Decoder**: expansión complementaria, filtrado de detector, deénfasis de señal, recuperación dinámica y estado interno persistente.
- **10.4 Integración**: cinta magnética estrictamente entre encoder (grabación) y decoder (reproducción).
- **10.5 Limitaciones de fidelidad**:
  - Prohibido reducirlo definitivamente a un par 2:1 / 1:2 plano sin filtros de detector ni pre/deénfasis.
  - Prototipo inicial calibrable basado en arquitectura DBX Type II conocida, con parámetros exactos del TASCAM 244 **marcados explícitamente como pendientes de medición**.
  - Pruebas obligatorias: nivel de entrada, transitorios, seguimiento de envolvente, ruido, señales de alto nivel, señales de bajo nivel, saturación de cinta, pérdida de agudos, *dropouts* y *mistracking*.

---

## Análisis frente al proyecto actual

1. **Sustitución completa del DBX actual en `TapeEngine.ts`**
   - Hoy `TapeEngine.ts` solo tiene un `DynamicsCompressorNode` en el bus maestro y atenúa el ruido blanco/rosa sintético. Eso no cumple con ninguna de las subsecciones `10.1–10.5`:
     - No es por pista (bombea entre canales).
     - No codifica antes de la cinta ni decodifica después.
     - No incluye filtrado de detector ni pre/deénfasis.
     - No produce *mistracking* real ante pérdida de agudos, saturación o desajuste de nivel entre grabación y reproducción.

2. **Diseño objetivo en `src/dsp/noise-reduction/`**
   - Crear `DbxTypeIIEncoder.ts` y `DbxTypeIIDecoder.ts` como procesadores con estado interno por pista (`Float32Array` / muestra a muestra dentro del mismo núcleo compartido por `AudioWorklet`, `OfflineRenderer` y `Vitest`):
     - **Ruta de señal Encoder**: `Input -> Preénfasis (shelf/lead-lag calibrable) -> VCA de ganancia inversa al nivel RMS detectado`.
     - **Ruta de detector (Sidechain) Encoder**: `Input -> Filtro pasabanda Type II (atenúa subgraves y agudos extremos para evitar bombardeo/mistracking por respuesta de cinta) -> Detector RMS con ataque/relajación temporal -> Ley logarítmica 2:1`.
     - **Ruta de señal Decoder**: `Tape Playback -> Filtro de detector equivalente -> Detector RMS -> VCA expansor 1:2 -> Deénfasis inversa -> Output`.
   - **Objeto de calibración explícita (`DbxTypeIIConfig`)**:
     - Todos los polos de preénfasis, frecuencias de corte del filtro de detector, constantes de tiempo RMS y nivel de referencia `0 VU` quedarán aislados en una estructura tipada con anotación explícita `CALIBRATION_STATUS = 'PROTOTYPE_PENDING_244_MEASUREMENT'`.

3. **Relación directa con los defectos de cinta y la suite de pruebas (`src/tests/dsp/dbx/`)**
   - Al quedar la cinta físicamente entre `DbxTypeIIEncoder` y `DbxTypeIIDecoder`:
     - Cualquier pérdida de agudos o compresión por saturación ocurrida en cinta altera la envolvente que llega al detector del decoder → **mistracking real**.
     - Reproducir una región con `dbxActive: true` teniendo el conmutador de reproducción en `OFF` entrega audio comprimido 2:1 con preénfasis agudo; a la inversa (`dbxActive: false` → `dbx ON`) expande el piso de ruido y exagera la dinámica.
   - Se planifican pruebas unitarias en Vitest para los 10 escenarios enumerados en `10.5`.
