# 10. Transporte y Mecánica de 3 Motores — Análisis e Integración

## Documento recibido (Sección 12)
- **12.1 Estados (13 estados)**: `STOP`, `PLAY`, `RECORD`, `RECORD READY`, `RECORD PAUSE`, `PAUSE`, `FAST FORWARD`, `REWIND`, `ZERO RETURN`, `STARTING`, `DECELERATING`, `BRAKING`, `SETTLING`.
- **12.2 Velocidad**: nominal `3¾ ips` (`9,525 cm/s`), `Pitch ±15 %` modificando la velocidad física simulada (no un pitch-shifter), integrando la posición de cinta $x(t) = \int v(\tau)\,d\tau$.
- **12.3 Carretes**: radio efectivo dinámico según cantidad de cinta enrollada, cambio real de velocidad angular $\omega = v / R$, control de tensión, aceleración y frenado en `FF`/`REW`, y detección de condiciones anómalas (fin de cinta, sobrecarga de tensión).
- **12.4 Motor de cabezales**: movimiento mecánico progresivo del conjunto de cabezales (motor DC de control), no un cambio instantáneo.
- **12.5 Wow/flutter**: modulación correlacionada a todas las pistas según especificaciones y métodos de ponderación (`0,04 % RMS JIS/NAB` / `0,06 % peak DIN/IEC/ANSI`).

---

## Análisis frente al proyecto actual y puntos críticos

1. **Sustitución del transporte simplificado actual (`TapeEngine.ts` + `CassetteDeck.tsx`)**
   - Hoy `TapeEngine.ts` solo tiene 6 estados instantáneos (`stopped`, `playing`, `paused`, `recording`, `rewinding`, `fast_forwarding`) con velocidad constante fija (`6.5x` en shuttle) y salto instantáneo al hacer `RTZ` (`setPositionSeconds(markers.zeroOffset)`).
   - Además, `CassetteDeck.tsx` incluye actualmente una barra deslizante `<input type="range">` estilo DAW para saltar a cualquier segundo instantáneamente, lo cual contradice la navegación mecánica por `FF`, `REW`, `ZERO RETURN` y contador.
   - *Decisión a validar al implementar*: retirar la barra de *scrubbing* tipo DAW en `CassetteDeck.tsx` (dejando el desplazamiento exclusivamente a los controles físicos de transporte: `REW`, `FF`, `ZERO RETURN`, `PLAY`, `PAUSE`, `REC`).

2. **Máquina de estados finitos y física de 3 motores (`src/engine/TransportEngine.ts`)**:
   - **Motor Capstan (FG Servo)**: gestiona `STARTING` → `SETTLING` → `PLAY`/`RECORD` con rampa de velocidad física hasta `3¾ ips * (1 + pitch)` + modulación `wow/flutter` compartida. La lectura sobre las 4 pistas sigue el integrador de posición física $x(t)$, produciendo el arrastre natural de tono/velocidad en transiciones mecánicas si el cabezal está en contacto.
   - **Motor de Carretes (DC)**: calcula en cada paso el radio instantáneo de los carretes izquierdo y derecho:
     $$R_{\text{pack}} = \sqrt{R_{\text{hub}}^2 + \frac{L_{\text{cinta}} \cdot h}{\pi}}$$
     ajustando las velocidades angulares reales en la UI (`Cassette.tsx`) y simulando inercia, aceleración, `DECELERATING` y `BRAKING` tanto en `FAST FORWARD` / `REWIND` como en **`ZERO RETURN`** (que rebobina o avanza activamente hasta `000` y frena antes de pasar a `STOP`, en vez de teletransportarse).
   - **Motor de Control de Cabezales (DC)**: controla el desplazamiento progresivo `headEngagement` (`0.0` retirado en `STOP`/`FF`/`REW` → `0.5` en `PAUSE`/`RECORD PAUSE` → `1.0` acoplado en `PLAY`/`RECORD`), acoplándose directamente al parámetro de *spacing loss* de `src/dsp/heads/` durante las fases `STARTING`, `SETTLING` y `BRAKING`.

3. **Estados de grabación `RECORD READY` y `RECORD PAUSE`**:
   - Permiten preparar/armar la máquina y esperar entrada limpia (*cueing*) con el cabezal pre-posicionado para un arranque o *punch-in* preciso coherente con el transporte real del TASCAM 244.
