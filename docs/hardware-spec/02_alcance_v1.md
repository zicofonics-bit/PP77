# 02. Alcance de la Primera Versión — Análisis e Integración

## Documento recibido (Sección 2)

### Incluido en V1
- Una unidad virtual **TASCAM 244** (otros modelos de portaestudio quedan **fuera del alcance inicial**).
- Cuatro pistas mono + mixer de cuatro canales.
- Modos **`SYNC`** y **`4 CH REC`**.
- Transporte y contador.
- Grabación y reproducción sobre cinta simulada.
- **DBX Type II**.
- Perfiles iniciales de cinta: **`TDK SA`** y **`Maxell UDXL-II`**.
- EQ paramétrico de dos bandas por canal.
- **`AUX SEND`** y **`AUX RETURN`**.
- **`TAPE CUE`** y monitorización **`REMIX / CUE / AUX`**.
- Bounce entre pistas.
- Punch-in y punch-out.
- Mixdown estéreo externo mediante **exportación e importación**.
- Persistencia de sesiones y cassettes.
- Render offline y reproducción en tiempo real.
- **Pruebas automáticas de funcionamiento**.

### Fuera del alcance inicial
- Otros modelos de portaestudio (incluye el TEAC 144 como unidad diferenciada).
- CASE modular de componentes intercambiables, emulación de hardware externo completo, modelado eléctrico componente por componente, modelado químico exhaustivo de cintas, MIDI/SMPTE, automatización DAW, colaboración online y sistema comercial.

---

## Análisis frente al proyecto actual y puntos de tensión

1. **Cierre de la contradicción TEAC 144 vs. TASCAM 244**
   - Al quedar fuera del alcance otros modelos de portaestudio, la arquitectura funcional de V1 se centra exclusivamente en el **TASCAM 244**.
   - *Implicancia en el código actual*:
     - En `App.tsx`, `TapeEngine.ts` y `CassetteDeck.tsx` habrá que eliminar el conmutador `1⅞ IPS (144) / 3¾ IPS (244)` como selector de modelo y fijar la base operativa del 244 (`3¾ IPS` nominal), ajustando también la identidad visual de la cubierta inferior (actualmente en aluminio cepillado estilo 144) si la especificación visual final sigue estrictamente al 244.

2. **Tensión funcional: `AUX SEND` y `AUX RETURN` sin hardware externo completo**
   - El alcance incluye `AUX SEND` / `AUX RETURN` y monitorización `REMIX / CUE / AUX`, pero excluye la *emulación de hardware externo completo*.
   - *Contradicción potencial con la regla de "funciones de audio reales y no botones decorativos"*: en nuestro código actual `AUX SEND` alimenta un `ConvolverNode` interno tipo reverb de resorte. Si `AUX` no debe inventar un procesador externo completo, en V1 necesitaremos definir cuál será la señal real de `AUX RETURN` (por ejemplo: puente/loopback directo selectable, envío/retorno hacia un dispositivo de audio del navegador, o un bloque utilitario neutro/desactivable documentado explícitamente).

3. **Monitorización real `TAPE CUE` y selector `REMIX / CUE / AUX`**
   - El proyecto actual tiene un selector `L+R / CUE / MONO` en `MasterStrip.tsx` y carece de controles independientes de `TAPE CUE` (mezcla de escucha de pistas 1–4 para overdubs sin alterar la mezcla principal `REMIX`).
   - Habrá que incorporar el bus `TAPE CUE` real (con sus controles por pista) y el selector de monitorización `REMIX / CUE / AUX`.

4. **Perfiles de cinta `TDK SA` vs. `Maxell UDXL-II`**
   - Hoy existe una sola etiqueta genérica `TYPE II CrO2` y una perilla continua `TAPE BIAS`.
   - En V1 cada casete persistido deberá seleccionar uno de los dos perfiles calibrados (`TDK SA` / `Maxell UDXL-II`), con parámetros diferenciados de curva de saturación, respuesta en alta frecuencia, techo de distorsión (MOL/SOL) y ruido base, conservando la extensibilidad sin reescribir el motor.

5. **Importación de mixdown estéreo externo y pruebas automáticas**
   - Actualmente existe importación individual de archivos de audio por pista (`importAudioFileToTrack`), pero no un flujo específico de **importación de mixdown estéreo externo** (ej. plegado L+R o asignación a pistas 1–2 / 3–4 para seguir produciendo sobre un estéreo pre-mezclado).
   - Además, `package.json` no cuenta todavía con suite de pruebas automáticas (`vitest` o equivalente) para verificar transporte, dbx, bounce, punch-in/out y routing de forma determinista.

---

## Plan de preparación / mapeo para esta etapa

| Requisito V1 | Módulo actual afectado | Cambio futuro requerido |
| :--- | :--- | :--- |
| Modos `SYNC` y `4 CH REC` | `src/types/studio.ts`, `src/audio/TapeEngine.ts`, `src/components/ChannelStrip.tsx` | Reemplazar `REC ARM` genérico por matriz de modo y asignación real del 244 |
| Perfiles `TDK SA` y `Maxell UDXL-II` | `src/types/studio.ts`, `src/audio/TapeEngine.ts`, `src/components/SessionModal.tsx` | Selector de formulación por casete y curvas DSP dedicadas |
| `TAPE CUE` + `REMIX / CUE / AUX` | `src/components/MasterStrip.tsx`, `src/audio/TapeEngine.ts` | Bus Cue independiente para overdubs y conmutador de escucha fiel |
| Mixdown externo (Export + Import) | `src/audio/TapeEngine.ts`, `src/App.tsx` | Flujo de exportación estéreo e importación a par de pistas asignables |
| Pruebas automáticas | `package.json`, `tests/` (nuevo) | Configurar runner (`vitest`) con pruebas de audio offline/DSP sin DOM |
