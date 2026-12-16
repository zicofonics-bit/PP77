# 03. Datos Físicos y Especificaciones de Referencia — Análisis e Integración

## Documento recibido (Sección 3)
Especificaciones técnicas de referencia del **TASCAM 244 (1982)**:
- **Formato**: Compact Cassette especial de 4 pistas mono, **una sola dirección**.
- **Velocidad nominal**: `3¾ ips` (`9,525 cm/s`) · **C-60**: `15 min` · **C-90**: `22,5 min` · **Pitch**: `±15 %`.
- **Mecánica de 3 motores**:
  - Capstan: DC servo controlado por FG.
  - Carretes: DC.
  - Control: DC (movimiento del conjunto de cabezales).
- **Cabezales**:
  - Grabación/Reproducción: 4 canales, **Permalloy** (cabezal combinado R/P — arquitectura de 2 cabezales).
  - Borrado: 4 canales, **Ferrite**.
- **DBX Type II**: **4 encoders + 4 decoders** (independientes por pista).
- **Cinta y EQ**: Gamma-ferric de alta polarización (Type II), **70 μs**.
- **Objetivos de validación** (medición por método homogéneo, **no filtros fijos impuestos**):
  - Respuesta publicada: `40 Hz–14 kHz ±3 dB` (global del grabador: `20 Hz–18 kHz`).
  - THD publicada: `1,5 %` a `315 Hz`, `0 VU`.
  - Wow/flutter: `0,06 %` peak ponderado DIN/IEC/ANSI (`0,04 %` RMS ponderado JIS/NAB en reproducción).
  - SNR: `> 70 dB` por canal; `90 dB` IHF-A con DBX.
  - Crosstalk: objetivo `> 70 dB` bajo condiciones especificadas.

---

## Análisis frente al proyecto actual y hallazgos críticos

1. **Arquitectura de 2 cabezales (Borrado Ferrite + R/P Permalloy) y monitoreo durante grabación**
   - El TASCAM 244 no tiene tercer cabezal de reproducción dedicado (*off-tape monitor* simultáneo). El mismo cabezal Permalloy graba en las pistas armadas y reproduce en las pistas en reproducción (*Sync*).
   - *Implicancia*: durante la grabación, una pista armada escucha la señal de entrada (pre-cinta/mixer), mientras las pistas no armadas reproducen desde el cabezal Permalloy alineado en fase (*Sync*). Además, la separación física entre el cabezal de borrado (Ferrite) y el de R/P (Permalloy) explica el comportamiento transitorio en entradas/salidas de *punch-in/out*.

2. **Capacidad física real de cinta (C-60 = 15 min / C-90 = 22,5 min) sin desperdicio de RAM**
   - Actualmente `TapeEngine.ts` arranca con `32 s` y crece dinámicamente hasta `300 s`.
   - Para soportar cassettes físicos reales **C-60 (900 s)** y **C-90 (1350 s)** a `3¾ ips` sin pre-asignar ~635–950 MB de `Float32Array` vacíos en memoria, la cinta deberá implementarse por **bloques/páginas dispersas** (*sparse chunks*, p. ej. bloques de 1 o 4 segundos asignados bajo demanda al grabar/importar), manteniendo la duración física total exacta para el contador, relación de radios de carrete y fin de cinta.

3. **4 Encoders + 4 Decoders DBX Type II (por canal, no en el bus maestro)**
   - En `TapeEngine.ts` actual existe un único `DynamicsCompressorNode` en el bus maestro y un generador de hiss global.
   - La especificación confirma **4 encoders + 4 decoders independientes**, uno por cada pista física. Esto es esencial porque en *overdubbing* e incompatibilidades de formato una pista puede estar grabada con o sin dbx o comprimirse por su propia envolvente RMS sin bombear por culpa de las otras tres pistas.

4. **Calibración de Wow/Flutter y Respuesta en Frecuencia por física, no por filtro fijo**
   - En el código actual (`TapeEngine.ts`), `headFilter` fija un paso-bajo en `16.5 kHz` (`3¾ ips`) y el LFO de `wowGain` (`0.00038 s` a `0.55 Hz`) produce una desviación pico de frecuencia de ~`0,13 %`, más del doble del `0,06 %` DIN/IEC/ANSI del capstan FG servo del 244.
   - Al integrar esta especificación:
     - Se ajustará el wow/flutter base al rango real de `0,04 % RMS / 0,06 % peak` (modulando ligeramente por desgaste/tensión).
     - La respuesta `40 Hz–14 kHz ±3 dB` y la `THD 1,5 % @ 315 Hz, 0 VU` deben emerger de la interacción real entre pre-énfasis de grabación, saturación magnética del perfil de cinta (`TDK SA` / `Maxell UDXL-II`), pérdidas de cabezal Permalloy y de-énfasis de `70 μs` ($f_c \approx 2274\text{ Hz}$), y **validarse mediante pruebas automáticas** (análisis FFT / THD / SNR ponderado) en vez de aplicarse con un filtro paso-banda arbitrario.

5. **Crosstalk (> 70 dB) y dirección única**
   - Al ser formato unidireccional de 4 pistas, no hay "Lado B" invertible. El crosstalk realista entre pistas adyacentes en el cabezal Permalloy (`1↔2`, `2↔3`, `3↔4`) debe ser muy sutil (`< -70 dB` en condiciones nominales, perceptible solo ante saturación extrema o ganancia muy alta de monitoreo).

---

## Criterios de validación automática derivados de esta sección

Para la futura suite de pruebas automáticas (`vitest`), esta tabla fija los objetivos medibles exactos (sin mezclar métodos de medición):
- **THD**: tono puro `315 Hz` grabado a `0 VU` debe medir ~`1,5 % THD` tras el ciclo completo grabar→reproducir.
- **Respuesta en frecuencia**: barrido logarítmico `40 Hz – 14 kHz` dentro de `±3 dB` en flujo nominal `TDK SA` / `Maxell UDXL-II` a `3¾ ips`.
- **Wow & Flutter**: modulación temporal medida conforme a ponderación JIS/NAB (`~0,04 % RMS`) / DIN (`~0,06 % peak`).
- **SNR**: mejora real medible (IHF-A) al activar el ciclo completo `4x DBX Encoder -> Cinta -> 4x DBX Decoder` frente a `DBX OFF`, apuntando a `> 70 dB` sin DBX / `~90 dB IHF-A` con DBX bajo referencia calibrada `0 VU`.
- **Crosstalk**: aislamiento entre pistas adyacentes `> 70 dB` en nivel nominal.
