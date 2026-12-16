# 09. Motor de Cinta Magnética y Cabezales — Análisis e Integración

## Documento recibido (Sección 11)
- Motor compartido entre modelos futuros recibiendo un perfil específico de máquina (`Tascam 244`).
- **11.1 Parámetros de formulación (`TDK SA` / `Maxell UDXL-II`)**: sensibilidad, bias óptimo, **MOL**, **SOL**, respuesta en frecuencia, ruido magnético, distorsión, compresión magnética, *modulation noise*, *dropouts*, fricción, estabilidad mecánica y desgaste. Prohibido colapsar todo en un único filtro lo-fi.
- **11.2 Etapas**: Grabación (interacción con bias, no linealidad, saturación/compresión, pérdida de agudos dependiente del nivel, ruido/defectos) y Reproducción (cabezal, *spacing loss*, *gap loss*, *azimuth*, ruido, *dropouts*, modulación de velocidad, amplificador de reproducción `70 μs`, Decoder DBX).
- **11.3 Saturación**: dependiente de frecuencia, nivel, formulación, velocidad, bias, calibración y estado de cinta; separando saturación, distorsión armónica, compresión, pérdida de agudos, ruido, modulación y *dropouts* (no un simple knob `Drive`).
- **11.4 Bias**: bias óptimo por formulación vs. bias de máquina y su desviación (efecto cruzado sobre agudos y distorsión). Frecuencia exacta del oscilador del 244 **pendiente de confirmación (no inventar)**.
- **11.5 Cabezales**: *gap loss* ($H(f) = \sin(\pi g f / v) / (\pi g f / v)$ con $g$ calibrable marcado como desconocido hasta medición), *spacing loss*, *azimuth error*, diferencias grabación/reproducción, *crosstalk* y respuesta por pista.

---

## Detección de contradicción de orden y revisión contra el código actual

1. **Contradicción de orden en `11.2` vs. `5.1` y `10.4` (Encoder vs. Record Amplifier)**:
   - En `5.1` y `10.4`, el flujo correcto es: `Master/Record -> DBX Encoder -> Record Amplifier -> Record Head -> Magnetic Tape`.
   - En el listado de `11.2` aparece escrito *"Señal procedente del amplificador de grabación -> Procesamiento del encoder -> Respuesta del cabezal"*.
   - **Resolución propuesta**: mantener el orden de **`5.1` y `10.4`** (`DBX Encoder -> Record Amplifier -> Record Head`), ya que en el hardware real el amplificador de grabación añade el preénfasis de cinta y la corriente de bias ultrasónico *después* del DBX Encoder; si el DBX Encoder recibiera la señal ya pre-enfatizada, su detector RMS comprimiría erróneamente las altas frecuencias.

2. **Reemplazo completo del modelado simplificado actual en `TapeEngine.ts`**:
   - Hoy `TapeEngine.ts` solo usa un `WaveShaperNode` (`makeSaturationCurve`) controlado por `trim + tapeBias` y un `BiquadFilterNode` paso-bajo fijo (`16.5 kHz`). No existen MOL vs. SOL, *modulation noise*, *spacing loss*, *gap loss*, *azimuth*, *dropouts* por desgaste ni *crosstalk* inter-pista.

3. **Diseño modular propuesto en `src/dsp/` (compartido Realtime + Offline + Vitest)**:
   - `src/dsp/tape/`:
     - `TapeFormulation.ts`: estructura de perfil calibrable para **`TDK SA`** y **`Maxell UDXL-II`** (MOL @ 315 Hz, SOL @ 10 kHz, sensibilidad, bias óptimo, piso de ruido, coeficientes de *modulation noise* y probabilidad de *dropouts*).
     - `MagneticSaturation.ts`: separación entre compresión/saturación magnética dependiente de frecuencia (modelado diferenciado MOL en graves/medios vs. auto-borrado/pérdida HF dependiente del nivel según SOL) y generación de armónicos por histéresis.
     - `BiasStage.ts`: calcula $\Delta\text{Bias} = \text{MachineBias} - \text{OptimalBias}(\text{formulación})$ modulando linealidad/THD y respuesta en alta frecuencia (con frecuencia del oscilador del 244 marcada como pendiente de confirmación).
   - `src/dsp/heads/`:
     - `HeadResponse.ts`: implementa *gap loss* $H(f) = \frac{\sin(\pi g f / v)}{\pi g f / v}$ (con `v = 9.525 cm/s` ajustado por pitch/wow instantáneo y `g` marcado como pendiente de medición), *spacing loss* (dependiente de separación/desgaste $d$), *azimuth error*, contorno de graves (*head bump*) y matriz de *crosstalk* (`> 70 dB` entre bandas adyacentes `1↔2↔3↔4`).
     - Diferenciación explícita entre etapa de grabación (Record Head + Erase Head Ferrite) y etapa de reproducción (Permalloy + `70 μs`).
   - `src/dsp/noise/`:
     - Ruido de cinta + *modulation noise* proporcional a la envolvente de señal + generador determinista de *dropouts* locales ligados a posiciones físicas y desgaste de la cinta.
