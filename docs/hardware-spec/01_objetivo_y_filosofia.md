# 01. Objetivo y Filosofía — Análisis e Integración

## Documento recibido (Sección 1)
- Recreación funcional del **TASCAM 244** con flujo de trabajo equivalente al hardware original (no un DAW moderno con estética vintage).
- Requisitos estructurales declarados:
  1. Cuatro pistas físicas simuladas.
  2. Limitaciones de grabación simultánea.
  3. Dos modos de grabación diferentes.
  4. Transporte de cassette.
  5. Cabezales de grabación, reproducción y borrado.
  6. Cinta magnética con comportamiento dinámico.
  7. Reducción de ruido **DBX Type II**.
  8. Mixer, buses, EQ, AUX y monitorización.
  9. Desgaste, degradación y generaciones de grabación.
  10. Restricciones de compatibilidad entre formatos.
  11. Operaciones obligatorias: grabar, reproducir, mezclar, *overdubs*, *ping-pong* y exportar mezclas externas.

---

## Contradicciones y puntos de definición detectados

1. **TEAC 144 + TASCAM 244 vs. Recreación pura del TASCAM 244**
   - En los mensajes iniciales se planteó una *combinación de TEAC 144 y TASCAM 244*; esta Sección 1 define como objetivo una **recreación funcional del TASCAM 244**.
   - **Impacto crítico**: el TEAC 144 y el TASCAM 244 tienen diferencias incompatibles a nivel funcional:
     - **Velocidad de cinta**: *(corregido tras verificación histórica: tanto el TEAC 144 como el TASCAM 244 operan nominalmente a `3¾ IPS` / `0,09525 m/s`; las diferencias reales residen en EQ Baxandall vs paramétrico, Dolby B vs dbx Type II, modos SYNC vs 4 CH REC, preamp y transporte)*.
     - **Grabación simultánea**: 144 permite grabar máximo **2 pistas simultáneas** (asignadas a buses L/R); 244 permite hasta **4 pistas simultáneas** según el modo/ruteo.
     - **Ecualización**: 144 tiene EQ shelving fijo de 2 bandas; 244 tiene EQ semiparamétrico dual-concéntrico barrido en graves y agudos.
     - **Reducción de ruido**: 144 no tiene dbx interno; 244 integra **dbx Type II** conmutado por grupos o global según especificación.
   - *Decisión pendiente al avanzar con las secciones siguientes*: confirmar si se adopta el **TASCAM 244** como arquitectura funcional única (conservando como máximo guiños visuales del 144 si se desea) o qué elementos del 144 permanecen activos.

2. **Elementos actuales tipo DAW que contradicen la filosofía del apartado 1**
   - En `ChannelStrip.tsx` y `TapeEngine.ts` existen actualmente:
     - Botones `MUTE` y `SOLO` por canal (no existen en el 144/244; se reemplazan por `INPUT SELECT` en `OFF` o mezcla `CUE`/`MONITOR`).
     - Reverb de resorte interna fija en `AUX` (en el hardware `AUX` es un envío a procesador externo o monitoreo; una reverb interna fija disfraza un DAW si no se modela explícitamente como módulo externo conectable opcional).
     - Botón `LOOP` infinito y marcadores `M1/M2` digitales + mini-formas de onda en cada canal (en hardware real solo existen contador mecánico, `ZERO RETURN / RTZ` y escuchas por transporte).
     - `TapeEngine` actual no restringe pistas simultáneas ni distingue dos modos de grabación.

3. **Procesamiento destructivo en cinta vs. procesamiento solo en reproducción**
   - Actualmente `TapeEngine` aplica saturación, roll-off y dbx únicamente al reproducir (`Playback`), sin grabar esas características físicamente sobre el buffer magnético ni acumular degradación por generaciones al hacer *ping-pong* o regrabaciones.
   - Para cumplir los puntos **5, 6, 7, 9 y 10**, la cadena de grabación debe escribir audio pre-enfatizado/comprimido (si dbx está activo) + saturación magnética + borrado previo en la cinta, de modo que reproducir una cinta grabada con `dbx IN` en modo `dbx OUT` (o a distinta velocidad) produzca la incompatibilidad sonora real.

---

## Propuesta de integración progresiva sobre la arquitectura actual

Sin modificar el código funcional todavía, la arquitectura en `src/` se adaptará por capas conforme lleguen las siguientes secciones:

1. **Modelo de Cinta Física (`src/audio/TapeReel.ts` / ampliación de `TapeEngine.ts`)**:
   - Metadatos físicos por casete o por segmento grabado: si fue grabado con `dbx ON/OFF`, velocidad nominal, conteo de pases/desgaste y generaciones acumuladas.
   - Simulación explícita de **Cabezal de Borrado** (borra ligeramente por delante o con envolvente de borrado/bias al entrar en `REC`), **Cabezal de Grabación** (escribe con curva de histéresis/saturación y pérdida HF dependiente del desgaste) y **Cabezal de Reproducción / Sync**.
2. **Motor DBX Type II real (`src/audio/DbxTypeII.ts`)**:
   - Par **Encoder** (al grabar/rebotar con dbx activo) y **Decoder** (al reproducir con dbx activo) con detector RMS 2:1 / 1:2 y redes de pre-énfasis / de-énfasis, generando incompatibilidades auténticas si los estados de grabación y reproducción no coinciden.
3. **Matriz de Transporte, Modos de Grabación y Buses (`src/types/studio.ts` + `TapeEngine.ts`)**:
   - Modelado exacto de los **dos modos de grabación** y límites de pistas simultáneas según la especificación de transporte/routing que envíes a continuación.
4. **Limpieza del Mixer (`ChannelStrip.tsx`, `MasterStrip.tsx`, `CassetteDeck.tsx`)**:
   - Sustitución progresiva de controles tipo DAW (`SOLO`, `MUTE`, `LOOP`, etc.) por los conmutadores reales del TASCAM 244 una vez recibida la especificación de panel y routing.
