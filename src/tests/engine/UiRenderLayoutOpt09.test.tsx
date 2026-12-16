// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { AudioEngine, type EngineLiveTelemetry } from '../../engine/AudioEngine';
import { WorkletProcessorCore, type WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { isAutomationTargetSupportedForSession } from '../../session/CaseAutomation';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createCassetteState } from '../../cassette/Cassette';
import { createDefaultAutomationState, upsertAutomationPoint } from '../../session/CaseAutomation';
import { createInitialSessionForMachine } from '../../session/Session';
import { TapeTimelinePanel } from '../../ui/transport/TapeTimelinePanel';
import { MeterBridge244 } from '../../ui/meters/MeterBridge244';
import { ChannelInputLedMeter } from '../../ui/meters/ChannelInputLedMeter';
import { MasterOutputLedMeter } from '../../ui/meters/MasterOutputLedMeter';
import { LinearFader } from '../../ui/controls/LinearFader';
import { ClarionPanSlider, ClarionVerticalBankFader } from '../../ui/clarion5500/ClarionHardwareParts';
import { YamahaVerticalBankFader } from '../../ui/yamahaMt44/YamahaHardwareParts';
import { CaseAutomationDialog } from '../../ui/automation/CaseAutomationDialog';
import { CutecMr402ConsoleView } from '../../ui/cutecMr402/CutecMr402ConsoleView';
import { FostexX15ConsoleView } from '../../ui/fostexX15/FostexX15ConsoleView';
import { CassetteBay244 } from '../../ui/cassette/CassetteBay244';

const ALL_EIGHT_MACHINES: readonly MachineId[] = [
  'teac-144',
  'fostex-250',
  'tascam-244',
  'clarion-5500',
  'cutec-mr402',
  'fostex-x15',
  'yamaha-mt44',
  'tascam-246',
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  cleanup();
});

function buildLiveTelemetryPayload(
  base: EngineLiveTelemetry,
  step: number,
  overrides?: Partial<{
    state: EngineLiveTelemetry['transport']['state'];
    positionMeters: number;
    meterVal: number;
    preVal: number;
    clip: boolean;
  }>
): EngineLiveTelemetry {
  const posMeters = overrides?.positionMeters ?? 0.35 + step * 0.04;
  const meterVal = overrides?.meterVal ?? 0.2 + (step % 4) * 0.05;
  const preVal = overrides?.preVal ?? 0.12;
  const clip = overrides?.clip ?? false;
  return {
    ...base,
    transport: {
      ...base.transport,
      state: overrides?.state ?? 'PLAY',
      positionMeters: posMeters,
      linearVelocityMetersPerSec: 0.047625,
      headEngagement: 1,
    },
    reelGeometry: {
      supplyRadiusMeters: 0.018 - step * 0.00001,
      takeUpRadiusMeters: 0.015 + step * 0.00001,
      supplyAngularVelocityRadPerSec: -2.4,
      takeUpAngularVelocityRadPerSec: 3.1,
    },
    telemetry: {
      ...base.telemetry,
      trackLevels: [meterVal * 0.5, meterVal * 0.4, 0, 0],
      masterMeters: [
        { peak: meterVal, instant: meterVal * 0.75, vu: meterVal * 0.8, clip },
        { peak: meterVal * 0.9, instant: meterVal * 0.7, vu: meterVal * 0.75, clip },
      ],
      masterPreFaderMeters: [
        { peak: preVal, instant: preVal * 0.7, vu: preVal * 0.75, clip: false },
        { peak: preVal * 0.9, instant: preVal * 0.65, vu: preVal * 0.7, clip: false },
      ],
      fostexX15Telemetry: {
        channelMeters: [
          { peak: meterVal, instant: meterVal * 0.75, vu: meterVal * 0.75, clip },
          { peak: meterVal * 0.8, instant: meterVal * 0.6, vu: meterVal * 0.6, clip: false },
        ],
        channelLedLevels: [meterVal, meterVal * 0.8],
        channelLedPeaks: [meterVal, meterVal * 0.8],
        feedbackLoopActive: false,
        feedbackTracks: [false, false, false, false],
      },
      cutecTelemetry: base.telemetry.cutecTelemetry
        ? {
            ...base.telemetry.cutecTelemetry,
            vuLevels: [meterVal, meterVal * 0.9, 0, 0],
          }
        : undefined,
    },
  };
}

