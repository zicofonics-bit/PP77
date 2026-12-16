# Especificación Técnica Histórica y Funcional — TEAC 144 (1979) / TASCAM 244 (1982)

Este directorio organiza la documentación de investigación para evolucionar el proyecto actual sin reemplazar ni reconstruir la base funcional existente hasta contar con cada especificación verificada.

## Principios de trabajo

1. **Fidelidad histórica sin invención**: No se agregarán funciones ni parámetros de DAW genérico que no correspondan a la arquitectura del TEAC 144, del TASCAM 244 o de una fusión explícitamente acordada entre ambos.
2. **Detección de contradicciones**: Toda nueva especificación se contrastará entre el 144 y el 244 (por ejemplo: topología de ecualización, velocidad de cinta, matriz de buses/asignación, monitoreo CUE/MONITOR y circuito dbx) antes de modificar el motor de audio o el panel.
3. **Procesamiento real en Web Audio**: Cada interruptor, perilla o selector implementado en la interfaz deberá corresponder a un nodo, curva o enrutamiento real en `TapeEngine`.

## Módulos de documentación previstos

| Archivo | Área de especificación | Estado | Destino en el código actual |
| :--- | :--- | :--- | :--- |
| [`01_objetivo_y_filosofia.md`](./01_objetivo_y_filosofia.md) | Objetivo, filosofía y alcance funcional TASCAM 244 | Recibido y analizado | `src/types/studio.ts`, `src/audio/TapeEngine.ts`, `src/App.tsx` |
| [`02_alcance_v1.md`](./02_alcance_v1.md) | Alcance V1: TASCAM 244, perfiles TDK SA / Maxell UDXL-II, modos y pruebas | Recibido y analizado | `src/types/studio.ts`, `src/audio/TapeEngine.ts`, `package.json` |
| [`03_datos_fisicos_y_referencia.md`](./03_datos_fisicos_y_referencia.md) | Datos físicos 244, 3 motores, cabezales Permalloy/Ferrite, 70 μs y metas de validación | Recibido y analizado | `src/audio/TapeEngine.ts`, `src/components/CassetteDeck.tsx`, `tests/` |
| [`04_arquitectura_software.md`](./04_arquitectura_software.md) | Stack, árbol modular (`dsp/`, `engine/`, `machines/`, `cassette/`, `mixer/`, `session/`, `ui/`) y cero duplicación | Recibido y analizado | Refactor progresivo completo de `src/` |
| [`05_arquitectura_senal.md`](./05_arquitectura_senal.md) | Flujo de señal Grabación/Reproducción, DBX por pista, TAPE OUT y wow/flutter correlacionado | Recibido y analizado | `src/dsp/`, `src/engine/`, `src/mixer/` |
| [`06_sesion_pistas_y_modos.md`](./06_sesion_pistas_y_modos.md) | Modelo de sesión, regiones físicas destructivas, modos `SYNC` / `4 CH REC` y límite de entradas | Recibido y analizado | `src/session/`, `src/machines/tascam244/`, `src/engine/` |
| [`07_mixer_y_monitorizacion.md`](./07_mixer_y_monitorizacion.md) | Preamp (`50 dB`, `+22 dB OL`), EQ paramétrico Peak/Dip, Access, AUX estéreo, Master y `TAPE CUE` | Recibido y analizado | `src/dsp/preamps/`, `src/dsp/equalizers/`, `src/mixer/`, `src/ui/` |
| [`08_dbx_type_ii.md`](./08_dbx_type_ii.md) | DBX Type II: 4 encoders/decoders, detector RMS filtrado, pre/deénfasis y pruebas | Recibido y analizado | `src/dsp/noise-reduction/`, `src/tests/dsp/` |
| [`09_motor_cinta_y_cabezales.md`](./09_motor_cinta_y_cabezales.md) | Física de cinta (`TDK SA`/`Maxell UDXL-II`), MOL/SOL, bias, gap/spacing loss y crosstalk | Recibido y analizado | `src/dsp/tape/`, `src/dsp/heads/`, `src/dsp/noise/` |
| [`10_transporte_y_mecanica.md`](./10_transporte_y_mecanica.md) | FSM de 13 estados, integración de velocidad, carretes, motor de cabezales y `ZERO RETURN` | Recibido y analizado | `src/engine/TransportEngine.ts`, `src/cassette/`, `src/ui/transport/` |
| [`11_cassettes_y_envejecimiento.md`](./11_cassettes_y_envejecimiento.md) | Identidad del cassette, formulaciones, envejecimiento en 3 escalas, defectos físicos y generaciones | Recibido y analizado | `src/cassette/`, `src/session/Generation.ts` |
| [`12_bounce_punch_ui_persistencia.md`](./12_bounce_punch_ui_persistencia.md) | Bounce físico, mixdown externo, punch-in/pedal, layout TASCAM 244 y paquetes portables | Recibido y analizado | `src/engine/`, `src/session/`, `src/ui/` |
| [`13_dsp_esquema_y_pruebas.md`](./13_dsp_esquema_y_pruebas.md) | Requisitos DSP (`AudioWorklet`, cero allocs, oversampling), esquema TS y pruebas A–F | Recibido y analizado | `src/dsp/`, `src/session/`, `src/tests/` |
| [`14_criterios_y_roadmap.md`](./14_criterios_y_roadmap.md) | Criterios de terminación v1.0 y orden oficial en 7 fases | Recibido y analizado | Roadmap completo (`PLAN_IMPLEMENTACION.md`) |
| [`15_incertidumbre_y_decision_final.md`](./15_incertidumbre_y_decision_final.md) | Política `VERIFIED`/`APPROXIMATION`/`PENDING`/`NOT_APPLICABLE` y decisión final 244 | Recibido y analizado | `src/machines/tascam244/Tascam244Config.ts`, perfiles DSP |

## Arquitectura Consolidada (CASE + Motor Universal + Fidelidad)

Ver [`UNIVERSAL_FX_AND_CASE.md`](./UNIVERSAL_FX_AND_CASE.md) para la documentación técnica del contenedor `CASE`, la biblioteca completa de **51 procesadores universales** (`50 DSP activos + bypass`) y la tabla comparativa **CATE 144 (`teac-144`) / CATSAM 244 (`tascam-244`)**.

## Plan de integración progresiva

Ver [`PLAN_IMPLEMENTACION.md`](./PLAN_IMPLEMENTACION.md) para la hoja de ruta oficial en 7 fases sobre el proyecto actual.

## Estado base actual y Documento Maestro

Ver [`../CASE_v1.0_DOCUMENTO_MAESTRO.md`](../CASE_v1.0_DOCUMENTO_MAESTRO.md) para la **referencia oficial consolidada de C.A.S.E. v1.0** (arquitectura completa, estado verificado de implementación, inventario de parámetros `PENDING`/`APPROXIMATION` y checklist de expansión para nuevas máquinas).

Ver [`../INFORME_FRECUENCIA_MUESTREO_Y_OPTIMIZACION_DSP.md`](../INFORME_FRECUENCIA_MUESTREO_Y_OPTIMIZACION_DSP.md) para el **informe técnico final de frecuencia de muestreo por sesión (`44.1 / 48 kHz`), eliminación de SRC, política de oversampling y benchmarks comparativos reales**. *(Nota: los archivos numerados `01`–`15` conservan el registro histórico de análisis previo a la implementación).*

Ver [`estado_actual_vs_hardware.md`](./estado_actual_vs_hardware.md) para el resumen previo de cierre de Fase 2.

