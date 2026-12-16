import React, { useState } from 'react';
import { CassetteState, TapeDefect } from '../../cassette/Cassette';
import { DBX_TYPE_II_CONFIG } from '../../dsp/noise-reduction/DbxTypeII';
import { DOLBY_B_CONFIG, FOSTEX_X15_DOLBY_B_CONFIG } from '../../dsp/noise-reduction/DolbyB';
import { DOLBY_C_CONFIG } from '../../dsp/noise-reduction/DolbyC';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  InlineNumericValue,
  parsePercentToUnit,
} from '../controls/InlineNumericValue';

type TapeDefectType = TapeDefect['type'];

interface TechnicalAuditDialogProps {
  open: boolean;
  cassette: CassetteState;
  currentPositionMeters: number;
  hardwareConfig?: PortastudioHardwareConfig;
  onClose: () => void;
  onSimulateStorageAging: (years: number, tempC: number, humidityPct: number) => { printThroughEvents: number };
  onAddPhysicalDefect: (params: {
    type: TapeDefectType;
    severity: number;
    lengthMeters: number;
    affectedTracks: Array<1 | 2 | 3 | 4>;
  }) => void;
  onRemovePhysicalDefect: (defectId: string) => void;
  dolbyCServiceBypass?: boolean;
  onToggleDolbyCServiceBypass?: (bypass: boolean) => void;
}

const DEFECT_LABELS: Record<TapeDefectType, string> = {
  'dropout-brief': 'Dropout breve',
  'hf-partial-loss': 'Pérdida parcial de agudos',
  'severe-loss': 'Pérdida severa',
  crease: 'Pliegue físico',
  'edge-damage': 'Daño de borde (P1/P4)',
  'contact-issue': 'Problema de contacto cabezal',
  'localized-wear': 'Desgaste localizado',
};

