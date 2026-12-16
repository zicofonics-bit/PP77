// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { AudioEngine, type MediaDevicesLike } from '../../engine/AudioEngine';
import { WorkletProcessorCore, type WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';

function makeDevice(
  kind: 'audioinput' | 'audiooutput',
  deviceId: string,
  label: string,
  groupId = 'grp-1'
): MediaDeviceInfo {
  return {
    deviceId,
    groupId,
    kind,
    label,
    toJSON: () => ({}),
  };
}

function createAudioMockHarness() {
  const deviceRate = 48000;
  let workletCore: WorkletProcessorCore | null = null;
  const createdTracks: Array<{
    deviceId: string;
    stop: ReturnType<typeof vi.fn>;
    readyState: 'live' | 'ended';
  }> = [];

  const mockNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'running' as AudioContextState,
    currentTime: 0,
    destination: mockNode(),
    audioWorklet: { addModule: vi.fn(async () => {}) },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn(() => mockNode()),
    createGain: vi.fn(() => ({
      ...mockNode(),
      gain: { value: 1, setValueAtTime: vi.fn() },
    })),
    createAnalyser: vi.fn(() => ({
      ...mockNode(),
      fftSize: 256,
      smoothingTimeConstant: 0.25,
      getFloatTimeDomainData: vi.fn(),
    })),
    createChannelSplitter: vi.fn((numOutputs = 2) => ({
      ...mockNode(),
      numberOfOutputs: numOutputs,
      channelInterpretation: 'discrete',
    })),
    createMediaStreamSource: vi.fn(() => ({
      ...mockNode(),
      channelCount: 2,
    })),
    createScriptProcessor: vi.fn(() => ({ ...mockNode(), onaudioprocess: null })),
  };

  const createWorkletNode = vi.fn(() => {
    const node = {
      ...mockNode(),
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          workletCore?.handleMessage(data);
        },
      },
      onprocessorerror: null,
    };
    workletCore = new WorkletProcessorCore(deviceRate, (outbound) => {
      node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    return node as unknown as AudioWorkletNode;
  });

  return {
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    createdTracks,
  };
}

