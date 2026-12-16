# 07. Mixer y Monitorización — Análisis e Integración

## Documentos recibidos (Secciones 8 y 9)

### Sección 8 — Mixer
- **8.1 Canales**: 4 canales idénticos con `MIC/LINE – OFF – TAPE` (1→1..4→4 en `TAPE`), `Trim`, indicador `Overload`, `Access Send/Return`, `EQ paramétrico`, `AUX PRE/OFF/POST`, `AUX GAIN`, `AUX PAN`, `Input Fader`, `PAN` y asignación de buses.
- **8.2 Preamplificador**:
  - `MIC` nominal `1 mV`, `LINE` nominal `0,3 V`, nivel máximo citado `5,6 V`, rango `Trim ~50 dB`.
  - LED de `Overload`: `+22 dB` sobre el nivel nominal (separado del clipping progresivo de etapa cerca de `5,6 V` ≈ `+25,4 dB` sobre `LINE` nominal).
- **8.3 Access Send/Return**: punto de inserción por canal (en V1, cadena DSP interna intercambiable o conexión compatible, nunca ruta paralela de grabación).
- **8.4 EQ Paramétrico**:
  - Dos bandas **Peak/Dip** (`peaking` con frecuencia central y `Q`, **no** shelving simple):
    - `Low/Mid`: `62 Hz – 1,5 kHz`, `±15 dB`.
    - `Mid/High`: `1 kHz – 8 kHz`, `±15 dB`.
  - Sin clics/zipper noise al barrer frecuencia o ganancia.
- **8.5 AUX**:
  - Por canal: selector `PRE / OFF / POST`, `AUX GAIN`, `AUX PAN`.
  - `PRE` toma señal antes de EQ/Fader; `POST` tras EQ y fader.
  - Salida `AUX` **estéreo**, independiente del bus principal.
- **8.6 Master**: controla el nivel principal de los buses `L/R` (afectando `Line Out`, `AUX Out` según routing, monitorización `REMIX` y nivel de grabación desde bus principal), con indicadores de sobrecarga propios de los buses analógicos.

### Sección 9 — Monitorización
- **`REMIX`**: escucha la mezcla principal `L/R`.
- **`CUE`**: mezcla independiente de las 4 pistas reproducidas desde cinta, con **`TAPE CUE GAIN`** y **`TAPE CUE PAN`** por pista (independiente del bus principal).
- **`AUX`**: monitorización del sistema auxiliar.
- **9.4 Distinción de señales**: separar explícitamente entrada, señal hacia grabación, reproducción de cinta, `TAPE CUE` y mezcla principal, dependiendo la escucha durante grabación de la ruta seleccionada.

---

## Resolución de tensiones previas y diferencias frente al código actual

1. **Resolución de la duda sobre `AUX` en la Sección 5.1**:
   - El selector **`PRE / OFF / POST`** (`8.5`) explica la bifurcación temprana vista en el diagrama `5.1`: en `PRE` toma antes de EQ/Fader; en `POST` toma después de EQ y Fader.
   - Adicionalmente, `AUX` es un bus **estéreo** (`AUX GAIN` + `AUX PAN` por canal), mientras que actualmente `TapeEngine.ts` solo tiene un envío mono post-fader hacia una reverb fija.
   - *Punto a confirmar con esquema de servicio*: en `8.6` se indica que Master *"afecta salida AUX Out según el routing del equipo"*; se verificará si existe un enlace específico o un control maestro/retorno independiente de AUX en la sección master.

2. **Reemplazo obligatorio de EQ Shelving por EQ Paramétrico Peak/Dip (`8.4`)**:
   - Actualmente `TapeEngine.ts` utiliza `lowshelf` (`60–1000 Hz`, `±12 dB`) y `highshelf` (`1–10 kHz`, `±12 dB`).
   - Se sustituirá en `src/dsp/equalizers/` por dos filtros **biquad peaking (o SVF) suavizados por muestra** con `Low/Mid: 62 Hz – 1,5 kHz (±15 dB)` y `Mid/High: 1 kHz – 8 kHz (±15 dB)`, garantizando barrido libre de clics en tiempo real y paridad bit a bit en `OfflineRenderer`.

3. **Calibración real del Preamplificador (`8.2`)**:
   - El rango de `50 dB` en `Trim` coincide físicamente con el salto entre `1 mV` (`MIC`, `-60 dBV`) y `0,3 V` (`LINE`, `-10,5 dBV`), dejando `+25,4 dB` de headroom hasta `5,6 V`.
   - En `src/dsp/preamps/` se modelará la ganancia calibrada respecto a `0 VU = 0,3 V` interno, disparando el **LED Overload** del canal a `+22 dB` sobre nominal y modelando saturación/clipping suave progresivo al aproximarse al límite de `5,6 V` (`+25,4 dB`).

4. **Eliminación de `MUTE/SOLO` DAW y creación del sub-mixer `TAPE CUE` (`9.2`)**:
   - En la interfaz actual (`ChannelStrip.tsx` + `MasterStrip.tsx`), faltan los potenciómetros **`TAPE CUE GAIN`** y **`TAPE CUE PAN`** por pista y existen botones `MUTE`/`SOLO` ajenos al TASCAM 244.
   - Al refactorizar a `src/mixer/` y `src/ui/mixer/`, cada una de las 4 pistas tendrá su sección real de `TAPE CUE` (`GAIN` + `PAN`), alimentando el bus `CUE` independiente, y el selector de monitorización pasará de `L+R / CUE / MONO` a **`REMIX / CUE / AUX`** (o combinaciones matriciales reales del 244 si las especifica el siguiente apartado).

5. **Mapeo en la arquitectura modular (`4.2`)**:
   - `src/dsp/preamps/` → Etapa de preamplificación (`1 mV / 0.3 V`, `Trim 50 dB`, detector `+22 dB`, saturación `5,6 V`).
   - `src/dsp/equalizers/` → Dos bandas Peak/Dip paramétricas suavizadas.
   - `src/mixer/Channel.ts` → Canal completo + punto de inserción `Access Send/Return`.
   - `src/mixer/Aux.ts`, `src/mixer/TapeCue.ts`, `src/mixer/Bus.ts`, `src/mixer/Master.ts` → Buses estéreo `L/R`, `AUX`, `CUE` y monitoreo `9.4`.