export const TechnicalAuditDialog: React.FC<TechnicalAuditDialogProps> = ({
  open,
  cassette,
  currentPositionMeters,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onClose,
  onSimulateStorageAging,
  onAddPhysicalDefect,
  onRemovePhysicalDefect,
  dolbyCServiceBypass = false,
  onToggleDolbyCServiceBypass,
}) => {
  const [tab, setTab] = useState<'cassette' | 'params'>('cassette');
  const [years, setYears] = useState(12);
  const [tempC, setTempC] = useState(28);
  const [humidity, setHumidity] = useState(68);
  const [defectType, setDefectType] = useState<TapeDefectType>('dropout-brief');
  const [defectSeverity, setDefectSeverity] = useState(0.6);
  const [defectLengthM, setDefectLengthM] = useState(0.08);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  if (!open) return null;

  const isNoNr = hardwareConfig.noiseReduction.system === 'none';
  const isDolbyB = hardwareConfig.noiseReduction.system === 'dolby-b';
  const isDolbyC = hardwareConfig.noiseReduction.system === 'dolby-c';
  const isNoEq = hardwareConfig.equalizer.topology === 'none';
  const isBaxandall = hardwareConfig.equalizer.topology === 'two-band-shelving';
  const isBassTreble = hardwareConfig.equalizer.topology === 'two-band-bass-treble';
  const isTwoBandShelfPeak = hardwareConfig.equalizer.topology === 'two-band-shelf-peak';
  const isSingleHighShelf = hardwareConfig.equalizer.topology === 'single-band-high-shelf';
  const isTascam246 = hardwareConfig.identity.machineId === 'tascam-246';
  const isFostex250 = hardwareConfig.identity.machineId === 'fostex-250';
  const isFostexX15 = hardwareConfig.identity.machineId === 'fostex-x15';
  const isCutecMr402 = hardwareConfig.identity.machineId === 'cutec-mr402';
  const speedSrcNote = hardwareConfig.transport.nominalSpeedIps.note
    ? `${hardwareConfig.transport.nominalSpeedIps.source} — ${hardwareConfig.transport.nominalSpeedIps.note}`
    : hardwareConfig.transport.nominalSpeedIps.source;

  const activeTape = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];

  const auditRows = [
    { name: 'Modelo activo', val: `${hardwareConfig.identity.displayName} (${hardwareConfig.identity.releaseYear})`, cert: 'VERIFIED', src: 'Registro multimodelo' },
    { name: 'Formato de consola / pistas', val: `${hardwareConfig.controls.channelCount} canales → ${hardwareConfig.controls.trackCount} pistas mono unidireccional`, cert: 'VERIFIED', src: hardwareConfig.transport.nominalSpeedIps.source },
    {
      name: 'Velocidad nominal',
      val: hardwareConfig.controls.hasDualTapeSpeed
        ? '1⅞ ips (4,75 cm/s) / 3¾ ips (9,5 cm/s) conmutable'
        : `${hardwareConfig.transport.nominalSpeedIps.value} ips (${hardwareConfig.transport.nominalSpeedCmPerSec.value} cm/s)`,
      cert: hardwareConfig.transport.nominalSpeedIps.certainty,
      src: speedSrcNote,
    },
    { name: 'Pitch Control', val: `±${Math.round(hardwareConfig.transport.pitchRangeFraction.value * 100)} %${hardwareConfig.controls.hasPitchEnableSwitch ? ' (con switch ON/OFF)' : ''}`, cert: hardwareConfig.transport.pitchRangeFraction.certainty, src: hardwareConfig.transport.pitchRangeFraction.source },
    { name: 'Wow & Flutter objetivo', val: `${hardwareConfig.transport.wowFlutterRmsJisPercent.value}% RMS / ${hardwareConfig.transport.wowFlutterPeakDinPercent.value}% peak DIN`, cert: hardwareConfig.transport.wowFlutterPeakDinPercent.certainty, src: hardwareConfig.transport.wowFlutterPeakDinPercent.source },
    {
      name: 'Cabezales y geometría',
      val: `2 cabezales (${hardwareConfig.heads.eraseMaterial.value} + R/P ${hardwareConfig.heads.recPlayMaterial.value})${isFostexX15 ? ' · sin simul-sync' : ''}`,
      cert: hardwareConfig.heads.effectiveGapMeters.certainty === 'PENDING' ? 'PENDING' : hardwareConfig.heads.recPlayMaterial.certainty,
      src: hardwareConfig.heads.effectiveGapMeters.certainty === 'PENDING' ? hardwareConfig.heads.effectiveGapMeters.source : hardwareConfig.heads.recPlayMaterial.source,
    },
    {
      name: 'Ecualización de canal',
      val: isNoEq
        ? 'Sin EQ de canal integrado (panel directo sin controles tonales)'
        : isBaxandall
        ? `Baxandall 2 bandas (±${hardwareConfig.equalizer.gainRangeDb.value} dB @ ${hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 100} Hz / ${((hardwareConfig.equalizer.highShelfCornerHz?.value ?? 10000) / 1000).toFixed(0)} kHz)`
        : isBassTreble
        ? `BASS ${hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 100} Hz / TREBLE ${((hardwareConfig.equalizer.highShelfCornerHz?.value ?? 10000) / 1000).toFixed(0)} kHz ±${hardwareConfig.equalizer.gainRangeDb.value} dB (independiente de EQ de cinta 3180/70 µs)`
        : isSingleHighShelf
        ? `TONE 1 banda (${((hardwareConfig.equalizer.highShelfCornerHz?.value ?? 10000) / 1000).toFixed(0)} kHz ±${hardwareConfig.equalizer.gainRangeDb.value} dB)`
        : isTwoBandShelfPeak
        ? `FOXTEC 250 2 bandas (LOW shelving ${hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 300} Hz / HIGH peaking ${((hardwareConfig.equalizer.highPeakCenterHz?.value ?? 4000) / 1000).toFixed(0)} kHz ±${hardwareConfig.equalizer.gainRangeDb.value} dB)`
        : `Paramétrico doble barrido${isTascam246 ? ' NJM4560DX (62 Hz–1,5 kHz / 1–8 kHz)' : ''} (±${hardwareConfig.equalizer.gainRangeDb.value} dB)`,
      cert: isNoEq
        ? 'NOT_APPLICABLE'
        : isTwoBandShelfPeak
        ? hardwareConfig.equalizer.defaultQ.certainty
        : hardwareConfig.equalizer.gainRangeDb.certainty,
      src: isNoEq
        ? hardwareConfig.equalizer.gainRangeDb.source
        : isTwoBandShelfPeak
        ? hardwareConfig.equalizer.defaultQ.source
        : hardwareConfig.equalizer.gainRangeDb.source,
    },
    isCutecMr402
      ? {
          name: 'Entradas / Salidas y Preamp (MR402)',
          val: 'MIC −60 dBV (¼" frontal) · LINE IN/OUT −20 dBV · MIXDOWN OUT −20 dBV · Sin potenciómetro TRIM ni LED OL',
          cert: 'VERIFIED',
          src: 'E&MM junio 1983, pp. 74–76 (impedancias/headroom exactos PENDING)',
        }
      : hardwareConfig.preamp.hasOverloadLed === false
      ? {
          name: 'Preamplificador / Techo entrada',
          val: `Sin LED OL por canal · Máx +${Math.round(20 * Math.log10(hardwareConfig.preamp.maxInputVolts.value))} dBV (${hardwareConfig.preamp.maxInputVolts.value} V RMS)`,
          cert: hardwareConfig.preamp.harmonicColor?.certainty === 'PENDING' ? 'PENDING' : hardwareConfig.preamp.maxInputVolts.certainty,
          src: hardwareConfig.preamp.harmonicColor?.certainty === 'PENDING' ? hardwareConfig.preamp.harmonicColor.source : hardwareConfig.preamp.maxInputVolts.source,
        }
      : {
          name: 'Overload LED / Techo',
          val: `+${hardwareConfig.preamp.overloadLedAboveNominalDb.value} dB LED · ${hardwareConfig.preamp.maxInputVolts.value} V RMS`,
          cert: hardwareConfig.preamp.overloadLedAboveNominalDb.certainty,
          src: hardwareConfig.preamp.overloadLedAboveNominalDb.source,
        },
    {
      name: 'Ecualización de cinta y bias',
      val: `Type II CrO₂ (${hardwareConfig.heads.tapeEqMicroseconds.value} μs)`,
      cert: hardwareConfig.bias.oscillatorFrequencyHz.certainty === 'PENDING' ? 'PENDING' : 'VERIFIED',
      src: hardwareConfig.bias.oscillatorFrequencyHz.certainty === 'PENDING' ? hardwareConfig.bias.oscillatorFrequencyHz.source : 'Spec 4.3 / 11',
    },
    {
      name: 'Diafonía entre pistas',
      val: isFostex250
        ? `~−${Math.abs(hardwareConfig.heads.crosstalkFloorDb.value)} dB @ 1 kHz`
        : `> ${Math.abs(hardwareConfig.heads.crosstalkFloorDb.value)} dB @ 1 kHz`,
      cert: hardwareConfig.heads.crosstalkFloorDb.certainty,
      src: hardwareConfig.heads.crosstalkFloorDb.source,
    },
    isNoNr
      ? {
          name: 'Sistema de reducción de ruido (NR)',
          val: `${hardwareConfig.noiseReduction.type.value} · S/N publicado 54 dB`,
          cert: hardwareConfig.noiseReduction.type.certainty,
          src: `${hardwareConfig.noiseReduction.type.source}; S/N 54 dB (E&MM jun. 1983, p. 76)`,
        }
      : isDolbyC
      ? {
          name: 'Reducción de ruido Dolby C Type II',
          val: `${hardwareConfig.noiseReduction.encoderCount.value} encoders + ${hardwareConfig.noiseReduction.decoderCount.value} decoders independientes (sin bypass frontal)`,
          cert: DOLBY_C_CONFIG.measured250Curve.certainty,
          src: `${hardwareConfig.noiseReduction.type.source}; ${DOLBY_C_CONFIG.measured250Curve.source}`,
        }
      : isDolbyB
      ? {
          name: 'Reducción de ruido Dolby B',
          val: isFostexX15
            ? `${hardwareConfig.noiseReduction.encoderCount.value} encoders (A/B) + ${hardwareConfig.noiseReduction.decoderCount.value} decoders (P1–P4) Sanyo LA2730, conmutable`
            : hardwareConfig.noiseReduction.switchable
            ? `${hardwareConfig.noiseReduction.encoderCount.value} encoders + ${hardwareConfig.noiseReduction.decoderCount.value} decoders (P1–P4), conmutable`
            : `${hardwareConfig.noiseReduction.encoderCount.value} encoders (BUS L/R) + ${hardwareConfig.noiseReduction.decoderCount.value} decoders (P1–P4), fijo sin bypass (curva banco pendiente)`,
          cert: hardwareConfig.noiseReduction.measuredCurveCalibration.certainty,
          src: `${hardwareConfig.noiseReduction.type.source}; ${
            isFostexX15
              ? FOSTEX_X15_DOLBY_B_CONFIG.measured144Curve.source
              : DOLBY_B_CONFIG.measured144Curve.source
          }`,
        }
      : isTascam246
      ? { name: 'Curva DBX Type II CATSAM 246', val: 'Compresión 2:1 / 1:2 · 4 enc/dec · conmutación trasera 1-2 / 3-4 / Sync P4', cert: hardwareConfig.noiseReduction.measuredCurveCalibration.certainty, src: hardwareConfig.noiseReduction.measuredCurveCalibration.source }
      : { name: 'Curva DBX Type II CATSAM 244', val: 'Compresión 2:1 / 1:2 + detector RMS + filtros', cert: DBX_TYPE_II_CONFIG.compressionRatio.certainty, src: DBX_TYPE_II_CONFIG.measured244Curve.source },
    ...(isCutecMr402
      ? [
          {
            name: 'Compensación automática de agudos en Bounce',
            val: 'Activa solo en suma off-tape SEND → RECORD (high-shelf 5,2 kHz +3,0 dB, Q 0,68)',
            cert: 'APPROXIMATION',
            src: 'Existencia VERIFIED (E&MM jun. 1983, pp. 75–76); curva exacta APPROXIMATION sin esquema',
          },
          {
            name: 'Enclavamiento PLAY+REC / PAUSE / Memory Stop',
            val: 'REC individual parpadea sin grabar; PAUSE inoperante en REW/FF; Memory Stop en 000; Remote Punch-In en PLAY',
            cert: 'VERIFIED',
            src: 'E&MM junio 1983, pp. 74–76',
          },
        ]
      : []),
    ...(isFostex250
      ? [
          {
            name: 'Curvas magnéticas exactas de cinta (FOXTEC 250)',
            val: '40 Hz–14 kHz (+2/−3 dB @ 0 VU) · 20 Hz–18 kHz publicado',
            cert: 'PENDING',
            src: hardwareConfig.tapeStage?.hfSplitterHz.source ?? 'PENDING',
          },
        ]
      : []),
    {
      name: 'Formulación de cinta en bandeja',
      val: `${activeTape.displayName} · MOL +${activeTape.mol315HzOver0VuDb.value.toFixed(1)} dB · SOL ${activeTape.sol10kHzOver0VuDb.value.toFixed(1)} dB (deck fijo ${hardwareConfig.heads.tapeEqMicroseconds.value} μs)`,
      cert: activeTape.thdDriveCoeff.certainty,
      src: activeTape.statusNote,
    },
    {
      name: `Reverb / FX internos en chasis ${hardwareConfig.identity.shortName}`,
      val: 'Ausente en hardware original (rack universal en patchbay externo)',
      cert: 'NOT_APPLICABLE',
      src: 'Spec 5.1 / 23',
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="audit-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-3xl p-5 max-h-[90vh] overflow-y-auto"
      >
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b"
        >
          <h2 id="audit-title" className="text-base font-display font-bold">
            Estado del Cassette y Auditoría Técnica · {hardwareConfig.identity.shortName}
          </h2>
          <div className="flex items-center gap-1.5">
            <a
              href="/docs/CASE_v1.0_DOCUMENTO_MAESTRO.pdf"
              download="CASE_v1.0_DOCUMENTO_MAESTRO.pdf"
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer no-underline"
            >
              Doc. Maestro PDF
            </a>
            <a
              href="/docs/CASE_v1.0_DOCUMENTO_MAESTRO.txt"
              download="CASE_v1.0_DOCUMENTO_MAESTRO.txt"
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer no-underline"
            >
              Doc. Maestro TXT
            </a>
            <button
              type="button"
              onClick={onClose}
              className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>

        <div className="case-well mt-3 flex items-center gap-1 p-1 w-fit">
          <button
            type="button"
            onClick={() => setTab('cassette')}
            style={
              tab === 'cassette'
                ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                : { color: 'var(--case-well-muted)' }
            }
            className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer"
          >
            Física del Cassette y Defectos
          </button>
          <button
            type="button"
            onClick={() => setTab('params')}
            style={
              tab === 'params'
                ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                : { color: 'var(--case-well-muted)' }
            }
            className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer"
          >
            Incertidumbre Técnica (Spec 23)
          </button>
        </div>

        {tab === 'cassette' ? (
          <div className="mt-4 flex flex-col gap-4">
            {/* Magnetic & Mechanical Condition */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  COERCITIVIDAD
                </div>
                <div className="text-sm font-bold">
                  {(cassette.magneticState.coercivityRetention * 100).toFixed(1)}%
                </div>
              </div>
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  INTEGRIDAD BINDER
                </div>
                <div className="text-sm font-bold">
                  {(cassette.chemicalState.binderIntegrity * 100).toFixed(1)}%
                </div>
              </div>
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  COEF. FRICCIÓN
                </div>
                <div className="text-sm font-bold">
                  {cassette.mechanicalState.frictionCoefficient.toFixed(2)}×
                </div>
              </div>
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  GENERACIONES
                </div>
                <div className="text-sm font-bold">{cassette.generations.length}</div>
              </div>
            </div>

            {/* Storage Aging Simulator */}
            <div className="case-panel p-3">
              <div className="text-xs font-display font-bold mb-2">
                Simulación de Envejecimiento por Almacenamiento (Print-Through y Degradación Química)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Años guardada
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={years}
                    onChange={(e) => setYears(Number(e.target.value))}
                    className="case-input mt-1 w-full px-2 py-1 text-xs"
                  />
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Temp (°C)
                  <input
                    type="number"
                    min={5}
                    max={50}
                    value={tempC}
                    onChange={(e) => setTempC(Number(e.target.value))}
                    className="case-input mt-1 w-full px-2 py-1 text-xs"
                  />
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Humedad (%RH)
                  <input
                    type="number"
                    min={15}
                    max={95}
                    value={humidity}
                    onChange={(e) => setHumidity(Number(e.target.value))}
                    className="case-input mt-1 w-full px-2 py-1 text-xs"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const res = onSimulateStorageAging(years, tempC, humidity);
                    setStatusMsg(
                      `Almacenamiento simulado (+${years} años): ${res.printThroughEvents} transferencias de print-through aplicadas.`
                    );
                  }}
                  className="case-drawn-btn-accent px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  Simular Paso del Tiempo
                </button>
              </div>
            </div>

            {/* Physical Defect Injector & List */}
            <div className="case-panel p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-display font-bold">
                  Defectos Físicos Anclados a Posición ({cassette.defects.length})
                </span>
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono tabular-nums"
                >
                  Posición actual: {currentPositionMeters.toFixed(2)} m
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end mb-3">
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="sm:col-span-2 text-[11px] font-mono"
                >
                  Tipo de defecto
                  <select
                    value={defectType}
                    onChange={(e) => setDefectType(e.target.value as TapeDefectType)}
                    className="case-select mt-1 w-full px-2 py-1 text-xs"
                  >
                    {Object.entries(DEFECT_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
                <div
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono flex flex-col"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>Severidad</span>
                    <InlineNumericValue
                      value={defectSeverity}
                      min={0.1}
                      max={1}
                      ariaLabel="Severidad del defecto"
                      displayText={`${Math.round(defectSeverity * 100)}%`}
                      formatEditValue={(v) => String(Math.round(v * 100))}
                      parseEditValue={parsePercentToUnit}
                      style={{ color: 'var(--case-accent)' }}
                      className="font-bold text-[11px] px-0.5"
                      inputClassName="w-12 text-[11px]"
                      onCommit={(v) => setDefectSeverity(v)}
                    />
                  </div>
                  <input
                    type="range"
                    aria-label="Severidad del defecto"
                    min={0.1}
                    max={1}
                    step={0.1}
                    value={defectSeverity}
                    onChange={(e) => setDefectSeverity(Number(e.target.value))}
                    className="case-range mt-2 w-full"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onAddPhysicalDefect({
                      type: defectType,
                      severity: defectSeverity,
                      lengthMeters: defectLengthM,
                      affectedTracks: defectType === 'edge-damage' ? [1, 4] : [1, 2, 3, 4],
                    });
                    setDefectLengthM(0.08);
                    setStatusMsg(`Defecto "${DEFECT_LABELS[defectType]}" fijado en ${currentPositionMeters.toFixed(2)} m.`);
                  }}
                  className="case-drawn-btn px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  Fijar en posición
                </button>
              </div>

              {cassette.defects.length > 0 && (
                <div className="flex flex-col gap-1.5 max-h-36 overflow-y-auto">
                  {cassette.defects.map((d) => (
                    <div
                      key={d.id}
                      className="case-panel-soft flex items-center justify-between text-[11px] font-mono px-2.5 py-1.5"
                    >
                      <span>
                        {DEFECT_LABELS[d.type]} · {d.position.toFixed(2)}–{(d.position + d.length).toFixed(2)} m · Pistas [{d.affectedTracks.join(',')}]
                      </span>
                      <button
                        type="button"
                        onClick={() => onRemovePhysicalDefect(d.id)}
                        style={{ color: 'var(--case-danger)' }}
                        className="font-bold hover:underline cursor-pointer"
                      >
                        Quitar
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Cassette History */}
            <div className="case-panel p-3">
              <div className="text-xs font-display font-bold mb-2">
                Historial Físico del Cassette ({cassette.history.entries.length})
              </div>
              <div
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex flex-col gap-1 max-h-36 overflow-y-auto text-[11px] font-mono"
              >
                {cassette.history.entries.slice(-12).reverse().map((h) => (
                  <div
                    key={h.id}
                    style={{ borderColor: 'var(--case-border-muted)' }}
                    className="py-1 border-b border-dashed last:border-b-0"
                  >
                    <span style={{ color: 'var(--case-accent)' }} className="font-bold">
                      [{h.kind.toUpperCase()}]
                    </span>{' '}
                    {h.description}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  style={{
                    borderColor: 'var(--case-border)',
                    color: 'var(--case-ink-muted)',
                  }}
                  className="border-b-[1.5px] font-mono"
                >
                  <th className="py-2 pr-3">Parámetro</th>
                  <th className="py-2 pr-3">Valor en Motor</th>
                  <th className="py-2 pr-3">Estado (Spec 23)</th>
                  <th className="py-2">Referencia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--case-border-muted)]">
                {auditRows.map((r) => (
                  <tr key={r.name}>
                    <td className="py-2 pr-3 font-semibold">{r.name}</td>
                    <td className="py-2 pr-3 font-mono tabular-nums">{r.val}</td>
                    <td className="py-2 pr-3 font-mono font-bold">
                      <span
                        style={{
                          color:
                            r.cert === 'VERIFIED'
                              ? 'var(--case-ok)'
                              : r.cert === 'MEASURED'
                              ? 'var(--case-accent)'
                              : r.cert === 'APPROXIMATION' || r.cert === 'PENDING'
                              ? 'var(--case-danger)'
                              : 'var(--case-ink-muted)',
                        }}
                      >
                        {r.cert}
                      </span>
                    </td>
                    <td style={{ color: 'var(--case-ink-muted)' }} className="py-2">
                      {r.src}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {hardwareConfig.controls.hasDolbyCServiceBypassOnly && onToggleDolbyCServiceBypass && (
              <div className="case-panel mt-4 p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-display font-bold">
                    Opción Avanzada de Servicio · Bypass Global Dolby C Type II
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
                    El FOXTEC 250 original no posee interruptor frontal de bypass Dolby C; este ajuste existe solo para diagnóstico de servicio.
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="service-dolby-c-bypass-btn"
                  aria-pressed={dolbyCServiceBypass}
                  onClick={() => onToggleDolbyCServiceBypass(!dolbyCServiceBypass)}
                  style={
                    dolbyCServiceBypass
                      ? {
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : undefined
                  }
                  className={`${
                    dolbyCServiceBypass ? 'border rounded-[3px]' : 'case-drawn-btn'
                  } px-3 py-1.5 text-xs font-mono font-bold cursor-pointer`}
                >
                  {dolbyCServiceBypass ? 'DOLBY C BYPASS (SERVICIO)' : 'DOLBY C ACTIVO (FÁBRICA)'}
                </button>
              </div>
            )}
          </div>
        )}

        {statusMsg && (
          <p
            style={{ color: 'var(--case-ok)' }}
            className="case-panel mt-3 text-xs font-mono px-3 py-2 font-semibold"
          >
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
};
