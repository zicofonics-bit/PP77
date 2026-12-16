// @vitest-environment jsdom
import React from 'react';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCanonicalAudioInputDevices,
  buildChannelInputSelectorModel,
  parseChannelInputSelectorValue,
} from '../../audio/AudioInputCatalog';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { AudioEngine, type MediaDevicesLike } from '../../engine/AudioEngine';
import { WorkletProcessorCore, type WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';
import { FostexX15System } from '../../machines/fostexX15/FostexX15System';
import { createDefaultFostexX15SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TASCAM_246_HARDWARE_CONFIG } from '../../machines/tascam246/Tascam246Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { FOSTEX_250_HARDWARE_CONFIG } from '../../machines/fostex250/Fostex250Config';
import { createInitialSessionForMachine } from '../../session/Session';
import { ClarionRackView } from '../../ui/clarion5500/ClarionRackView';
import { CutecMr402ConsoleView } from '../../ui/cutecMr402/CutecMr402ConsoleView';
import { FostexX15ConsoleView } from '../../ui/fostexX15/FostexX15ConsoleView';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { YamahaRb30RackView } from '../../ui/yamahaMt44/YamahaRb30RackView';
import { createDefaultMm30SessionState, type Mm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import { App } from '../../app/App';

const SAMPLE_RATE = 48000;
const BLOCK_SIZE = 128;
const SIGNAL_A_HZ = 431;
const SIGNAL_B_HZ = 1187;

function makeSineBlock(freqHz: number, startSample: number, blockSize: number, amplitude = 0.4): Float32Array {
  const out = new Float32Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * (startSample + i)) / SAMPLE_RATE);
  }
  return out;
}

function measureToneMagnitude(buffer: Float32Array, freqHz: number): number {
  const n = buffer.length;
  if (n === 0) return 0;
  let re = 0;
  let im = 0;
  const omega = (2 * Math.PI * freqHz) / SAMPLE_RATE;
  for (let i = 0; i < n; i++) {
    const angle = omega * i;
    re += buffer[i] * Math.cos(angle);
    im -= buffer[i] * Math.sin(angle);
  }
  return (2 * Math.hypot(re, im)) / n;
}

function extractSelectOptionLabelsByAriaLabel(html: string, ariaLabel: string): string[] {
  const escaped = ariaLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const selectMatch = html.match(
    new RegExp(`<select[^>]*aria-label="${escaped}"[^>]*>([\\s\\S]*?)<\\/select>`)
  );
  if (!selectMatch) return [];
  const optionsHtml = selectMatch[1];
  const labels: string[] = [];
  const optRegex = /<option\b[^>]*>([\s\S]*?)<\/option>/g;
  let m: RegExpExecArray | null;
  while ((m = optRegex.exec(optionsHtml)) !== null) {
    labels.push(m[1].replace(/&amp;/g, '&').trim());
  }
  return labels;
}

function createAudioBoxGoDuplicatedMediaDevices(): MediaDevicesLike {
  const deviceList: MediaDeviceInfo[] = [
    {
      deviceId: 'default',
      groupId: 'grp-go',
      kind: 'audioinput' as const,
      label: 'Predeterminada - Micrófono (PreSonus AudioBox GO)',
      toJSON: () => ({}),
    },
    {
      deviceId: 'communications',
      groupId: 'grp-go',
      kind: 'audioinput' as const,
      label: 'Comunicaciones - Micrófono (PreSonus AudioBox GO)',
      toJSON: () => ({}),
    },
    {
      deviceId: 'go-mic-alias',
      groupId: 'grp-go',
      kind: 'audioinput' as const,
      label: 'Micrófono (PreSonus AudioBox GO)',
      toJSON: () => ({}),
    },
    {
      deviceId: 'go-line-alias',
      groupId: 'grp-go',
      kind: 'audioinput' as const,
      label: 'Línea (PreSonus AudioBox GO)',
      toJSON: () => ({}),
    },
    {
      deviceId: 'audiobox-go-usb',
      groupId: 'grp-go',
      kind: 'audioinput' as const,
      label: '2- PreSonus AudioBox GO (2-In / 2-Out)',
      toJSON: () => ({}),
    },
  ];
  return {
    enumerateDevices: vi.fn(async () => deviceList),
    getUserMedia: vi.fn(async () => {
      throw new Error('Not needed in enumeration-only test');
    }),
  };
}

interface MockGraphNode {
  kind: 'source' | 'splitter' | 'gain' | 'merger' | 'analyser' | 'worklet' | 'dest';
  channelCount?: number;
  numberOfOutputs?: number;
  numberOfInputs?: number;
  outgoing: Array<{ target: MockGraphNode; outputIndex: number; inputIndex: number }>;
  incoming: Array<{ source: MockGraphNode; outputIndex: number; inputIndex: number }>;
  streamRef?: { stream: MediaStream; channels: Float32Array[] };
  connect: (target: MockGraphNode, outputIndex?: number, inputIndex?: number) => MockGraphNode;
  disconnect: (target?: MockGraphNode) => void;
}

