# 06. Modelo de Sesión, Pistas y Modos de Grabación — Análisis e Integración

## Documentos recibidos (Secciones 6 y 7)

### Sección 6 — Modelo de sesión y pistas
- **6.1 Sesión**: contiene máquina, cassette compatible, 4 pistas, mixer, transporte, historial de operaciones, configuración de audio y metadatos de producción.
- **6.2 Pistas**: 4 bandas magnéticas mono; no existe pista estéreo nativa. Una mezcla estéreo externa ocupa dos pistas al importarse/regrabarse al 244.
- **6.3 Grabaciones**: cada operación de grabación registra una región asociada a **posiciones físicas de cinta** con: pista destino, posición inicial/final, máquina, formulación (`TDK SA` / `Maxell UDXL-II`), velocidad, bias/calibración, nivel de grabación, **estado de DBX activo**, fecha, **generación de origen** y **estado de borrado previo**.
- **6.4 Sobrescritura**: grabar sobre una región ocupada borra la señal anterior (sin capas recuperables tipo "Undo de toma" dentro de la máquina) y registra el evento en el historial.

### Sección 7 — Modos de grabación y hardware del usuario
- **7.1 `SYNC`** (grabación normal / overdubbing):
  - `BUS L` → Pista `1` o Pista `3` (nunca ambas simultáneamente).
  - `BUS R` → Pista `2` o Pista `4` (nunca ambas simultáneamente).
  - Máximo **2 pistas simultáneas**; `PAN` y buses determinan la distribución de señal.
- **7.2 `4 CH REC`** (4 entradas simultáneas directas):
  - Entrada `1→1`, `2→2`, `3→3`, `4→4` (ruta directa, independiente de `PAN` / `L-R`).
  - **No admite overdubbing**.
  - **Borra las 4 pistas anteriores al iniciar** y exige advertencia/confirmación explícita al usuario antes de ejecutar una grabación destructiva.
- **7.3 Restricciones de hardware del usuario**:
  - Entradas simultáneas efectivas = `min(capacidad simultánea de la máquina, entradas físicas disponibles)`.
  - Nunca restringir la reproducción de 4 pistas por cantidad de entradas físicas.
  - No asumir 4 entradas físicas en móviles o interfaces de 1–2 canales.

---

## Coherencia e implicancias frente a secciones previas y código actual

1. **Coherencia con la Sección 5.1 (`Grabación normal`)**:
   - El diagrama de 5.1 (`PAN → BUSS L / BUSS R → Master/Record`) corresponde exactamente al modo **`SYNC`** (`7.1`), mientras **`4 CH REC`** (`7.2`) implementa la ruta directa por canal sin pasar por los buses `L/R`.

2. **Sustitución del armado libre actual (`TapeEngine.ts` + `ChannelStrip.tsx`)**:
   - Hoy `ChannelStrip.tsx` tiene un botón `REC` independiente por canal que permite armar `1, 2, 3 y 4` a la vez sin distinguir modo ni impedir asignaciones inválidas.
   - *Cambio requerido al implementar*:
     - En modo **`SYNC`**: selector de asignación `BUS L` (`OFF` / `TRK 1` / `TRK 3`) y `BUS R` (`OFF` / `TRK 2` / `TRK 4`), bloqueando combinaciones incompatibles en el mismo bus (`1+3` o `2+4`) y limitando a máximo 2 pistas grabando a la vez.
     - En modo **`4 CH REC`**: ruta directa 1→1..4→4, deshabilitando monitoreo de overdub desde cinta y mostrando diálogo modal de confirmación destructiva antes de activar `REC + PLAY` (puesto que borra el contenido previo de las 4 pistas).

3. **Regiones físicas (`Recording`) como soporte de compatibilidad DBX y generaciones (`6.3` / `6.4`)**:
   - Guardar el audio en la cinta física junto con una lista ordenada por pista de registros `Recording` (indexados por posición de cinta en metros/muestras nominales) resuelve de forma limpia:
     - Saber si un segmento dado fue grabado con `DBX ON` u `OFF` (Sección 5.2 / formato).
     - Rastrear `generación de origen` en rebotes (*ping-pong*) y desgaste acumulado.
     - Ejecutar sobrescritura destructiva real: al grabar sobre `[posA, posB]`, las muestras anteriores se borran/reemplazan y las regiones previas se recortan o eliminan en `[posA, posB]`, anotando solo un registro histórico no recuperable.

4. **Detección real de entradas físicas (`7.3`)**:
   - Actualmente `TapeEngine.ts` abre un único `MediaStream` mono (`channelCount` por defecto) y permite duplicarlo en cualquier canal armado.
   - Al implementar `7.3`, `AudioEngine` / `RealtimeEngine` consultará `navigator.mediaDevices.enumerateDevices()` y los canales reales del stream (`MediaStreamTrack.getSettings().channelCount` / `AudioContext` `ChannelSplitterNode`) para exponer cuántas entradas físicas reales (`1`, `2` o `4`) existen en el dispositivo del usuario, aplicando `min(capacidadModo, entradasFisicas)` y reflejando claramente qué canales de entrada tienen señal física asignable.
   - *Nota abierta*: definir si el sintetizador interno de prueba actual se mantiene únicamente como herramienta de prueba/test o se retira cuando existan pruebas automáticas y carga de audio externo.

5. **Importación de mixdown estéreo externo (`6.2` + Sección 2)**:
   - Cuando se importe un archivo estéreo como mixdown externo para seguir trabajando en el 244, deberá solicitar al usuario el par de pistas mono destino (ej. `1+2` o `3+4`), registrando las dos pistas como regiones `Recording` independientes y sobrescribiendo destructivamente esas dos pistas si ya tenían material.