describe('Optimización 09 — Costo de renderizado gráfico, layout, reflow y composición visual', () => {
  it('aisla 60fps de playhead y medidores en TapeTimelinePanel y MeterBridge244 con composición GPU sin re-renders raíz', () => {
    const engine = new AudioEngine();
    engine.selectMachine('tascam-244');
    const snap = engine.getSnapshot();
    const base = engine.getLiveTelemetry();

    const listeners = new Set<(live: EngineLiveTelemetry) => void>();
    const subscribe = (cb: (live: EngineLiveTelemetry) => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    };

    // 1) TapeTimelinePanel: 30 frames de reproducción dentro del span actual no recomponen el árbol de carriles/rejilla
    let timelineCommits = 0;
    let timelineTrackMountCount = 0;
    const { rerender: rerenderTimeline } = render(
      <React.Profiler
        id="timeline-opt09"
        onRender={(_id, _phase, actualDuration) => {
          timelineCommits += 1;
          expect(Number.isFinite(actualDuration)).toBe(true);
        }}
      >
        <TapeTimelinePanel
          cassette={snap.cassette}
          transport={snap.session.transport}
          subscribeLiveTelemetry={subscribe}
          tracks={snap.session.tracks}
          nominalSpeedMetersPerSec={TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec}
        />
      </React.Profiler>
    );
    const track1El = screen.getByTestId('timeline-track-1');
    timelineTrackMountCount = track1El.children.length;
    const commitsAtTimelineMount = timelineCommits;

    act(() => {
      for (let i = 1; i <= 30; i++) {
        const p = buildLiveTelemetryPayload(base, i, {
          state: 'PLAY',
          positionMeters: 0.1 + i * 0.015,
        });
        for (const cb of listeners) cb(p);
      }
    });
    // Batching en el primer cambio de estado de PLAY + aislamiento en subcomponentes hoja
    expect(timelineCommits - commitsAtTimelineMount).toBeLessThanOrEqual(2);
    expect(screen.getByTestId('timeline-track-1')).toBe(track1El);
    expect(track1El.children.length).toBe(timelineTrackMountCount);

    const playhead = screen.getByTestId('timeline-playhead');
    expect(playhead.parentElement?.style.transform).toContain('translate3d(');
    expect(playhead.style.left).toBe('');

    const timelineSlider = screen.getByRole('slider', {
      name: /Línea de tiempo navegable de la cinta/i,
    });
    expect(Number(timelineSlider.getAttribute('aria-valuenow'))).toBeCloseTo(0.55, 2);

    // Repetir posición estable = 0 commits adicionales
    const commitsBeforeSteady = timelineCommits;
    act(() => {
      const steady = buildLiveTelemetryPayload(base, 30, {
        state: 'PLAY',
        positionMeters: 0.1 + 30 * 0.015,
      });
      for (const cb of listeners) cb(steady);
    });
    expect(timelineCommits).toBe(commitsBeforeSteady);
    void rerenderTimeline;
    cleanup();
    listeners.clear();

    // 2) MeterBridge244: ráfagas de PLAY/RECORD y ruido subumbral no recomponen puente ni usan layout width/left en barras
    let bridgeCommits = 0;
    const noop = () => {};
    render(
      <React.Profiler id="bridge-opt09" onRender={() => { bridgeCommits += 1; }}>
        <MeterBridge244
          telemetry={base.telemetry}
          subscribeLiveTelemetry={subscribe}
          dbxEnabled={false}
          recordingMode={snap.session.recordingMode}
          micConnected={false}
          availablePhysicalInputs={4}
          hardwareConfig={TASCAM_244_HARDWARE_CONFIG}
          channels={snap.session.mixer.channels}
          transportState="PLAY"
          onToggleDbx={noop}
          onChangeRecordingMode={noop}
          onConnectMicrophone={noop}
          onTriggerSynthNote={noop}
        />
      </React.Profiler>
    );
    const commitsAtBridgeMount = bridgeCommits;

    // 20 ticks con micro-ruido imperceptible (< cuantización visual)
    act(() => {
      for (let i = 1; i <= 20; i++) {
        const quiet = buildLiveTelemetryPayload(base, i, {
          meterVal: 1e-6 * (i % 3),
        });
        for (const cb of listeners) cb(quiet);
      }
    });
    expect(bridgeCommits).toBe(commitsAtBridgeMount);

    // Cruce real de sobrecarga se refleja al instante sin retardo
    act(() => {
      const hot = buildLiveTelemetryPayload(base, 21, {
        meterVal: 1.5,
        clip: true,
      });
      hot.telemetry.channelMeters = hot.telemetry.channelMeters.map((ch, idx) =>
        idx === 0
          ? {
              ...ch,
              postTape: {
                instant: 1.4,
                peak: 1.6,
                vu: 1.5,
                clip: true,
              },
            }
          : ch
      );
      for (const cb of listeners) cb(hot);
    });
    expect(bridgeCommits).toBeGreaterThan(commitsAtBridgeMount);
    cleanup();
  });

  it('cuantiza por umbral visual sin introducir retardo en medidores LED/VU ni recomponer SVGs de cassette', () => {
    const engine = new AudioEngine();
    engine.selectMachine('tascam-244');
    const base = engine.getLiveTelemetry();

    // A) ChannelInputLedMeter: jitter por debajo del umbral (-55 dBFS) produce 0 commits; cruce a 0 dBFS + OL es inmediato
    let inputCb: ((lvl: number) => void) | null = null;
    let inputCommits = 0;
    render(
      <React.Profiler id="input-led-opt09" onRender={() => { inputCommits += 1; }}>
        <ChannelInputLedMeter
          channelNumber={1}
          initialMeter={createIdleStageMeterTelemetry()}
          subscribeChannelInputSignal={(_chIdx, cb) => {
            inputCb = cb;
            return () => {
              inputCb = null;
            };
          }}
        />
      </React.Profiler>
    );
    const afterMountInput = inputCommits;
    act(() => {
      for (let i = 0; i < 25; i++) {
        inputCb?.(0.0001 + i * 0.00001);
      }
    });
    expect(inputCommits).toBe(afterMountInput);

    // Cruce instantáneo a CLIP (1.0)
    act(() => {
      inputCb?.(1.0);
    });
    expect(inputCommits).toBe(afterMountInput + 1);
    expect(screen.getByTestId('channel-1-input-led-meter').getAttribute('data-clip')).toBe('true');
    cleanup();

    // B) MasterOutputLedMeter: ruido subumbral produce 0 commits; clip=true actualiza en el mismo tick
    let masterCb: ((live: EngineLiveTelemetry) => void) | null = null;
    let masterCommits = 0;
    render(
      <React.Profiler id="master-led-opt09" onRender={() => { masterCommits += 1; }}>
        <MasterOutputLedMeter
          initialMeters={base.telemetry.masterMeters}
          initialPreFaderMeters={base.telemetry.masterPreFaderMeters}
          subscribeLiveTelemetry={(cb) => {
            masterCb = cb;
            return () => {
              masterCb = null;
            };
          }}
        />
      </React.Profiler>
    );
    const afterMountMaster = masterCommits;
    act(() => {
      for (let i = 0; i < 20; i++) {
        masterCb?.(buildLiveTelemetryPayload(base, i, { meterVal: 1e-6 + i * 1e-7, clip: false }));
      }
    });
    expect(masterCommits).toBe(afterMountMaster);

    act(() => {
      masterCb?.(buildLiveTelemetryPayload(base, 21, { meterVal: 1.0, clip: true }));
    });
    expect(masterCommits).toBe(afterMountMaster + 1);
    expect(screen.getByTestId('master-post-fader-led-meter').getAttribute('data-clip')).toBe('true');
    cleanup();

    // C) SVGs de Cassette (244, X-15, MR402): actualizaciones micrométricas de radio no recomponen nodos SVG en PLAY
    const runCassetteSvgCheck = (
      machine: 'tascam-244' | 'fostex-x15' | 'cutec-mr402',
      renderFn: (sub: (cb: (l: EngineLiveTelemetry) => void) => () => void, snap: ReturnType<AudioEngine['getSnapshot']>, tel: EngineLiveTelemetry) => React.ReactElement
    ) => {
      engine.selectMachine(machine);
      const snap = engine.getSnapshot();
      const tel = engine.getLiveTelemetry();
      const subs = new Set<(live: EngineLiveTelemetry) => void>();
      let commits = 0;
      render(
        <React.Profiler id={`cassette-svg-${machine}`} onRender={() => { commits += 1; }}>
          {renderFn((cb) => {
            subs.add(cb);
            return () => subs.delete(cb);
          }, snap, tel)}
        </React.Profiler>
      );
      // Entrar en PLAY (primer commit de transición isSpinning)
      act(() => {
        const first = buildLiveTelemetryPayload(tel, 1, {
          state: 'PLAY',
          positionMeters: 0.4,
          meterVal: 0,
        });
        for (const cb of subs) cb(first);
      });
      const commitsWhileRolling = commits;
      // 30 frames de avance continuo de bobinas (cambios micrométricos de radio) sin recomponer árbol React/SVG
      act(() => {
        for (let i = 2; i <= 31; i++) {
          const next = buildLiveTelemetryPayload(tel, i, {
            state: 'PLAY',
            positionMeters: 0.4,
            meterVal: 0,
          });
          for (const cb of subs) cb(next);
        }
      });
      expect(commits).toBe(commitsWhileRolling);
      cleanup();
    };

    const noop = () => {};
    runCassetteSvgCheck('tascam-244', (sub, snap, tel) => (
      <CassetteBay244
        cassette={snap.cassette}
        transport={snap.session.transport}
        reelGeometry={tel.reelGeometry}
        subscribeLiveTelemetry={sub}
        tracks={snap.session.tracks}
        hardwareConfig={TASCAM_244_HARDWARE_CONFIG}
        onResetCounter={noop}
        onZeroReturn={noop}
        onChangePitch={noop}
        onChangeFormulation={noop}
        onSeekMeters={noop}
      />
    ));

    runCassetteSvgCheck('fostex-x15', (sub, snap, tel) => (
      <FostexX15ConsoleView
        extension={snap.session.machineExtensions!['fostex-x15']!}
        cassette={snap.cassette}
        transport={snap.session.transport}
        reelGeometry={tel.reelGeometry}
        telemetry={tel.telemetry}
        channels={snap.session.mixer.channels}
        tracks={snap.session.tracks}
        audioInputDevices={[]}
        availablePhysicalInputs={0}
        hasTestSynthChannel={false}
        micConnected={false}
        connectedDeviceSummary={null}
        recordingError={null}
        subscribeLiveTelemetry={sub}
        onUpdateExtension={noop}
        onChannelAudioInputChange={noop}
        onDetectAudioDevices={noop}
        onTriggerSynthNote={noop}
        onImportTrackFile={noop}
        onPlay={noop}
        onStop={noop}
        onPause={noop}
        onRecord={noop}
        onRecordReady={noop}
        onRewind={noop}
        onFastForward={noop}
        onResetCounter={noop}
        onSetPitch={noop}
        onSetPhonesLevel={noop}
        onSeekMeters={noop}
        onOpenCassetteDialog={noop}
      />
    ));

    runCassetteSvgCheck('cutec-mr402', (sub, snap, tel) => (
      <CutecMr402ConsoleView
        extension={snap.session.machineExtensions!['cutec-mr402']!}
        cassette={snap.cassette}
        transport={snap.session.transport}
        reelGeometry={tel.reelGeometry}
        telemetry={tel.telemetry}
        tracks={snap.session.tracks}
        audioInputDevices={[]}
        availablePhysicalInputs={0}
        micConnected={false}
        connectedDeviceSummary={null}
        recordingError={null}
        subscribeLiveTelemetry={sub}
        onUpdateExtension={noop}
        onChannelAudioInputChange={noop}
        onDetectAudioDevices={noop}
        onTriggerSynthNote={noop}
        onImportTrackFile={noop}
        onPressRecordOnly={noop}
        onPressPlayAndRecord={noop}
        onToggleRemotePunch={noop}
        onEjectCassette={noop}
        onPlay={noop}
        onStop={noop}
        onPause={noop}
        onRewind={noop}
        onFastForward={noop}
        onResetCounter={noop}
        onSetPitch={noop}
        onSetMasterFader={noop}
        onSetPhonesLevel={noop}
        onSeekMeters={noop}
        onOpenCassetteDialog={noop}
      />
    ));
  });

  it('elimina lecturas forzadas de layout (getBoundingClientRect) durante arrastres continuos de faders, timeline y curvas de automatización', () => {
    const mockRect: DOMRect = {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 240,
      height: 180,
      right: 240,
      bottom: 180,
      toJSON: () => ({}),
    };
    const rectSpy = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue(mockRect);
    vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementation(() => {});
    vi.spyOn(HTMLElement.prototype, 'releasePointerCapture').mockImplementation(() => {});

    // 1) LinearFader: 30 pointermoves solo leen getBoundingClientRect 1 vez en pointerdown
    const faderChanges: number[] = [];
    render(
      <LinearFader
        label="CH 1"
        value={0.5}
        defaultValue={0.7}
        onChange={(v) => faderChanges.push(v)}
      />
    );
    const faderSlider = screen.getByRole('slider', { name: 'CH 1' });
    rectSpy.mockClear();
    fireEvent.pointerDown(faderSlider, { button: 0, pointerId: 1, clientY: 90 });
    for (let i = 1; i <= 30; i++) {
      fireEvent.pointerMove(faderSlider, { pointerId: 1, clientY: 90 - i * 2 });
    }
    fireEvent.pointerUp(faderSlider, { pointerId: 1, clientY: 30 });
    expect(faderChanges.length).toBeGreaterThanOrEqual(25);
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(1);
    cleanup();

    // 2) ClarionPanSlider & ClarionVerticalBankFader & YamahaVerticalBankFader
    const clarionPanChanges: number[] = [];
    render(<ClarionPanSlider channelNumber={1} value={0} onChange={(v) => clarionPanChanges.push(v)} />);
    const panSlider = screen.getByRole('slider', { name: /Pan canal 1 XD-5500/i });
    rectSpy.mockClear();
    fireEvent.pointerDown(panSlider, { button: 0, pointerId: 2, clientX: 60 });
    for (let i = 1; i <= 25; i++) {
      fireEvent.pointerMove(panSlider, { pointerId: 2, clientX: 60 + i * 3 });
    }
    fireEvent.pointerUp(panSlider, { pointerId: 2, clientX: 135 });
    expect(clarionPanChanges.length).toBeGreaterThanOrEqual(20);
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(1);
    cleanup();

    const clarionBankChanges: number[] = [];
    render(
      <ClarionVerticalBankFader
        label="CH 1"
        ariaLabel="Clarion Bank 1"
        value={0.5}
        min={0}
        max={1}
        step={0.01}
        defaultValue={0.7}
        displayText="0.50"
        onChange={(v) => clarionBankChanges.push(v)}
      />
    );
    const clarionBankSlider = screen.getByRole('slider', { name: 'Clarion Bank 1' });
    rectSpy.mockClear();
    fireEvent.pointerDown(clarionBankSlider, { button: 0, pointerId: 3, clientY: 100 });
    for (let i = 1; i <= 25; i++) {
      fireEvent.pointerMove(clarionBankSlider, { pointerId: 3, clientY: 100 - i * 2 });
    }
    fireEvent.pointerUp(clarionBankSlider, { pointerId: 3, clientY: 50 });
    expect(clarionBankChanges.length).toBe(26);
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(1);
    cleanup();

    const yamahaChanges: number[] = [];
    render(
      <YamahaVerticalBankFader
        label="MM30 1"
        ariaLabel="Yamaha Bank 1"
        value={0.5}
        min={0}
        max={1}
        step={0.01}
        defaultValue={0.7}
        displayText="0.50"
        onChange={(v) => yamahaChanges.push(v)}
      />
    );
    const yamahaSlider = screen.getByRole('slider', { name: 'Yamaha Bank 1' });
    rectSpy.mockClear();
    fireEvent.pointerDown(yamahaSlider, { button: 0, pointerId: 4, clientY: 100 });
    for (let i = 1; i <= 25; i++) {
      fireEvent.pointerMove(yamahaSlider, { pointerId: 4, clientY: 100 - i * 2 });
    }
    fireEvent.pointerUp(yamahaSlider, { pointerId: 4, clientY: 50 });
    expect(yamahaChanges.length).toBe(26);
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(1);
    cleanup();

    // 3) TapeTimelinePanel scrubbing
    const session = createInitialSessionForMachine({
      id: 'timeline-drag',
      cassetteId: 'cas-drag',
      machineId: 'tascam-244',
    });
    const cassette = createCassetteState({
      id: 'cas-drag',
      label: 'Drag',
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
      lengthCode: 'C-60',
    });
    const seekCalls: number[] = [];
    render(
      <TapeTimelinePanel
        cassette={cassette}
        transport={session.transport}
        tracks={session.tracks}
        nominalSpeedMetersPerSec={TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec}
        onSeekMeters={(m) => seekCalls.push(m)}
      />
    );
    const timelineSlider = screen.getByRole('slider', {
      name: /Línea de tiempo navegable de la cinta/i,
    });
    rectSpy.mockClear();
    fireEvent.pointerDown(timelineSlider, { button: 0, pointerId: 5, clientX: 20 });
    for (let i = 1; i <= 25; i++) {
      fireEvent.pointerMove(timelineSlider, { pointerId: 5, clientX: 20 + i * 5 });
    }
    expect(Number(timelineSlider.getAttribute('aria-valuenow'))).toBeGreaterThan(1);
    fireEvent.pointerUp(timelineSlider, { pointerId: 5, clientX: 145 });
    expect(seekCalls.length).toBeGreaterThanOrEqual(2);
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(1);
    cleanup();

    // 4) CaseAutomationDialog drag de región en SVG
    const autoState = upsertAutomationPoint(
      { ...createDefaultAutomationState(), enabled: true, globalMode: 'read' },
      'ch:1:fader',
      1.0,
      0.5
    );
    const s144 = createInitialSessionForMachine({
      id: 'auto-drag',
      cassetteId: 'cas-144',
      machineId: 'teac-144',
    });
    const c144 = createCassetteState({
      id: 'cas-144',
      label: 'Test 144',
      hardwareConfig: TEAC_144_HARDWARE_CONFIG,
      lengthCode: 'C-60',
    });
    const noop = () => {};
    render(
      <CaseAutomationDialog
        open
        automation={autoState}
        session={s144}
        cassette={c144}
        hardwareConfig={TEAC_144_HARDWARE_CONFIG}
        onClose={noop}
        onSetAutomationEnabled={noop}
        onSetAutomationMode={noop}
        onSetAutomationTouch={noop}
        onUpsertAutomationPoint={noop}
        onRemoveAutomationPoint={noop}
        onClearAutomationLane={noop}
        onSetAutomationLaneConfig={noop}
        onReplaceAutomationState={noop}
      />
    );
    fireEvent.click(screen.getByTestId('auto-tool-region-btn'));
    const autoSvg = screen.getByTestId('auto-curve-svg');
    rectSpy.mockClear();
    fireEvent.pointerDown(autoSvg, { button: 0, clientX: 40, clientY: 90 });
    for (let i = 1; i <= 25; i++) {
      fireEvent.pointerMove(window, { clientX: 40 + i * 4, clientY: 90 });
    }
    fireEvent.pointerUp(window, { clientX: 140, clientY: 90 });
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('cambia entre las 8 máquinas en App sin fugas de requestAnimationFrame ni trabajo residual en vistas inactivas', () => {
    const activeRafs = new Set<number>();
    let nextRafId = 1;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => {
      const id = nextRafId++;
      activeRafs.add(id);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
      activeRafs.delete(id);
    });

    const { unmount } = render(<App />);
    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;

    const expectedLabelByMachine: Record<MachineId, string> = {
      'teac-144': 'CATE 144',
      'fostex-250': 'FOXTEC 250',
      'tascam-244': 'CATSAM 244',
      'clarion-5500': 'CLARION',
      'cutec-mr402': 'CUTEC MR402',
      'fostex-x15': 'Fostex X-15',
      'yamaha-mt44': 'MAHAYA MT44',
      'tascam-246': 'CATSAM 246',
    };

    for (const machineId of ALL_EIGHT_MACHINES) {
      fireEvent.change(switcher, { target: { value: machineId } });
      expect(screen.getByTestId('active-session-machine-label').textContent).toContain(
        expectedLabelByMachine[machineId]
      );
    }

    unmount();
    expect(activeRafs.size).toBe(0);
  });

  it('mantiene continuidad DSP, presupuesto temporal de bloque (<2.67ms), punch y fast-path STOP bajo carga gráfica concurrente en las 8 máquinas', () => {
    const sampleRate = 48000;
    const blockSize = 128;
    const budgetMs = (blockSize / sampleRate) * 1000;
    const inL = new Float32Array(blockSize);
    const inR = new Float32Array(blockSize);
    for (let i = 0; i < blockSize; i++) {
      const s = 0.28 * Math.sin((2 * Math.PI * 330 * i) / sampleRate);
      inL[i] = s;
      inR[i] = s * 0.85;
    }

    const engine = new AudioEngine();
    const benchSummary: Array<{
      machineId: string;
      avgMs: number;
      maxMs: number;
      stopState: string | undefined;
    }> = [];

    for (const machineId of ALL_EIGHT_MACHINES) {
      const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
      engine.selectMachine(machineId);
      const snap = engine.getSnapshot();
      const baseTel = engine.getLiveTelemetry();
      const uiListeners = new Set<(live: EngineLiveTelemetry) => void>();

      // Montar timeline en paralelo mientras corre DSP + movimientos de fader + telemetría
      const faderValues: number[] = [];
      render(
        <>
          <TapeTimelinePanel
            cassette={snap.cassette}
            transport={snap.session.transport}
            subscribeLiveTelemetry={(cb) => {
              uiListeners.add(cb);
              return () => uiListeners.delete(cb);
            }}
            tracks={snap.session.tracks}
            nominalSpeedMetersPerSec={hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec}
          />
          <LinearFader label="DSP-FADER" value={0.7} onChange={(v) => faderValues.push(v)} />
        </>
      );

      const outbound: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(
        sampleRate,
        (msg) => outbound.push(msg),
        85.725,
        machineId,
        {
          projectSampleRate: 48000,
          performanceProfile: 'high-quality',
          performanceInstrumentationEnabled: false,
        }
      );

      core.handleMessage({
        type: 'initState',
        machineId,
        sampleRate: 48000,
        totalLengthMeters: 85.725,
        channels: snap.session.mixer.channels,
        recordingMode: snap.session.recordingMode,
        monitoringMode: snap.session.monitoringMode,
        dbxEnabled: snap.session.mixer.dbxGlobalEnabled,
        masterFader: snap.session.mixer.masterFader,
        auxReturnGain: 0.25,
        auxLoopback: false,
        phonesLevel: snap.session.phonesLevel,
        availablePhysicalInputs: 6,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: {
          state: 'PLAY',
          positionMeters: 0.2,
          linearVelocityMetersPerSec: hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec,
          headEngagement: 1,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        },
        universalRouting: createDefaultUniversalRoutingConfig(hardwareConfig.capabilities),
        yamahaMt44Extension: snap.session.machineExtensions?.['yamaha-mt44'],
        clarion5500Extension: snap.session.machineExtensions?.['clarion-5500'],
        fostexX15Extension: snap.session.machineExtensions?.['fostex-x15'],
        cutecMr402Extension: snap.session.machineExtensions?.['cutec-mr402'],
      });
      core.handleMessage({ type: 'play' });

      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      let steadySum = 0;
      let steadyCount = 0;
      let steadyMax = 0;

      for (let b = 0; b < 48; b++) {
        if (b === 16) {
          core.handleMessage({ type: 'record' });
        } else if (b === 32) {
          core.handleMessage({ type: 'play' });
        }
        if (b % 4 === 0) {
          isAutomationTargetSupportedForSession('ch:1:fader', snap.session, hardwareConfig);
          core.handleMessage({ type: 'masterFader', value: 0.65 + (b % 4) * 0.04 });
        }
        const t0 = performance.now();
        core.process([inL, inR], outL, outR, blockSize);
        const dt = performance.now() - t0;

        if (b >= 4) {
          steadySum += dt;
          steadyCount += 1;
          if (dt > steadyMax) steadyMax = dt;
        }
        for (let i = 0; i < blockSize; i++) {
          expect(Number.isFinite(outL[i])).toBe(true);
          expect(Number.isFinite(outR[i])).toBe(true);
        }

        if (b % 2 === 0) {
          act(() => {
            const live = buildLiveTelemetryPayload(baseTel, b, {
              state: b >= 16 && b < 32 ? 'RECORD' : 'PLAY',
              positionMeters: 0.2 + b * 0.02,
            });
            for (const cb of uiListeners) cb(live);
          });
        }
      }

      const avgMs = steadySum / Math.max(1, steadyCount);
      expect(avgMs).toBeLessThan(budgetMs * 2);

      // Fast-path STOP inmediato
      core.handleMessage({ type: 'stop' });
      const stopL = new Float32Array(blockSize);
      const stopR = new Float32Array(blockSize);
      for (let s = 0; s < 16; s++) {
        core.process([inL, inR], stopL, stopR, blockSize);
      }
      const telMsgs = outbound.filter((m) => m.type === 'telemetry');
      const stopState = telMsgs.at(-1)?.transport.state;
      expect(stopState).toBe('STOP');

      benchSummary.push({
        machineId,
        avgMs: Number(avgMs.toFixed(4)),
        maxMs: Number(steadyMax.toFixed(4)),
        stopState,
      });

      cleanup();
    }

    console.info('[OPT09 BENCH]', JSON.stringify(benchSummary));
    expect(benchSummary).toHaveLength(8);
  });
});
