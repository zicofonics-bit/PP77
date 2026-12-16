# 11. Cassettes, Formulaciones, Envejecimiento y Defectos — Análisis e Integración

## Documento recibido (Sección 13)
- **13.1 Formato**: formato especial 4 pistas del 244 (no reproducible como cassette estéreo convencional ni compatible automáticamente con cualquier otro 4 pistas).
- **13.2 Formulaciones iniciales**: `TDK SA` (primeras formulaciones), `Maxell UDXL-II`, y `Maxell XLII` como perfil ampliado sujeto a caracterización.
- **13.3 Identidad del cassette**: identificador, formulación, duración nominal, formato, máquina de origen, grabaciones, generaciones, posición de cinta, historial, estado magnético, estado mecánico, estado químico y estado de carcasa.
- **13.4 Envejecimiento** en tres escalas separadas (**prohibido aplicar degradación fija por reproducción**):
  1. *Almacenamiento*: *print-through*, envejecimiento químico y condiciones ambientales.
  2. *Transporte*: fricción, desgaste, tensión y daño mecánico.
  3. *Uso magnético*: grabaciones, borrados, pérdida local y cambios de respuesta.
- **13.5 Defectos físicos deterministas**: asociados a **posiciones físicas exactas de cinta** (`dropout breve`, `pérdida parcial de agudos`, `pérdida severa`, `pliegue`, `daño de borde`, `problema de contacto`, `desgaste localizado`) y repetibles al volver a reproducir la misma región.
- **13.6 Generaciones**: registro completo de origen/destino, máquinas, velocidad, formulación, nivel, DBX, calibración, fecha y número de generación (**prohibido aplicar penalización fija artificial por generación**).

---

## Análisis frente al proyecto actual y diseño de integración

1. **Sustitución del modelo mínimo actual (`SavedTapeSession` en `src/types/studio.ts`)**
   - Hoy `SavedTapeSession` solo guarda `cassetteLabel`, `durationSeconds`, `channels`, `master`, `markers` y 4 buffers brutos en IndexedDB.
   - Al migrar hacia `src/cassette/` (`Cassette.ts`, `CassetteFormat.ts`, `CassetteLibrary.ts`, `CassetteHistory.ts`), cada casete contendrá su entidad completa (`13.3`) con validación estricta de compatibilidad de formato (`13.1`) antes de reproducirse o copiarse.

2. **Modelado físico real de defectos por posición y borde (`13.5`)**:
   - Un arreglo ordenado de `TapeDefect` por casete anclado a coordenadas físicas (`startPosition`, `endPosition`, `affectedTracks`, `type`, `severity`):
     - **Daño de borde**: afecta físicamente a las pistas exteriores (**Pista 1** y **Pista 4**) por geometría real de la banda magnética, dejando intactas o mínimamente tocadas las pistas centrales (`2` y `3`).
     - **Pliegue / Problema de contacto**: eleva momentáneamente el *spacing loss* y produce perturbación transitoria determinista exactamente al cruzar esa coordenada física.
     - **Desgaste localizado**: puede surgir naturalmente en regiones sometidas a repetidos ciclos intensivos de borrado/*punch-in* o estrés mecánico de frenado, nunca como un contador arbitrario `-X%` por cada *Play*.

3. **Print-through y envejecimiento de almacenamiento (`13.4`)**:
   - El *print-through* (pre-eco y post-eco por transferencia magnética entre capas enrolladas en el carrete) puede calcularse offline o al cargar/envejecer una cinta a partir de los transitorios fuertes registrados en la vecindad de longitud de una vuelta de carrete según el radio local y el tiempo de almacenamiento almacenado en `chemicalState`.

4. **Generaciones orgánicas sin penalización artificial (`13.6`)**:
   - Como el rebote (*ping-pong*) y la copia entre casetes en `OfflineRenderer` y `RealtimeEngine` atraviesan íntegramente `Playback Head → 70μs Amp → DBX Decoder → Mixer → DBX Encoder → Record Amp → Record Head → Tape`, la degradación de 2ª o 3ª generación emerge de la física real del circuito y la cinta sin sumar penalizaciones sintéticas.

5. **Perfiles iniciales y perfil ampliado (`13.2`)**:
   - V1 ofrecerá selector directo entre `TDK SA` (primeras formulaciones) y `Maxell UDXL-II`, más la estructura preparada para `Maxell XLII` marcada explícitamente como sujeta a caracterización pendiente.
