# 05. Arquitectura de Señal — Análisis e Integración

## Documento recibido (Sección 5)

### 5.1. Grabación normal
Flujo funcional por canal hacia cinta:
`MIC / LINE INPUT` → `Input preamp + Trim` → `Access Send / Return` → bifurcación hacia `AUX` y hacia `Parametric EQ` → `Input Fader` → `PAN` → `BUSS L / BUSS R` → `Master / Record` → `DBX Encoder` → `Record Amplifier` → `Record Head` → `MAGNETIC TAPE`.

### 5.2. Reproducción
Flujo funcional independiente por pista:
`MAGNETIC TAPE` → `Playback Head` → `Playback Amplifier` → `DBX Decoder` → bifurcación hacia `TAPE OUT` y hacia `Mixer TAPE input` (`Remix / Cue / Aux`).

Regla crítica: **la cinta y sus defectos se procesan antes del DBX Decoder**; el decoder no puede reconstruir información perdida por saturación, *dropouts*, borrado incompleto o defectos magnéticos.

### 5.3. Procesamiento multicanal
- Cada una de las 4 pistas conserva de forma independiente: contenido grabado, **encoder propio**, **decoder propio**, estado de reproducción, nivel/calibración y defectos locales.
- **Correlación mecánica común**: `wow/flutter` y variaciones de velocidad/pitch afectan de forma correlacionada a **todas** las pistas en reproducción simultánea.

---

## Análisis frente al proyecto actual y puntos críticos

1. **Cadena de grabación incompleta en `TapeEngine.ts`**
   - Hoy `captureRecordedSamples()` toma el audio crudo del micrófono/synth, aplica únicamente `trimDrive` + `Math.tanh` y lo escribe en la pista armada, **saltándose** el EQ paramétrico, el fader de entrada, el `PAN`, los buses `BUSS L / BUSS R`, el `Master/Record`, el `DBX Encoder` y el `Record Amplifier`.
   - En consecuencia, mover el EQ o el fader mientras se graba no altera lo que queda impreso en cinta, y `PAN` no participa en el ruteo de grabación.
   - *Integración*: la ruta `src/engine/RecordingEngine.ts` deberá ejecutar la cadena completa `5.1` antes de escribir en la cinta física.

2. **Punto de inserción `Access Send / Return` y derivación de `AUX`**
   - Actualmente no existe el punto de inserción `Access Send / Return` por canal, y `AUX` en `TapeEngine.ts` se toma **post-fader y post-EQ**.
   - En el diagrama `5.1`, `AUX` se bifurca tras `Access Send / Return` (antes de `Parametric EQ` / `Input Fader`). Dado que la especificación advierte *"la correspondencia exacta entre etapas electrónicas y puntos de inserción deberá respetar el esquema de servicio al implementar cada bloque"*, se deja marcado validar el esquema exacto del TASCAM 244 (incluyendo si `AUX` en Remix/Tape Input cambia a post-EQ/post-fader según el modo del selector de entrada).

3. **Orden físico obligatorio respecto al DBX Decoder (`5.2`)**
   - En `TapeEngine.ts` actual, la saturación (`WaveShaperNode`) y el filtro de cabezal están en cada canal del mixer, y el compresor DBX está al final en `masterBus` (es decir, **después** del mixer y compartido entre canales).
   - La especificación exige invertir y separar esto por pista:
     1. Al grabar: `... -> DBX Encoder[i] -> Record Amp[i] -> Record Head[i] -> Magnetic Tape[i]` (con saturación, bias, pre-énfasis y borrado).
     2. Al reproducir: `Magnetic Tape[i]` (defectos locales/dropouts/hiss) → `Playback Head[i]` → `Playback Amp[i]` (de-énfasis `70 μs`) → `DBX Decoder[i]` → (`TAPE OUT[i]` + `Mixer TAPE Input[i]`).
   - Esto garantiza que toda pérdida o distorsión magnética ocurra **antes** del `DBX Decoder`, produciendo las reacciones dinámicas reales del hardware cuando la cinta satura o sufre *dropouts*.

4. **Correlación de `Wow/Flutter` antes de los cabezales (`5.3`)**
   - Hoy `flutterDelay` está colocado después de `masterBus`. Eso deja fuera a futuras salidas `TAPE OUT` independientes y no modela la lectura física conjunta sobre la cinta.
   - *Integración*: un único reloj/puntero de transporte modulado (`TapePosition` afectado por `pitch` + `wow/flutter` del capstan FG) leerá simultáneamente las 4 pistas desde la cinta **antes** de cada `Playback Head` individual. Así las 4 pistas comparten exactamente la misma deriva mecánica, manteniendo sus cabezales, defectos locales y `DBX Decoders` totalmente independientes.

5. **Salida `TAPE OUT` pre-mixer**
   - La bifurcación post-`DBX Decoder` hacia `TAPE OUT` permite que en el futuro cada pista tenga su salida directa limpia (post-decodificador y pre-EQ/fader del mixer), además de alimentar `Mixer TAPE input`.
