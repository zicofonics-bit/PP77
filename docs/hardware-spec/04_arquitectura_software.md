# 04. Arquitectura General del Software — Análisis e Integración

## Documento recibido (Sección 4)
- **Stack definido**: TypeScript, React, Web Audio API, `AudioWorklet` (tiempo real), `OfflineAudioContext` (render offline), IndexedDB, Web Workers, Vitest (unitarias) y Playwright (UI).
- **Principio central**:
  - Motor DSP independiente de React y del DOM.
  - Ninguna lógica de grabación, transporte o cinta en componentes visuales.
  - Una misma sesión debe poder reproducirse en tiempo real, renderizarse offline, guardarse, recuperarse y testearse automáticamente.
  - **Sin duplicación de algoritmos** entre tiempo real y render offline: ambos comparten exactamente los mismos módulos de `src/dsp/`.
- **Árbol de módulos objetivo**:
  - `src/app/` (`App.tsx`, `Workspace.tsx`, `SessionManager.ts`)
  - `src/machines/` (`Machine.ts`, `tascam244/`)
  - `src/engine/` (`AudioEngine.ts`, `RealtimeEngine.ts`, `OfflineRenderer.ts`, `TransportEngine.ts`, `RecordingEngine.ts`, `MonitoringEngine.ts`)
  - `src/dsp/` (`filters/`, `preamps/`, `equalizers/`, `dynamics/`, `noise-reduction/`, `tape/`, `heads/`, `noise/`, `modulation/`)
  - `src/cassette/` (`Cassette.ts`, `CassetteFormat.ts`, `CassetteLibrary.ts`, `CassetteHistory.ts`, `TapePosition.ts`)
  - `src/mixer/` (`Channel.ts`, `Bus.ts`, `Aux.ts`, `TapeCue.ts`, `Master.ts`)
  - `src/session/` (`Session.ts`, `Track.ts`, `Recording.ts`, `Generation.ts`, `SessionPersistence.ts`)
  - `src/ui/` (`machine/`, `mixer/`, `transport/`, `cassette/`, `meters/`, `dialogs/`)
  - `src/tests/` (`dsp/`, `transport/`, `recording/`, `routing/`, `cassette/`, `integration/`)

---

## Análisis frente al proyecto actual

1. **Duplicación actual en `src/audio/TapeEngine.ts`**
   - Hoy `TapeEngine.ts` mezcla en una sola clase el manejo de `AudioContext`, nodos Web Audio, estado de transporte, captura de micrófono con `ScriptProcessorNode` (deprecado), generación de curvas y render offline (`bounceTracksToTarget` y `exportMasterWav`).
   - Además, el grafo de nodos se construye dos veces (una en `buildAudioGraph` y otra en los métodos offline), violando el principio `4.3`.

2. **Estrategia para compartir DSP entre `AudioWorklet`, `OfflineAudioContext` y `Vitest`**
   - Si `src/dsp/` se escribe en **TypeScript puro por bloques de muestras (`Float32Array`) sin depender de `AudioContext` ni del DOM**:
     - `RealtimeEngine` ejecuta el procesador DSP dentro de un `AudioWorkletProcessor` (reemplazando `ScriptProcessorNode`).
     - `OfflineRenderer` puede ejecutar el **mismo núcleo DSP** tanto sobre `OfflineAudioContext` (en navegador vía `audioWorklet` o buffer procesado) como en **Node/Vitest** de forma 100% determinista sin necesitar un navegador para pruebas unitarias de THD, respuesta en frecuencia, DBX y crosstalk.
   - **Nota técnica de empaquetado (Vite)**: en Vite 8, el código del `AudioWorklet` y los `Web Workers` debe resolverse con `new URL(..., import.meta.url)` o `?worker` para asegurar compatibilidad tanto en `vite dev` como en `vite build` y entornos con restricciones CSP.

3. **Desacoplamiento gradual sin romper el proyecto vivo**
   - El mapeo desde los archivos actuales hacia la estructura `4.2` es directo y puede hacerse incrementalmente:
     - `src/audio/wavEncoder.ts` + `src/audio/demoStems.ts` → utilidades puras reutilizables en `src/session/` y `src/engine/OfflineRenderer.ts`.
     - `src/storage/tapeStorage.ts` → evoluciona a `src/session/SessionPersistence.ts` + `src/cassette/CassetteLibrary.ts`.
     - `src/types/studio.ts` → se reparte en modelos tipados de `src/machines/tascam244/`, `src/mixer/`, `src/cassette/` y `src/session/`.
     - `src/components/*` → migra limpiamente a `src/ui/*` manteniendo la interfaz operativa mientras cada subsistema DSP se conecta por debajo.

4. **Dependencias de pruebas faltantes en `package.json`**
   - Actualmente `package.json` no incluye `vitest` ni `@playwright/test`. Se incorporarán cuando comience la fase de implementación tras cerrar todas las especificaciones.
   - *Observación sobre entorno*: `vitest` corre nativamente en Node dentro del contenedor actual; para `playwright` habrá que verificar disponibilidad de binarios Chromium en el entorno de ejecución o dejar configurados los specs E2E de UI listos para correr donde haya navegador.
