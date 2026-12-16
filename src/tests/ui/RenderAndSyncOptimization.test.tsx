// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../../app/App';
import {
  createUiSnapshot,
  patchSnapshotLiveTransport,
  patchSnapshotOverloadLeds,
  reconcileUiSnapshot,
} from '../../app/snapshotReconciler';
import { AudioEngine } from '../../engine/AudioEngine';
import { ChannelInputSignalDot } from '../../ui/meters/ChannelInputSignalDot';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  cleanup();
});

describe('Optimización 06 — Sincronización selectiva y reducción de renders redundantes', () => {
  it('reconcileUiSnapshot devuelve la misma referencia si no hubo cambios observables', () => {
    const engine = new AudioEngine();
    const raw1 = engine.getSnapshot();
    const snap1 = createUiSnapshot(raw1);
    const snap2 = reconcileUiSnapshot(snap1, engine.getSnapshot());

    expect(snap2).toBe(snap1);
  });

  it('reconcileUiSnapshot actualiza únicamente el canal modificado manteniendo referencias intactas en slices independientes', () => {
    const engine = new AudioEngine();
    const snap1 = createUiSnapshot(engine.getSnapshot());

    engine.updateChannel(0, { ...snap1.session.mixer.channels[0], fader: 0.42 });
    const snap2 = reconcileUiSnapshot(snap1, engine.getSnapshot());

    expect(snap2).not.toBe(snap1);
    expect(snap2.session).not.toBe(snap1.session);
    expect(snap2.session.mixer.channels[0]).not.toBe(snap1.session.mixer.channels[0]);
    expect(snap2.session.mixer.channels[0].fader).toBeCloseTo(0.42, 5);

    // Canales hermanos y estructuras independientes conservan identidad referencial exacta
    expect(snap2.session.mixer.channels[1]).toBe(snap1.session.mixer.channels[1]);
    expect(snap2.session.mixer.channels[2]).toBe(snap1.session.mixer.channels[2]);
    expect(snap2.session.mixer.channels[3]).toBe(snap1.session.mixer.channels[3]);
    expect(snap2.session.tracks).toBe(snap1.session.tracks);
    expect(snap2.universalRouting).toBe(snap1.universalRouting);
    expect(snap2.audioInputDevices).toBe(snap1.audioInputDevices);
    expect(snap2.cassetteCompatibility).toBe(snap1.cassetteCompatibility);
    expect(snap2.headCouplerSnapshot).toBe(snap1.headCouplerSnapshot);
    expect(snap2.loop).toBe(snap1.loop);
    expect(snap2.session.machineExtensions).toBe(snap1.session.machineExtensions);
  });

  it('patchSnapshotOverloadLeds y patchSnapshotLiveTransport actualizan solo telemetría/transporte afectados', () => {
    const engine = new AudioEngine();
    const snap1 = createUiSnapshot(engine.getSnapshot());

    const sameLeds = patchSnapshotOverloadLeds(snap1, [...snap1.telemetry.channelOverloadLeds]);
    expect(sameLeds).toBe(snap1);

    const nextLeds = [true, false, false, false];
    const patchedLeds = patchSnapshotOverloadLeds(snap1, nextLeds);
    expect(patchedLeds).not.toBe(snap1);
    expect(patchedLeds.telemetry).not.toBe(snap1.telemetry);
    expect(patchedLeds.telemetry.channelOverloadLeds).toEqual([true, false, false, false]);
    expect(patchedLeds.session).toBe(snap1.session);
    expect(patchedLeds.universalRouting).toBe(snap1.universalRouting);

    const livePayload = engine.getLiveTelemetry();
    const patchedTransport = patchSnapshotLiveTransport(patchedLeds, {
      ...livePayload,
      transport: {
        ...livePayload.transport,
        state: 'PLAY',
      },
      reelGeometry: {
        ...livePayload.reelGeometry,
        supplyAngularVelocityRadPerSec: 3.14,
      },
    });
    expect(patchedTransport).not.toBe(patchedLeds);
    expect(patchedTransport.session.transport.state).toBe('PLAY');
    expect(patchedTransport.reelGeometry.supplyAngularVelocityRadPerSec).toBeCloseTo(3.14, 5);
    expect(patchedTransport.session.mixer).toBe(patchedLeds.session.mixer);
    expect(patchedTransport.session.tracks).toBe(patchedLeds.session.tracks);
    expect(patchedTransport.universalRouting).toBe(patchedLeds.universalRouting);
  });

  it('ChannelInputSignalDot solo hace commit al cruzar el umbral y el polling en App no reconstruye snapshots', () => {
    // 1) Hoja ChannelInputSignalDot ignora fluctuaciones que no cruzan umbral (0.008)
    let dotListener: ((level: number) => void) | null = null;
    const subscribeSignalLevel = vi.fn((cb: (level: number) => void) => {
      dotListener = cb;
      cb(0);
      return () => {
        dotListener = null;
      };
    });

    let dotCommits = 0;
    render(
      <React.Profiler
        id="signal-dot-leaf"
        onRender={() => {
          dotCommits += 1;
        }}
      >
        <ChannelInputSignalDot
          channelIndex={0}
          subscribeSignalLevel={subscribeSignalLevel}
          activeTitle="Con señal"
          idleTitle="Sin señal"
        />
      </React.Profiler>
    );
    const commitsAfterDotMount = dotCommits;

    // Cruza umbral -> +1 commit
    act(() => {
      dotListener?.(0.05);
    });
    expect(dotCommits - commitsAfterDotMount).toBe(1);

    // Fluctúa por encima del umbral -> 0 commits adicionales
    act(() => {
      dotListener?.(0.25);
      dotListener?.(0.62);
      dotListener?.(0.18);
    });
    expect(dotCommits - commitsAfterDotMount).toBe(1);

    // Baja de umbral -> +1 commit
    act(() => {
      dotListener?.(0);
    });
    expect(dotCommits - commitsAfterDotMount).toBe(2);

    cleanup();

    // 2) En <App />, el polling de 100 ms actualiza el LED en DOM sin llamar getSnapshot() ni re-renderizar en nivel estable
    vi.useFakeTimers();

    let liveLevelCh1 = 0;
    const levelsSpy = vi
      .spyOn(AudioEngine.prototype, 'getChannelInputSignalLevels')
      .mockImplementation(() => [liveLevelCh1, 0, 0, 0, 0, 0]);

    let subtreeCommits = 0;
    const { container } = render(
      <React.Profiler
        id="case-app-root"
        onRender={() => {
          subtreeCommits += 1;
        }}
      >
        <App />
      </React.Profiler>
    );

    fireEvent.click(screen.getByTestId('channel-1-input-mic-line-btn'));
    const inputSelect1 = screen.getByTestId('channel-1-audio-input-select') as HTMLSelectElement;
    fireEvent.change(inputSelect1, { target: { value: 'default::1' } });

    const getSnapshotSpy = vi.spyOn(AudioEngine.prototype, 'getSnapshot');
    expect(container.querySelector('[title*="Sin señal física activa"]')).not.toBeNull();

    // Cruza umbral -> enciende LED de canal 1
    act(() => {
      liveLevelCh1 = 0.05;
      vi.advanceTimersByTime(100);
    });
    expect(container.querySelector('[title*="Señal de entrada física detectada"]')).not.toBeNull();

    // Nivel estable durante 5 ticks (500 ms) -> 0 commits adicionales en todo el árbol
    const commitsSteadyStart = subtreeCommits;
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(subtreeCommits).toBe(commitsSteadyStart);

    // Al volver a 0 se apaga el LED de canal 1
    act(() => {
      liveLevelCh1 = 0;
      vi.advanceTimersByTime(200);
    });
    expect(container.querySelector('[title*="Señal de entrada física detectada"]')).toBeNull();

    expect(levelsSpy.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(getSnapshotSpy).not.toHaveBeenCalled();
  });

  it('conserva actualización inmediata en DOM al mutar un canal y al alternar entre modelos de hardware', async () => {
    render(<App />);

    const mute1 = screen.getByTestId('channel-1-mute-btn');
    const mute2 = screen.getByTestId('channel-2-mute-btn');
    expect(mute1.getAttribute('aria-pressed')).toBe('false');
    expect(mute2.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(mute1);
    expect(mute1.getAttribute('aria-pressed')).toBe('true');
    expect(mute2.getAttribute('aria-pressed')).toBe('false');

    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;

    fireEvent.change(switcher, { target: { value: 'clarion-5500' } });
    expect(await screen.findByTestId('clarion-xd5500-panel', {}, { timeout: 5000 })).toBeTruthy();

    fireEvent.change(switcher, { target: { value: 'yamaha-mt44' } });
    expect(await screen.findByTestId('yamaha-rb30-rack', {}, { timeout: 5000 })).toBeTruthy();

    fireEvent.change(switcher, { target: { value: 'fostex-x15' } });
    expect(await screen.findByTestId('x15-dual-led-meter', {}, { timeout: 5000 })).toBeTruthy();

    fireEvent.change(switcher, { target: { value: 'cutec-mr402' } });
    expect(await screen.findByTestId('cutec-mr402-console-view', {}, { timeout: 5000 })).toBeTruthy();

    // Volver a TEAC 144 conserva estado de Mute del canal 1
    fireEvent.change(switcher, { target: { value: 'teac-144' } });
    expect(screen.getByTestId('channel-1-mute-btn').getAttribute('aria-pressed')).toBe('true');
  }, 15000);
});