describe('Optimización 12 — Inicialización diferida del catálogo de dispositivos de audio', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('no enumera dispositivos ni consulta permisos al construir AudioEngine y reutiliza caché válida bajo demanda', async () => {
    const permQuery = vi.fn(async () => ({ state: 'granted' as PermissionState }));
    const origPermissions = navigator.permissions;
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: permQuery },
    });

    try {
      const devices: MediaDeviceInfo[] = [
        makeDevice('audioinput', 'default', 'Predeterminada - PreSonus AudioBox GO', 'grp-go'),
        makeDevice('audioinput', 'audiobox-go-usb', 'PreSonus AudioBox GO (2-In / 2-Out)', 'grp-go'),
        makeDevice('audiooutput', 'out-main', 'Main Out 1/2 (PreSonus AudioBox GO)', 'grp-go'),
      ];
      const enumerateDevices = vi.fn(async () => devices);
      const getUserMedia = vi.fn();

      const engine = new AudioEngine(undefined, {
        machineId: 'teac-144',
        mediaDevices: {
          enumerateDevices,
          getUserMedia,
        },
      });

      await Promise.resolve();
      expect(enumerateDevices).not.toHaveBeenCalled();
      expect(permQuery).not.toHaveBeenCalled();
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(engine.getSnapshot().hasEnumeratedAudioDevices).toBe(false);

      // Concurrent on-demand catalog opens coalesce into a single enumerateDevices() call
      const [first, second] = await Promise.all([
        engine.ensureAudioInputDevices(),
        engine.ensureAudioInputDevices(),
      ]);
      expect(enumerateDevices).toHaveBeenCalledTimes(1);
      expect(first.some((d) => d.deviceId === 'audiobox-go-usb')).toBe(true);
      expect(second.some((d) => d.deviceId === 'audiobox-go-usb')).toBe(true);
      expect(engine.getSnapshot().hasEnumeratedAudioDevices).toBe(true);
      expect(engine.getConnectionDiagnostics().detectedOutputs).toEqual([
        { deviceId: 'out-main', label: 'Main Out 1/2 (PreSonus AudioBox GO)' },
      ]);

      // Subsequent calls while catalog remains valid reuse cached result (0 extra queries)
      await engine.ensureAudioInputDevices();
      await engine.ensureAudioInputDevices();
      expect(enumerateDevices).toHaveBeenCalledTimes(1);
      expect(getUserMedia).not.toHaveBeenCalled();

      engine.dispose();
    } finally {
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: origPermissions,
      });
    }
  });

  it('solicita el catálogo al abrir/enfocar el selector de dispositivos en la UI y conserva etiquetas', async () => {
    const origMediaDevices = navigator.mediaDevices;
    const origPermissions = navigator.permissions;
    const enumerateDevices = vi.fn(async () => [
      makeDevice('audioinput', 'scarlett-2i2', 'Focusrite Scarlett 2i2 USB', 'grp-focusrite'),
    ]);
    const getUserMedia = vi.fn();

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices,
        getUserMedia,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: vi.fn(async () => ({ state: 'granted' as PermissionState })),
      },
    });

    try {
      const view = render(React.createElement(App));
      await Promise.resolve();
      // Initial mount of App must NOT enumerate devices
      expect(enumerateDevices).not.toHaveBeenCalled();
      expect(getUserMedia).not.toHaveBeenCalled();

      const ch1Select = view.getByTestId('channel-1-audio-input-select');
      fireEvent.focus(ch1Select);

      await waitFor(() => {
        expect(enumerateDevices).toHaveBeenCalledTimes(1);
        expect(view.container.innerHTML).toContain('Focusrite Scarlett 2i2 USB');
      });

      // Opening another channel selector reuses cached catalog without extra enumerateDevices calls
      const ch2Select = view.getByTestId('channel-2-audio-input-select');
      fireEvent.mouseDown(ch2Select);
      fireEvent.focus(ch2Select);
      await Promise.resolve();
      expect(enumerateDevices).toHaveBeenCalledTimes(1);
      expect(getUserMedia).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      });
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: origPermissions,
      });
    }
  });

  it('actualiza el catálogo ante eventos devicechange sin enumeraciones redundantes ni sobrescritura por consultas obsoletas', async () => {
    const origPermissions = navigator.permissions;
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: vi.fn(async () => ({ state: 'granted' as PermissionState })),
      },
    });

    try {
      const listeners = new Set<() => void>();
      let callCount = 0;
      let resolveFirst!: (list: MediaDeviceInfo[]) => void;
      let resolveSecond!: (list: MediaDeviceInfo[]) => void;

      const mediaDevices: MediaDevicesLike = {
        enumerateDevices: vi.fn(() => {
          callCount += 1;
          if (callCount === 1) {
            return new Promise<MediaDeviceInfo[]>((r) => {
              resolveFirst = r;
            });
          }
          if (callCount === 2) {
            return new Promise<MediaDeviceInfo[]>((r) => {
              resolveSecond = r;
            });
          }
          return Promise.resolve([
            makeDevice('audioinput', 'usb-new', 'RME Babyface Pro FS', 'grp-rme'),
          ]);
        }),
        addEventListener: vi.fn((_ev, cb) => listeners.add(cb)),
        removeEventListener: vi.fn((_ev, cb) => listeners.delete(cb)),
      };

      const engine = new AudioEngine(undefined, { mediaDevices });
      expect(mediaDevices.enumerateDevices).not.toHaveBeenCalled();

      // 1. Trigger first query (slow)
      const p1 = engine.ensureAudioInputDevices();
      // 2. While first query is pending in enumerateDevices, trigger devicechange -> newer query starts
      await waitFor(() => {
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);
      });

      listeners.forEach((cb) => cb());
      await waitFor(() => {
        expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(2);
      });

      // Newest query resolves FIRST with new hardware
      resolveSecond([
        makeDevice('audioinput', 'usb-latest', 'MOTU M4 USB', 'grp-motu'),
        makeDevice('audiooutput', 'motu-out', 'Main Out (MOTU M4)', 'grp-motu'),
      ]);
      await new Promise((r) => setTimeout(r, 0));

      // Slow stale first query resolves SECOND with outdated device
      resolveFirst([
        makeDevice('audioinput', 'usb-stale', 'Old Mic Should Not Overwrite', 'grp-old'),
      ]);
      await p1;
      await new Promise((r) => setTimeout(r, 0));

      const currentDevices = engine.listAudioInputDevices();
      expect(currentDevices.some((d) => d.deviceId === 'usb-latest')).toBe(true);
      expect(currentDevices.some((d) => d.deviceId === 'usb-stale')).toBe(false);
      expect(engine.getConnectionDiagnostics().detectedOutputs).toEqual([
        { deviceId: 'motu-out', label: 'Main Out (MOTU M4)' },
      ]);

      // Rapid duplicate devicechange events during permission check coalesce without extra enumerateDevices
      listeners.forEach((cb) => cb());
      listeners.forEach((cb) => cb());
      await new Promise((r) => setTimeout(r, 0));
      expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(3);
      expect(engine.listAudioInputDevices().some((d) => d.deviceId === 'usb-new')).toBe(true);

      engine.dispose();
    } finally {
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: origPermissions,
      });
    }
  });

  it('conserva la actualización de etiquetas cuando los permisos pasan a granted sin interrumpir entradas activas', async () => {
    const origPermissions = navigator.permissions;
    let permState: PermissionState = 'prompt';
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: vi.fn(async () => ({ state: permState })),
      },
    });

    try {
      const harness = createAudioMockHarness();
      const deviceChangeListeners = new Set<() => void>();
      let currentDevices: MediaDeviceInfo[] = [
        makeDevice('audioinput', 'dev-a', '', 'grp-a'),
        makeDevice('audioinput', 'dev-b', '', 'grp-b'),
      ];

      const mediaDevices: MediaDevicesLike = {
        enumerateDevices: vi.fn(async () => currentDevices),
        addEventListener: vi.fn((_ev, cb) => deviceChangeListeners.add(cb)),
        removeEventListener: vi.fn((_ev, cb) => deviceChangeListeners.delete(cb)),
        getUserMedia: vi.fn(async (constraints) => {
          const devIdObj = (constraints?.audio as MediaTrackConstraints | undefined)?.deviceId as
            | { exact?: string; ideal?: string }
            | undefined;
          const requestedId = devIdObj?.exact ?? devIdObj?.ideal ?? 'dev-a';
          const track: {
            deviceId: string;
            label: string;
            readyState: 'live' | 'ended';
            stop: ReturnType<typeof vi.fn>;
            getSettings: () => { channelCount: number; deviceId: string };
            addEventListener: ReturnType<typeof vi.fn>;
            removeEventListener: ReturnType<typeof vi.fn>;
          } = {
            deviceId: requestedId,
            label: requestedId === 'dev-a' ? 'PreSonus AudioBox GO' : 'MOTU M4',
            readyState: 'live',
            stop: vi.fn(() => {
              track.readyState = 'ended';
            }),
            getSettings: () => ({ channelCount: 2, deviceId: requestedId }),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          };
          harness.createdTracks.push(track);
          return {
            id: `stream-${requestedId}`,
            getAudioTracks: () => [track as unknown as MediaStreamTrack],
            getTracks: () => [track as unknown as MediaStreamTrack],
          } as unknown as MediaStream;
        }),
      };

      const engine = new AudioEngine(undefined, {
        machineId: 'tascam-244',
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        workletModuleUrl: '/mock/tascam244Worklet.js',
        mediaDevices,
      });

      // 1. Initial open while permission is 'prompt': enumerates once without labels, reuses cache while still 'prompt'
      await engine.ensureAudioInputDevices();
      expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);
      expect(engine.getSnapshot().hasEnumeratedAudioDevices).toBe(false);

      await engine.ensureAudioInputDevices();
      expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(1);

      // 2. Permission becomes 'granted' externally and labels become available -> next open refreshes labels
      permState = 'granted';
      currentDevices = [
        makeDevice('audioinput', 'dev-a', 'PreSonus AudioBox GO (2-In / 2-Out)', 'grp-a'),
        makeDevice('audioinput', 'dev-b', 'MOTU M4 USB (4-In)', 'grp-b'),
      ];
      await engine.ensureAudioInputDevices();
      expect(mediaDevices.enumerateDevices).toHaveBeenCalledTimes(2);
      expect(engine.getSnapshot().hasEnumeratedAudioDevices).toBe(true);
      expect(engine.listAudioInputDevices().find((d) => d.deviceId === 'dev-a')?.label).toBe(
        'PreSonus AudioBox GO (2-In / 2-Out)'
      );

      // 3. Connect CH 1 to dev-a; subsequent catalog ensures and unrelated devicechange keep dev-a active & uninterrupted
      const res = await engine.setChannelAudioInput(0, 'dev-a', 2);
      expect(res.ok).toBe(true);
      const trackA = harness.createdTracks[0];
      const gainA = engine.getSlotInputGainNode(0);
      expect(gainA).not.toBeNull();
      expect(trackA.stop).not.toHaveBeenCalled();

      // Another unrelated device 'dev-b' unplugs/changes on devicechange
      currentDevices = [
        makeDevice('audioinput', 'dev-a', 'PreSonus AudioBox GO (2-In / 2-Out)', 'grp-a'),
      ];
      deviceChangeListeners.forEach((cb) => cb());
      await new Promise((r) => setTimeout(r, 0));

      expect(trackA.stop).not.toHaveBeenCalled();
      expect(trackA.readyState).toBe('live');
      expect(engine.getSlotInputGainNode(0)).toBe(gainA);
      expect(engine.getSnapshot().session.mixer.channels[0].audioInputDeviceId).toBe('dev-a');
      expect(engine.getSnapshot().session.mixer.channels[0].audioInputChannel).toBe(2);

      engine.dispose();
    } finally {
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: origPermissions,
      });
    }
  });
});
