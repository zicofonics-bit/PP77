# 14. Criterios de Terminación v1.0 y Orden de Implementación — Análisis

## Documentos recibidos (Secciones 21 y 22)

### Sección 21 — Criterios de terminación (`TASCAM 244 Virtual v1.0`)
El primer modelo se considerará terminado cuando cumpla simultáneamente:
1. Crear una sesión e insertar un cassette compatible.
2. Grabar y reproducir audio usando los 4 canales.
3. Comportamiento fiel de `SYNC` y `4 CH REC`.
4. Mixer afectando realmente al audio.
5. `DBX Type II` integrado en la cadena (encoder → cinta → decoder).
6. La cinta modifica realmente el sonido (formulaciones `TDK SA` / `Maxell UDXL-II`).
7. Bounce funcional (pasando por cadena magnética) y exportación de mixdown estéreo.
8. Guardado y recuperación de sesión y cassette.
9. Operaciones destructivas respetando el modelo físico.
10. Superación de las pruebas automáticas (`A–F`).
11. Capacidad real de producir una canción completa.

**Regla de calibración honesta**: las curvas magnéticas/circuitos pueden iniciar con aproximaciones calibrables para v1.0 **siempre que estén explícitamente identificadas** y sean sustituibles sin reescribir el motor.

### Sección 22 — Orden oficial de implementación (7 fases)
1. **Fase 1 — Núcleo**: Motor DSP, Transporte, Posición de cinta, Modelo de sesión, Cuatro pistas, Grabación y reproducción.
2. **Fase 2 — Operaciones**: `SYNC`, `4 CH REC`, Sobrescritura, Bounce, Punch-in/out, Mixdown externo.
3. **Fase 3 — Sonido**: Preamplificador, EQ, Cabezal, Bias, Motor magnético, DBX Type II, Ruido y modulación.
4. **Fase 4 — Mixer**: Buses, `AUX`, `TAPE CUE`, Master, Monitorización.
5. **Fase 5 — Cassette**: Biblioteca de cintas, Historial, Defectos, Envejecimiento, Generaciones.
6. **Fase 6 — Interfaz**: Superficie visual, Controles, Medidores, Transporte, Gestión de sesiones.
7. **Fase 7 — Validación**: Pruebas técnicas, Comparación con especificaciones, Optimización, Pruebas de uso musical.

---

## Alineación y ajuste del plan

- Se adopta íntegramente el orden de **7 fases de la Sección 22** en [`PLAN_IMPLEMENTACION.md`](./PLAN_IMPLEMENTACION.md), desplazando el detalle previo de 6 fases.
- **Observación práctica de transición**: mientras avanzan las Fases 1–5 en los módulos puros (`src/dsp/`, `src/engine/`, `src/machines/`, `src/cassette/`, `src/mixer/`, `src/session/`, `src/tests/`), la aplicación actual en `src/App.tsx` y `src/audio/TapeEngine.ts` puede permanecer compilando y operativa hasta ejecutar la migración de la interfaz en la **Fase 6**, evitando dejar el proyecto roto en pasos intermedios.
- Todas las aproximaciones calibrables (`Tascam244Config.ts`, `DbxTypeIIConfig`, `HeadGeometryConfig`, `TapeFormulation` de `TDK SA` / `Maxell UDXL-II` / `Maxell XLII`) llevarán un metadato explícito `approximationNote` y `calibrationStatus: 'calibratable_prototype' | 'pending_measurement'`.
