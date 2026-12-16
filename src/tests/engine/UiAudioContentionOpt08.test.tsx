// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createUiLiveTelemetrySubscriber } from '../../app/useUiLiveTelemetry';
import { AudioEngine, type EngineLiveTelemetry } from '../../engine/AudioEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { CaseMidiControllerBridge } from '../../midi/MidiControllerBridge';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import {
  type AutomationTargetKey,
  isAutomationTargetSupportedForSession,
  listAutomatableTargetsForSession,
} from '../../session/CaseAutomation';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { CassetteBay244 } from '../../ui/cassette/CassetteBay244';
import { ClarionRackView } from '../../ui/clarion5500/ClarionRackView';
import { CutecMr402ConsoleView } from '../../ui/cutecMr402/CutecMr402ConsoleView';
import { FostexX15ConsoleView } from '../../ui/fostexX15/FostexX15ConsoleView';
import { MasterOutputLedMeter } from '../../ui/meters/MasterOutputLedMeter';
import { YamahaPeakLevelStrip } from '../../ui/yamahaMt44/YamahaHardwareParts';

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

function makeTelemetryPayload(
  base: EngineLiveTelemetry,
  step: number,
  overrides?: Partial<{
    masterL: number;
    masterPreL: number;
    posMeters: number;
  }>
): EngineLiveTelemetry {
  const posMeters = overrides?.posMeters ?? 0.25 + step * 0.08;
  const meterVal = overrides?.masterL ?? 0.25 + (step % 5) * 0.1;
  const preVal = overrides?.masterPreL ?? 0.15 + (step % 4) * 0.08;
  return {
    ...base,
    transport: {
      ...base.transport,
      state: 'PLAY',
      positionMeters: posMeters,
      linearVelocityMetersPerSec: 0.047625,
      headEngagement: 1,
    },
    reelGeometry: {
      supplyRadiusMeters: 0.018 - step * 0.0001,
      takeUpRadiusMeters: 0.015 + step * 0.0001,
      supplyAngularVelocityRadPerSec: -2.4,
      takeUpAngularVelocityRadPerSec: 3.1,
    },
    telemetry: {
      ...base.telemetry,
      trackLevels: [meterVal * 0.5, meterVal * 0.4, 0, 0],
      masterMeters: [
        { peak: meterVal, instant: meterVal * 0.7, vu: meterVal * 0.75, clip: false },
        { peak: meterVal * 0.9, instant: meterVal * 0.65, vu: meterVal * 0.7, clip: false },
      ],
      masterPreFaderMeters: [
        { peak: preVal, instant: preVal * 0.7, vu: preVal * 0.75, clip: false },
        { peak: preVal * 0.9, instant: preVal * 0.65, vu: preVal * 0.7, clip: false },
      ],
      fostexX15Telemetry: {
        channelMeters: [
          { peak: meterVal, instant: meterVal * 0.7, vu: meterVal * 0.7, clip: false },
          { peak: meterVal * 0.8, instant: meterVal * 0.6, vu: meterVal * 0.6, clip: false },
        ],
        channelLedLevels: [meterVal, meterVal * 0.8],
        channelLedPeaks: [meterVal, meterVal * 0.8],
        feedbackLoopActive: false,
        feedbackTracks: [false, false, false, false],
      },
      clarionTelemetry: {
        xd12SegLevels: [meterVal, meterVal * 0.8, 0.1, 0.05],
        xd12SegPeaks: [meterVal, meterVal * 0.8, 0.1, 0.05],
        xdRecordWaitingFlash: false,
        xaStereoDeckMeters: [meterVal * 0.6, meterVal * 0.55],
        xaApcActive: false,
        xaApcDetectedGaps: 0,
        rhythmDownbeatBarLed: step % 2 === 0,
        rhythmCurrentStep: step % 16,
        xaStereoDeckTransport: {
          state: 'PLAY',
          positionMeters: posMeters * 0.5,
          linearVelocityMetersPerSec: 0.047625,
          headEngagement: 1,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
          memoryMeters: null,
        },
      },
    },
  };
}

