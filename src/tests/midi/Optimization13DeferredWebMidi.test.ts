// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import {
  CaseMidiControllerBridge,
  type CaseMidiEngineActions,
  type CaseMidiInputPortLike,
} from '../../midi/MidiControllerBridge';

function createMinimalMidiActions(): CaseMidiEngineActions {
  return {
    getChannelCount: () => 4,
    getChannelState: () => ({
      fader: 0.7,
      pan: 0,
      mute: false,
      solo: false,
      auxGain: 0,
      trimDb: 0,
      eqLowMidGainDb: 0,
      eqMidHighGainDb: 0,
      recArmed: false,
    }),
    setChannelFader: vi.fn(),
    setChannelPan: vi.fn(),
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
    play: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    rewind: vi.fn(),
    fastForward: vi.fn(),
    zeroReturn: vi.fn(),
    startRecord: vi.fn(),
    togglePunch: vi.fn(),
  };
}

describe('Optimización 13 — Inicialización diferida de WebMIDI', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    if (typeof localStorage !== 'undefined' && typeof localStorage.clear === 'function') {
      localStorage.clear();
    }
  });

  it('el montaje inicial de App no solicita navigator.requestMIDIAccess, pero abrir MIDI inicializa sin duplicados y mantiene hotplug y limpieza', async () => {
    const inPort1: CaseMidiInputPortLike = {
      id: 'midi-in-1',
      name: 'NanoKontrol2',
      manufacturer: 'KORG',
      state: 'connected',
      onmidimessage: null,
    };
    const inPort2: CaseMidiInputPortLike = {
      id: 'midi-in-2',
      name: 'Faderfox UC4',
      manufacturer: 'Faderfox',
      state: 'connected',
      onmidimessage: null,
    };

    const inputsMap = new Map<string, CaseMidiInputPortLike>([['midi-in-1', inPort1]]);
    const outputsMap = new Map();
    const fakeAccess = {
      inputs: inputsMap,
      outputs: outputsMap,
      onstatechange: null as (() => void) | null,
    };

    const requestMIDIAccess = vi.fn(async () => fakeAccess);
    const origNavMidi = (navigator as unknown as { requestMIDIAccess?: unknown }).requestMIDIAccess;
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: requestMIDIAccess,
    });

    try {
      const view = render(React.createElement(App));
      await Promise.resolve();

      // 1. Initial mount of App MUST NOT call requestMIDIAccess
      expect(requestMIDIAccess).not.toHaveBeenCalled();

      // 2. Opening MIDI configurator initializes WebMIDI once
      fireEvent.click(screen.getByTestId('open-midi-nav-btn'));
      const dialog = await waitFor(() => screen.getByTestId('midi-config-dialog'), { timeout: 5000 });
      expect(dialog).toBeTruthy();
      await waitFor(() => {
        expect(requestMIDIAccess).toHaveBeenCalledTimes(1);
        expect(requestMIDIAccess).toHaveBeenCalledWith({ sysex: false });
      });
      expect(fakeAccess.onstatechange).not.toBeNull();
      expect(inPort1.onmidimessage).not.toBeNull();

      // 3. Upsert custom mapping and verify closing/reopening dialog does not issue duplicate requestMIDIAccess calls
      const assignBtns = within(dialog).getAllByRole('button', { name: /Asignar|Editar/i });
      fireEvent.click(assignBtns[0]);
      fireEvent.click(within(dialog).getByTestId('midi-manual-save-btn'));

      fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
      expect(screen.queryByTestId('midi-config-dialog')).toBeNull();

      // While still enabled and dialog closed, hotplug statechange continues detecting connected/disconnected devices
      inputsMap.set('midi-in-2', inPort2);
      fakeAccess.onstatechange?.();
      expect(inPort2.onmidimessage).not.toBeNull();

      inputsMap.delete('midi-in-2');
      fakeAccess.onstatechange?.();
      expect(inPort2.onmidimessage).toBeNull();

      // Reopen MIDI dialog -> still 1 requestMIDIAccess call (no duplicates)
      fireEvent.click(screen.getByTestId('open-midi-nav-btn'));
      const reopenedDialog = await waitFor(() => screen.getByTestId('midi-config-dialog'));
      expect(requestMIDIAccess).toHaveBeenCalledTimes(1);
      expect(within(reopenedDialog).getByText(/NanoKontrol2/i)).toBeTruthy();

      // 4. Disconnecting frees listeners without erasing mappings
      fireEvent.click(within(reopenedDialog).getByTestId('midi-dialog-disconnect-btn'));
      expect(fakeAccess.onstatechange).toBeNull();
      expect(inPort1.onmidimessage).toBeNull();
      expect(within(reopenedDialog).getByTestId('midi-dialog-connect-btn')).toBeTruthy();

      // Reopening after explicit disconnect stays disconnected until user reconnects
      fireEvent.click(within(reopenedDialog).getByRole('button', { name: 'Cerrar' }));
      fireEvent.click(screen.getByTestId('open-midi-nav-btn'));
      const reopenedAfterDisconnect = await waitFor(() => screen.getByTestId('midi-config-dialog'));
      expect(requestMIDIAccess).toHaveBeenCalledTimes(1);
      expect(within(reopenedAfterDisconnect).getByTestId('midi-dialog-connect-btn')).toBeTruthy();

      // Unmount cleans up everything cleanly
      view.unmount();
      expect(fakeAccess.onstatechange).toBeNull();
      expect(inPort1.onmidimessage).toBeNull();
    } finally {
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        value: origNavMidi,
      });
    }
  }, 20000);

  it('evita solicitudes concurrentes duplicadas, conserva asignaciones al desconectar y maneja rechazo o falta de soporte sin bloquear', async () => {
    const actions = createMinimalMidiActions();
    const bridge = new CaseMidiControllerBridge(actions);
    bridge.upsertMapping({
      id: 'custom-ch1',
      cc: 21,
      target: 'ch:1:fader',
      label: 'Custom Ch1',
      mode: 'continuous',
    });

    const inPort: CaseMidiInputPortLike = {
      id: 'p-1',
      name: 'BCF2000',
      manufacturer: 'Behringer',
      state: 'connected',
      onmidimessage: null,
    };
    const fakeAccess = {
      inputs: new Map([['p-1', inPort]]),
      outputs: new Map(),
      onstatechange: null as (() => void) | null,
    };

    let resolveMidi!: (access: typeof fakeAccess) => void;
    const requestMIDIAccess = vi.fn(
      () =>
        new Promise<typeof fakeAccess>((resolve) => {
          resolveMidi = resolve;
        })
    );
    const origNavMidi = (navigator as unknown as { requestMIDIAccess?: unknown }).requestMIDIAccess;
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: requestMIDIAccess,
    });

    try {
      // Concurrent calls coalesce into a single requestMIDIAccess call
      const p1 = bridge.ensureWebMidiConnected();
      const p2 = bridge.ensureWebMidiConnected();
      const p3 = bridge.connectWebMidi();
      expect(requestMIDIAccess).toHaveBeenCalledTimes(1);

      resolveMidi(fakeAccess);
      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(r3.ok).toBe(true);
      expect(fakeAccess.onstatechange).not.toBeNull();
      expect(inPort.onmidimessage).not.toBeNull();

      // Calling ensureWebMidiConnected again while active does not re-request access
      await bridge.ensureWebMidiConnected();
      expect(requestMIDIAccess).toHaveBeenCalledTimes(1);

      // Disconnect releases listeners but preserves mappings
      bridge.disconnectWebMidi();
      expect(fakeAccess.onstatechange).toBeNull();
      expect(inPort.onmidimessage).toBeNull();
      expect(bridge.getStatus().active).toBe(false);
      expect(bridge.getStatus().mappings.some((m) => m.id === 'custom-ch1')).toBe(true);

      // Disconnect while requestMIDIAccess is pending prevents stale listener leaks
      let resolveLate!: (access: typeof fakeAccess) => void;
      requestMIDIAccess.mockImplementationOnce(
        () =>
          new Promise<typeof fakeAccess>((resolve) => {
            resolveLate = resolve;
          })
      );
      const pending = bridge.connectWebMidi();
      bridge.disconnectWebMidi();
      resolveLate(fakeAccess);
      const cancelled = await pending;
      expect(cancelled.ok).toBe(false);
      expect(fakeAccess.onstatechange).toBeNull();
      expect(inPort.onmidimessage).toBeNull();

      // Permission denied returns clean error without throwing
      requestMIDIAccess.mockRejectedValueOnce(new Error('Permission denied'));
      const denied = await bridge.connectWebMidi();
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain('Permission denied');
      expect(bridge.getStatus().mappings.some((m) => m.id === 'custom-ch1')).toBe(true);

      // Unsupported browser returns clean error without throwing
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        value: undefined,
      });
      const unsupported = await bridge.connectWebMidi();
      expect(unsupported.ok).toBe(false);
      expect(unsupported.error).toContain('Web MIDI no está disponible');
    } finally {
      bridge.disconnectWebMidi();
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        value: origNavMidi,
      });
    }
  });
});