function createMultiModelSignalHarness() {
  let workletCore: WorkletProcessorCore | null = null;
  const streamAudioBuffers = new Map<MediaStream, Float32Array[]>();
  const allNodes: MockGraphNode[] = [];

  const makeNode = (kind: MockGraphNode['kind'], extra: Partial<MockGraphNode> = {}): MockGraphNode => {
    const node: MockGraphNode = {
      kind,
      outgoing: [],
      incoming: [],
      connect(target: MockGraphNode, outputIndex = 0, inputIndex = 0) {
        this.outgoing.push({ target, outputIndex, inputIndex });
        target.incoming.push({ source: this, outputIndex, inputIndex });
        return target;
      },
      disconnect(target?: MockGraphNode) {
        if (!target) {
          for (const edge of this.outgoing) {
            edge.target.incoming = edge.target.incoming.filter((inc) => inc.source !== this);
          }
          this.outgoing.length = 0;
          return;
        }
        this.outgoing = this.outgoing.filter((edge) => edge.target !== target);
        target.incoming = target.incoming.filter((inc) => inc.source !== this);
      },
      ...extra,
    };
    allNodes.push(node);
    return node;
  };

  const evaluateNodeChannels = (node: MockGraphNode, blockSize: number): Float32Array[] => {
    if (node.kind === 'source') {
      return (node.streamRef?.channels ?? []).map((b) => b.subarray(0, blockSize));
    }
    if (node.kind === 'splitter') {
      const nOut = node.numberOfOutputs ?? 2;
      const out = Array.from({ length: nOut }, () => new Float32Array(blockSize));
      const srcEdge = node.incoming[0];
      const srcChannels = srcEdge ? evaluateNodeChannels(srcEdge.source, blockSize) : [];
      for (let c = 0; c < nOut && c < srcChannels.length; c++) {
        out[c].set(srcChannels[c]);
      }
      return out;
    }
    if (node.kind === 'gain') {
      const out = new Float32Array(blockSize);
      for (const edge of node.incoming) {
        const srcChannels = evaluateNodeChannels(edge.source, blockSize);
        const ch = srcChannels[edge.outputIndex];
        if (ch) {
          for (let i = 0; i < blockSize; i++) out[i] += ch[i];
        }
      }
      return [out];
    }
    if (node.kind === 'merger') {
      const count = node.numberOfInputs ?? node.channelCount ?? 6;
      const outChannels = Array.from({ length: count }, () => new Float32Array(blockSize));
      for (const edge of node.incoming) {
        const srcChannels = evaluateNodeChannels(edge.source, blockSize);
        const ch = srcChannels[edge.outputIndex];
        const target = outChannels[edge.inputIndex];
        if (ch && target) {
          for (let i = 0; i < blockSize; i++) target[i] += ch[i];
        }
      }
      return outChannels;
    }
    return [];
  };

  const fakeAudioContext = {
    sampleRate: SAMPLE_RATE,
    state: 'running' as AudioContextState,
    destination: makeNode('dest'),
    audioWorklet: { addModule: vi.fn(async () => {}) },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createGain: vi.fn(() => makeNode('gain')),
    createChannelSplitter: vi.fn((n = 2) => makeNode('splitter', { numberOfOutputs: n })),
    createChannelMerger: vi.fn((n = 6) => makeNode('merger', { numberOfInputs: n })),
    createAnalyser: vi.fn(() => {
      const node = makeNode('analyser');
      return Object.assign(node, {
        fftSize: 256,
        getFloatTimeDomainData: (buf: Float32Array) => {
          buf.fill(0);
          const inc = node.incoming[0];
          if (!inc) return;
          const srcChs = evaluateNodeChannels(inc.source, buf.length);
          const chan = srcChs[inc.outputIndex] ?? srcChs[0];
          if (chan) buf.set(chan.subarray(0, buf.length));
        },
      });
    }),
    createMediaStreamSource: vi.fn((stream: MediaStream) => {
      const channels = streamAudioBuffers.get(stream) ?? [new Float32Array(BLOCK_SIZE)];
      return makeNode('source', {
        channelCount: channels.length,
        streamRef: { stream, channels },
      });
    }),
  };

  const createWorkletNode = vi.fn(() => {
    const node = makeNode('worklet');
    const port = {
      onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
      postMessage: (data: unknown) => {
        workletCore?.handleMessage(data);
      },
    };
    workletCore = new WorkletProcessorCore(SAMPLE_RATE, (outbound) => {
      port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    return Object.assign(node, { port, onprocessorerror: null }) as unknown as AudioWorkletNode;
  });

  const mediaDevices: MediaDevicesLike = {
    enumerateDevices: createAudioBoxGoDuplicatedMediaDevices().enumerateDevices,
    getUserMedia: vi.fn(async (constraints?: MediaStreamConstraints) => {
      const audioCfg =
        typeof constraints?.audio === 'object' ? (constraints.audio as MediaTrackConstraints) : {};
      const devObj = audioCfg.deviceId;
      const reqId =
        typeof devObj === 'string'
          ? devObj
          : typeof devObj === 'object' && devObj !== null && 'exact' in devObj
            ? String((devObj as { exact: string }).exact)
            : typeof devObj === 'object' && devObj !== null && 'ideal' in devObj
              ? String((devObj as { ideal: string }).ideal)
              : 'default';
      const buffers = [new Float32Array(BLOCK_SIZE), new Float32Array(BLOCK_SIZE)];
      const stream = {
        id: `stream-${reqId}`,
        getAudioTracks: () => [
          {
            readyState: 'live',
            label: '2- PreSonus AudioBox GO (2-In / 2-Out)',
            getSettings: () => ({
              channelCount: 2,
              deviceId: reqId === 'default' ? 'default' : 'audiobox-go-usb',
              groupId: 'grp-go',
              sampleRate: SAMPLE_RATE,
            }),
            getCapabilities: () => ({ channelCount: { min: 1, max: 2 } }),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            stop: vi.fn(),
          } as unknown as MediaStreamTrack,
        ],
        getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
      } as unknown as MediaStream;
      streamAudioBuffers.set(stream, buffers);
      return stream;
    }),
  };

  const drivePhysicalSignalBlocks = (numBlocks: number): Float32Array[] => {
    const captured = Array.from({ length: 4 }, () => new Float32Array(numBlocks * BLOCK_SIZE));
    const workletNode = allNodes.find((n) => n.kind === 'worklet');
    const mergerNode = workletNode?.incoming[0]?.source;

    for (let b = 0; b < numBlocks; b++) {
      const sigA = makeSineBlock(SIGNAL_A_HZ, b * BLOCK_SIZE, BLOCK_SIZE);
      const sigB = makeSineBlock(SIGNAL_B_HZ, b * BLOCK_SIZE, BLOCK_SIZE);
      for (const bufs of streamAudioBuffers.values()) {
        bufs[0].set(sigA);
        bufs[1].set(sigB);
      }
      const mergerInputs =
        mergerNode && mergerNode.kind === 'merger'
          ? evaluateNodeChannels(mergerNode, BLOCK_SIZE)
          : [new Float32Array(BLOCK_SIZE), new Float32Array(BLOCK_SIZE), new Float32Array(BLOCK_SIZE), new Float32Array(BLOCK_SIZE)];
      for (let ch = 0; ch < 4; ch++) {
        captured[ch].set(mergerInputs[ch] ?? new Float32Array(BLOCK_SIZE), b * BLOCK_SIZE);
      }
      const outL = new Float32Array(BLOCK_SIZE);
      const outR = new Float32Array(BLOCK_SIZE);
      workletCore?.process(mergerInputs, outL, outR, BLOCK_SIZE);
    }
    return captured;
  };

  return {
    mediaDevices,
    createAudioContext: () => fakeAudioContext as unknown as AudioContext,
    createWorkletNode,
    drivePhysicalSignalBlocks,
    getWorkletCore: () => workletCore,
  };
}

afterEach(() => {
  cleanup();
});

describe('Catálogo central de entradas físicas, selectores unificados en 8 modelos y ruteo real', () => {
  it('1. Suprime Comunicaciones, colapsa duplicados AudioBox GO / alias Predeterminado, y conserva dos unidades físicas distintas con el mismo nombre y dispositivos genéricos/sin permiso', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      mediaDevices: createAudioBoxGoDuplicatedMediaDevices(),
    });
    await engine.refreshAudioInputDevices();

    const devices = engine.listAudioInputDevices();
    const physical = devices.filter((d) => !d.isVirtual);
    expect(physical).toHaveLength(1);
    expect(physical[0].profileId).toBe('presonus-audiobox-go');
    expect(physical[0].aliasedDeviceIds).toEqual(
      expect.arrayContaining(['default', 'go-mic-alias', 'go-line-alias'])
    );
    expect(devices.some((d) => d.deviceId === 'communications')).toBe(false);

    const selectorModel = buildChannelInputSelectorModel({
      audioInputDevices: devices,
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 1,
      defaultChannelFallback: 1,
      availablePhysicalInputs: 2,
      includeTestSynth: true,
    });
    expect(selectorModel.options.map((o) => o.label)).toEqual([
      '1 AudioBox GO - Mic/Line',
      '2 AudioBox GO - Line',
      'Sinte Prueba',
    ]);

    // Dos unidades AudioBox GO físicamente distintas (groupId distinto) NO se fusionan por nombre
    const dualSameName = buildCanonicalAudioInputDevices({
      enumeratedAudioDevices: [
        { deviceId: 'go-a', groupId: 'grp-usb-port-1', label: 'PreSonus AudioBox GO', rawLabel: 'PreSonus AudioBox GO' },
        { deviceId: 'go-b', groupId: 'grp-usb-port-2', label: 'PreSonus AudioBox GO', rawLabel: 'PreSonus AudioBox GO' },
        { deviceId: 'scarlett', groupId: 'grp-scarlett', label: 'Focusrite Scarlett 4i4 USB', rawLabel: 'Focusrite Scarlett 4i4 USB' },
        { deviceId: 'perm-less', groupId: 'grp-anon', label: '', rawLabel: '' },
      ],
      openStreams: new Map(),
      lastKnownChannelCounts: new Map([['scarlett', 4]]),
      customInputLabels: {},
      physicalChannelMappings: {},
    });
    const dualGo = dualSameName.filter((d) => d.profileId === 'presonus-audiobox-go');
    expect(dualGo).toHaveLength(2);
    expect(dualGo.map((d) => d.deviceId)).toEqual(['go-a', 'go-b']);

    const dualModel = buildChannelInputSelectorModel({
      audioInputDevices: dualSameName,
      audioInputDeviceId: 'go-b',
      audioInputChannel: 2,
      defaultChannelFallback: 1,
      availablePhysicalInputs: 4,
      includeTestSynth: true,
    });
    expect(dualModel.options.map((o) => o.label)).toContain('1 AudioBox GO (#1) - Mic/Line');
    expect(dualModel.options.map((o) => o.label)).toContain('2 AudioBox GO (#2) - Line');
    expect(dualModel.options.map((o) => o.label)).toContain('1 Focusrite Scarlett 4i4 USB - Entrada 1');
    expect(dualModel.options.map((o) => o.label)).toContain('4 Focusrite Scarlett 4i4 USB - Entrada 4');
    expect(dualModel.options.map((o) => o.label)).toContain('1 Dispositivo de audio - Entrada 1');
    expect(parseChannelInputSelectorValue(dualModel.selectedValue)).toEqual({
      deviceId: 'go-b',
      inputChannel: 2,
    });

    // Dispositivo explícito guardado desconectado nunca vuelve silenciosamente a 'default'
    const missingModel = buildChannelInputSelectorModel({
      audioInputDevices: devices,
      audioInputDeviceId: 'scarlett-saved-disconnected',
      audioInputChannel: 2,
      defaultChannelFallback: 1,
      availablePhysicalInputs: 2,
      includeTestSynth: true,
    });
    expect(missingModel.isMissingSavedSelection).toBe(true);
    expect(missingModel.selectedValue).toBe('__missing__::scarlett-saved-disconnected::2');
    expect(missingModel.options[0].label).toContain('No disponible');

    engine.dispose();
  }, 30000);

  it('2. Renderiza selectores unificados idénticos y sin duplicados en los 8 modelos (incluyendo 4 canales de Yamaha MT44)', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      mediaDevices: createAudioBoxGoDuplicatedMediaDevices(),
    });
    await engine.refreshAudioInputDevices();
    const expectedLabels = ['1 AudioBox GO - Mic/Line', '2 AudioBox GO - Line', 'Sinte Prueba'];

    // Modelos compartidos en ChannelStrip244: teac-144, tascam-244, tascam-246, fostex-250
    for (const [machineId, hw] of [
      ['teac-144', TEAC_144_HARDWARE_CONFIG],
      ['tascam-244', TASCAM_244_HARDWARE_CONFIG],
      ['tascam-246', TASCAM_246_HARDWARE_CONFIG],
      ['fostex-250', FOSTEX_250_HARDWARE_CONFIG],
    ] as const) {
      engine.selectMachine(machineId);
      const snap = engine.getSnapshot();
      for (let chIdx = 0; chIdx < snap.session.mixer.channels.length; chIdx++) {
        const html = renderToStaticMarkup(
          React.createElement(ChannelStrip244, {
            channelIndex: chIdx,
            state: snap.session.mixer.channels[chIdx],
            allChannels: snap.session.mixer.channels,
            recordingMode: snap.session.recordingMode,
            availablePhysicalInputs: snap.availablePhysicalInputs,
            audioInputDevices: snap.audioInputDevices,
            hasEnumeratedAudioDevices: snap.hasEnumeratedAudioDevices,
            inputMeter: createIdleStageMeterTelemetry(),
            accessInsert: 'bypass',
            overloadLedLit: false,
            isArmedForRec: false,
            isActivelyRecording: false,
            hasRecordedAudio: false,
            hardwareConfig: hw,
            onChange: vi.fn(),
            onAccessInsertChange: vi.fn(),
            onImportAudioFile: vi.fn(),
          })
        );
        expect(extractSelectOptionLabelsByAriaLabel(html, `Entrada de audio canal ${chIdx + 1}`)).toEqual(
          expectedLabels
        );
        expect(html).not.toContain('Predeterminado');
        expect(html).not.toContain('Comunicaciones');
      }
    }

    // Yamaha MT44 (4 canales en YamahaRb30RackView)
    engine.selectMachine('yamaha-mt44');
    const mt44Snap = engine.getSnapshot();
    const mt44Ext = engine.getYamahaMt44Extension();
    const mt44Html = renderToStaticMarkup(
      React.createElement(YamahaRb30RackView, {
        extension: mt44Ext,
        primaryCassette: mt44Snap.cassette,
        transport: mt44Snap.session.transport,
        telemetry: mt44Snap.telemetry,
        channels: mt44Snap.session.mixer.channels,
        audioInputDevices: mt44Snap.audioInputDevices,
        availablePhysicalInputs: mt44Snap.availablePhysicalInputs,
        micConnected: mt44Snap.micConnected,
        inputSignalLevels: [0, 0, 0, 0],
        onUpdateExtension: vi.fn(),
        onChannelAudioInputChange: vi.fn(),
        onDetectAudioDevices: vi.fn(),
        onTriggerSynthNote: vi.fn(),
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRecord: vi.fn(),
        onRecordReady: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onZeroReturn: vi.fn(),
        onResetCounter: vi.fn(),
        onSetPitch: vi.fn(),
        onSetZeroReturnMode: vi.fn(),
        onSetPhonesLevel: vi.fn(),
      })
    );
    for (let ch = 1; ch <= 4; ch++) {
      expect(extractSelectOptionLabelsByAriaLabel(mt44Html, `Entrada de audio canal ${ch}`)).toEqual(
        expectedLabels
      );
    }

    // Fostex X-15 (Ch A y Ch B en modo line)
    engine.selectMachine('fostex-x15');
    const x15Snap = engine.getSnapshot();
    const x15Ext = engine.getFostexX15Extension();
    x15Ext.channels[0].inputSelect = 'line';
    x15Ext.channels[1].inputSelect = 'line';
    const x15Html = renderToStaticMarkup(
      React.createElement(FostexX15ConsoleView, {
        extension: x15Ext,
        cassette: x15Snap.cassette,
        transport: x15Snap.session.transport,
        reelGeometry: x15Snap.reelGeometry,
        telemetry: x15Snap.telemetry,
        channels: x15Snap.session.mixer.channels,
        tracks: x15Snap.session.tracks,
        audioInputDevices: x15Snap.audioInputDevices,
        availablePhysicalInputs: x15Snap.availablePhysicalInputs,
        hasTestSynthChannel: false,
        micConnected: x15Snap.micConnected,
        connectedDeviceSummary: 'PreSonus AudioBox GO',
        inputSignalLevels: [0, 0],
        recordingError: null,
        onUpdateExtension: vi.fn(),
        onChannelAudioInputChange: vi.fn(),
        onDetectAudioDevices: vi.fn(),
        onTriggerSynthNote: vi.fn(),
        onImportTrackFile: vi.fn(),
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRecord: vi.fn(),
        onRecordReady: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onResetCounter: vi.fn(),
        onSetPitch: vi.fn(),
        onSetPhonesLevel: vi.fn(),
        onSeekMeters: vi.fn(),
        onOpenCassetteDialog: vi.fn(),
      })
    );
    expect(extractSelectOptionLabelsByAriaLabel(x15Html, 'Fuente física Canal A')).toEqual(expectedLabels);
    expect(extractSelectOptionLabelsByAriaLabel(x15Html, 'Fuente física Canal B')).toEqual(expectedLabels);

    // Cutec MR402 (CH 1..4)
    engine.selectMachine('cutec-mr402');
    const cutecSnap = engine.getSnapshot();
    const cutecHtml = renderToStaticMarkup(
      React.createElement(CutecMr402ConsoleView, {
        extension: engine.getCutecMr402Extension(),
        cassette: cutecSnap.cassette,
        transport: cutecSnap.session.transport,
        reelGeometry: cutecSnap.reelGeometry,
        telemetry: cutecSnap.telemetry,
        tracks: cutecSnap.session.tracks,
        audioInputDevices: cutecSnap.audioInputDevices,
        availablePhysicalInputs: cutecSnap.availablePhysicalInputs,
        micConnected: cutecSnap.micConnected,
        connectedDeviceSummary: 'PreSonus AudioBox GO',
        inputSignalLevels: [0, 0, 0, 0],
        recordingError: null,
        onUpdateExtension: vi.fn(),
        onChannelAudioInputChange: vi.fn(),
        onDetectAudioDevices: vi.fn(),
        onTriggerSynthNote: vi.fn(),
        onImportTrackFile: vi.fn(),
        onPressRecordOnly: vi.fn(),
        onPressPlayAndRecord: vi.fn(),
        onToggleRemotePunch: vi.fn(),
        onEjectCassette: vi.fn(),
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onResetCounter: vi.fn(),
        onSetPitch: vi.fn(),
        onSetMasterFader: vi.fn(),
        onSetPhonesLevel: vi.fn(),
        onSeekMeters: vi.fn(),
        onOpenCassetteDialog: vi.fn(),
      })
    );
    for (let ch = 1; ch <= 4; ch++) {
      expect(extractSelectOptionLabelsByAriaLabel(cutecHtml, `Fuente física Canal ${ch}`)).toEqual(
        expectedLabels
      );
    }

    // Clarion 5500 (CH 1..4 con selector externo activo)
    engine.selectMachine('clarion-5500');
    const clarionSnap = engine.getSnapshot();
    const clarionExt = engine.getClarion5500Extension();
    clarionExt.xa5500.channels.forEach((ch) => {
      ch.inputSource = 'mic-line';
    });
    const clarionHtml = renderToStaticMarkup(
      React.createElement(ClarionRackView, {
        extension: clarionExt,
        primaryCassette: clarionSnap.cassette,
        secondaryCassette: engine.getSecondaryCassetteState(),
        transport: clarionSnap.session.transport,
        telemetry: clarionSnap.telemetry,
        channels: clarionSnap.session.mixer.channels,
        audioInputDevices: clarionSnap.audioInputDevices,
        availablePhysicalInputs: clarionSnap.availablePhysicalInputs,
        hasTestSynthChannel: false,
        micConnected: clarionSnap.micConnected,
        connectedDeviceSummary: 'PreSonus AudioBox GO',
        onUpdateExtension: vi.fn(),
        onDispatchStereoDeckCommand: vi.fn(),
        onInsertNewBlankSecondaryCassette: vi.fn(),
        onExportSecondaryCassetteJson: vi.fn(() => null),
        onImportSecondaryCassetteBundle: vi.fn(() => ({ ok: true })),
        onChannelAudioInputChange: vi.fn(),
        onDetectAudioDevices: vi.fn(),
        onTriggerSynthNote: vi.fn(),
        onImportAudioFile: vi.fn(),
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRecord: vi.fn(),
        onRecordReady: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onZeroReturn: vi.fn(),
        onResetCounter: vi.fn(),
        onSetMemory: vi.fn(),
        onClearMemory: vi.fn(),
        onSearchMemory: vi.fn(),
        onSeekMeters: vi.fn(),
        onSetPhonesLevel: vi.fn(),
        onOpenCassetteDialog: vi.fn(),
      })
    );
    for (let ch = 1; ch <= 4; ch++) {
      expect(
        extractSelectOptionLabelsByAriaLabel(clarionHtml, `Fuente física XD-5500 Canal ${ch}`)
      ).toEqual(expectedLabels);
      expect(extractSelectOptionLabelsByAriaLabel(clarionHtml, `Entrada de audio canal ${ch}`)).toEqual(
        expectedLabels
      );
    }

    engine.dispose();
  }, 30000);

  it('3. Correspondencia física real en TEAC 144, Tascam 244, Tascam 246, Fostex 250, Yamaha MT44 (4 canales activos), Cutec MR402 y Fostex X-15', async () => {
    for (const machineId of ['teac-144', 'tascam-244', 'tascam-246', 'fostex-250'] as const) {
      const harness = createMultiModelSignalHarness();
      const engine = new AudioEngine(undefined, {
        machineId,
        mediaDevices: harness.mediaDevices,
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        workletModuleUrl: '/mock/tascam244Worklet.js',
      });
      await engine.refreshAudioInputDevices();
      const connRes = await engine.connectAudioInputDevice('audiobox-go-usb');
      expect(connRes.ok).toBe(true);

      // Intercambiar entradas deliberadamente: CH1->EF2, CH2->EF1, CH3->EF2, CH4->EF1
      await engine.setChannelAudioInput(0, 'audiobox-go-usb', 2);
      await engine.setChannelAudioInput(1, 'audiobox-go-usb', 1);
      await engine.setChannelAudioInput(2, 'audiobox-go-usb', 2);
      await engine.setChannelAudioInput(3, 'audiobox-go-usb', 1);

      const captured = harness.drivePhysicalSignalBlocks(16);
      // CH1 debe recibir Señal B (EF2), NO quedar pegado a Señal A (EF1)
      expect(measureToneMagnitude(captured[0], SIGNAL_B_HZ)).toBeGreaterThan(0.3);
      expect(measureToneMagnitude(captured[0], SIGNAL_A_HZ)).toBeLessThan(0.02);
      // CH2 recibe EF1, CH3 recibe EF2, CH4 recibe EF1 sin inversión
      expect(measureToneMagnitude(captured[1], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
      expect(measureToneMagnitude(captured[1], SIGNAL_B_HZ)).toBeLessThan(0.02);
      expect(measureToneMagnitude(captured[2], SIGNAL_B_HZ)).toBeGreaterThan(0.3);
      expect(measureToneMagnitude(captured[2], SIGNAL_A_HZ)).toBeLessThan(0.02);
      expect(measureToneMagnitude(captured[3], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
      expect(measureToneMagnitude(captured[3], SIGNAL_B_HZ)).toBeLessThan(0.02);

      engine.dispose();
    }

    // Yamaha MT44: los 4 canales reciben señal real y permiten seleccionar EF1 / EF2 libremente
    const mt44Harness = createMultiModelSignalHarness();
    const mt44Engine = new AudioEngine(undefined, {
      machineId: 'yamaha-mt44',
      mediaDevices: mt44Harness.mediaDevices,
      createAudioContext: mt44Harness.createAudioContext,
      createWorkletNode: mt44Harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    await mt44Engine.refreshAudioInputDevices();
    await mt44Engine.connectAudioInputDevice('audiobox-go-usb');

    mt44Engine.updateYamahaMt44Extension((prev) => {
      const mm30 = (prev.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      return {
        ...prev,
        mm30: {
          ...mm30,
          channels: mm30.channels.map((ch) => ({ ...ch, inputSource: 'mic-line' as const })),
        } as unknown as Record<string, unknown>,
      };
    });

    await mt44Engine.setChannelAudioInput(0, 'audiobox-go-usb', 1);
    await mt44Engine.setChannelAudioInput(1, 'audiobox-go-usb', 2);
    await mt44Engine.setChannelAudioInput(2, 'audiobox-go-usb', 1);
    await mt44Engine.setChannelAudioInput(3, 'audiobox-go-usb', 2);
    let mt44Cap = mt44Harness.drivePhysicalSignalBlocks(16);
    expect(measureToneMagnitude(mt44Cap[0], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(mt44Cap[1], SIGNAL_B_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(mt44Cap[2], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(mt44Cap[3], SIGNAL_B_HZ)).toBeGreaterThan(0.3);

    await mt44Engine.setChannelAudioInput(2, 'audiobox-go-usb', 2);
    await mt44Engine.setChannelAudioInput(3, 'audiobox-go-usb', 1);
    mt44Cap = mt44Harness.drivePhysicalSignalBlocks(16);
    expect(measureToneMagnitude(mt44Cap[2], SIGNAL_B_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(mt44Cap[3], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
    mt44Engine.dispose();

    // Cutec MR402 y Fostex X-15 mantienen recepción y correspondencia intactas
    for (const refMachine of ['cutec-mr402', 'fostex-x15'] as const) {
      const refHarness = createMultiModelSignalHarness();
      const refEngine = new AudioEngine(undefined, {
        machineId: refMachine,
        mediaDevices: refHarness.mediaDevices,
        createAudioContext: refHarness.createAudioContext,
        createWorkletNode: refHarness.createWorkletNode,
        workletModuleUrl: '/mock/tascam244Worklet.js',
      });
      await refEngine.refreshAudioInputDevices();
      await refEngine.connectAudioInputDevice('audiobox-go-usb');
      await refEngine.setChannelAudioInput(0, 'audiobox-go-usb', 2);
      await refEngine.setChannelAudioInput(1, 'audiobox-go-usb', 1);
      const refCap = refHarness.drivePhysicalSignalBlocks(16);
      expect(measureToneMagnitude(refCap[0], SIGNAL_B_HZ)).toBeGreaterThan(0.3);
      expect(measureToneMagnitude(refCap[1], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
      refEngine.dispose();
    }
  });

  it('4. Fostex X-15: MIC, LINE y REMIX permiten apagado real en DSP y UI sin alterar correspondencia física', async () => {
    const { SparseTapeMedium } = await import('../../cassette/Cassette');
    const { TransportEngine } = await import('../../engine/TransportEngine');
    const {
      FOSTEX_X15_CASSETTE_FORMAT,
      FOSTEX_X15_CONFIG,
      FOSTEX_X15_HARDWARE_CONFIG,
    } = await import('../../machines/fostexX15/FostexX15Config');
    const tapeMedium = new SparseTapeMedium(4, SAMPLE_RATE, 1800, 12);
    const transport = new TransportEngine(
      85.725,
      FOSTEX_X15_CONFIG.transport,
      FOSTEX_X15_CASSETTE_FORMAT,
      FOSTEX_X15_HARDWARE_CONFIG.controls
    );
    const sys = new FostexX15System({
      sampleRate: SAMPLE_RATE,
      tapeMedium,
      transport,
    });
    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'mic', trimDb: 0, fader: 0.75 };
    ext.channels[1] = { ...ext.channels[1], inputSelect: 'off', trimDb: 0, fader: 0.75 };
    sys.applySessionExtension(ext, true);

    const extA = makeSineBlock(SIGNAL_A_HZ, 0, BLOCK_SIZE, 0.35);
    const extB = makeSineBlock(SIGNAL_B_HZ, 0, BLOCK_SIZE, 0.35);
    const zero = new Float32Array(BLOCK_SIZE);

    // Con CH A en MIC y CH B en OFF -> CH A produce salida en L y CH B permanece apagado en R
    const micBlock = sys.processBlock({ extInA: extA, extInB: extB }, BLOCK_SIZE);
    let maxMicL = 0;
    let maxOffR = 0;
    for (let i = 0; i < BLOCK_SIZE; i++) {
      maxMicL = Math.max(maxMicL, Math.abs(micBlock.lineOutL[i]));
      maxOffR = Math.max(maxOffR, Math.abs(micBlock.lineOutR[i]));
    }
    expect(maxMicL).toBeGreaterThan(0.05);
    expect(maxOffR).toBeLessThan(1e-4);

    // Conmutar CH A de MIC -> OFF: salida debe caer a 0 exacto
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'off' };
    sys.applySessionExtension(ext, true);
    const offBlock = sys.processBlock({ extInA: extA, extInB: extB }, BLOCK_SIZE);
    let maxOffBoth = 0;
    for (let i = 0; i < BLOCK_SIZE; i++) {
      maxOffBoth = Math.max(maxOffBoth, Math.abs(offBlock.lineOutL[i]) + Math.abs(offBlock.lineOutR[i]));
    }
    expect(maxOffBoth).toBeLessThan(1e-4);

    // En modo REMIX sin cinta: bloquea señal externa de micrófono/línea (0 exacto)
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'remix' };
    sys.applySessionExtension(ext, true);
    const remixNoTape = sys.processBlock({ extInA: extA, extInB: extB }, BLOCK_SIZE);
    let maxRemixExtLeak = 0;
    for (let i = 0; i < BLOCK_SIZE; i++) {
      maxRemixExtLeak = Math.max(maxRemixExtLeak, Math.abs(remixNoTape.lineOutL[i]));
    }
    expect(maxRemixExtLeak).toBeLessThan(1e-4);

    // Y en UI FostexX15ConsoleView: pulsar el botón activo (MIC / LINE / REMIX) apaga el canal (-> 'off')
    const baseExt = createDefaultFostexX15SystemSessionExtension();
    baseExt.channels[0] = { ...baseExt.channels[0], inputSelect: 'mic' };
    baseExt.channels[1] = { ...baseExt.channels[1], inputSelect: 'line' };
    let currentExt = baseExt;
    const onUpdateExtension = vi.fn(
      (
        updater:
          | ReturnType<typeof createDefaultFostexX15SystemSessionExtension>
          | ((
              prev: ReturnType<typeof createDefaultFostexX15SystemSessionExtension>
            ) => ReturnType<typeof createDefaultFostexX15SystemSessionExtension>)
      ) => {
        currentExt = typeof updater === 'function' ? updater(currentExt) : updater;
      }
    );
    const x15Engine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    const x15Snap = x15Engine.getSnapshot();
    const ui = render(
      React.createElement(FostexX15ConsoleView, {
        extension: baseExt,
        cassette: x15Snap.cassette,
        transport: x15Snap.session.transport,
        reelGeometry: x15Snap.reelGeometry,
        telemetry: x15Snap.telemetry,
        channels: x15Snap.session.mixer.channels,
        tracks: x15Snap.session.tracks,
        audioInputDevices: [],
        availablePhysicalInputs: 2,
        hasTestSynthChannel: false,
        micConnected: true,
        connectedDeviceSummary: 'PreSonus AudioBox GO',
        inputSignalLevels: [0.5, 0.5],
        recordingError: null,
        onUpdateExtension,
        onChannelAudioInputChange: vi.fn(),
        onDetectAudioDevices: vi.fn(),
        onTriggerSynthNote: vi.fn(),
        onImportTrackFile: vi.fn(),
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRecord: vi.fn(),
        onRecordReady: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onResetCounter: vi.fn(),
        onSetPitch: vi.fn(),
        onSetPhonesLevel: vi.fn(),
        onSeekMeters: vi.fn(),
        onOpenCassetteDialog: vi.fn(),
      })
    );
    x15Engine.dispose();

    fireEvent.click(ui.getByTestId('x15-ch-A-input-mic'));
    expect(currentExt.channels[0].inputSelect).toBe('off');

    fireEvent.click(ui.getByTestId('x15-ch-B-input-line'));
    expect(currentExt.channels[1].inputSelect).toBe('off');

    // También comprobar REMIX -> clic de nuevo -> 'off'
    currentExt = {
      ...currentExt,
      channels: [{ ...currentExt.channels[0], inputSelect: 'remix' }, currentExt.channels[1]],
    };
    ui.rerender(
      React.createElement(FostexX15ConsoleView, {
        extension: currentExt,
        cassette: x15Snap.cassette,
        transport: x15Snap.session.transport,
        reelGeometry: x15Snap.reelGeometry,
        telemetry: x15Snap.telemetry,
        channels: x15Snap.session.mixer.channels,
        tracks: x15Snap.session.tracks,
        audioInputDevices: [],
        availablePhysicalInputs: 2,
        hasTestSynthChannel: false,
        micConnected: true,
        connectedDeviceSummary: 'PreSonus AudioBox GO',
        inputSignalLevels: [0.5, 0.5],
        recordingError: null,
        onUpdateExtension,
        onChannelAudioInputChange: vi.fn(),
        onDetectAudioDevices: vi.fn(),
        onTriggerSynthNote: vi.fn(),
        onImportTrackFile: vi.fn(),
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRecord: vi.fn(),
        onRecordReady: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onResetCounter: vi.fn(),
        onSetPitch: vi.fn(),
        onSetPhonesLevel: vi.fn(),
        onSeekMeters: vi.fn(),
        onOpenCassetteDialog: vi.fn(),
      })
    );
    fireEvent.click(ui.getByTestId('x15-ch-A-input-remix'));
    expect(currentExt.channels[0].inputSelect).toBe('off');
    expect(zero.length).toBe(BLOCK_SIZE);
  });

  it('5. En <App /> real, Yamaha MT44 muestra selectores de entrada en los 4 canales del MM30', async () => {
    const view = render(React.createElement(App));
    const machineSelect = view.getByLabelText('Cambiar portaestudio') as HTMLSelectElement;
    fireEvent.change(machineSelect, { target: { value: 'yamaha-mt44' } });

    for (let ch = 1; ch <= 4; ch++) {
      const sel = (await view.findByTestId(
        `mm30-channel-${ch}-audio-input-select`
      )) as HTMLSelectElement;
      expect(sel).toBeTruthy();
      expect(sel.disabled).toBe(false);
    }
  });

  it('6. Clarion XD-5500: selectores independientes en CH1–CH4 actualizan AudioEngine sin alterar los otros 3 canales', async () => {
    // 6.1 En <App /> real con XA-5500 por defecto (xd-tape), los 4 selectores del XD-5500 son visibles y habilitados
    const appView = render(React.createElement(App));
    const machineSelect = appView.getByLabelText('Cambiar portaestudio') as HTMLSelectElement;
    fireEvent.change(machineSelect, { target: { value: 'clarion-5500' } });

    for (let ch = 1; ch <= 4; ch++) {
      const sel = (await appView.findByTestId(
        `xd5500-ch-${ch}-audio-input-select`
      )) as HTMLSelectElement;
      expect(sel).toBeTruthy();
      expect(sel.disabled).toBe(false);
      // Valores iniciales por defecto sin placa multi-canal: 1, 2, 1, 2
      const expectedDefaultCh = ((ch - 1) % 2) + 1;
      expect(sel.value).toBe(`default::${expectedDefaultCh}`);
    }
    cleanup();

    // 6.2 Integración ClarionRackView <-> AudioEngine con interfaz de 2 entradas (AudioBox GO)
    const harness = createMultiModelSignalHarness();
    const engine = new AudioEngine(undefined, {
      machineId: 'clarion-5500',
      mediaDevices: harness.mediaDevices,
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    await engine.refreshAudioInputDevices();
    const connRes = await engine.connectAudioInputDevice('audiobox-go-usb');
    expect(connRes.ok).toBe(true);

    // Mantener valores iniciales (1, 2, 1, 2) sin convertirlos en asignaciones fijas
    const readChannelAssignments = () =>
      engine
        .getSnapshot()
        .session.mixer.channels.slice(0, 4)
        .map((c) => ({
          deviceId: c.audioInputDeviceId,
          inputChannel: c.audioInputChannel,
        }));

    expect(readChannelAssignments()).toEqual([
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
    ]);

    const renderClarionView = () => {
      const snap = engine.getSnapshot();
      return React.createElement(ClarionRackView, {
        extension: engine.getClarion5500Extension(),
        primaryCassette: snap.cassette,
        secondaryCassette: engine.getSecondaryCassetteState(),
        transport: snap.session.transport,
        telemetry: snap.telemetry,
        channels: snap.session.mixer.channels,
        audioInputDevices: snap.audioInputDevices,
        availablePhysicalInputs: snap.availablePhysicalInputs,
        hasTestSynthChannel: snap.session.mixer.channels.some(
          (c) => c.audioInputDeviceId === 'test-synth'
        ),
        micConnected: snap.micConnected,
        connectedDeviceSummary: 'PreSonus AudioBox GO',
        onUpdateExtension: (updater) => engine.updateClarion5500Extension(updater),
        onDispatchStereoDeckCommand: vi.fn(),
        onInsertNewBlankSecondaryCassette: vi.fn(),
        onExportSecondaryCassetteJson: vi.fn(() => null),
        onImportSecondaryCassetteBundle: vi.fn(() => ({ ok: true })),
        onChannelAudioInputChange: (chIdx, devId, inCh) => {
          void engine.setChannelAudioInput(chIdx, devId, inCh);
        },
        onDetectAudioDevices: vi.fn(),
        onTriggerSynthNote: vi.fn(),
        onImportAudioFile: vi.fn(),
        onPlay: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onRecord: vi.fn(),
        onRecordReady: vi.fn(),
        onRewind: vi.fn(),
        onFastForward: vi.fn(),
        onZeroReturn: vi.fn(),
        onResetCounter: vi.fn(),
        onSetMemory: vi.fn(),
        onClearMemory: vi.fn(),
        onSearchMemory: vi.fn(),
        onSeekMeters: vi.fn(),
        onSetPhonesLevel: vi.fn(),
        onOpenCassetteDialog: vi.fn(),
      });
    };

    const view = render(renderClarionView());

    // Verificar valores iniciales en los <select> XD-5500
    expect((view.getByTestId('xd5500-ch-1-audio-input-select') as HTMLSelectElement).value).toBe(
      'audiobox-go-usb::1'
    );
    expect((view.getByTestId('xd5500-ch-2-audio-input-select') as HTMLSelectElement).value).toBe(
      'audiobox-go-usb::2'
    );
    expect((view.getByTestId('xd5500-ch-3-audio-input-select') as HTMLSelectElement).value).toBe(
      'audiobox-go-usb::1'
    );
    expect((view.getByTestId('xd5500-ch-4-audio-input-select') as HTMLSelectElement).value).toBe(
      'audiobox-go-usb::2'
    );

    // 1) Cambiar CH1 -> EF2: CH2, CH3 y CH4 permanecen intactos
    fireEvent.change(view.getByTestId('xd5500-ch-1-audio-input-select'), {
      target: { value: 'audiobox-go-usb::2' },
    });
    await Promise.resolve();
    expect(readChannelAssignments()).toEqual([
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
    ]);
    view.rerender(renderClarionView());

    // 2) Cambiar CH2 -> EF1: CH1, CH3 y CH4 permanecen intactos
    fireEvent.change(view.getByTestId('xd5500-ch-2-audio-input-select'), {
      target: { value: 'audiobox-go-usb::1' },
    });
    await Promise.resolve();
    expect(readChannelAssignments()).toEqual([
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
    ]);
    view.rerender(renderClarionView());

    // 3) Cambiar CH3 -> EF2: CH1, CH2 y CH4 permanecen intactos
    fireEvent.change(view.getByTestId('xd5500-ch-3-audio-input-select'), {
      target: { value: 'audiobox-go-usb::2' },
    });
    await Promise.resolve();
    expect(readChannelAssignments()).toEqual([
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
    ]);
    view.rerender(renderClarionView());

    // 4) Cambiar CH4 -> Sinte Prueba y luego -> EF1: CH1, CH2 y CH3 permanecen intactos
    fireEvent.change(view.getByTestId('xd5500-ch-4-audio-input-select'), {
      target: { value: 'test-synth::1' },
    });
    await Promise.resolve();
    expect(readChannelAssignments()).toEqual([
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'test-synth', inputChannel: 1 },
    ]);
    view.rerender(renderClarionView());

    fireEvent.change(view.getByTestId('xd5500-ch-4-audio-input-select'), {
      target: { value: 'audiobox-go-usb::1' },
    });
    await Promise.resolve();
    expect(readChannelAssignments()).toEqual([
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
      { deviceId: 'audiobox-go-usb', inputChannel: 2 },
      { deviceId: 'audiobox-go-usb', inputChannel: 1 },
    ]);

    // Verificar en AudioEngine que el ruteo de señal sigue la asignación libre CH1->EF2, CH2->EF1, CH3->EF2, CH4->EF1
    const captured = harness.drivePhysicalSignalBlocks(16);
    expect(measureToneMagnitude(captured[0], SIGNAL_B_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(captured[0], SIGNAL_A_HZ)).toBeLessThan(0.02);
    expect(measureToneMagnitude(captured[1], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(captured[1], SIGNAL_B_HZ)).toBeLessThan(0.02);
    expect(measureToneMagnitude(captured[2], SIGNAL_B_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(captured[2], SIGNAL_A_HZ)).toBeLessThan(0.02);
    expect(measureToneMagnitude(captured[3], SIGNAL_A_HZ)).toBeGreaterThan(0.3);
    expect(measureToneMagnitude(captured[3], SIGNAL_B_HZ)).toBeLessThan(0.02);

    engine.dispose();
  });
});
