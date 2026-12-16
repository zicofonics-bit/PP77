# 15. Política de Incertidumbre Técnica y Decisión Final — Análisis

## Documentos recibidos (Secciones 23 y 24)

### Sección 23 — Política de incertidumbre técnica
Todo parámetro del modelo debe clasificarse explícitamente como:
- `VERIFIED`: confirmado por manual, esquema o medición (ej. `3¾ ips / 9,525 cm/s`, `C-60 = 15 min`, `C-90 = 22,5 min`, `Pitch ±15 %`, `70 μs`, `MIC 1 mV / LINE 0,3 V / Max 5,6 V`, `Trim ~50 dB`, `OL +22 dB`, `EQ 62 Hz–1,5 kHz` y `1–8 kHz ±15 dB`, `SYNC` / `4 CH REC`).
- `APPROXIMATION`: aproximación técnica deliberada y calibrable, centralizada en perfiles (ej. parámetros iniciales MOL/SOL de `TDK SA` / `Maxell UDXL-II`, curvas iniciales de envelope RMS del DBX Type II, contorno de cabezal).
- `PENDING`: pendiente de documentación de servicio o medición física (ej. longitud de gap `g`, frecuencia del oscilador de bias del 244, curva medida exacta de DBX del 244, caracterización completa `Maxell XLII`, detalle de vínculo `Master → AUX Out` en esquema).
- `NOT_APPLICABLE`: no corresponde al TASCAM 244 (ej. `1⅞ ips`, reproducción reversible lado B, pistas estéreo nativas).

Regla estricta: **no introducir valores inventados dispersos en el código**; todas las aproximaciones residirán centralizadas en perfiles configurables (`Tascam244Config.ts`, `TapeProfiles.ts`).

### Sección 24 — Decisión final
- El **TASCAM 244** es el primer modelo completo de la aplicación.
- Los motores de cinta, transporte, sesión y DSP se diseñan reutilizables para futuros modelos, mientras mixer, modos de grabación, DBX Type II y restricciones corresponden específicamente al 244.
- Prioridad absoluta: funcionamiento real, flujo de trabajo histórico coherente y comportamiento sonoro creíble para producir música completa.

---

## Contrato de metadatos de parámetros para la implementación

En la **Fase 1 — Núcleo**, cada parámetro técnico definido en `src/machines/tascam244/Tascam244Config.ts` y `src/dsp/tape/TapeProfiles.ts` utilizará un envoltorio tipado reutilizable:

```ts
export type ParameterCertainty =
  | 'VERIFIED'
  | 'APPROXIMATION'
  | 'PENDING'
  | 'NOT_APPLICABLE';

export interface CalibratedParam<T> {
  value: T;
  certainty: ParameterCertainty;
  source: string;
  note?: string;
}
```

De este modo:
1. Ningún módulo DSP (`src/dsp/`) contiene números mágicos ocultos.
2. Las pruebas automáticas y la vista técnica secundaria de la interfaz podrán auditar exactamente qué parámetros son `VERIFIED`, cuáles son `APPROXIMATION` y cuáles permanecen `PENDING`.
3. Sustituir cualquier aproximación por mediciones reales de laboratorio requerirá editar únicamente el perfil correspondiente sin tocar el motor.