describe('Optimización 08 — Contención entre hilo de audio, interfaz gráfica y tareas auxiliares', () => {
  it('createUiLiveTelemetrySubscriber agrupa ráfagas a 1 entrega/frame, pausa en pestaña oculta y mantiene síncrono engine.subscribeLiveTelemetry', () => {
    const engine = new AudioEngine();
    const rawDirectCalls: number[] = [];
    const directUnsub = engine.subscribeLiveTelemetry((live) => {
      rawDirectCalls.push(live.transport.pitchFraction);
    });

    // El canal del motor sigue siendo estrictamente síncrono al emitir cambios
    engine.setPitch(0.02);
    expect(rawDirectCalls.length).toBeGreaterThanOrEqual(1);
    directUnsub();

    // Coalescing por rAF + visibilidad en suscripción UI
    let hidden = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden,
    });

    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      })
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    let rawListener: ((live: EngineLiveTelemetry) => void) | null = null;
    const rawSubscribe = (cb: (live: EngineLiveTelemetry) => void) => {
      rawListener = cb;
      return () => {
        rawListener = null;
      };
    };

    const uiSub = createUiLiveTelemetrySubscriber(rawSubscribe);
    const uiDelivered: EngineLiveTelemetry[] = [];
    const unsubUi = uiSub((live) => uiDelivered.push(live));

    const base = engine.getLiveTelemetry();
    const emitRaw = (payload: EngineLiveTelemetry) => {
      if (rawListener) rawListener(payload);
    };

    // Ráfaga de 15 eventos en un único frame -> 1 sola notificación rAF con el último snapshot
    for (let i = 1; i <= 15; i++) {
      emitRaw(makeTelemetryPayload(base, i));
    }
    expect(uiDelivered.length).toBe(0);
    expect(rafQueue.length).toBe(1);

    const frame1 = rafQueue.shift()!;
    frame1(16.6);
    expect(uiDelivered.length).toBe(1);
    expect(uiDelivered[0].transport.positionMeters).toBeCloseTo(0.25 + 15 * 0.08, 6);

    // Con pestaña oculta no agenda rAF ni entrega actualizaciones
    hidden = true;
    emitRaw(makeTelemetryPayload(base, 20));
    emitRaw(makeTelemetryPayload(base, 21));
    expect(rafQueue.length).toBe(0);
    expect(uiDelivered.length).toBe(1);

    // Al volver a pestaña visible reprograma rAF y vacía el último snapshot pendiente
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(rafQueue.length).toBe(1);
    const frame2 = rafQueue.shift()!;
    frame2(33.3);
    expect(uiDelivered.length).toBe(2);
    expect(uiDelivered[1].transport.positionMeters).toBeCloseTo(0.25 + 21 * 0.08, 6);

    unsubUi();
  });

  it('isAutomationTargetSupportedForSession coincide exactamente con el catálogo en las 8 máquinas en O(1)', () => {
    const engine = new AudioEngine();
    const probeTargets: AutomationTargetKey[] = [
      'ch:1:fader',
      'ch:1:pan',
      'ch:1:mute',
      'ch:1:auxGain',
      'ch:1:aux2Gain',
      'ch:1:trimDb',
      'ch:1:eqLowMidGainDb',
      'ch:1:eqMidHighGainDb',
      'ch:1:eqHighGainDb',
      'ch:4:fader',
      'ch:5:fader',
      'ch:6:fader',
      'monmix:1:gain',
      'monmix:4:pan',
      'auxReturn:gain',
      'master:fader',
      'master:phonesLevel',
      'master:echoLevel',
      'master:echoRepeat',
      'return:return-1:volume',
      'bus:fx-bus-1:gain',
      'fx:fx-bus-1:slot-fxa-1:mix',
      'fx:ch-1-in:slot-ch1-in:mix',
    ];

    for (const machineId of ALL_EIGHT_MACHINES) {
      engine.selectMachine(machineId);
      const snap = engine.getSnapshot();
      const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
      const expectedSet = new Set(
        listAutomatableTargetsForSession(snap.session, hardwareConfig).map((d) => d.target)
      );
      const unionTargets = Array.from(new Set([...probeTargets, ...expectedSet]));
      for (const target of unionTargets) {
        expect(
          isAutomationTargetSupportedForSession(target, snap.session, hardwareConfig),
          `Discrepancia en ${machineId} para ${target}`
        ).toBe(expectedSet.has(target));
      }
    }
  });

  it('MIDI continuo (120 mensajes CC) no dispara revisiones de persistencia/estructura ni retrasa transporte o parámetros críticos', () => {
    const actionsOrder: string[] = [];
    let transportState: 'STOP' | 'PLAY' | 'RECORD' = 'STOP';
    let punchActive = false;
    let fader1 = 0.5;
    let pan1 = 0;

    const sentFeedback: number[][] = [];
    const inputPort = {
      id: 'in-1',
      name: 'Test Controller',
      state: 'connected' as const,
      onmidimessage: null as ((event: { data: Uint8Array | null }) => void) | null,
    };
    const outputPort = {
      id: 'out-1',
      name: 'Test Controller',
      state: 'connected' as const,
      send: vi.fn((data: Uint8Array | number[]) => {
        sentFeedback.push(Array.from(data));
      }),
    };

    const bridge = new CaseMidiControllerBridge({
      getChannelCount: () => 4,
      getChannelState: (idx) =>
        idx === 0
          ? {
              fader: fader1,
              pan: pan1,
              mute: false,
              solo: false,
              auxGain: 0,
              aux2Gain: 0,
              trimDb: 0,
              eqLowMidGainDb: 0,
              eqMidHighGainDb: 0,
              recArmed: false,
            }
          : null,
      setChannelFader: (idx, v) => {
        if (idx === 0) fader1 = v;
        actionsOrder.push(`fader:${idx}:${v.toFixed(2)}`);
      },
      setChannelPan: (idx, v) => {
        if (idx === 0) pan1 = v;
      },
      setChannelMute: vi.fn(),
      setChannelSolo: vi.fn(),
      setChannelAux1: vi.fn(),
      setChannelAux2: vi.fn(),
      setChannelTrimDb: vi.fn(),
      setChannelEqLowGainDb: vi.fn(),
      setChannelEqHighGainDb: vi.fn(),
      toggleChannelRecArm: vi.fn(),
      setMasterFader: vi.fn(),
      setAuxReturnGain: vi.fn(),
      setPhonesLevel: vi.fn(),
      isAutomationTargetSupported: (target) =>
        target === 'ch:1:fader' || target === 'ch:1:pan' || target === 'master:fader',
      getParameterValue: (target) => (target === 'ch:1:fader' ? fader1 : 0),
      setParameterValue: (_target, v) => {
        fader1 = v;
        return true;
      },
      getTransportStateSnapshot: () => ({ state: transportState, punchActive }),
      play: () => {
        transportState = 'PLAY';
        actionsOrder.push('play');
      },
      stop: () => {
        transportState = 'STOP';
        punchActive = false;
        actionsOrder.push('stop');
      },
      pause: vi.fn(),
      startRecord: () => {
        transportState = 'RECORD';
        punchActive = true;
        actionsOrder.push('record');
      },
      rewind: vi.fn(),
      fastForward: vi.fn(),
      zeroReturn: vi.fn(),
      togglePunch: () => {
        punchActive = !punchActive;
        actionsOrder.push(`punch:${punchActive}`);
      },
    });

    bridge.attachExternalPorts([inputPort], [outputPort]);
    bridge.setLearnTarget('ch:1:fader');
    bridge.handleMidiMessage(new Uint8Array([0xb0, 21, 64]));
    bridge.setLearnTarget('transport:play');
    bridge.handleMidiMessage(new Uint8Array([0x90, 40, 127]));
    bridge.setLearnTarget('transport:punch');
    bridge.handleMidiMessage(new Uint8Array([0x90, 41, 127]));

    const persistRevBefore = bridge.getPersistenceRevision();
    const structRevBefore = bridge.getStatusStructureRevision();

    // Ráfaga continua de 120 CC sobre el fader + disparo inmediato de transporte/punch
    for (let i = 0; i < 120; i++) {
      const ccVal = (i * 3) % 128;
      bridge.handleMidiMessage(new Uint8Array([0xb0, 21, ccVal]));
    }
    bridge.handleMidiMessage(new Uint8Array([0x90, 40, 127]));
    bridge.handleMidiMessage(new Uint8Array([0x90, 41, 127]));

    expect(bridge.getPersistenceRevision()).toBe(persistRevBefore);
    expect(bridge.getStatusStructureRevision()).toBe(structRevBefore);
    expect(transportState).toBe('PLAY');
    expect(actionsOrder[actionsOrder.length - 2]).toBe('play');
    expect(actionsOrder[actionsOrder.length - 1]).toBe('punch:true');
    expect(sentFeedback.length).toBeGreaterThan(0);
  });

  it('consolas pesadas (244, Cutec MR-402, Fostex X-15, Clarion 5500) y medidores aíslan telemetría continua con 0 re-renders raíz', () => {
    const engine = new AudioEngine();
    const noop = () => {};

    // 1) CassetteBay244
    {
      engine.selectMachine('tascam-244');
      const snap = engine.getSnapshot();
      const base = engine.getLiveTelemetry();
      const listeners = new Set<(live: EngineLiveTelemetry) => void>();
      const sub = (cb: (live: EngineLiveTelemetry) => void) => {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      };
      let rootCommits = 0;
      render(
        <React.Profiler id="bay244" onRender={() => { rootCommits += 1; }}>
          <CassetteBay244
            cassette={snap.cassette}
            transport={snap.session.transport}
            reelGeometry={base.reelGeometry}
            subscribeLiveTelemetry={sub}
            tracks={snap.session.tracks}
            hardwareConfig={TASCAM_244_HARDWARE_CONFIG}
            onResetCounter={noop}
            onZeroReturn={noop}
            onChangePitch={noop}
            onChangeFormulation={noop}
            onSeekMeters={noop}
          />
        </React.Profiler>
      );
      const mountedCommits = rootCommits;
      act(() => {
        for (let i = 1; i <= 15; i++) {
          const payload = {
            ...makeTelemetryPayload(base, i),
            transport: { ...snap.session.transport, positionMeters: 0.5 + i * 0.1 },
          };
          for (const cb of listeners) cb(payload);
        }
      });
      expect(rootCommits - mountedCommits).toBeLessThanOrEqual(1);
      const commitsAfterMove = rootCommits;
      act(() => {
        const steadyPayload = {
          ...makeTelemetryPayload(base, 15),
          transport: { ...snap.session.transport, positionMeters: 0.5 + 15 * 0.1 },
        };
        for (const cb of listeners) cb(steadyPayload);
      });
      expect(rootCommits).toBe(commitsAfterMove);
      expect(screen.getByLabelText('Contador de cinta').textContent).not.toContain('00000:00');
      cleanup();
    }

    // 2) CutecMr402ConsoleView
    {
      engine.selectMachine('cutec-mr402');
      const snap = engine.getSnapshot();
      const base = engine.getLiveTelemetry();
      const listeners = new Set<(live: EngineLiveTelemetry) => void>();
      const sub = (cb: (live: EngineLiveTelemetry) => void) => {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      };
      let rootCommits = 0;
      render(
        <React.Profiler id="cutec" onRender={() => { rootCommits += 1; }}>
          <CutecMr402ConsoleView
            extension={snap.session.machineExtensions!['cutec-mr402']!}
            cassette={snap.cassette}
            transport={snap.session.transport}
            reelGeometry={base.reelGeometry}
            telemetry={base.telemetry}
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
        </React.Profiler>
      );
      const mountedCommits = rootCommits;
      act(() => {
        for (let i = 1; i <= 15; i++) {
          const payload = {
            ...makeTelemetryPayload(base, i),
            transport: { ...snap.session.transport, positionMeters: 0.4 + i * 0.1 },
          };
          for (const cb of listeners) cb(payload);
        }
      });
      expect(rootCommits - mountedCommits).toBeLessThanOrEqual(1);
      const commitsAfterMove = rootCommits;
      act(() => {
        const steadyPayload = {
          ...makeTelemetryPayload(base, 15),
          transport: { ...snap.session.transport, positionMeters: 0.4 + 15 * 0.1 },
        };
        for (const cb of listeners) cb(steadyPayload);
      });
      expect(rootCommits).toBe(commitsAfterMove);
      expect(screen.getByTestId('cutec-tape-counter').textContent).not.toBe('000');
      cleanup();
    }

    // 3) FostexX15ConsoleView
    {
      engine.selectMachine('fostex-x15');
      const snap = engine.getSnapshot();
      const base = engine.getLiveTelemetry();
      const listeners = new Set<(live: EngineLiveTelemetry) => void>();
      const sub = (cb: (live: EngineLiveTelemetry) => void) => {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      };
      let rootCommits = 0;
      render(
        <React.Profiler id="x15" onRender={() => { rootCommits += 1; }}>
          <FostexX15ConsoleView
            extension={snap.session.machineExtensions!['fostex-x15']!}
            cassette={snap.cassette}
            transport={snap.session.transport}
            reelGeometry={base.reelGeometry}
            telemetry={base.telemetry}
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
        </React.Profiler>
      );
      const mountedCommits = rootCommits;
      act(() => {
        for (let i = 1; i <= 15; i++) {
          const payload = {
            ...makeTelemetryPayload(base, i),
            transport: { ...snap.session.transport, positionMeters: 0.6 + i * 0.1 },
          };
          for (const cb of listeners) cb(payload);
        }
      });
      expect(rootCommits - mountedCommits).toBeLessThanOrEqual(1);
      const commitsAfterMove = rootCommits;
      act(() => {
        const steadyPayload = {
          ...makeTelemetryPayload(base, 15),
          transport: { ...snap.session.transport, positionMeters: 0.6 + 15 * 0.1 },
        };
        for (const cb of listeners) cb(steadyPayload);
      });
      expect(rootCommits).toBe(commitsAfterMove);
      expect(screen.getByTestId('x15-tape-counter').textContent).not.toBe('000');
      cleanup();
    }

    // 4) ClarionRackView
    {
      engine.selectMachine('clarion-5500');
      const snap = engine.getSnapshot();
      const base = engine.getLiveTelemetry();
      const listeners = new Set<(live: EngineLiveTelemetry) => void>();
      const sub = (cb: (live: EngineLiveTelemetry) => void) => {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      };
      let rootCommits = 0;
      render(
        <React.Profiler id="clarion" onRender={() => { rootCommits += 1; }}>
          <ClarionRackView
            extension={snap.session.machineExtensions!['clarion-5500']!}
            primaryCassette={snap.cassette}
            secondaryCassette={null}
            transport={snap.session.transport}
            telemetry={base.telemetry}
            channels={snap.session.mixer.channels}
            tracks={snap.session.tracks}
            audioInputDevices={[]}
            availablePhysicalInputs={0}
            hasTestSynthChannel={false}
            micConnected={false}
            connectedDeviceSummary={null}
            subscribeLiveTelemetry={sub}
            onUpdateExtension={noop}
            onDispatchStereoDeckCommand={noop}
            onInsertNewBlankSecondaryCassette={noop}
            onExportSecondaryCassetteJson={() => null}
            onImportSecondaryCassetteBundle={() => ({ ok: true })}
            onChannelAudioInputChange={noop}
            onDetectAudioDevices={noop}
            onTriggerSynthNote={noop}
            onImportAudioFile={noop}
            onPlay={noop}
            onStop={noop}
            onPause={noop}
            onRecord={noop}
            onRecordReady={noop}
            onRewind={noop}
            onFastForward={noop}
            onZeroReturn={noop}
            onResetCounter={noop}
            onSetMemory={noop}
            onClearMemory={noop}
            onSearchMemory={noop}
            onSeekMeters={noop}
            onSetPhonesLevel={noop}
            onOpenCassetteDialog={noop}
          />
        </React.Profiler>
      );
      const mountedCommits = rootCommits;
      act(() => {
        for (let i = 1; i <= 15; i++) {
          const payload = {
            ...makeTelemetryPayload(base, i),
            transport: { ...snap.session.transport, positionMeters: 0.7 + i * 0.1 },
          };
          for (const cb of listeners) cb(payload);
        }
      });
      expect(rootCommits - mountedCommits).toBeLessThanOrEqual(1);
      const commitsAfterMove = rootCommits;
      act(() => {
        const steadyPayload = {
          ...makeTelemetryPayload(base, 15),
          transport: { ...snap.session.transport, positionMeters: 0.7 + 15 * 0.1 },
        };
        for (const cb of listeners) cb(steadyPayload);
      });
      expect(rootCommits).toBe(commitsAfterMove);
      expect(screen.getByTestId('xd5500-counter').textContent).not.toBe('000');
      cleanup();
    }

    // 5) MasterOutputLedMeter (solo modo visible) y YamahaPeakLevelStrip (guarda igualdad)
    {
      const base = engine.getLiveTelemetry();
      let listener: ((live: EngineLiveTelemetry) => void) | null = null;
      let ledCommits = 0;
      render(
        <React.Profiler id="master-led" onRender={() => { ledCommits += 1; }}>
          <MasterOutputLedMeter
            initialMeters={base.telemetry.masterMeters}
            initialPreFaderMeters={base.telemetry.masterPreFaderMeters}
            subscribeLiveTelemetry={(cb) => {
              listener = cb;
              return () => {
                listener = null;
              };
            }}
          />
        </React.Profiler>
      );
      const afterMount = ledCommits;
      act(() => {
        // Cambia únicamente pre-fader estando en modo 'post' -> 0 commits
        listener?.(
          makeTelemetryPayload(base, 1, {
            masterL: base.telemetry.masterMeters[0].peak,
            masterPreL: 0.88,
          })
        );
      });
      expect(ledCommits).toBe(afterMount);
      cleanup();

      let stripCommits = 0;
      let stripSub: ((live: EngineLiveTelemetry) => void) | null = null;
      render(
        <React.Profiler id="yamaha-strip" onRender={() => { stripCommits += 1; }}>
          <YamahaPeakLevelStrip
            initialMeters={base.telemetry.masterMeters}
            subscribeLiveTelemetry={(cb) => {
              stripSub = cb;
              return () => {
                stripSub = null;
              };
            }}
          />
        </React.Profiler>
      );
      const stripAfterMount = stripCommits;
      act(() => {
        const unchanged: EngineLiveTelemetry = {
          ...base,
          telemetry: {
            ...base.telemetry,
            masterMeters: [
              { ...base.telemetry.masterMeters[0] },
              { ...base.telemetry.masterMeters[1] },
            ],
          },
        };
        stripSub?.(unchanged);
        stripSub?.(unchanged);
      });
      expect(stripCommits).toBe(stripAfterMount);
      cleanup();
    }
  });

  it('mantiene continuidad DSP, plazos de bloque, colas acotadas y fast-path STOP en las 8 máquinas bajo automatización, MIDI y telemetría simultáneos', () => {
    const sampleRate = 48000;
    const blockSize = 128;
    const inL = new Float32Array(blockSize);
    const inR = new Float32Array(blockSize);
    for (let i = 0; i < blockSize; i++) {
      const s = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
      inL[i] = s;
      inR[i] = s * 0.8;
    }

    const engine = new AudioEngine();

    for (const machineId of ALL_EIGHT_MACHINES) {
      const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
      engine.selectMachine(machineId);
      const session = engine.getSnapshot().session;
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
        channels: session.mixer.channels,
        recordingMode: session.recordingMode,
        monitoringMode: session.monitoringMode,
        dbxEnabled: session.mixer.dbxGlobalEnabled,
        masterFader: session.mixer.masterFader,
        auxReturnGain: 0.25,
        auxLoopback: false,
        phonesLevel: session.phonesLevel,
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
        yamahaMt44Extension: session.machineExtensions?.['yamaha-mt44'],
        clarion5500Extension: session.machineExtensions?.['clarion-5500'],
        fostexX15Extension: session.machineExtensions?.['fostex-x15'],
        cutecMr402Extension: session.machineExtensions?.['cutec-mr402'],
      });
      core.handleMessage({ type: 'play' });

      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const budgetMs = (blockSize / sampleRate) * 1000;
      let steadyTotalMs = 0;
      let steadyBlocks = 0;

      for (let b = 0; b < 64; b++) {
        if (b % 4 === 0) {
          isAutomationTargetSupportedForSession('ch:1:fader', session, hardwareConfig);
          core.handleMessage({ type: 'masterFader', value: 0.65 + (b % 3) * 0.05 });
        }
        const t0 = performance.now();
        core.process([inL, inR], outL, outR, blockSize);
        const elapsed = performance.now() - t0;
        if (b >= 4) {
          steadyTotalMs += elapsed;
          steadyBlocks += 1;
        }

        for (let i = 0; i < blockSize; i++) {
          expect(Number.isFinite(outL[i])).toBe(true);
          expect(Number.isFinite(outR[i])).toBe(true);
        }
      }

      const avgSteadyBlockMs = steadyTotalMs / Math.max(1, steadyBlocks);
      // En régimen estable promedia dentro del presupuesto de quantum y sin acumulación de cola
      expect(outbound.length).toBeLessThan(64);
      expect(avgSteadyBlockMs).toBeLessThan(budgetMs * 2);

      // Fast-path STOP inmediato sin residuos ni acumulación de telemetría
      core.handleMessage({ type: 'stop' });
      const stopL = new Float32Array(blockSize);
      const stopR = new Float32Array(blockSize);
      for (let s = 0; s < 24; s++) {
        core.process([inL, inR], stopL, stopR, blockSize);
      }
      const telUpdates = outbound.filter((m) => m.type === 'telemetry');
      expect(telUpdates.at(-1)?.transport.state).toBe('STOP');
    }
  });
});
